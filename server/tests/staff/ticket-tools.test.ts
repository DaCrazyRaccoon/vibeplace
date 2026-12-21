import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type TestAgent from "supertest/lib/agent.js";
import { NotificationService } from "../../src/services/notification.js";
import { reminderText, remindWaitingTickets, waitingSince } from "../../src/services/ticket-reminder.js";
import { createTicket, createUser, prisma, setupDb, staffAgent, UserRole } from "./helpers.js";

const HOUR = 3_600_000;

describe("ticket tools", () => {
	let mod: TestAgent;
	let modUser: Awaited<ReturnType<typeof createUser>>;
	let mod2: TestAgent;
	let mod2User: Awaited<ReturnType<typeof createUser>>;
	let player: TestAgent;
	let reporter: Awaited<ReturnType<typeof createUser>>;
	let second: Awaited<ReturnType<typeof createUser>>;
	let griefer: Awaited<ReturnType<typeof createUser>>;
	let friend: Awaited<ReturnType<typeof createUser>>;
	const titles = (userId: number) => prisma.notification.findMany({ where: { userId }, orderBy: { id: "asc" }, select: { title: true, message: true } });

	beforeAll(async () => {
		await setupDb();
		({ agent: mod, user: modUser } = await staffAgent(UserRole.Moderator, { name: "tt_mod" }));
		({ agent: mod2, user: mod2User } = await staffAgent(UserRole.Moderator, { name: "tt_mod2" }));
		({ agent: player, user: reporter } = await staffAgent(UserRole.User, { name: "tt_reporter" }));
		second = await createUser({ name: "tt_second" });
		griefer = await createUser({ name: "tt_griefer" });
		friend = await createUser({ name: "tt_friend" });
	});

	beforeEach(async () => {
		await prisma.ticketMessage.deleteMany();
		await prisma.ticketReminder.deleteMany();
		await prisma.ticket.deleteMany();
		await prisma.discordTicketMessage.deleteMany();
		await prisma.discordTicket.deleteMany();
		await prisma.notification.deleteMany();
		await prisma.moderationLog.deleteMany();
		await prisma.user.updateMany({ where: { id: { in: [griefer.id, friend.id] } }, data: { banned: false, timeoutUntil: new Date(0) } });
	});

	const three = async () => {
		const a = await createTicket({ userId: reporter.id, reportedUserId: griefer.id, createdAt: new Date(Date.now() - 3 * HOUR) });
		const b = await createTicket({ userId: second.id, reportedUserId: griefer.id, latitude: 10, createdAt: new Date(Date.now() - HOUR) });
		// A few pixels from the first report.
		const c = await createTicket({ userId: second.id, reportedUserId: friend.id, longitude: 2.352, createdAt: new Date(Date.now() - 2 * HOUR) });
		return { a, b, c };
	};

	it("a warning reaches the reported player only, and says nothing of the reporter", async () => {
		const { id } = await createTicket({ userId: reporter.id, reportedUserId: griefer.id });
		const res = await mod.post(`/moderator/tickets/${id}/messages`)
			.send({ body: "Please stop", to: "reported" });
		expect(res.body.messages)
			.toMatchObject([{ kind: "warning", body: "Please stop" }]);
		const [notice] = (await new NotificationService(prisma)
			.getPage(griefer.id, 10)).notifications;
		expect(notice)
			.toMatchObject({ title: "Message from staff", sendingUser: { id: 0 } });
		expect(notice!.message)
			.toContain("Please stop");
		expect(notice!.message).not.toMatch(/tt_reporter|tt_mod/);
		expect(await titles(reporter.id))
			.toEqual([]);
		expect((await player.get("/report-user/mine")).text).not.toContain("Please stop");
		expect(await prisma.moderationLog.count({ where: { action: "ticket-warn", targetUserId: griefer.id } }))
			.toBe(1);
	});

	it("the queue shows one entry per player, and what else happened at the same place", async () => {
		const { a, b, c } = await three();
		const { tickets, pagination } = (await mod.get("/moderator/tickets")).body;
		expect(pagination.total)
			.toBe(2);
		expect(tickets.map((t: { id: string; reports: { id: string }[]; nearby: number }) => [t.id, t.reports.map(r => r.id), t.nearby]))
			.toEqual([[b.id, [b.id, a.id], 0], [c.id, [c.id], 1]]);
		expect(tickets[0].reports.map((r: { author: { name: string } }) => r.author.name))
			.toEqual(["tt_second", "tt_reporter"]);

		expect((await mod.get("/moderator/tickets?limit=1&page=2")).body.tickets.map((t: { id: string }) => t.id))
			.toEqual([c.id]);

		const related = (await mod.get(`/moderator/tickets/${a.id}/related`)).body;
		expect([related.player.map((r: { id: string }) => r.id), related.place.map((r: { id: string }) => r.id)])
			.toEqual([[b.id], [c.id]]);
		const browsed = (await mod.get("/moderator/tickets/browse?status=open")).body.tickets;
		expect(browsed.find((t: { id: string }) => t.id === a.id).related)
			.toEqual({ player: 1, place: 1 });
	});

	it("one decision closes the chosen reports: each reporter hears it, each player is punished once", async () => {
		const { a, b, c } = await three();
		const res = await mod.post("/moderator/set-ticket-status")
			.send({ ticketId: a.id, status: "timeout", alsoClose: [b.id, c.id], message: "Thanks" });
		expect(res.status)
			.toBe(200);
		expect(await prisma.ticket.count({ where: { resolution: "timeout" } }))
			.toBe(3);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: friend.id } })).timeoutUntil!.getTime())
			.toBeGreaterThan(Date.now());
		expect([(await titles(reporter.id)).length, (await titles(second.id)).length])
			.toEqual([1, 2]);
	});

	it("staff among the chosen reports stop the whole decision", async () => {
		const { a } = await three();
		const staff = await createTicket({ userId: reporter.id, reportedUserId: mod2User.id });
		const res = await mod.post("/moderator/set-ticket-status")
			.send({ ticketId: a.id, status: "ban", alsoClose: [staff.id] });
		expect(res.status)
			.toBe(403);
		expect(await prisma.ticket.count({ where: { resolution: null } }))
			.toBe(4);
		expect((await mod.post("/moderator/set-ticket-status")
			.send({ ticketId: a.id, status: "ignore", alsoClose: "all" })).status)
			.toBe(400);
	});

	it("a claim takes every open report about the player, and lets them go together", async () => {
		const { a, b, c } = await three();
		await mod.post(`/moderator/tickets/${b.id}/claim`)
			.send({ claimed: true });
		expect((await mod.get("/moderator/count-my-tickets")).body)
			.toBe(2);
		expect((await mod2.post(`/moderator/tickets/${a.id}/claim`)
			.send({ claimed: true })).status)
			.toBe(409);
		await mod.post(`/moderator/tickets/${a.id}/claim`)
			.send({ claimed: false });
		expect((await mod.get("/moderator/count-my-tickets")).body)
			.toBe(0);
		expect(c.id)
			.toBeTruthy();
	});

	it("counts how often a reporter was right", async () => {
		for (const resolution of ["ban", "timeout", "ignore", null]) await createTicket({ userId: reporter.id, reportedUserId: griefer.id, resolution });
		const { tickets } = (await mod.get("/moderator/tickets")).body;
		expect(tickets[0].reports[0].author.record)
			.toEqual({ right: 2, closed: 3 });
		expect((await mod.get(`/moderator/users/${reporter.id}/reports`)).body.filed.record)
			.toEqual({ right: 2, closed: 3 });
	});

	it("finds words, players and ids in website and Discord tickets", async () => {
		const plain = await createTicket({ userId: reporter.id, reportedUserId: griefer.id, notes: "They drew over 100% of my castle" });
		await mod.post(`/moderator/tickets/${plain.id}/messages`)
			.send({ body: "Which castle_wall?", note: true });
		const other = await createTicket({ userId: second.id, reportedUserId: friend.id, notes: "nothing" });
		await prisma.discordTicket.create({ data: { id: 12, category: "Bug", openerId: "111111111111111111", openerName: "anna", answers: JSON.stringify([{ label: "What?", value: "The castle is grey" }]), status: "closed", createdAt: new Date() } });
		await prisma.discordTicketMessage.create({ data: { ticketId: 12, kind: "opener", authorName: "anna", body: "drawbridge" } });
		const search = async (q: string) => {
			const { body } = await mod.get(`/moderator/ticket-search?q=${encodeURIComponent(q)}`);
			return [body.site.map((t: { id: string }) => t.id), body.discord.map((t: { id: number }) => t.id)];
		};
		expect(await search("castle"))
			.toEqual([[plain.id], [12]]);
		expect(await search("CASTLE_wall"))
			.toEqual([[plain.id], []]);
		expect(await search("100%"))
			.toEqual([[plain.id], []]);
		// % and _ are characters, not wildcards.
		expect(await search("c%e"))
			.toEqual([[], []]);
		expect(await search("tt_friend"))
			.toEqual([[other.id], []]);
		expect(await search(`#${friend.id}`))
			.toEqual([[other.id], friend.id === 12 ? [12] : []]);
		expect((await search("12"))[1])
			.toEqual([12]);
		expect(await search(plain.id.slice(0, 8)))
			.toEqual([[plain.id], []]);
		expect((await mod.get("/moderator/ticket-search?q=drawbridge")).body.discord[0].snippet)
			.toBe("drawbridge");
		expect((await mod.get("/moderator/ticket-search?q=")).status)
			.toBe(400);
		expect((await player.get("/moderator/ticket-search?q=castle")).status)
			.toBe(403);
	});

	it("reminds staff once a day of what waits, and only the one who claimed it", async () => {
		const old = new Date(Date.now() - 30 * HOUR);
		const claimed = await createTicket({ userId: reporter.id, reportedUserId: griefer.id, createdAt: old });
		await createTicket({ userId: reporter.id, reportedUserId: friend.id, createdAt: old });
		await createTicket({ userId: second.id, reportedUserId: friend.id });
		await prisma.discordTicket.create({ data: { id: 12, category: "Bug", openerId: "111111111111111111", openerName: "anna", answers: "[]", status: "open", createdAt: old } });
		await mod.post(`/moderator/tickets/${claimed.id}/claim`)
			.send({ claimed: true });
		await remindWaitingTickets(prisma);
		await remindWaitingTickets(prisma);
		expect((await titles(modUser.id)).map(n => n.message))
			.toEqual([expect.stringContaining("2 reports and 1 Discord ticket have waited more than 24 hours")]);
		expect((await titles(mod2User.id)).map(n => n.message))
			.toEqual([expect.stringContaining("1 report and 1 Discord ticket have waited")]);
		expect(await titles(reporter.id))
			.toEqual([]);
		await remindWaitingTickets(prisma, Date.now() + 25 * HOUR);
		expect(await titles(mod2User.id))
			.toHaveLength(2);
	});

	it("knows since when a ticket waits", () => {
		const at = (hour: number) => new Date(hour * HOUR);
		expect(waitingSince(at(1), []))
			.toEqual(at(1));
		expect(waitingSince(at(1), [{ fromStaff: false, createdAt: at(2) }]))
			.toEqual(at(1));
		expect(waitingSince(at(1), [{ fromStaff: true, createdAt: at(2) }]))
			.toBeNull();
		expect(waitingSince(at(1), [{ fromStaff: true, createdAt: at(2) }, { fromStaff: false, createdAt: at(3) }, { fromStaff: false, createdAt: at(4) }]))
			.toEqual(at(3));
		expect(reminderText(["discord:1"], 1))
			.toBe("1 Discord ticket has waited more than 1 hour for an answer.\n\n[Discord tickets](/moderation/discord-tickets)");
	});
});
