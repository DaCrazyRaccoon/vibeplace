import { beforeAll, describe, expect, it } from "vitest";
import type TestAgent from "supertest/lib/agent.js";
import { agent, useSpaShellFixture } from "../helpers/app.js";
import { clearSystemNotifications, createTicket, createUser, DAY_MS, prisma, setupDb, staffAgent, UserRole, waitFor, waitForLog } from "./helpers.js";

const JPEG_BYTES = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10]);
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13]);

describe("routes/admin — ticket dashboards, notifications, moderation log", () => {
	let admin: TestAgent;
	let adminUser: Awaited<ReturnType<typeof createUser>>;
	let mod: TestAgent;
	let modUser: Awaited<ReturnType<typeof createUser>>;

	// GET /admin/moderation-logs serves ./frontend/index.html to browser navigations (audit T-26).
	useSpaShellFixture();

	beforeAll(async () => {
		await setupDb();
		({ agent: admin, user: adminUser } = await staffAgent(UserRole.Admin, { name: "at_admin" }));
		({ agent: mod, user: modUser } = await staffAgent(UserRole.Moderator, { name: "at_mod" }));
	});

	describe("ticket listings", () => {
		let reporter: Awaited<ReturnType<typeof createUser>>;
		let reportedA: Awaited<ReturnType<typeof createUser>>;
		let reportedB: Awaited<ReturnType<typeof createUser>>;
		let openA1: Awaited<ReturnType<typeof createTicket>>;
		let openA2: Awaited<ReturnType<typeof createTicket>>;
		let openB: Awaited<ReturnType<typeof createTicket>>;
		let closedA: Awaited<ReturnType<typeof createTicket>>;

		beforeAll(async () => {
			await prisma.ticket.deleteMany();
			reporter = await createUser({ name: "at_reporter" });
			reportedA = await createUser({ name: "at_a", banned: true });
			await prisma.user.update({ where: { id: reportedA.id }, data: { nickname: "Aye", discord: "aye#1", country: "BE" } });
			reportedB = await createUser({ name: "at_b" });
			openA1 = await createTicket({ userId: reporter.id, reportedUserId: reportedA.id, reason: "griefing", notes: "a1", image: JPEG_BYTES, latitude: 1, longitude: 2, zoom: 3, createdAt: new Date(Date.now() - 2 * DAY_MS) });
			openB = await createTicket({ userId: reporter.id, reportedUserId: reportedB.id, createdAt: new Date(Date.now() - DAY_MS) });
			openA2 = await createTicket({ userId: reporter.id, reportedUserId: reportedA.id, reason: "bot", notes: "a2" });
			closedA = await createTicket({ userId: reporter.id, reportedUserId: reportedA.id, resolution: "ban", moderatorUserId: modUser.id, createdAt: new Date(Date.now() - 3 * DAY_MS) });
		});

		it("is admin-only", async () => {
			expect((await (await agent()).get("/admin/tickets")).status).toBe(401);
			expect((await mod.get("/admin/tickets")).status).toBe(403);
			expect((await mod.get("/admin/closed-tickets")).status).toBe(403);
		});

		it("GET /admin/tickets groups open tickets by reported user, newest ticket first, with base64 images", async () => {
			const res = await admin.get("/admin/tickets");
			expect(res.status).toBe(200);
			expect(res.body.status).toBe(200);
			expect(res.body.tickets.map((g: { id: number }) => g.id)).toEqual([reportedA.id, reportedB.id]);
			expect(res.body.tickets[0]).toEqual({
				id: reportedA.id,
				reportedUser: { id: reportedA.id, name: "Aye", discord: "aye#1", country: "BE", banned: true },
				createdAt: openA2.createdAt.toISOString(),
				reports: [
					{ id: openA2.id, latitude: 48.85, longitude: 2.35, zoom: 12, reason: "bot", notes: "a2", image: "", createdAt: openA2.createdAt.toISOString() },
					{ id: openA1.id, latitude: 1, longitude: 2, zoom: 3, reason: "griefing", notes: "a1", image: JPEG_BYTES.toString("base64"), createdAt: openA1.createdAt.toISOString() }
				]
			});
			expect(res.body.tickets[1].reportedUser).toEqual({ id: reportedB.id, name: "at_b", discord: "", country: "XX", banned: false });
			expect(res.body.tickets[1].reports.map((r: { id: string }) => r.id)).toEqual([openB.id]);
		});

		it("GET /admin/closed-tickets and /admin/closed-reports list resolved tickets the same way", async () => {
			for (const path of ["/admin/closed-tickets", "/admin/closed-reports"]) {
				const res = await admin.get(path);
				expect(res.body.tickets).toHaveLength(1);
				expect(res.body.tickets[0].id).toBe(reportedA.id);
				expect(res.body.tickets[0].reports.map((r: { id: string }) => r.id)).toEqual([closedA.id]);
			}
		});

		it("ignores start/end on the open listing", async () => {
			const res = await admin.get("/admin/tickets?start=2020-01-01&end=2020-01-02");
			expect(res.body.tickets).toHaveLength(2);
		});

		it("answers an empty group list when nothing matches", async () => {
			await prisma.ticket.updateMany({ data: { resolution: "ignore" } });
			expect((await admin.get("/admin/tickets")).body).toEqual({ tickets: [], status: 200 });
			await prisma.ticket.updateMany({ where: { id: { in: [openA1.id, openA2.id, openB.id] } }, data: { resolution: null } });
			await prisma.ticket.update({ where: { id: closedA.id }, data: { resolution: "ban" } });
		});
	});

	describe("moderator statistics (closed listing with start & end)", () => {
		let quiet: Awaited<ReturnType<typeof createUser>>;
		let globalMod: Awaited<ReturnType<typeof createUser>>;

		beforeAll(async () => {
			await prisma.ticket.deleteMany();
			const reporter = await createUser();
			const reported = await createUser();
			quiet = await createUser({ name: "at_quiet_mod", role: UserRole.Moderator });
			await prisma.user.update({ where: { id: modUser.id }, data: { nickname: "Moddy" } });
			const inRange = new Date("2026-06-15T12:00:00Z");
			await createTicket({ userId: reporter.id, reportedUserId: reported.id, resolution: "ban", moderatorUserId: modUser.id, createdAt: inRange });
			await createTicket({ userId: reporter.id, reportedUserId: reported.id, resolution: "timeout", moderatorUserId: modUser.id, createdAt: inRange });
			await createTicket({ userId: reporter.id, reportedUserId: reported.id, resolution: "ignore", moderatorUserId: modUser.id, createdAt: inRange });
			await createTicket({ userId: reporter.id, reportedUserId: reported.id, resolution: "ignore", moderatorUserId: modUser.id, createdAt: inRange });
			// Outside the range and open tickets never count.
			await createTicket({ userId: reporter.id, reportedUserId: reported.id, resolution: "ban", moderatorUserId: modUser.id, createdAt: new Date("2026-07-15T12:00:00Z") });
			await createTicket({ userId: reporter.id, reportedUserId: reported.id, moderatorUserId: modUser.id, createdAt: inRange });
			// Admins and global moderators count too (Batch 4, B-28, owner decision Q8u).
			await createTicket({ userId: reporter.id, reportedUserId: reported.id, resolution: "ban", moderatorUserId: adminUser.id, createdAt: inRange });
			globalMod = await createUser({ name: "at_global_mod", role: UserRole.GlobalModerator });
			await createTicket({ userId: reporter.id, reportedUserId: reported.id, resolution: "ignore", moderatorUserId: globalMod.id, createdAt: inRange });
		});

		it("answers per-resolver counts and suspension rate for the window (admins and global moderators included), skipping idle moderators", async () => {
			const res = await admin.get("/admin/closed-tickets?start=2026-06-01&end=2026-06-30");
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ items: [
				{
					user: { id: adminUser.id, name: "at_admin", role: "admin" },
					total: 1,
					ban: 1,
					ignored: 0,
					timeout: 0,
					suspensionRate: 1
				},
				{
					user: { id: modUser.id, name: "Moddy", role: "moderator" },
					total: 4,
					ban: 1,
					ignored: 2,
					timeout: 1,
					suspensionRate: 0.5
				},
				{
					user: { id: globalMod.id, name: "at_global_mod", role: "global_moderator" },
					total: 1,
					ban: 0,
					ignored: 1,
					timeout: 0,
					suspensionRate: 0
				}
			] });
			expect(res.body.items.some((i: { user: { id: number } }) => i.user.id === quiet.id)).toBe(false);
		});

		it("needs BOTH start and end to switch to the statistics shape", async () => {
			const res = await admin.get("/admin/closed-reports?start=2026-06-01");
			expect(res.body).toHaveProperty("tickets");
			expect(res.body).not.toHaveProperty("items");
		});

		it("answers an empty item list for a window nobody worked in", async () => {
			expect((await admin.get("/admin/closed-tickets?start=2020-01-01&end=2020-01-31")).body).toEqual({ items: [] });
		});

		it("answers 400 for an unparsable window (Batch 9)", async () => {
			const res = await admin.get("/admin/closed-tickets?start=nope&end=nope");
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Invalid date range", status: 400 });
			expect((await admin.get("/admin/closed-tickets?start=2020-01-01&end=nope")).status).toBe(400);
		});
	});

	describe("counters", () => {
		beforeAll(async () => {
			await prisma.ticket.deleteMany();
			const reporter = await createUser();
			const reported = await createUser();
			await createTicket({ userId: reporter.id, reportedUserId: reported.id, reason: "griefing", severe: true });
			await createTicket({ userId: reporter.id, reportedUserId: reported.id, reason: "griefing" });
			await createTicket({ userId: reporter.id, reportedUserId: reported.id, reason: "hate-speech" });
			await createTicket({ userId: reporter.id, reportedUserId: reported.id, reason: "custom-thing" });
			await createTicket({ userId: reporter.id, reportedUserId: reported.id, reason: "bot", resolution: "ignore", severe: true });
		});

		it("are admin-only", async () => {
			expect((await mod.get("/admin/open-tickets-count")).status).toBe(403);
			expect((await mod.post("/admin/severe-open-tickets-count")).status).toBe(403);
			expect((await mod.post("/admin/assign-new-tickets")).status).toBe(403);
			expect((await mod.get("/admin/count-all-tickets")).status).toBe(403);
			expect((await mod.get("/admin/count-all-reports")).status).toBe(403);
		});

		it("count open and severe-open tickets; assign-new-tickets is a stub", async () => {
			expect((await admin.get("/admin/open-tickets-count")).body).toEqual({ tickets: 4 });
			expect((await admin.post("/admin/severe-open-tickets-count")).body).toEqual({ tickets: 1 });
			expect((await admin.post("/admin/assign-new-tickets")).body).toEqual({ newTicketsIds: [] });
		});

		it("count-all-tickets keys every reason with underscores so stored hyphenated reasons land in their preset bucket (Batch 3, B1-26)", async () => {
			const res = await admin.get("/admin/count-all-tickets");
			expect(res.status).toBe(200);
			expect(res.body).toEqual({
				doxxing: 0,
				inappropriate_content: 0,
				hate_speech: 1,
				bot: 0,
				other: 0,
				griefing: 2,
				custom_thing: 1,
				total_open_tickets: 4
			});
		});

		it("count-all-reports answers the same breakdown under total_open_reports", async () => {
			const res = await admin.get("/admin/count-all-reports");
			expect(res.body).toEqual({
				doxxing: 0,
				inappropriate_content: 0,
				hate_speech: 1,
				bot: 0,
				other: 0,
				griefing: 2,
				custom_thing: 1,
				total_open_reports: 4
			});
		});

	});

	describe("POST /admin/notifications", () => {
		const valid = () => ({ target: "all", icon: "info", title: "  Hello  ", message: "  World  " });

		it("is admin-only", async () => {
			expect((await mod.post("/admin/notifications").send(valid())).status).toBe(403);
		});

		it("validates target, icon, title and message", async () => {
			const bad = [
				{ target: "everyone" },
				{ target: undefined },
				{ icon: "event" },
				{ icon: "bell" },
				{ icon: 3 },
				{ title: "" },
				{ title: "   " },
				{ title: "x".repeat(121) },
				{ message: "" },
				{ message: "x".repeat(4001) },
				{ message: 5 }
			];
			for (const override of bad) {
				const res = await admin.post("/admin/notifications").send({ ...valid(), ...override });
				expect(res.body).toEqual({ error: "Bad Request", status: 400 });
			}
		});

		it("answers 404 for a user target that does not exist (or is missing)", async () => {
			expect((await admin.post("/admin/notifications").send({ ...valid(), target: "user" })).body).toEqual({ error: "User not found", status: 404 });
			expect((await admin.post("/admin/notifications").send({ ...valid(), target: "user", userId: 999_999 })).status).toBe(404);
			expect((await admin.post("/admin/notifications").send({ ...valid(), target: "user", userId: "abc" })).status).toBe(404);
		});

		it("sends a personal notification from the acting admin and logs it", async () => {
			const user = await createUser({ name: "at_notified" });
			const res = await admin.post("/admin/notifications").send({ ...valid(), target: "user", userId: String(user.id), icon: "gift" });
			expect(res.body).toEqual({ success: true });
			const notification = await prisma.notification.findFirst({ where: { userId: user.id } });
			expect(notification).toMatchObject({ icon: "gift", title: "Hello", message: "World", sendingUserId: adminUser.id, read: false });
			const log = await waitForLog("notify", { targetUserId: user.id });
			expect(log.actorId).toBe(adminUser.id);
			expect(JSON.parse(log.details)).toEqual({ target: "user", icon: "gift", title: "Hello" });
		});

		it("broadcasts to everyone as a non-sticky system notification and logs without a target", async () => {
			await clearSystemNotifications();
			const res = await admin.post("/admin/notifications").send({ ...valid(), icon: "maintenance" });
			expect(res.body).toEqual({ success: true });
			const row = await prisma.systemNotification.findFirst({ where: { title: "Hello" } });
			expect(row).toMatchObject({ icon: "maintenance", message: "World", sticky: false, endsAt: null, locationLat: null, templateCode: null });
			const log = await waitFor(() => prisma.moderationLog.findFirst({ where: { action: "notify", targetUserId: null } }));
			expect(JSON.parse(log.details)).toEqual({ target: "all", icon: "maintenance", title: "Hello" });
		});

		it("accepts every preset icon", async () => {
			const before = await prisma.moderationLog.count({ where: { action: "notify" } });
			for (const icon of ["info", "warning", "maintenance", "moderation", "gift"]) {
				expect((await admin.post("/admin/notifications").send({ ...valid(), icon })).status).toBe(200);
			}
			// The audit rows are fire-and-forget: let all five land so the
			// moderation-log describe below starts from a table it fully controls.
			await waitFor(async () => (await prisma.moderationLog.count({ where: { action: "notify" } })) >= before + 5 || null);
		});
	});

	describe("GET /admin/moderation-logs", () => {
		let withImage: { id: number };
		let plain: { id: number };

		beforeAll(async () => {
			await prisma.moderationLog.deleteMany();
			const target = await createUser({ name: "at_log_target" });
			plain = await prisma.moderationLog.create({ data: { actorId: adminUser.id, action: "set-role", targetUserId: target.id, details: JSON.stringify({ from: "user", to: "moderator" }), createdAt: new Date("2026-08-01T00:00:00Z") } });
			withImage = await prisma.moderationLog.create({ data: { actorId: modUser.id, action: "wipe-user", targetUserId: target.id, details: "{}", image: new Uint8Array(PNG_BYTES), createdAt: new Date("2026-08-02T00:00:00Z") } });
			await prisma.moderationLog.create({ data: { actorId: 0, action: "purge", details: JSON.stringify({ purged: 2 }), createdAt: new Date("2026-08-03T00:00:00Z") } });
		});

		it("serves the SPA shell to browser navigations regardless of auth", async () => {
			const res = await (await agent()).get("/admin/moderation-logs").set("Accept", "text/html");
			expect(res.status).toBe(200);
			expect(res.headers["content-type"]).toMatch(/text\/html/);
			expect(res.text).toContain("<!doctype html>");
		});

		it("is admin-only for API calls", async () => {
			expect((await (await agent()).get("/admin/moderation-logs").set("Accept", "application/json")).status).toBe(401);
			expect((await mod.get("/admin/moderation-logs").set("Accept", "application/json")).status).toBe(403);
		});

		it("lists the audit trail newest first with names, hasImage and parsed details", async () => {
			const res = await admin.get("/admin/moderation-logs").set("Accept", "application/json");
			expect(res.status).toBe(200);
			expect(res.body.pagination).toEqual({ page: 1, limit: 25, total: 3, totalPages: 1 });
			expect(res.body.logs.map((l: { action: string }) => l.action)).toEqual(["purge", "wipe-user", "set-role"]);
			expect(res.body.logs[1]).toEqual({
				id: withImage.id,
				actorId: modUser.id,
				actorName: "Moddy",
				action: "wipe-user",
				targetUserId: expect.any(Number),
				targetName: "at_log_target",
				details: {},
				hasImage: true,
				createdAt: "2026-08-02T00:00:00.000Z"
			});
			expect(res.body.logs[0]).toMatchObject({ actorId: 0, actorName: null, targetUserId: null, targetName: null, details: { purged: 2 }, hasImage: false });
		});

		it("passes page, limit and the filters through (ids <= 0 are ignored)", async () => {
			expect((await admin.get("/admin/moderation-logs?page=2&limit=2").set("Accept", "application/json")).body).toMatchObject({ pagination: { page: 2, limit: 2, total: 3, totalPages: 2 } });
			expect((await admin.get("/admin/moderation-logs?action=purge").set("Accept", "application/json")).body.pagination.total).toBe(1);
			expect((await admin.get(`/admin/moderation-logs?actorId=${modUser.id}`).set("Accept", "application/json")).body.pagination.total).toBe(1);
			expect((await admin.get("/admin/moderation-logs?actorId=0").set("Accept", "application/json")).body.pagination.total).toBe(3);
			expect((await admin.get("/admin/moderation-logs?targetUserId=-3").set("Accept", "application/json")).body.pagination.total).toBe(3);
			expect((await admin.get("/admin/moderation-logs?page=abc&limit=abc").set("Accept", "application/json")).body.pagination).toEqual({ page: 1, limit: 25, total: 3, totalPages: 1 });
		});

		it("serves the entry image as a cached PNG, 404 otherwise", async () => {
			const res = await admin.get(`/admin/moderation-logs/${withImage.id}/image`).buffer(true)
				.parse((response, callback) => {
					const chunks: Buffer[] = [];
					response.on("data", (chunk: Buffer) => chunks.push(chunk));
					response.on("end", () => callback(null, Buffer.concat(chunks)));
				});
			expect(res.status).toBe(200);
			expect(res.headers["content-type"]).toBe("image/png");
			expect(res.headers["cache-control"]).toBe("private, max-age=3600");
			expect((res.body as Buffer).equals(PNG_BYTES)).toBe(true);
			expect((await admin.get(`/admin/moderation-logs/${plain.id}/image`)).body).toEqual({ error: "Not Found", status: 404 });
			expect((await admin.get("/admin/moderation-logs/999999/image")).status).toBe(404);
			expect((await admin.get("/admin/moderation-logs/abc/image")).status).toBe(404);
			expect((await mod.get(`/admin/moderation-logs/${withImage.id}/image`)).status).toBe(403);
		});
	});
});
