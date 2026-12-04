import { beforeAll, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { UserService } from "../../src/services/user.js";
import type TestAgent from "supertest/lib/agent.js";
import { agent } from "../helpers/app.js";
import { createUser, paintPixels, prisma, setupDb, staffAgent, UserRole, waitFor, waitForLog } from "./helpers.js";

describe("routes/admin — alliances", () => {
	let admin: TestAgent;
	let adminUser: Awaited<ReturnType<typeof createUser>>;
	let mod: TestAgent;

	beforeAll(async () => {
		await setupDb();
		({ agent: admin, user: adminUser } = await staffAgent(UserRole.Admin, { name: "al_admin" }));
		({ agent: mod } = await staffAgent(UserRole.Moderator, { name: "al_mod" }));
	});

	describe("GET /admin/alliances/:id and /full", () => {
		let alliance: { id: number; createdAt: Date; updatedAt: Date };
		let leader: Awaited<ReturnType<typeof createUser>>;
		let member: Awaited<ReturnType<typeof createUser>>;

		beforeAll(async () => {
			alliance = await prisma.alliance.create({ data: { name: "Lookup Crew", description: "desc", hqLatitude: 1.5, hqLongitude: 2.5, pixelsPainted: 77 } });
			member = await createUser({ name: "al_member" });
			leader = await createUser({ name: "al_leader" });
			await prisma.user.update({ where: { id: member.id }, data: { allianceId: alliance.id, allianceRole: "member" } });
			await prisma.user.update({ where: { id: leader.id }, data: { allianceId: alliance.id, allianceRole: "admin", nickname: "Lead" } });
			const outcast = await createUser();
			await prisma.bannedUser.create({ data: { userId: outcast.id, allianceId: alliance.id } });
		});

		it("is admin-only", async () => {
			expect((await (await agent()).get(`/admin/alliances/${alliance.id}`)).status).toBe(401);
			expect((await mod.get(`/admin/alliances/${alliance.id}`)).status).toBe(403);
			expect((await mod.get("/admin/alliances/search?q=x")).status).toBe(403);
		});

		it("answers the compact card (no members loaded → membersCount 0, no owner)", async () => {
			const res = await admin.get(`/admin/alliances/${alliance.id}`);
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ id: alliance.id, name: "Lookup Crew", pixelsPainted: 77, membersCount: 0 });
		});

		it("answers 404 for unknown ids and 400 for id 0", async () => {
			expect((await admin.get("/admin/alliances/999999")).body).toEqual({ error: "Alliance not found", status: 404 });
			expect((await admin.get("/admin/alliances/0")).body).toEqual({ error: "Bad Request", status: 400 });
			expect((await admin.get("/admin/alliances/0/full")).status).toBe(400);
		});

		it("falls through for non-numeric ids (the JSON 404 since Batch 4, B-47) so /search stays reachable", async () => {
			const res = await admin.get("/admin/alliances/abc");
			expect(res.status).toBe(404);
			expect(res.body).toEqual({ error: "Not Found", status: 404 });
		});

		it("/full returns the complete alliance with a SAFE member projection and the owner (Batch 3, BUG-10)", async () => {
			const res = await admin.get(`/admin/alliances/${alliance.id}/full`);
			expect(res.status).toBe(200);
			expect(res.body).toMatchObject({
				id: alliance.id,
				name: "Lookup Crew",
				description: "desc",
				hqLatitude: 1.5,
				hqLongitude: 2.5,
				pixelsPainted: 77,
				membersCount: 2,
				ownerId: leader.id,
				ownerName: "Lead",
				createdAt: alliance.createdAt.toISOString(),
				updatedAt: alliance.updatedAt.toISOString()
			});
			expect(res.body.bannedUsers).toHaveLength(1);
			expect(res.body.bannedUsers[0]).toMatchObject({ allianceId: alliance.id });
			const rows = res.body.members as Record<string, unknown>[];
			expect(rows.map(r => r["id"]).sort()).toEqual([member.id, leader.id].sort());
			const leaderRow = rows.find(r => r["id"] === leader.id)!;
			// Only the projection ships: no hashes, secrets, emails or IPs.
			expect(Object.keys(leaderRow).sort()).toEqual(["allianceJoinedAt", "allianceRole", "banned", "createdAt", "id", "name", "nickname", "pixelsPainted", "role"]);
			expect(leaderRow).not.toHaveProperty("passwordHash");
			expect(leaderRow).not.toHaveProperty("recoveryCodeHash");
			expect(leaderRow).not.toHaveProperty("recoveryCodeEnc");
			expect(leaderRow).not.toHaveProperty("email");
			expect(leaderRow).not.toHaveProperty("emailHash");
			expect(leaderRow).not.toHaveProperty("lastIP");
			expect(leaderRow).not.toHaveProperty("registrationIP");
			expect(leaderRow).toHaveProperty("allianceRole", "admin");
			expect(leaderRow).toHaveProperty("name", leader.name);
		});


		it("/full falls back to the first member as owner when nobody holds the admin role", async () => {
			const leaderless = await prisma.alliance.create({ data: { name: "Leaderless" } });
			const only = await createUser({ name: "al_only" });
			await prisma.user.update({ where: { id: only.id }, data: { allianceId: leaderless.id } });
			const res = await admin.get(`/admin/alliances/${leaderless.id}/full`);
			expect(res.body).toMatchObject({ membersCount: 1, ownerId: only.id, ownerName: "al_only" });
			const empty = await prisma.alliance.create({ data: { name: "Empty" } });
			const none = await admin.get(`/admin/alliances/${empty.id}/full`);
			expect(none.body.membersCount).toBe(0);
			expect(none.body).not.toHaveProperty("ownerId");
			expect(none.body).not.toHaveProperty("ownerName");
		});
	});

	describe("GET /admin/alliances/search", () => {
		let byName: { id: number };
		let red: { id: number };
		let byId: { id: number };

		beforeAll(async () => {
			await prisma.user.updateMany({ data: { allianceId: null } });
			await prisma.bannedUser.deleteMany();
			await prisma.alliance.deleteMany();
			byName = await prisma.alliance.create({ data: { name: "Blue Painters", pixelsPainted: 5, createdAt: new Date("2026-01-01T00:00:00Z") } });
			red = await prisma.alliance.create({ data: { name: "Red Painters", pixelsPainted: 9, createdAt: new Date("2026-01-02T00:00:00Z") } });
			byId = await prisma.alliance.create({ data: { name: "Zebra 404", createdAt: new Date("2026-01-03T00:00:00Z") } });
		});

		it("matches names by substring, newest first, capped at 20 with the compact shape", async () => {
			const res = await admin.get("/admin/alliances/search?q=Painters");
			expect(res.status).toBe(200);
			expect(res.body.results).toEqual([
				{ id: red.id, name: "Red Painters", pixelsPainted: 9 },
				{ id: byName.id, name: "Blue Painters", pixelsPainted: 5 }
			]);
		});

		it("treats a numeric query as an id lookup", async () => {
			expect((await admin.get(`/admin/alliances/search?q=${byId.id}`)).body.results).toEqual([{ id: byId.id, name: "Zebra 404", pixelsPainted: 0 }]);
			expect((await admin.get("/admin/alliances/search?q=999999")).body.results).toEqual([]);
			// "404" inside a name is never reached by a numeric query.
			expect((await admin.get("/admin/alliances/search?q=404")).body.results).toEqual([]);
		});

		it("lists everything for an empty query; q=0 is a NAME search for the digit (parseInt gives 0, which counts as 'no id')", async () => {
			expect((await admin.get("/admin/alliances/search")).body.results).toHaveLength(3);
			expect((await admin.get("/admin/alliances/search?q=0")).body.results).toEqual([{ id: byId.id, name: "Zebra 404", pixelsPainted: 0 }]);
		});
	});

	describe("POST /admin/alliances/rename", () => {
		let alliance: { id: number };

		beforeAll(async () => {
			alliance = await prisma.alliance.create({ data: { name: "Old Name" } });
			await prisma.alliance.create({ data: { name: "Taken Name" } });
		});

		it("validates the payload: the 1-16 characters of a new alliance (Batch 4, B-27)", async () => {
			for (const body of [{}, { allianceId: "one", name: "x" }, { allianceId: 0, name: "x" }, { allianceId: 1, name: "" }, { allianceId: 1, name: "   " }, { allianceId: 1, name: "x".repeat(17) }]) {
				expect((await admin.post("/admin/alliances/rename").send(body)).body).toEqual({ error: "Name must be 1-16 characters", status: 400 });
			}
			expect((await admin.post("/admin/alliances/rename").send({ allianceId: 1, name: "fuck" })).body).toEqual({ error: "That name contains blocked words", status: 400 });
		});

		it("answers 404 for unknown alliances and 409 for a taken name", async () => {
			expect((await admin.post("/admin/alliances/rename").send({ allianceId: 999_999, name: "New" })).body).toEqual({ error: "Alliance not found", status: 404 });
			// A numeric string is an id since Batch 4 (B-27).
			expect((await admin.post("/admin/alliances/rename").send({ allianceId: "999999", name: "New" })).body).toEqual({ error: "Alliance not found", status: 404 });
			expect((await admin.post("/admin/alliances/rename").send({ allianceId: alliance.id, name: "Taken Name" })).body).toEqual({ error: "An alliance with that name already exists", status: 409 });
		});

		it("answers 409, not 500, when the name is taken between the check and the update (Batch 4, B-19)", async () => {
			const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
			const conflict = new Prisma.PrismaClientKnownRequestError("Unique constraint failed on the constraint: `Alliance_name_key`", { code: "P2002", clientVersion: Prisma.prismaVersion.client });
			const spy = vi.spyOn(prisma.alliance, "update").mockRejectedValueOnce(conflict);
			try {
				const res = await admin.post("/admin/alliances/rename").send({ allianceId: alliance.id, name: "Raced" });
				expect(res.body).toEqual({ error: "An alliance with that name already exists", status: 409 });
			} finally {
				spy.mockRestore();
				errorSpy.mockRestore();
			}
			expect((await prisma.alliance.findUnique({ where: { id: alliance.id } }))!.name).toBe("Old Name");
		});

		it("renames (trimmed), allows re-saving the current name and logs the change", async () => {
			const res = await admin.post("/admin/alliances/rename").send({ allianceId: alliance.id, name: "  Shiny  " });
			expect(res.body).toEqual({ success: true, name: "Shiny" });
			expect((await prisma.alliance.findUnique({ where: { id: alliance.id } }))!.name).toBe("Shiny");
			const log = await waitForLog("alliance-rename");
			expect(log.targetUserId).toBeNull();
			expect(JSON.parse(log.details)).toEqual({ allianceId: alliance.id, from: "Old Name", to: "Shiny" });
			expect((await admin.post("/admin/alliances/rename").send({ allianceId: alliance.id, name: "Shiny" })).status).toBe(200);
		});
	});

	describe("POST /admin/alliances/ban-all", () => {
		it("answers 400 for a reason outside BanReason (Batch 3, B1-13)", async () => {
			const res = await admin.post("/admin/alliances/ban-all").send({ allianceId: 1, reason: "raid" });
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Invalid ban reason", status: 400 });
		});

		it("validates allianceId (a positive integer, as a number or a numeric string since Batch 4, B-27)", async () => {
			for (const body of [{}, { allianceId: "one" }, { allianceId: 0 }, { allianceId: -1.5 }]) {
				expect((await admin.post("/admin/alliances/ban-all").send(body)).body).toEqual({ error: "Bad Request", status: 400 });
			}
			expect((await admin.post("/admin/alliances/ban-all").send({ allianceId: "999999" })).body).toEqual({ success: true, banned: 0, skipped: 0, failed: [] });
		});

		it("bans every unbanned player member, skipping staff and the caller, and logs the tally", async () => {
			const alliance = await prisma.alliance.create({ data: { name: "Griefers" } });
			const p1 = await createUser({ name: "al_p1", pixelsPainted: 1 });
			const p2 = await createUser({ name: "al_p2" });
			const already = await createUser({ name: "al_already", banned: true });
			const staff = await createUser({ name: "al_staff", role: UserRole.Moderator });
			for (const u of [p1, p2, already, staff, adminUser]) {
				await prisma.user.update({ where: { id: u.id }, data: { allianceId: alliance.id } });
			}
			await paintPixels({ userId: p1.id, tileX: 1, tileY: 1, pixels: [{ x: 1, y: 1 }] });
			const res = await admin.post("/admin/alliances/ban-all").send({ allianceId: alliance.id, reason: "griefing" });
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ success: true, banned: 2, skipped: 2, failed: [] });
			for (const u of [p1, p2]) {
				const row = await prisma.user.findUnique({ where: { id: u.id } });
				expect(row).toMatchObject({ banned: true, suspensionReason: "griefing" });
			}
			expect((await prisma.user.findUnique({ where: { id: staff.id } }))!.banned).toBe(false);
			expect((await prisma.user.findUnique({ where: { id: adminUser.id } }))!.banned).toBe(false);
			const log = await waitForLog("alliance-ban-all");
			expect(log.actorId).toBe(adminUser.id);
			expect(JSON.parse(log.details)).toEqual({ allianceId: alliance.id, banned: 2, skipped: 2, failed: [], reason: "griefing" });
			await waitForLog("ban", { targetUserId: p1.id });
			await waitForLog("ban", { targetUserId: p2.id });
			await waitForLog("wipe-user", { targetUserId: p1.id });
			await prisma.user.update({ where: { id: adminUser.id }, data: { allianceId: null } });
		});

		it("defaults the reason to griefing and succeeds for an alliance with no members (or none existing)", async () => {
			const empty = await prisma.alliance.create({ data: { name: "Nobody Home" } });
			expect((await admin.post("/admin/alliances/ban-all").send({ allianceId: empty.id })).body).toEqual({ success: true, banned: 0, skipped: 0, failed: [] });
			expect((await admin.post("/admin/alliances/ban-all").send({ allianceId: 999_999 })).body).toEqual({ success: true, banned: 0, skipped: 0, failed: [] });
			const log = await waitFor(() => prisma.moderationLog.findFirst({ where: { action: "alliance-ban-all", details: { contains: `"allianceId":${empty.id}` } } }));
			expect(JSON.parse(log.details).reason).toBe("griefing");
		});

		it("reports a member whose ban failed and still bans the others (Batch 3, D33)", async () => {
			const alliance = await prisma.alliance.create({ data: { name: "Half Banned" } });
			const p1 = await createUser({ name: "al_h1" });
			const p2 = await createUser({ name: "al_h2" });
			for (const u of [p1, p2]) {
				await prisma.user.update({ where: { id: u.id }, data: { allianceId: alliance.id } });
			}
			const original = UserService.prototype.ban;
			const spy = vi.spyOn(UserService.prototype, "ban").mockImplementation(async function (this: UserService, userId: number, ...rest: unknown[]) {
				if (userId === p1.id) throw new Error("boom");
				return original.call(this, userId, ...(rest as [boolean, never, boolean, number]));
			});
			const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
			try {
				const res = await admin.post("/admin/alliances/ban-all").send({ allianceId: alliance.id, reason: "griefing" });
				expect(res.status).toBe(200);
				expect(res.body).toEqual({ success: false, banned: 1, skipped: 0, failed: [p1.id] });
			} finally {
				spy.mockRestore();
				errorSpy.mockRestore();
			}
			expect((await prisma.user.findUnique({ where: { id: p1.id } }))!.banned).toBe(false);
			expect((await prisma.user.findUnique({ where: { id: p2.id } }))!.banned).toBe(true);
			const log = await waitFor(() => prisma.moderationLog.findFirst({ where: { action: "alliance-ban-all", details: { contains: `"allianceId":${alliance.id}` } } }));
			expect(JSON.parse(log.details)).toEqual({ allianceId: alliance.id, banned: 1, skipped: 0, failed: [p1.id], reason: "griefing" });
		});
	});

	describe("POST /admin/alliances/set-owner", () => {
		it("validates both ids", async () => {
			for (const body of [{}, { allianceId: 1 }, { userId: 1 }, { allianceId: "one", userId: 1 }, { allianceId: 1, userId: 0 }]) {
				expect((await admin.post("/admin/alliances/set-owner").send(body)).body).toEqual({ error: "Bad Request", status: 400 });
			}
		});

		it("refuses users outside the alliance (unknown users included)", async () => {
			const alliance = await prisma.alliance.create({ data: { name: "Owner Test" } });
			const outsider = await createUser();
			expect((await admin.post("/admin/alliances/set-owner").send({ allianceId: alliance.id, userId: outsider.id })).body).toEqual({ error: "That user is not a member of this alliance", status: 400 });
			expect((await admin.post("/admin/alliances/set-owner").send({ allianceId: alliance.id, userId: 999_999 })).status).toBe(400);
		});

		it("makes the chosen member the sole alliance admin and logs it", async () => {
			const alliance = await prisma.alliance.create({ data: { name: "Handover" } });
			const oldLeader = await createUser();
			const newLeader = await createUser();
			const peer = await createUser();
			await prisma.user.update({ where: { id: oldLeader.id }, data: { allianceId: alliance.id, allianceRole: "admin" } });
			await prisma.user.update({ where: { id: newLeader.id }, data: { allianceId: alliance.id, allianceRole: "member" } });
			await prisma.user.update({ where: { id: peer.id }, data: { allianceId: alliance.id, allianceRole: "admin" } });
			const res = await admin.post("/admin/alliances/set-owner").send({ allianceId: alliance.id, userId: newLeader.id });
			expect(res.body).toEqual({ success: true });
			const roles = await prisma.user.findMany({ where: { allianceId: alliance.id }, select: { id: true, allianceRole: true } });
			expect(Object.fromEntries(roles.map(r => [r.id, r.allianceRole]))).toEqual({ [oldLeader.id]: "member", [newLeader.id]: "admin", [peer.id]: "member" });
			const log = await waitForLog("alliance-set-owner", { targetUserId: newLeader.id });
			expect(JSON.parse(log.details)).toEqual({ allianceId: alliance.id });
		});
	});
});
