import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { solidPng } from "../helpers/png.js";
import { CHAT_REPORT_NOTES_MAX, chatReportContext, chatReportNotes } from "../../src/services/alliance-social.js";
import { UserRole } from "../../src/types/index.js";
import { staffAgent } from "../staff/helpers.js";
import { clearTables, createAllianceVia, inviteFor, joinVia, signedIn } from "./helpers.js";

/**
 * POST /alliance/chat/:id/report: the report of a chat message is a ticket
 * about its author with the message in the notes and no image.
 */

async function allianceWithChat() {
	const leader = await signedIn();
	const allianceId = await createAllianceVia(leader.agent);
	const member = await signedIn();
	await joinVia(member.agent, await inviteFor(leader.agent));
	const posted = await leader.agent.post("/alliance/chat")
		.send({ body: "a \"quoted\" line of the leader" });
	expect(posted.status)
		.toBe(200);
	return { leader, member, allianceId, messageId: posted.body.message.id as number };
}

beforeAll(async () => {
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion();
});

beforeEach(async () => {
	await clearTables(["Ticket"]);
});

describe("chat report notes", () => {
	it("round-trips the message, its id and the alliance", () => {
		const context = { messageId: 12, allianceId: 3, allianceName: "The \"Best\"", body: "line with \"quotes\" and émoji 🎨", notes: "spam, again" };
		expect(chatReportContext({ notes: chatReportNotes(context), hasImage: false }))
			.toEqual(context);
		expect(chatReportContext({ notes: chatReportNotes({ ...context, notes: "" }), hasImage: false }))
			.toEqual({ ...context, notes: "" });
	});

	it("never reads a ticket with an image, or other notes, as a chat report", () => {
		const notes = chatReportNotes({ messageId: 1, allianceId: 1, allianceName: "a", body: "b", notes: "" });
		expect(chatReportContext({ notes, hasImage: true }))
			.toBeNull();
		for (const other of ["They painted over my art", "Alliance chat #x", "Alliance chat #1 in alliance #1 \"a\"\nMessage: not json", "Gallery template #1 \"t\""]) {
			expect(chatReportContext({ notes: other, hasImage: false }))
				.toBeNull();
		}
	});
});

describe("POST /alliance/chat/:id/report", () => {
	it("files a ticket about the author with the message in the notes and no image", async () => {
		const { leader, member, allianceId, messageId } = await allianceWithChat();
		const res = await member.agent.post(`/alliance/chat/${messageId}/report`)
			.send({ reason: "hate-speech", notes: "  not\n okay  " });
		expect(res.status)
			.toBe(200);
		expect(res.body)
			.toEqual({ success: true });
		const tickets = await prisma.ticket.findMany({ where: { userId: member.user.id } });
		expect(tickets)
			.toHaveLength(1);
		const ticket = tickets[0]!;
		expect(ticket)
			.toMatchObject({ reportedUserId: leader.user.id, reason: "hate-speech", image: null, resolution: null });
		const alliance = await prisma.alliance.findUniqueOrThrow({ where: { id: allianceId } });
		expect(chatReportContext({ notes: ticket.notes, hasImage: false }))
			.toEqual({ messageId, allianceId, allianceName: alliance.name, body: "a \"quoted\" line of the leader", notes: "not okay" });
		// The chat as it was, with the reported message marked, and the author's name: no canvas picture.
		const evidence = JSON.parse(ticket.evidence!);
		expect(evidence.name)
			.toBe(leader.user.name);
		expect(evidence.area)
			.toBeUndefined();
		expect(evidence.chat)
			.toEqual([expect.objectContaining({ id: messageId, userId: leader.user.id, name: leader.user.name, body: "a \"quoted\" line of the leader", reported: true })]);
	});

	it("marks the message as reported for the reporter only, and refuses a second report with 409", async () => {
		const { leader, member, messageId } = await allianceWithChat();
		const third = await signedIn();
		await joinVia(third.agent, await inviteFor(leader.agent));
		expect((await member.agent.post(`/alliance/chat/${messageId}/report`)
			.send({})).status)
			.toBe(200);
		const mine = await member.agent.get("/alliance/chat");
		expect(mine.body.messages.find((m: { id: number }) => m.id === messageId).reported)
			.toBe(true);
		const theirs = await third.agent.get("/alliance/chat");
		expect(theirs.body.messages.find((m: { id: number }) => m.id === messageId).reported)
			.toBeUndefined();
		const again = await member.agent.post(`/alliance/chat/${messageId}/report`)
			.send({});
		expect(again.status)
			.toBe(409);
		expect(again.body)
			.toEqual({ error: "You already reported this message", status: 409 });
		// Still refused once staff closed the first report.
		await prisma.ticket.updateMany({ where: { userId: member.user.id }, data: { resolution: "ignore" } });
		expect((await member.agent.post(`/alliance/chat/${messageId}/report`)
			.send({})).status)
			.toBe(409);
		expect(await prisma.ticket.count())
			.toBe(1);
	});

	it("keeps the limit of one open report per reported player", async () => {
		const { leader, member, messageId } = await allianceWithChat();
		const second = await leader.agent.post("/alliance/chat")
			.send({ body: "another line" });
		expect((await member.agent.post(`/alliance/chat/${messageId}/report`)
			.send({})).status)
			.toBe(200);
		const res = await member.agent.post(`/alliance/chat/${second.body.message.id}/report`)
			.send({});
		expect(res.status)
			.toBe(409);
		expect(res.body.error)
			.toBe("You already have an open report about this player");
	});

	it("refuses an own message, a message of another alliance, a deleted one, bad input and a suspended account", async () => {
		const { leader, member, messageId } = await allianceWithChat();
		expect((await leader.agent.post(`/alliance/chat/${messageId}/report`)
			.send({})).body)
			.toEqual({ error: "You cannot report your own message", status: 400 });

		const outsider = await signedIn();
		expect((await outsider.agent.post(`/alliance/chat/${messageId}/report`)
			.send({})).status)
			.toBe(403);
		await createAllianceVia(outsider.agent);
		expect((await outsider.agent.post(`/alliance/chat/${messageId}/report`)
			.send({})).status)
			.toBe(404);

		for (const body of [{ reason: "nonsense" }, { reason: "ip-list" }, { notes: 5 }, { notes: "n".repeat(CHAT_REPORT_NOTES_MAX + 1) }]) {
			expect((await member.agent.post(`/alliance/chat/${messageId}/report`)
				.send(body)).status, JSON.stringify(body)
				.slice(0, 40))
				.toBe(400);
		}
		expect((await member.agent.post("/alliance/chat/abc/report")
			.send({})).status)
			.toBe(400);

		await prisma.user.update({ where: { id: member.user.id }, data: { timeoutUntil: new Date(Date.now() + 60_000) } });
		expect((await member.agent.post(`/alliance/chat/${messageId}/report`)
			.send({})).status)
			.toBe(403);
		await prisma.user.update({ where: { id: member.user.id }, data: { timeoutUntil: new Date(0) } });

		await leader.agent.delete(`/alliance/chat/${messageId}`);
		expect((await member.agent.post(`/alliance/chat/${messageId}/report`)
			.send({})).status)
			.toBe(404);
		expect(await prisma.ticket.count())
			.toBe(0);
	});

	it("answers 401 without a session", async () => {
		expect((await (await agent()).post("/alliance/chat/1/report")
			.send({})).status)
			.toBe(401);
	});

	it("staff read the message in the report, also after it was deleted; the reporter sees it under their reports", async () => {
		const { leader, member, allianceId, messageId } = await allianceWithChat();
		await member.agent.post(`/alliance/chat/${messageId}/report`)
			.send({ reason: "other", notes: "rude" });
		await leader.agent.delete(`/alliance/chat/${messageId}`);
		const expected = { messageId, allianceId, body: "a \"quoted\" line of the leader", notes: "rude" };

		const mod = await staffAgent(UserRole.Moderator);
		const queue = await mod.agent.get("/moderator/tickets");
		expect(queue.status)
			.toBe(200);
		const report = queue.body.tickets[0].reports[0];
		expect(report.chat)
			.toMatchObject(expected);
		expect(report.imageUrl)
			.toBe("");
		const browse = await mod.agent.get("/moderator/tickets/browse");
		expect(browse.body.tickets[0].chat)
			.toMatchObject(expected);
		const ofUser = await mod.agent.get(`/moderator/users/tickets?userId=${leader.user.id}`);
		expect(ofUser.body.tickets[0].reports[0].chat)
			.toMatchObject(expected);

		const mine = await member.agent.get("/report-user/mine");
		expect(mine.body.reports)
			.toHaveLength(1);
		expect(mine.body.reports[0])
			.toMatchObject({ reportedUserId: leader.user.id, reason: "other", status: "review" });
	});

	it("a pixel report cannot pass for a chat report: its ticket has an image", async () => {
		const reporter = await signedIn();
		const target = await signedIn();
		const forged = chatReportNotes({ messageId: 1, allianceId: 1, allianceName: "x", body: "words never written", notes: "" });
		const res = await reporter.agent.post("/report-user")
			.field("reportedUserId", String(target.user.id))
			.field("latitude", "1")
			.field("longitude", "2")
			.field("zoom", "3")
			.field("reason", "griefing")
			.field("notes", forged)
			.attach("image", solidPng(4, 4, [200, 30, 30, 255]), { filename: "e.png", contentType: "image/png" });
		expect(res.status)
			.toBe(200);
		const mod = await staffAgent(UserRole.Moderator);
		const queue = await mod.agent.get("/moderator/tickets");
		expect(queue.body.tickets[0].reports[0].chat)
			.toBeUndefined();
		expect((await mod.agent.get("/moderator/tickets/browse")).body.tickets[0].chat)
			.toBeUndefined();
	});
});
