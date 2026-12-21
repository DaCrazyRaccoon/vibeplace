import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type TestAgent from "supertest/lib/agent.js";
import { NotificationService } from "../../src/services/notification.js";
import { plainMarkdown } from "../../src/services/ticket-message.js";
import { createTicket, createUser, prisma, setupDb, staffAgent, UserRole } from "./helpers.js";

describe("ticket conversation", () => {
	let mod: TestAgent;
	let modUser: Awaited<ReturnType<typeof createUser>>;
	let mod2: TestAgent;
	let admin: TestAgent;
	let player: TestAgent;
	let reporter: Awaited<ReturnType<typeof createUser>>;
	let other: TestAgent;
	let reported: Awaited<ReturnType<typeof createUser>>;
	let id: string;

	const notices = (userId: number) => prisma.notification.findMany({ where: { userId, title: { in: ["Staff replied to your report", "Update on your report", "A player answered on a ticket"] } }, orderBy: { id: "asc" } });

	beforeAll(async () => {
		await setupDb();
		({ agent: mod, user: modUser } = await staffAgent(UserRole.Moderator, { name: "tm_mod" }));
		({ agent: mod2 } = await staffAgent(UserRole.Moderator, { name: "tm_mod2" }));
		({ agent: admin } = await staffAgent(UserRole.Admin, { name: "tm_admin" }));
		({ agent: player, user: reporter } = await staffAgent(UserRole.User, { name: "tm_player" }));
		({ agent: other } = await staffAgent(UserRole.User, { name: "tm_other" }));
		reported = await createUser({ name: "tm_reported" });
	});

	beforeEach(async () => {
		await prisma.ticketMessage.deleteMany();
		await prisma.ticket.deleteMany();
		await prisma.notification.deleteMany();
		await prisma.user.update({ where: { id: reporter.id }, data: { banned: false } });
		id = (await createTicket({ userId: reporter.id, reportedUserId: reported.id })).id;
	});

	it("a staff reply reaches the reporter's notifications and reports, without the staff name", async () => {
		const res = await mod.post(`/moderator/tickets/${id}/messages`)
			.send({ body: "  Which *pixel*?\r\nThanks <b>  " });
		expect(res.status)
			.toBe(200);
		expect(res.body.messages)
			.toMatchObject([{ kind: "staff", author: { userId: modUser.id, name: "tm_mod" }, body: "Which *pixel*?\nThanks <b>" }]);

		const page = await new NotificationService(prisma)
			.getPage(reporter.id, 10);
		expect(page.notifications)
			.toHaveLength(1);
		expect(page.notifications[0])
			.toMatchObject({ icon: "report", title: "Staff replied to your report", sendingUser: { id: 0, name: "Admin team" } });
		expect(page.notifications[0]!.message)
			.toContain("about tm_reported");
		expect(page.notifications[0]!.message)
			.toContain("Which *pixel*?<br>\nThanks &lt;b&gt;");

		const mine = await player.get("/report-user/mine");
		expect(mine.body.reports[0])
			.toMatchObject({ id, canAnswer: true, messages: [{ from: "staff", body: "Which *pixel*?\nThanks <b>" }] });
		expect(mine.text).not.toContain("tm_mod");
	});

	it("a note stays with staff: no notification and not in the player's report", async () => {
		await mod.post(`/moderator/tickets/${id}/messages`)
			.send({ body: "secret note", note: true });
		expect(await notices(reporter.id))
			.toHaveLength(0);
		expect((await player.get("/report-user/mine")).text).not.toContain("secret note");
		expect((await mod2.get(`/moderator/tickets/${id}/thread`)).body.messages)
			.toMatchObject([{ kind: "note", body: "secret note" }]);
	});

	it("the player answers their own open report, three times in a row at most", async () => {
		expect((await other.post(`/report-user/${id}/messages`)
			.send({ body: "hi" })).status)
			.toBe(404);
		for (const body of ["one", "two", "three"]) {
			expect((await player.post(`/report-user/${id}/messages`)
				.send({ body })).status)
				.toBe(200);
		}
		expect((await player.post(`/report-user/${id}/messages`)
			.send({ body: "four" })).status)
			.toBe(429);
		expect((await player.get("/report-user/mine")).body.reports[0].canAnswer)
			.toBe(false);
		await mod.post(`/moderator/tickets/${id}/messages`)
			.send({ body: "ok" });
		const res = await player.post(`/report-user/${id}/messages`)
			.send({ body: "four" });
		expect(res.body.messages.map((m: { from: string }) => m.from))
			.toEqual(["you", "you", "you", "staff", "you"]);
	});

	it("parallel answers cannot pass the limit", async () => {
		const answers = await Promise.all(Array.from({ length: 6 }, (_, i) => player.post(`/report-user/${id}/messages`)
			.send({ body: `m${i}` })));
		expect(answers.filter(res => res.status === 200))
			.toHaveLength(3);
	});

	it("refuses an empty or too long text, a banned player and a closed report", async () => {
		expect((await mod.post(`/moderator/tickets/${id}/messages`)
			.send({ body: "  " })).status)
			.toBe(400);
		expect((await mod.post(`/moderator/tickets/${id}/messages`)
			.send({ body: "x".repeat(1001) })).status)
			.toBe(400);
		expect((await mod.post("/moderator/tickets/nope/messages")
			.send({ body: "x" })).status)
			.toBe(404);
		await prisma.user.update({ where: { id: reporter.id }, data: { banned: true } });
		expect((await player.post(`/report-user/${id}/messages`)
			.send({ body: "x" })).status)
			.toBe(403);
		await prisma.user.update({ where: { id: reporter.id }, data: { banned: false } });
		await mod.post("/moderator/set-ticket-status")
			.send({ ticketId: id, status: "ignore" });
		expect((await player.post(`/report-user/${id}/messages`)
			.send({ body: "x" })).status)
			.toBe(409);
	});

	it("closing with a message sends one notice with the outcome and the text", async () => {
		expect((await mod.post("/moderator/set-ticket-status")
			.send({ ticketId: id, status: "ignore", message: "Not against the rules" })).status)
			.toBe(200);
		const sent = await notices(reporter.id);
		expect(sent)
			.toHaveLength(1);
		expect(sent[0]!.title)
			.toBe("Update on your report");
		expect(sent[0]!.message)
			.toContain("closed it without action");
		expect(sent[0]!.message)
			.toContain("Not against the rules");
		expect((await player.get("/report-user/mine")).body.reports[0])
			.toMatchObject({ status: "none", canAnswer: false, messages: [{ from: "staff", body: "Not against the rules" }] });
	});

	it("a too long closing message leaves the ticket open", async () => {
		expect((await mod.post("/moderator/set-ticket-status")
			.send({ ticketId: id, status: "ban", message: "x".repeat(1001) })).status)
			.toBe(400);
		expect((await prisma.ticket.findUniqueOrThrow({ where: { id } })).resolution)
			.toBeNull();
	});

	it("claims: one holder, shown in the lists, told about answers, let go by the holder or an admin", async () => {
		expect((await mod.post(`/moderator/tickets/${id}/claim`)
			.send({ claimed: true })).body.claimedBy)
			.toEqual({ userId: modUser.id, name: "tm_mod" });
		expect((await mod2.post(`/moderator/tickets/${id}/claim`)
			.send({ claimed: true })).status)
			.toBe(409);
		expect((await mod2.post(`/moderator/tickets/${id}/claim`)
			.send({ claimed: false })).status)
			.toBe(403);
		expect((await mod.get("/moderator/count-my-tickets")).body)
			.toBe(1);
		expect((await mod2.get("/moderator/count-my-tickets")).body)
			.toBe(0);

		await player.post(`/report-user/${id}/messages`)
			.send({ body: "here it is" });
		expect((await notices(modUser.id)).map(n => n.title))
			.toEqual(["A player answered on a ticket"]);
		const queue = await mod.get("/moderator/tickets");
		expect(queue.body.tickets[0])
			.toMatchObject({ messageCount: 1, waiting: true, claimedBy: { userId: modUser.id } });

		expect((await admin.post(`/moderator/tickets/${id}/claim`)
			.send({ claimed: false })).status)
			.toBe(200);
		expect((await mod.get("/moderator/count-my-tickets")).body)
			.toBe(0);
		expect((await mod2.post(`/moderator/tickets/${id}/claim`)
			.send({ claimed: true })).status)
			.toBe(200);
	});

	it("filters the tickets whose player waits, and the caller's own", async () => {
		await createTicket({ userId: reporter.id, reportedUserId: reported.id });
		const ids = async (status: string) => (await mod.get(`/moderator/tickets/browse?status=${status}`)).body.tickets.map((t: { id: string }) => t.id);
		expect(await ids("waiting"))
			.toEqual([]);
		await player.post(`/report-user/${id}/messages`)
			.send({ body: "hello" });
		await mod.post(`/moderator/tickets/${id}/messages`)
			.send({ body: "note", note: true });
		expect(await ids("waiting"))
			.toEqual([id]);
		await mod.post(`/moderator/tickets/${id}/messages`)
			.send({ body: "answer" });
		expect(await ids("waiting"))
			.toEqual([]);
		await mod.post(`/moderator/tickets/${id}/claim`)
			.send({ claimed: true });
		expect(await ids("mine"))
			.toEqual([id]);
	});

	it("reopens a closed ticket, tells the reporter and takes answers again", async () => {
		expect((await mod.post(`/moderator/tickets/${id}/reopen`)).status)
			.toBe(409);
		await mod.post("/moderator/set-ticket-status")
			.send({ ticketId: id, status: "ignore" });
		expect((await mod.post(`/moderator/tickets/${id}/reopen`)).status)
			.toBe(200);
		expect(await prisma.notification.count({ where: { userId: reporter.id, title: "Your report was reopened" } }))
			.toBe(1);
		expect((await player.post(`/report-user/${id}/messages`)
			.send({ body: "more" })).status)
			.toBe(200);
		expect((await player.post(`/moderator/tickets/${id}/reopen`)).status)
			.toBe(403);
	});

	it("gives the ticket as a text file, notes included", async () => {
		await mod.post(`/moderator/tickets/${id}/messages`)
			.send({ body: "a note", note: true });
		const { body } = await mod.get(`/moderator/tickets/${id}/transcript`);
		expect(body.name)
			.toBe(`ticket-${id.slice(0, 8)}.txt`);
		expect(body.text)
			.toContain(`Reported player: tm_reported (#${reported.id})`);
		expect(body.text)
			.toContain("tm_mod (staff note): a note");
	});

	it("keeps the reports on both accounts", async () => {
		const about = await mod.get(`/moderator/users/${reported.id}/reports`);
		expect(about.body)
			.toMatchObject({ about: { total: 1, reports: [{ id, other: { userId: reporter.id } }] }, filed: { total: 0 } });
		const filed = await mod.get(`/moderator/users/${reporter.id}/reports`);
		expect(filed.body)
			.toMatchObject({ about: { total: 0 }, filed: { total: 1, reports: [{ id, other: { userId: reported.id } }] } });
		expect((await player.get(`/moderator/users/${reported.id}/reports`)).status)
			.toBe(403);
		const browse = async (query: string) => (await mod.get(`/moderator/tickets/browse?${query}`)).body.pagination.total;
		expect([await browse(`reporterId=${reporter.id}`), await browse(`reporterId=${reported.id}`), await browse(`ticketId=${id}`), await browse("ticketId=nope")])
			.toEqual([1, 0, 1, 0]);
	});

	it("keeps players out of the staff routes", async () => {
		expect((await player.get(`/moderator/tickets/${id}/thread`)).status)
			.toBe(403);
		expect((await player.post(`/moderator/tickets/${id}/messages`)
			.send({ body: "x" })).status)
			.toBe(403);
		expect((await player.post(`/moderator/tickets/${id}/claim`)
			.send({ claimed: true })).status)
			.toBe(403);
	});

	it("plainMarkdown keeps text plain", () => {
		expect(plainMarkdown("# a\n===\n\n1. [x](y) &lt;"))
			.toBe("\\# a\\\n\\=\\=\\=\n\n1\\. \\[x\\]\\(y\\) &amp;lt;");
	});
});
