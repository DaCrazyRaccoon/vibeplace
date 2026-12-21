import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { TicketResolution } from "../../src/types/index.js";
import type TestAgent from "supertest/lib/agent.js";
import { parseCidr } from "cidr-tools";
import { agent } from "../helpers/app.js";
import { createTicket, createUser, DAY_MS, liveProbe, paintPixels, prisma, setupDb, staffAgent, UserRole, waitFor, waitForLog } from "./helpers.js";

const JPEG_BYTES = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46]);
const HOUR_MS = 60 * 60 * 1000;

/** The integer form the ban list stores for a single IPv4 address. */
function ipv4(ip: string): number {
	return Number(parseCidr(`${ip}/32`).start);
}

describe("routes/moderator — tickets", () => {
	let mod: TestAgent;
	let modUser: Awaited<ReturnType<typeof createUser>>;
	let admin: TestAgent;
	let player: TestAgent;

	beforeAll(async () => {
		await setupDb();
		({ agent: mod, user: modUser } = await staffAgent(UserRole.Moderator, { name: "tk_mod" }));
		({ agent: admin } = await staffAgent(UserRole.Admin, { name: "tk_admin" }));
		({ agent: player } = await staffAgent(UserRole.User, { name: "tk_player" }));
	});

	describe("role gate", () => {
		it("answers 401 without a session and 403 for plain users", async () => {
			expect((await (await agent()).get("/moderator/tickets")).body).toEqual({ error: "Unauthorized", status: 401 });
			expect((await player.get("/moderator/tickets")).body).toEqual({ error: "Forbidden", status: 403 });
			expect((await player.get("/moderator/open-tickets-count")).status).toBe(403);
			expect((await player.post("/moderator/users").send({ userIds: [1] })).status).toBe(403);
		});

		it("lets the staff roles through (moderator, admin)", async () => {
			// The shared allow-list (audit X-1); deleted, disabled and unknown
			// roles are refused (tests/staff/authz-boundaries.test.ts).
			expect((await mod.get("/moderator/open-tickets-count")).status).toBe(200);
			expect((await admin.get("/moderator/open-tickets-count")).status).toBe(200);
		});

		it("answers 403 once the session's user row is gone (the gate re-reads the role from the database)", async () => {
			const { agent: ghost, user } = await staffAgent(UserRole.Moderator);
			// Login fires a background "no recovery method" notification (FK on the
			// user); let it land before the row is removed.
			await waitFor(() => prisma.notification.findFirst({ where: { userId: user.id } }));
			await prisma.notification.deleteMany({ where: { userId: user.id } });
			await prisma.user.delete({ where: { id: user.id } });
			expect((await ghost.get("/moderator/open-tickets-count")).body).toEqual({ error: "Forbidden", status: 403 });
		});

		it("answers 403 to a moderator demoted after signing in (the JWT role claim is not trusted here)", async () => {
			const { agent: demoted, user } = await staffAgent(UserRole.Moderator);
			await prisma.user.update({ where: { id: user.id }, data: { role: UserRole.User } });
			expect((await demoted.get("/moderator/open-tickets-count")).status).toBe(403);
		});
	});

	describe("GET /moderator/tickets", () => {
		let reporter: Awaited<ReturnType<typeof createUser>>;
		let reported: Awaited<ReturnType<typeof createUser>>;
		let open1: Awaited<ReturnType<typeof createTicket>>;
		let open2: Awaited<ReturnType<typeof createTicket>>;

		beforeAll(async () => {
			await prisma.ticket.deleteMany();
			reporter = await createUser({ name: "tk_reporter", pixelsPainted: 50 });
			reported = await createUser({ name: "tk_reported", pixelsPainted: 99 });
			await prisma.user.update({ where: { id: reported.id }, data: { nickname: "Reppy", lastIP: "9.9.9.9", registrationIP: "8.8.8.8", country: "FR", discord: "reppy#1" } });
			await prisma.user.update({ where: { id: reporter.id }, data: { picture: "https://example.test/pic.png" } });
			// Two other accounts share the reported user's addresses; one shares nothing.
			const twin = await createUser({ name: "tk_twin" });
			await prisma.user.update({ where: { id: twin.id }, data: { registrationIP: "9.9.9.9" } });
			const twin2 = await createUser({ name: "tk_twin2" });
			await prisma.user.update({ where: { id: twin2.id }, data: { lastIP: "8.8.8.8" } });
			await paintPixels({ userId: reported.id, tileX: 5, tileY: 5, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }] });
			await paintPixels({ userId: reporter.id, tileX: 5, tileY: 5, pixels: [{ x: 3, y: 1 }] });
			open1 = await createTicket({ userId: reporter.id, reportedUserId: reported.id, reason: "griefing", notes: "n1", image: JPEG_BYTES, severe: true, latitude: 10, longitude: 20, zoom: 5, createdAt: new Date(Date.now() - DAY_MS) });
			open2 = await createTicket({ userId: reporter.id, reportedUserId: reported.id, reason: "bot", notes: "n2" });
			await createTicket({ userId: reporter.id, reportedUserId: reported.id, resolution: "timeout", moderatorUserId: modUser.id });
			await createTicket({ userId: reporter.id, reportedUserId: reported.id, resolution: "ignore", moderatorUserId: modUser.id });
			await createTicket({ userId: reported.id, reportedUserId: reporter.id, resolution: "ban", moderatorUserId: modUser.id });
		});

		it("lists open tickets newest first in the legacy dashboard shape", async () => {
			const res = await mod.get("/moderator/tickets");
			expect(res.status).toBe(200);
			expect(res.body.status).toBe(200);
			expect(res.body.pagination).toEqual({ page: 1, limit: 20, total: 1, totalPages: 1 });
			// Both reports are about the same player: one entry.
			expect(res.body.tickets.map((t: { id: string }) => t.id)).toEqual([open2.id]);
			const ticket = res.body.tickets[0];
			expect(ticket.reports.map((r: { id: string }) => r.id)).toEqual([open2.id, open1.id]);
			expect(ticket.reports.shift().imageUrl).toBe("");
			expect(ticket).toEqual({
				messageCount: 0,
				waiting: false,
				claimedBy: null,
				nearby: 0,
				id: open2.id,
				author: {
					userId: reporter.id,
					name: "tk_reporter",
					discord: null,
					country: "XX",
					banned: false,
					role: "user",
					// "reportedCount" for the author counts the tickets they FILED.
					reportedCount: 4,
					pixelsPainted: 1
				},
				reportedUser: {
					userId: reported.id,
					id: reported.id,
					name: "Reppy",
					discord: "reppy#1",
					country: "FR",
					banned: false,
					role: "user",
					picture: null,
					reportedCount: 4,
					timeoutCount: 1,
					// Live Pixel rows, not User.pixelsPainted (99).
					pixelsPainted: 2,
					lastTimeoutReason: null
				},
				createdAt: open2.createdAt.toISOString(),
				reports: [{
					messageCount: 0,
					waiting: false,
					claimedBy: null,
					author: { userId: reporter.id, name: "tk_reporter", record: { right: 1, closed: 2 } },
					id: open1.id,
					reportedLatitude: 10,
					reportedLongitude: 20,
					zoom: 5,
					reason: "griefing",
					notes: "n1",
					imageUrl: `data:image/jpeg;base64,${JPEG_BYTES.toString("base64")}`,
					createdAt: open1.createdAt.toISOString(),
					userId: reported.id,
					reportedByName: "tk_reporter",
					reportedByPicture: "https://example.test/pic.png",
					reportedBy: reporter.id,
					reportedCount: 4,
					timeoutCount: 1,
					lastTimeoutReason: null,
					sameIpAccounts: 2,
					pixelsPainted: 2,
					allianceId: 0,
					allianceName: ""
				}]
			});
		});

		it("carries the reported user's real alliance (Batch 3, B1-19)", async () => {
			const crew = await prisma.alliance.create({ data: { name: "Ticket Crew" } });
			await prisma.user.update({ where: { id: reported.id }, data: { allianceId: crew.id } });
			try {
				const res = await mod.get("/moderator/tickets");
				expect(res.body.tickets[0].reports[0]).toMatchObject({ allianceId: crew.id, allianceName: "Ticket Crew" });
			} finally {
				await prisma.user.update({ where: { id: reported.id }, data: { allianceId: null } });
			}
		});

		it("counts timeouts with the stored lowercase resolution value, not a capitalised literal (AUDIT B1-15)", () => {
			expect(TicketResolution.Timeout).toBe("timeout");
			const source = readFileSync(new URL("../../src/routes/moderator.ts", import.meta.url), "utf8");
			expect(source).toContain("resolution: TicketResolution.Timeout");
			expect(source).not.toContain("\"Timeout\"");
		});

		it("paginates and clamps: page 0 and non-numbers fall back, out-of-range values are rejected", async () => {
			const page2 = await mod.get("/moderator/tickets?page=2&limit=1");
			expect(page2.body.tickets.map((t: { id: string }) => t.id)).toEqual([]);
			expect(page2.body.pagination).toEqual({ page: 2, limit: 1, total: 1, totalPages: 1 });
			expect((await mod.get("/moderator/tickets?page=0&limit=0")).body.pagination).toMatchObject({ page: 1, limit: 20 });
			expect((await mod.get("/moderator/tickets?page=abc&limit=xyz")).body.pagination).toMatchObject({ page: 1, limit: 20 });
			expect((await mod.get("/moderator/tickets?page=10001")).body).toEqual({ error: "Bad Request", status: 400 });
			expect((await mod.get("/moderator/tickets?limit=101")).body).toEqual({ error: "Bad Request", status: 400 });
			expect((await mod.get("/moderator/tickets?page=-5")).body).toEqual({ error: "Bad Request", status: 400 });
			expect((await mod.get("/moderator/tickets?limit=-5")).body).toEqual({ error: "Bad Request", status: 400 });
		});

		it("reports zero pages when there are no open tickets", async () => {
			await prisma.ticket.updateMany({ where: { resolution: null }, data: { resolution: "ignore" } });
			const res = await mod.get("/moderator/tickets");
			expect(res.body).toEqual({ tickets: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 }, status: 200 });
			await prisma.ticket.updateMany({ where: { id: { in: [open1.id, open2.id] } }, data: { resolution: null } });
		});
	});

	describe("POST /moderator/users", () => {
		it("looks up the given ids and answers the compact user shape", async () => {
			const a = await createUser({ name: "lu_a", banned: true });
			const b = await createUser({ name: "lu_b" });
			await prisma.user.update({ where: { id: b.id }, data: { nickname: "Bee", picture: "data:x" } });
			const res = await mod.post("/moderator/users").send({ userIds: [a.id, b.id, 999_999] });
			expect(res.status).toBe(200);
			expect(res.body.users.sort((x: { id: number }, y: { id: number }) => x.id - y.id)).toEqual([
				{ userId: a.id, id: a.id, name: "lu_a", banned: true, picture: null },
				{ userId: b.id, id: b.id, name: "Bee", banned: false, picture: "data:x" }
			]);
		});

		it("answers an empty list for an empty id list", async () => {
			expect((await mod.post("/moderator/users").send({ userIds: [] })).body).toEqual({ users: [] });
		});

		it("answers 400 when userIds is missing, holds non-positive or non-integer values, or exceeds 200 ids (Batch 3, B1-R-2)", async () => {
			for (const body of [{}, { userIds: "1" }, { userIds: ["1"] }, { userIds: [0] }, { userIds: [-4] }, { userIds: [1.5] }, { userIds: Array.from({ length: 201 }, (_, i) => i + 1) }]) {
				const res = await mod.post("/moderator/users").send(body);
				expect(res.status, JSON.stringify(body).slice(0, 40)).toBe(400);
				expect(res.body).toEqual({ error: "Bad Request", status: 400 });
			}
		});

	});

	describe("GET /moderator/users/tickets", () => {
		it("validates userId", async () => {
			for (const query of ["", "?userId=", "?userId=0", "?userId=abc", "?userId=-1"]) {
				expect((await mod.get(`/moderator/users/tickets${query}`)).body).toEqual({ error: "Bad Request", status: 400 });
			}
		});

		it("answers 404 for an unknown user", async () => {
			expect((await mod.get("/moderator/users/tickets?userId=999999")).body).toEqual({ error: "User not found", status: 404 });
		});

		it("lists every ticket against the user (open and closed) keyed by the user id", async () => {
			await prisma.ticket.deleteMany();
			const reporter = await createUser({ name: "ut_reporter" });
			await prisma.user.update({ where: { id: reporter.id }, data: { discord: "rep#2", country: "DE" } });
			const reported = await createUser({ name: "ut_reported", banned: true });
			await prisma.user.update({ where: { id: reported.id }, data: { nickname: "Target" } });
			const t1 = await createTicket({ userId: reporter.id, reportedUserId: reported.id, image: JPEG_BYTES, latitude: 1, longitude: 2, zoom: 3, reason: "doxxing", notes: "dox" });
			const t2 = await createTicket({ userId: reporter.id, reportedUserId: reported.id, resolution: "ban" });
			const res = await mod.get(`/moderator/users/tickets?userId=${reported.id}`);
			expect(res.status).toBe(200);
			expect(res.body.status).toBe(200);
			expect(res.body.tickets).toHaveLength(2);
			const first = res.body.tickets.find((t: { reports: { id: string }[] }) => t.reports[0]!.id === t1.id);
			expect(first).toEqual({
				id: reported.id,
				author: { id: reporter.id, name: "ut_reporter", discord: "rep#2", country: "DE", banned: false },
				reportedUser: { id: reported.id, name: "Target", discord: "", country: "XX", banned: true },
				createdAt: t1.createdAt.toISOString(),
				reports: [{
					id: t1.id,
					latitude: 1,
					longitude: 2,
					zoom: 3,
					reason: "doxxing",
					notes: "dox",
					image: JPEG_BYTES.toString("base64"),
					createdAt: t1.createdAt.toISOString()
				}]
			});
			const second = res.body.tickets.find((t: { reports: { id: string }[] }) => t.reports[0]!.id === t2.id);
			expect(second.id).toBe(reported.id);
			expect(second.reports[0].image).toBe("");
		});

		it("answers an empty list for a user nobody reported", async () => {
			const user = await createUser();
			expect((await mod.get(`/moderator/users/tickets?userId=${user.id}`)).body).toEqual({ tickets: [], status: 200 });
		});
	});

	describe("counters and stubs", () => {
		beforeAll(async () => {
			await prisma.ticket.deleteMany();
			const reporter = await createUser();
			const reported = await createUser();
			await createTicket({ userId: reporter.id, reportedUserId: reported.id, severe: true });
			await createTicket({ userId: reporter.id, reportedUserId: reported.id });
			await createTicket({ userId: reporter.id, reportedUserId: reported.id, severe: true, resolution: "ignore" });
		});

		it("GET /moderator/open-tickets-count counts unresolved tickets", async () => {
			expect((await mod.get("/moderator/open-tickets-count")).body).toEqual({ tickets: 2 });
		});

		it("POST /moderator/severe-open-tickets-count counts unresolved severe tickets", async () => {
			expect((await mod.post("/moderator/severe-open-tickets-count")).body).toEqual({ tickets: 1 });
		});

		it("POST /moderator/assign-new-tickets is a stub answering no ids", async () => {
			expect((await mod.post("/moderator/assign-new-tickets")).body).toEqual({ newTicketsIds: [] });
		});

		it("GET /moderator/count-my-tickets answers 0 without a claimed ticket", async () => {
			const res = await mod.get("/moderator/count-my-tickets");
			expect(res.status).toBe(200);
			expect(res.text).toBe("0");
		});

		it.todo("AUDIT B1-10: assign-new-tickets must be implemented or removed instead of serving fake data");
	});

	describe("GET /moderator/:season/pixel/:tileX/:tileY", () => {
		it("redirects (302) to the public pixel route, keeping the query string, without any auth", async () => {
			const res = await (await agent()).get("/moderator/s0/pixel/12/34?x=5&y=6");
			expect(res.status).toBe(302);
			expect(res.headers["location"]).toBe("/s0/pixel/12/34?x=5&y=6");
		});

		it("strips the /api prefix along with /moderator when reached through /api", async () => {
			const res = await (await agent()).get("/api/moderator/s0/pixel/12/34?x=5");
			expect(res.status).toBe(302);
			expect(res.headers["location"]).toBe("/s0/pixel/12/34?x=5");
		});

		it("builds the redirect from the stripped path, never from a prefixed originalUrl (Batch 4, B-31: no self-loop)", async () => {
			// The route registered by routes/moderator.ts, called with the request a
			// framework hands over when originalUrl keeps the /api prefix.
			const handlers = new Map<string, (req: unknown, res: unknown) => unknown>();
			const register = (path: string | string[], ...fns: ((req: unknown, res: unknown) => unknown)[]) => {
				for (const p of [path].flat()) handlers.set(p, fns.at(-1)!);
			};
			const { default: moderatorRoutes } = await import("../../src/routes/moderator.js");
			moderatorRoutes({ get: register, post: register } as never);
			let location = "";
			await handlers.get("/moderator/:season/pixel/:tileX/:tileY")!(
				{ url: "/moderator/s0/pixel/12/34?x=5", originalUrl: "/api/moderator/s0/pixel/12/34?x=5" },
				{ redirect: (to: string) => { location = to; } }
			);
			expect(location).toBe("/s0/pixel/12/34?x=5");
		});
	});

	describe("POST /moderator/set-ticket-status", () => {
		let reporter: Awaited<ReturnType<typeof createUser>>;

		beforeAll(async () => {
			await prisma.ticket.deleteMany();
			reporter = await createUser({ name: "st_reporter" });
		});

		it("validates the ticket id and the status", async () => {
			for (const body of [{}, { ticketId: "" }, { ticketId: 5, status: "ignore" }]) {
				expect((await mod.post("/moderator/set-ticket-status").send(body)).body).toEqual({ error: "Bad Request", status: 400 });
			}
			for (const status of [undefined, "resolve", "IGNORE", 1]) {
				expect((await mod.post("/moderator/set-ticket-status").send({ ticketId: "abc", status })).body).toEqual({ error: "Invalid status", status: 400 });
			}
		});

		it("answers 404 for an unknown ticket (Batch 3)", async () => {
			const res = await mod.post("/moderator/set-ticket-status").send({ ticketId: "no-such-ticket", status: "ignore" });
			expect(res.status).toBe(404);
			expect(res.body).toEqual({ error: "Ticket not found", status: 404 });
		});

		it("ignore: closes the ticket, logs it and sends no notification", async () => {
			const reported = await createUser();
			const ticket = await createTicket({ userId: reporter.id, reportedUserId: reported.id, reason: "other" });
			const res = await mod.post("/moderator/set-ticket-status").send({ ticketId: ticket.id, status: "ignore" });
			expect(res.status).toBe(200);
			expect(res.body).toEqual({});
			const row = await prisma.ticket.findUnique({ where: { id: ticket.id } });
			expect(row).toMatchObject({ resolution: "ignore", moderatorUserId: modUser.id });
			const log = await waitForLog("ticket-ignore", { targetUserId: reported.id });
			expect(log.actorId).toBe(modUser.id);
			expect(JSON.parse(log.details)).toEqual({ ticketId: ticket.id, reason: "other" });
			expect(await prisma.notification.count({ where: { userId: reporter.id } })).toBe(0);
			expect((await prisma.user.findUnique({ where: { id: reported.id } }))!.banned).toBe(false);
		});

		it("timeout: suspends the reported user for 3 days, logs it and thanks the reporter", async () => {
			const reported = await createUser();
			const ticket = await createTicket({ userId: reporter.id, reportedUserId: reported.id, reason: "griefing" });
			const before = Date.now();
			const res = await mod.post("/moderator/set-ticket-status").send({ ticketId: ticket.id, status: "timeout", assignedReason: "bot" });
			expect(res.status).toBe(200);
			const user = await prisma.user.findUnique({ where: { id: reported.id } });
			// setDate(+3) counts LOCAL days: across a DST switch the span is 3 days ± 1 hour.
			expect(user!.timeoutUntil.getTime()).toBeGreaterThanOrEqual(before + 3 * DAY_MS - HOUR_MS - 60_000);
			expect(user!.timeoutUntil.getTime()).toBeLessThanOrEqual(Date.now() + 3 * DAY_MS + HOUR_MS + 60_000);
			expect(user!.suspendedAt).toBeInstanceOf(Date);
			expect(user!.banned).toBe(false);
			// assignedReason only applies to bans.
			expect((await prisma.ticket.findUnique({ where: { id: ticket.id } }))!.reason).toBe("griefing");
			await waitForLog("ticket-timeout", { targetUserId: reported.id });
			const notification = await prisma.notification.findFirst({ where: { userId: reporter.id } });
			expect(notification).toMatchObject({
				icon: "report",
				title: "Update on your report",
				message: "Thank you for reporting a violation of the rules. The moderators have reviewed your report and taken appropriate action.",
				sendingUserId: modUser.id
			});
		});

		it("ban: bans with the ticket reason, records the ban and wipes the user's pixels in the background", async () => {
			const reported = await createUser({ pixelsPainted: 2 });
			await paintPixels({ userId: reported.id, tileX: 9, tileY: 9, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }] });
			const ticket = await createTicket({ userId: reporter.id, reportedUserId: reported.id, reason: "hate-speech" });
			const res = await mod.post("/moderator/set-ticket-status").send({ ticketId: ticket.id, status: "ban", opId: "ticket-ban-op-01" });
			expect(res.status).toBe(200);
			const user = await prisma.user.findUnique({ where: { id: reported.id } });
			expect(user).toMatchObject({ banned: true, suspensionReason: "hate-speech" });
			expect(user!.suspendedAt).toBeInstanceOf(Date);
			const banLog = await waitForLog("ban", { targetUserId: reported.id });
			expect(JSON.parse(banLog.details)).toEqual({ reason: "hate-speech", viaIpCascade: false });
			const ticketLog = await waitForLog("ticket-ban", { targetUserId: reported.id });
			expect(JSON.parse(ticketLog.details)).toEqual({ ticketId: ticket.id, reason: "hate-speech" });
			const progress = await waitFor(async () => {
				const p = await mod.get("/moderator/pixels/progress?opId=ticket-ban-op-01");
				return p.body.finished ? p.body : null;
			});
			expect(progress).toEqual({ done: 2, total: 2, finished: true });
			expect(await prisma.pixel.count({ where: { paintedBy: reported.id } })).toBe(0);
			expect(await prisma.deletedPixel.count({ where: { paintedBy: reported.id, cause: "ban" } })).toBe(2);
			await waitForLog("wipe-user", { targetUserId: reported.id });
		});

		it("ban: writes BannedIP rows for the target's addresses, cascades to accounts sharing them (every staff role skipped, Batch 2 X-11) and signals the target's live streams", async () => {
			const reported = await createUser();
			await prisma.user.update({ where: { id: reported.id }, data: { lastIP: "203.0.113.77", registrationIP: "203.0.113.78" } });
			// The cascade compares BOTH address columns of every other account
			// with each banned address (unlike /admin/users' same-IP count).
			const byRegistration = await createUser();
			await prisma.user.update({ where: { id: byRegistration.id }, data: { registrationIP: "203.0.113.77" } });
			const modTwin = await createUser({ role: UserRole.Moderator });
			await prisma.user.update({ where: { id: modTwin.id }, data: { lastIP: "203.0.113.78" } });
			const adminTwin = await createUser({ role: UserRole.Admin });
			await prisma.user.update({ where: { id: adminTwin.id }, data: { lastIP: "203.0.113.77" } });
			const alreadyBanned = await createUser({ banned: true });
			await prisma.user.update({ where: { id: alreadyBanned.id }, data: { lastIP: "203.0.113.77", suspensionReason: "old" } });
			const probe = liveProbe(reported.id);
			const ticket = await createTicket({ userId: reporter.id, reportedUserId: reported.id, reason: "bot" });

			expect((await mod.post("/moderator/set-ticket-status").send({ ticketId: ticket.id, status: "ban" })).status).toBe(200);
			expect(probe.chunks).toContain("event: suspension\ndata: {}\n\n");
			probe.close();

			const rows = await prisma.bannedIP.findMany({ where: { userId: reported.id }, orderBy: { cidr: "asc" } });
			expect(rows.map(r => ({ cidr: r.cidr, reason: r.suspensionReason, min: r.ipv4Min, max: r.ipv4Max, v6: r.ipv6Min }))).toEqual([
				{ cidr: "203.0.113.77/32", reason: "bot", min: ipv4("203.0.113.77"), max: ipv4("203.0.113.77"), v6: null },
				{ cidr: "203.0.113.78/32", reason: "bot", min: ipv4("203.0.113.78"), max: ipv4("203.0.113.78"), v6: null }
			]);
			expect(await prisma.user.findUnique({ where: { id: byRegistration.id } })).toMatchObject({ banned: true, suspensionReason: "bot" });
			expect((await prisma.user.findUnique({ where: { id: modTwin.id } }))!.banned).toBe(false);
			expect((await prisma.user.findUnique({ where: { id: adminTwin.id } }))!.banned).toBe(false);
			expect((await prisma.user.findUnique({ where: { id: alreadyBanned.id } }))!.suspensionReason).toBe("old");
			// Victims get no BannedIP rows of their own; their audit rows are
			// system actions flagged as cascades.
			expect(await prisma.bannedIP.count({ where: { userId: { in: [byRegistration.id, modTwin.id] } } })).toBe(0);
			const cascadeLog = await waitForLog("ban", { targetUserId: byRegistration.id });
			expect(cascadeLog.actorId).toBe(0);
			expect(JSON.parse(cascadeLog.details)).toEqual({ reason: "bot", viaIpCascade: true });
			await waitForLog("ban", { targetUserId: reported.id });
			expect(await prisma.moderationLog.count({ where: { action: "ban", targetUserId: modTwin.id } })).toBe(0);
		});

		it("ban with a known assignedReason overwrites the ticket reason; an unknown one answers 400 (Batch 3, B1-13)", async () => {
			const reported = await createUser();
			const ticket = await createTicket({ userId: reporter.id, reportedUserId: reported.id, reason: "other" });
			const bad = await mod.post("/moderator/set-ticket-status").send({ ticketId: ticket.id, status: "ban", assignedReason: "totally-made-up" });
			expect(bad.status).toBe(400);
			expect(bad.body).toEqual({ error: "Invalid ban reason", status: 400 });
			expect((await prisma.ticket.findUnique({ where: { id: ticket.id } }))!.reason).toBe("other");
			expect((await prisma.user.findUnique({ where: { id: reported.id } }))!.banned).toBe(false);
			expect((await mod.post("/moderator/set-ticket-status").send({ ticketId: ticket.id, status: "ban", assignedReason: "bot" })).status).toBe(200);
			expect((await prisma.ticket.findUnique({ where: { id: ticket.id } }))!.reason).toBe("bot");
			expect((await prisma.user.findUnique({ where: { id: reported.id } }))!.suspensionReason).toBe("bot");
			await waitForLog("ban", { targetUserId: reported.id });
		});


		it("refuses to ban or time out an administrator, but still lets the ticket be ignored", async () => {
			const adminTarget = await createUser({ role: UserRole.Admin });
			const ticket = await createTicket({ userId: reporter.id, reportedUserId: adminTarget.id });
			expect((await mod.post("/moderator/set-ticket-status").send({ ticketId: ticket.id, status: "ban" })).body).toEqual({ error: "Administrators cannot be banned or timed out", status: 403 });
			expect((await mod.post("/moderator/set-ticket-status").send({ ticketId: ticket.id, status: "timeout" })).body).toEqual({ error: "Administrators cannot be banned or timed out", status: 403 });
			expect((await prisma.ticket.findUnique({ where: { id: ticket.id } }))!.resolution).toBeNull();
			expect((await mod.post("/moderator/set-ticket-status").send({ ticketId: ticket.id, status: "ignore" })).status).toBe(200);
		});

		it("refuses a moderator banning another moderator through a ticket; an admin may (Batch 3, B1-24)", async () => {
			const modTarget = await createUser({ role: UserRole.Moderator });
			const ticket = await createTicket({ userId: reporter.id, reportedUserId: modTarget.id, reason: "bot" });
			const refused = await mod.post("/moderator/set-ticket-status").send({ ticketId: ticket.id, status: "ban" });
			expect(refused.status).toBe(403);
			expect(refused.body).toEqual({ error: "Only admins can punish staff", status: 403 });
			expect((await prisma.user.findUnique({ where: { id: modTarget.id } }))!.banned).toBe(false);
			expect((await prisma.ticket.findUnique({ where: { id: ticket.id } }))!.resolution).toBeNull();
			const { agent: adminAgent } = await staffAgent(UserRole.Admin);
			expect((await adminAgent.post("/moderator/set-ticket-status").send({ ticketId: ticket.id, status: "ban" })).status).toBe(200);
			expect((await prisma.user.findUnique({ where: { id: modTarget.id } }))!.banned).toBe(true);
			await waitForLog("ban", { targetUserId: modTarget.id });
		});


		it("refuses to re-resolve a closed ticket (Batch 3, BUG-34e)", async () => {
			const reported = await createUser();
			const ticket = await createTicket({ userId: reporter.id, reportedUserId: reported.id });
			expect((await mod.post("/moderator/set-ticket-status").send({ ticketId: ticket.id, status: "ignore" })).status).toBe(200);
			const again = await mod.post("/moderator/set-ticket-status").send({ ticketId: ticket.id, status: "timeout" });
			expect(again.status).toBe(409);
			expect(again.body).toEqual({ error: "Ticket already resolved", status: 409 });
			expect((await prisma.ticket.findUnique({ where: { id: ticket.id } }))!.resolution).toBe("ignore");
			expect((await prisma.user.findUnique({ where: { id: reported.id } }))!.timeoutUntil.getTime()).toBeLessThanOrEqual(Date.now());
		});


		it("does not notify the reporter when the moderator reported the user themselves", async () => {
			const reported = await createUser();
			const ticket = await createTicket({ userId: modUser.id, reportedUserId: reported.id });
			await mod.post("/moderator/set-ticket-status").send({ ticketId: ticket.id, status: "timeout" });
			await waitForLog("ticket-timeout", { targetUserId: reported.id });
			expect(await prisma.notification.count({ where: { userId: modUser.id, title: "Update on your report" } })).toBe(0);
		});
	});

	describe("GET /moderator/tickets/browse", () => {
		let reporter: Awaited<ReturnType<typeof createUser>>;
		let reportedA: Awaited<ReturnType<typeof createUser>>;
		let reportedB: Awaited<ReturnType<typeof createUser>>;
		let openA: Awaited<ReturnType<typeof createTicket>>;
		let bannedB: Awaited<ReturnType<typeof createTicket>>;
		let ignoredA: Awaited<ReturnType<typeof createTicket>>;
		let expiresAt: Date;

		beforeAll(async () => {
			await prisma.ticket.deleteMany();
			await prisma.deletedPixel.deleteMany();
			reporter = await createUser({ name: "br_reporter" });
			await prisma.user.update({ where: { id: reporter.id }, data: { nickname: "Rep" } });
			reportedA = await createUser({ name: "br_a" });
			await prisma.user.update({ where: { id: reportedA.id }, data: { timeoutUntil: new Date(Date.now() + DAY_MS) } });
			reportedB = await createUser({ name: "br_b", banned: true });
			openA = await createTicket({ userId: reporter.id, reportedUserId: reportedA.id, reason: "griefing", notes: "open", severe: true, latitude: 1, longitude: 2, zoom: 3, createdAt: new Date(Date.now() - 3 * DAY_MS) });
			ignoredA = await createTicket({ userId: reporter.id, reportedUserId: reportedA.id, reason: "bot", resolution: "ignore", moderatorUserId: modUser.id, createdAt: new Date(Date.now() - 2 * DAY_MS) });
			bannedB = await createTicket({ userId: reporter.id, reportedUserId: reportedB.id, reason: "griefing", resolution: "ban", moderatorUserId: modUser.id, createdAt: new Date(Date.now() - DAY_MS) });
			expiresAt = new Date(Date.now() + 10 * DAY_MS);
			await prisma.deletedPixel.createMany({
				data: [
					{ batchId: "br-batch", season: 0, tileX: 1, tileY: 1, x: 1, y: 1, colorId: 1, paintedBy: reportedB.id, paintedAt: new Date(), deletedBy: 0, cause: "ban", expiresAt: new Date(expiresAt.getTime() + DAY_MS) },
					{ batchId: "br-batch", season: 0, tileX: 1, tileY: 1, x: 2, y: 1, colorId: 1, paintedBy: reportedB.id, paintedAt: new Date(), deletedBy: 0, cause: "ban", expiresAt },
					{ batchId: "br-batch", season: 0, tileX: 1, tileY: 1, x: 3, y: 1, colorId: 1, paintedBy: reportedB.id, paintedAt: new Date(), deletedBy: 0, cause: "ban", expiresAt: new Date(expiresAt.getTime() + 2 * DAY_MS) }
				]
			});
		});

		it("lists every ticket newest first with the reported user's bin state", async () => {
			const res = await mod.get("/moderator/tickets/browse");
			expect(res.status).toBe(200);
			expect(res.body.status).toBe(200);
			expect(res.body.pagination).toEqual({ page: 1, limit: 20, total: 3, totalPages: 1 });
			expect(res.body.tickets.map((t: { id: string }) => t.id)).toEqual([bannedB.id, ignoredA.id, openA.id]);
			const bannedRow = await prisma.ticket.findUnique({ where: { id: bannedB.id } });
			expect(res.body.tickets[0]).toEqual({
				messageCount: 0,
				waiting: false,
				claimedBy: null,
				id: bannedB.id,
				reason: "griefing",
				notes: "test notes",
				severe: false,
				resolution: "ban",
				createdAt: bannedB.createdAt.toISOString(),
				resolvedAt: bannedRow!.updatedAt.toISOString(),
				latitude: 48.85,
				longitude: 2.35,
				zoom: 12,
				author: { userId: reporter.id, name: "Rep", record: { right: 1, closed: 2 } },
				related: { player: 0, place: 0 },
				reportedUser: { userId: reportedB.id, name: "br_b", banned: true, timedOut: false },
				moderator: { userId: modUser.id, name: "tk_mod" },
				pixelsErased: 3,
				appealExpiresAt: expiresAt.toISOString()
			});
			expect(res.body.tickets[2]).toMatchObject({
				id: openA.id,
				severe: true,
				resolution: null,
				resolvedAt: null,
				latitude: 1,
				longitude: 2,
				zoom: 3,
				reportedUser: { userId: reportedA.id, name: "br_a", banned: false, timedOut: true },
				moderator: null,
				pixelsErased: 0,
				appealExpiresAt: null
			});
		});

		it("filters by status, resolution, reason and reported user", async () => {
			expect((await mod.get("/moderator/tickets/browse?status=open")).body.tickets.map((t: { id: string }) => t.id)).toEqual([openA.id]);
			expect((await mod.get("/moderator/tickets/browse?status=closed")).body.tickets.map((t: { id: string }) => t.id)).toEqual([bannedB.id, ignoredA.id]);
			expect((await mod.get("/moderator/tickets/browse?resolution=ban")).body.tickets.map((t: { id: string }) => t.id)).toEqual([bannedB.id]);
			expect((await mod.get("/moderator/tickets/browse?reason=bot")).body.tickets.map((t: { id: string }) => t.id)).toEqual([ignoredA.id]);
			expect((await mod.get(`/moderator/tickets/browse?reportedUserId=${reportedA.id}`)).body.pagination.total).toBe(2);
			expect((await mod.get("/moderator/tickets/browse?reportedUserId=abc")).body.pagination.total).toBe(3);
		});

		it("lets a resolution filter override status=open (closed tickets come back)", async () => {
			const res = await mod.get("/moderator/tickets/browse?status=open&resolution=ignore");
			expect(res.body.tickets.map((t: { id: string }) => t.id)).toEqual([ignoredA.id]);
		});

		it("ignores unknown resolution values", async () => {
			expect((await mod.get("/moderator/tickets/browse?resolution=nuke")).body.pagination.total).toBe(3);
		});

		it("rejects unknown statuses and out-of-range pages, clamps the limit", async () => {
			expect((await mod.get("/moderator/tickets/browse?status=weird")).body).toEqual({ error: "Bad Request", status: 400 });
			expect((await mod.get("/moderator/tickets/browse?page=10001")).body).toEqual({ error: "Bad Request", status: 400 });
			expect((await mod.get("/moderator/tickets/browse?limit=500")).body.pagination.limit).toBe(100);
			expect((await mod.get("/moderator/tickets/browse?limit=0")).body.pagination.limit).toBe(20);
			expect((await mod.get("/moderator/tickets/browse?limit=-2")).body.pagination.limit).toBe(1);
			const page2 = await mod.get("/moderator/tickets/browse?page=2&limit=2");
			expect(page2.body.tickets.map((t: { id: string }) => t.id)).toEqual([openA.id]);
			expect(page2.body.pagination).toEqual({ page: 2, limit: 2, total: 3, totalPages: 2 });
		});

		it("reports at least one page for an empty result", async () => {
			const res = await mod.get("/moderator/tickets/browse?reason=nothing");
			expect(res.body.tickets).toEqual([]);
			expect(res.body.pagination).toEqual({ page: 1, limit: 20, total: 0, totalPages: 1 });
		});

		it("is staff-only", async () => {
			expect((await player.get("/moderator/tickets/browse")).status).toBe(403);
		});
	});
});
