import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type TestAgent from "supertest/lib/agent.js";
import { parseListPaging } from "../../src/routes/admin.js";
import { clearStandingPixelCache } from "../../src/routes/moderator.js";
import { NotificationService } from "../../src/services/notification.js";
import { createTicket, createUser, DAY_MS, liveProbe, paintPixels, prisma, setupDb, staffAgent, UserRole } from "./helpers.js";

/*
 * Batches 5 and 6, staff lists (audit P-17, P-20, P-21, P-41): fewer and
 * narrower reads, the same answers; optional paging of the admin ticket
 * lists (owner decision Q8s: no default cap).
 */

const JPEG_BYTES = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10]);

describe("staff lists", () => {
	let admin: TestAgent;
	let mod: TestAgent;
	let modUser: Awaited<ReturnType<typeof createUser>>;
	let reporter: Awaited<ReturnType<typeof createUser>>;
	let reported: Awaited<ReturnType<typeof createUser>>;

	beforeAll(async () => {
		await setupDb();
		clearStandingPixelCache();
		({ agent: admin } = await staffAgent(UserRole.Admin, { name: "pl_admin" }));
		({ agent: mod, user: modUser } = await staffAgent(UserRole.Moderator, { name: "pl_mod" }));
		reporter = await createUser({ name: "pl_reporter" });
		reported = await createUser({ name: "pl_reported" });
		await paintPixels({ userId: reported.id, tileX: 60, tileY: 60, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }] });
		for (let i = 0; i < 5; i++) {
			await createTicket({ userId: i % 2 === 0 ? reporter.id : modUser.id, reportedUserId: reported.id, notes: `open ${i}`, image: i === 0 ? JPEG_BYTES : null, createdAt: new Date(Date.now() - (5 - i) * 60_000) });
		}
		await createTicket({ userId: reporter.id, reportedUserId: reported.id, resolution: "ban", moderatorUserId: modUser.id, createdAt: new Date(Date.now() - 2 * DAY_MS) });
		await createTicket({ userId: reporter.id, reportedUserId: reported.id, resolution: "timeout", moderatorUserId: modUser.id, createdAt: new Date(Date.now() - 3 * DAY_MS) });
		await createTicket({ userId: reported.id, reportedUserId: reporter.id, resolution: "ignore", moderatorUserId: modUser.id, createdAt: new Date(Date.now() - 4 * DAY_MS) });
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe("moderator ticket queue (P-17)", () => {
		it("counts standing pixels once a minute per user and returns the total in the same round trip", async () => {
			clearStandingPixelCache();
			const first = await mod.get("/moderator/tickets");
			expect(first.status).toBe(200);
			expect(first.body.pagination).toEqual({ page: 1, limit: 20, total: 1, totalPages: 1 });
			expect(first.body.tickets[0].reports).toHaveLength(5);
			expect(first.body.tickets[0].reportedUser.pixelsPainted).toBe(2);
			await paintPixels({ userId: reported.id, tileX: 60, tileY: 60, pixels: [{ x: 3, y: 1 }] });
			const groups = vi.spyOn(prisma.pixel, "groupBy");
			const cached = await mod.get("/moderator/tickets");
			expect(groups).not.toHaveBeenCalled();
			expect(cached.body.tickets[0].reportedUser.pixelsPainted).toBe(2);
			// After the minute (or a cleared cache), the live count again.
			clearStandingPixelCache();
			expect((await mod.get("/moderator/tickets")).body.tickets[0].reportedUser.pixelsPainted).toBe(3);
		});

		it("does not read the reported users' addresses with the tickets (same answer)", async () => {
			const findMany = vi.spyOn(prisma.ticket, "findMany");
			const res = await mod.get("/moderator/tickets?limit=2");
			expect(res.status).toBe(200);
			const select = findMany.mock.calls.map(([args]) => (args as { select?: { reportedUser?: { select: Record<string, unknown> } } }).select?.reportedUser?.select)
				.find(Boolean);
			expect(select).toBeDefined();
			expect(select).not.toHaveProperty("lastIP");
			expect(select).not.toHaveProperty("registrationIP");
			expect(res.body.tickets[0].reports[0].sameIpAccounts).toBe(0);
		});
	});

	describe("/moderator/users/tickets (P-20)", () => {
		it("reads all authors in one query and answers as before", async () => {
			const findFirst = vi.spyOn(prisma.user, "findFirst");
			const findMany = vi.spyOn(prisma.user, "findMany");
			const res = await mod.get(`/moderator/users/tickets?userId=${reported.id}`);
			expect(res.status).toBe(200);
			expect(findFirst).not.toHaveBeenCalled();
			expect(findMany).toHaveBeenCalledTimes(1);
			expect(res.body.tickets).toHaveLength(7);
			const authors = new Set(res.body.tickets.map((t: { author: { id: number } }) => t.author.id));
			expect(authors).toEqual(new Set([reporter.id, modUser.id]));
			const withImage = res.body.tickets.find((t: { reports: { image: string }[] }) => t.reports[0]!.image !== "");
			expect(withImage.reports[0].image).toBe(JPEG_BYTES.toString("base64"));
			expect(res.body.tickets[0].author).toEqual({ id: expect.any(Number), name: expect.any(String), discord: "", country: "XX", banned: false });
		});
	});

	describe("admin ticket lists: optional paging, no default cap (P-20)", () => {
		it("parseListPaging: nothing given is the full list; bad values are refused", () => {
			expect(parseListPaging(undefined, undefined)).toBeNull();
			expect(parseListPaging("2", undefined)).toEqual({ page: 2, limit: 50 });
			expect(parseListPaging(undefined, "7")).toEqual({ page: 1, limit: 7 });
			expect(parseListPaging("1", "100")).toEqual({ page: 1, limit: 100 });
			for (const [page, limit] of [["0", "5"], ["1", "0"], ["1", "101"], ["x", "5"], ["1", "5.5"], ["-1", "5"], ["10001", "5"]] as const) {
				expect(parseListPaging(page, limit)).toBe("invalid");
			}
		});

		it("without paging parameters the whole list comes back, as before", async () => {
			const res = await admin.get("/admin/tickets");
			expect(res.status).toBe(200);
			expect(res.body).not.toHaveProperty("pagination");
			expect(res.body.tickets).toHaveLength(1);
			expect(res.body.tickets[0].reports).toHaveLength(5);
			// The image stays in the list: a legacy client may read it there.
			expect(res.body.tickets[0].reports.at(-1).image).toBe(JPEG_BYTES.toString("base64"));
		});

		it("with ?page and ?limit one page of tickets comes back, grouped the same way", async () => {
			const full = (await admin.get("/admin/tickets")).body.tickets[0].reports.map((r: { id: string }) => r.id);
			const page1 = await admin.get("/admin/tickets?page=1&limit=2");
			const page2 = await admin.get("/admin/tickets?page=2&limit=2");
			const page3 = await admin.get("/admin/tickets?page=3&limit=2");
			expect(page1.body.pagination).toEqual({ page: 1, limit: 2, total: 5, totalPages: 3 });
			expect(page3.body.pagination).toEqual({ page: 3, limit: 2, total: 5, totalPages: 3 });
			const ids = [page1, page2, page3].flatMap(p => p.body.tickets.flatMap((g: { reports: { id: string }[] }) => g.reports.map(r => r.id)));
			expect(ids).toEqual(full);
			const closed = await admin.get("/admin/closed-tickets?limit=1");
			expect(closed.body.pagination).toEqual({ page: 1, limit: 1, total: 3, totalPages: 3 });
			expect(closed.body.tickets).toHaveLength(1);
		});

		it("refuses bad paging values with 400; the statistics mode ignores paging", async () => {
			expect((await admin.get("/admin/tickets?page=0")).status).toBe(400);
			expect((await admin.get("/admin/closed-reports?limit=500")).status).toBe(400);
			const stats = await admin.get("/admin/closed-tickets?start=2020-01-01&end=2100-01-01&page=abc");
			expect(stats.status).toBe(200);
			expect(stats.body.items[0]).toMatchObject({ user: { id: modUser.id }, total: 3, ban: 1, timeout: 1, ignored: 1 });
		});
	});

	describe("admin user lookups (P-41)", () => {
		it("/admin/users/tickets gives the same eight numbers from two grouped counts", async () => {
			const counts = vi.spyOn(prisma.ticket, "count");
			const res = await admin.get(`/admin/users/tickets?id=${reported.id}`);
			expect(counts).not.toHaveBeenCalled();
			expect(res.body).toEqual({
				closedTotal: 3, ignored: 1, timeouts: 1, bans: 1,
				rclosedTotal: 2, rignored: 0, rtimeouts: 1, rbans: 1
			});
			expect((await admin.get("/admin/users/tickets?id=999999")).status).toBe(404);
		});

		it("/admin/users/notes reads only the author fields it shows", async () => {
			await admin.post("/admin/users/notes").send({ userId: reported.id, note: "watch this one" });
			const findMany = vi.spyOn(prisma.userNote, "findMany");
			const res = await admin.get(`/admin/users/notes?userId=${reported.id}`);
			expect(res.status).toBe(200);
			expect(res.body.notes).toEqual([{ id: expect.any(Number), author: { role: "admin", id: expect.any(Number), name: "pl_admin" }, note: "watch this one", createdAt: expect.any(String) }]);
			const query = findMany.mock.calls[0]![0] as { select?: { user?: { select: Record<string, unknown> } }; include?: unknown };
			expect(query.include).toBeUndefined();
			expect(Object.keys(query.select!.user!.select).sort()).toEqual(["id", "name", "nickname", "role"]);
		});
	});

	describe("appeal lists (P-21)", () => {
		it("reads the suspension tickets of all appellants in one query, without images", async () => {
			const appellants = [];
			for (let i = 0; i < 3; i++) {
				const user = await createUser({ name: `pl_appellant_${i}`, banned: true });
				appellants.push(user);
				await createTicket({ userId: reporter.id, reportedUserId: user.id, resolution: "ban", moderatorUserId: modUser.id, image: JPEG_BYTES, reason: "bot" });
				await createTicket({ userId: reporter.id, reportedUserId: user.id, resolution: "timeout", moderatorUserId: modUser.id, image: JPEG_BYTES, reason: "griefing", createdAt: new Date(Date.now() - DAY_MS) });
				await prisma.appeal.create({ data: { userId: user.id, suspension: "ban", message: "please let me back in" } });
			}
			// The newest resolution per player is the ban (updated last).
			await prisma.ticket.updateMany({ where: { reportedUserId: appellants[1]!.id, resolution: "timeout" }, data: { notes: "touched later" } });
			const findFirst = vi.spyOn(prisma.ticket, "findFirst");
			const findMany = vi.spyOn(prisma.ticket, "findMany");
			const res = await mod.get("/appeal?status=pending");
			expect(res.status).toBe(200);
			expect(findFirst).not.toHaveBeenCalled();
			expect(findMany).toHaveBeenCalledTimes(1);
			const select = (findMany.mock.calls[0]![0] as { select: Record<string, unknown> }).select;
			expect(select).not.toHaveProperty("image");
			for (const user of appellants) {
				const row = res.body.find((a: { userId: number }) => a.userId === user.id);
				const newest = await prisma.ticket.findFirst({ where: { reportedUserId: user.id, resolution: { in: ["ban", "timeout"] } }, orderBy: { updatedAt: "desc" } });
				expect(row.ticket).toEqual({
					id: newest!.id,
					reason: newest!.reason,
					resolution: newest!.resolution,
					moderatorName: "pl_mod",
					resolvedAt: newest!.updatedAt.toISOString(),
					latitude: newest!.latitude,
					longitude: newest!.longitude,
					zoom: newest!.zoom
				});
			}
			const noTicket = await createUser({ name: "pl_appellant_none", banned: true });
			await prisma.appeal.create({ data: { userId: noTicket.id, suspension: "ban", message: "no ticket here at all" } });
			const again = await mod.get("/appeal?status=pending");
			expect(again.body.find((a: { userId: number }) => a.userId === noTicket.id).ticket).toBeNull();
		});
	});

	describe("event payout notifications (P-41)", () => {
		it("NotificationService.createMany writes all rows in one insert and pushes once per user", async () => {
			const a = await createUser({ name: "pl_note_a" });
			const b = await createUser({ name: "pl_note_b" });
			const probeA = liveProbe(a.id);
			const probeB = liveProbe(b.id);
			try {
				const service = new NotificationService(prisma);
				const single = vi.spyOn(prisma.notification, "create");
				const failed = await service.createMany([
					{ userId: a.id, icon: "event", title: "T", message: "for a", sendingUserId: a.id },
					{ userId: b.id, icon: "event", title: "T", message: "for b", sendingUserId: b.id }
				]);
				expect(failed).toEqual([]);
				expect(single).not.toHaveBeenCalled();
				expect(await prisma.notification.findMany({ where: { userId: { in: [a.id, b.id] } }, orderBy: { userId: "asc" }, select: { userId: true, message: true, sendingUserId: true } }))
					.toEqual([{ userId: a.id, message: "for a", sendingUserId: a.id }, { userId: b.id, message: "for b", sendingUserId: b.id }]);
				expect(probeA.chunks.filter(c => c.startsWith("event: notification"))).toHaveLength(1);
				expect(probeB.chunks.filter(c => c.startsWith("event: notification"))).toHaveLength(1);
			} finally {
				probeA.close();
				probeB.close();
			}
		});

		it("a failed batch falls back to one row at a time, so one bad row costs only its own", async () => {
			const a = await createUser({ name: "pl_note_c" });
			vi.spyOn(console, "error").mockImplementation(() => {});
			const service = new NotificationService(prisma);
			const failed = await service.createMany([
				{ userId: a.id, icon: "event", title: "T2", message: "kept" },
				{ userId: 987_654_321, icon: "event", title: "T2", message: "no such user" }
			]);
			expect(failed).toEqual([987_654_321]);
			expect(await prisma.notification.count({ where: { userId: a.id, title: "T2" } })).toBe(1);
		});
	});
});
