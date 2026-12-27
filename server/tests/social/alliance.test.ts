import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { agent } from "../helpers/app.js";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { AllianceService } from "../../src/services/alliance.js";
import { RegionService } from "../../src/services/region.js";
import { PixelService } from "../../src/services/pixel.js";
import { addMembers, allianceName, createAllianceVia, inviteFor, joinVia, paintPixel, signedIn } from "./helpers.js";

beforeAll(async () => {
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion();
});

describe("AllianceService.isValidAllianceName", () => {
	it("accepts 1 to 16 characters and rejects empty or longer names", () => {
		expect(AllianceService.isValidAllianceName("")).toBe(false);
		expect(AllianceService.isValidAllianceName("a")).toBe(true);
		expect(AllianceService.isValidAllianceName("a".repeat(16))).toBe(true);
		expect(AllianceService.isValidAllianceName("a".repeat(17))).toBe(false);
	});
});

describe("GET /alliance", () => {
	it("answers 401 without a session", async () => {
		const res = await (await agent()).get("/alliance");
		expect(res.status).toBe(401);
		expect(res.body).toEqual({ error: "Unauthorized", status: 401 });
	});

	it("answers 404 No Alliance when the user is in no alliance", async () => {
		const { agent: a } = await signedIn();
		const res = await a.get("/alliance");
		expect(res.status).toBe(404);
		expect(res.body).toEqual({ error: "No Alliance", status: 404 });
	});

	it("returns the alliance summary for its creator (role admin, 1 member, no HQ)", async () => {
		const { agent: a } = await signedIn();
		const name = allianceName();
		const id = await createAllianceVia(a, name);
		const res = await a.get("/alliance");
		expect(res.status).toBe(200);
		const row = await prisma.alliance.findUniqueOrThrow({ where: { id } });
		expect(res.body).toEqual({
			id,
			name,
			description: "",
			hq: null,
			members: 1,
			pixelsPainted: 0,
			role: "admin",
			// Leaders see when the next rename is allowed; null: now.
			renameFrom: null,
			createdAt: row.createdAt.toISOString(),
			updatedAt: row.updatedAt.toISOString(),
			// Alliance additions (tests/social/alliance-additions.test.ts).
			treasury: 0,
			hqPublic: false,
			hqPaid: false,
			avatarHash: null,
			bannerHash: null,
			costs: { avatar: 5000, banner: 10_000, hqShow: 10_000, hqMove: 5000 },
			hqBonus: { radius: 500, pixelsPerDroplet: 20 },
			// Alliance social features (tests/social/alliance-social.test.ts).
			baseCosts: { avatar: 5000, banner: 10_000, hqShow: 10_000, hqMove: 5000 },
			discountPercent: 0,
			paybackMultiplier: 1,
			level: 1,
			levelStart: 0,
			nextLevelAt: 10_000,
			levels: expect.any(Array),
			acceptRequests: true,
			chatLatestId: 0,
			requests: 0
		});
	});

	it("counts members and reports role member for a joined user", async () => {
		const { agent: admin } = await signedIn();
		await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const { agent: member } = await signedIn();
		await joinVia(member, invite);
		const res = await member.get("/alliance");
		expect(res.status).toBe(200);
		expect(res.body.members).toBe(2);
		expect(res.body.role).toBe("member");
	});

	it("reports an HQ whose latitude or longitude is exactly 0 (Batch 9)", async () => {
		const { agent: a } = await signedIn();
		const id = await createAllianceVia(a);
		await prisma.alliance.update({ where: { id }, data: { hqLatitude: 0, hqLongitude: 12.5 } });
		const res = await a.get("/alliance");
		expect(res.status).toBe(200);
		expect(res.body.hq).toEqual({ latitude: 0, longitude: 12.5 });
		await prisma.alliance.update({ where: { id }, data: { hqLatitude: null, hqLongitude: null } });
		expect((await a.get("/alliance")).body.hq).toBeNull();
	});
});

describe("POST /alliance", () => {
	it("answers 401 without a session", async () => {
		const res = await (await agent()).post("/alliance").send({ name: "x" });
		expect(res.status).toBe(401);
	});

	it("answers 400 Alliance name is required when name is not a string", async () => {
		const { agent: a } = await signedIn();
		for (const body of [{}, { name: 42 }, { name: null }, { name: ["a"] }]) {
			const res = await a.post("/alliance").send(body);
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Alliance name is required", status: 400 });
		}
	});

	it("answers 400 empty_name for an empty string", async () => {
		const { agent: a } = await signedIn();
		const res = await a.post("/alliance").send({ name: "" });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "empty_name", status: 400 });
	});

	it("creates the alliance and makes the creator its admin with a join timestamp", async () => {
		const { user, agent: a } = await signedIn();
		const name = allianceName();
		const before = Date.now();
		const res = await a.post("/alliance").send({ name });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ id: expect.any(Number) });
		const alliance = await prisma.alliance.findUniqueOrThrow({ where: { id: res.body.id } });
		expect(alliance).toMatchObject({ name, description: "", pixelsPainted: 0, hqLatitude: null, hqLongitude: null });
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.allianceId).toBe(res.body.id);
		expect(row.allianceRole).toBe("admin");
		expect(row.allianceJoinedAt!.getTime()).toBeGreaterThanOrEqual(before - 1000);
	});

	it("answers 400 Already in alliance for a user who already belongs to one", async () => {
		const { agent: a } = await signedIn();
		await createAllianceVia(a);
		const res = await a.post("/alliance").send({ name: allianceName() });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Already in alliance", status: 400 });
	});

	it("answers 400 name_taken for an existing name", async () => {
		const { agent: first } = await signedIn();
		const name = allianceName();
		await createAllianceVia(first, name);
		const { agent: second } = await signedIn();
		const res = await second.post("/alliance").send({ name });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "name_taken", status: 400 });
	});

	it("answers 400 max_characters for 17 characters", async () => {
		const { agent: a } = await signedIn();
		const res = await a.post("/alliance").send({ name: "a".repeat(17) });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "max_characters", status: 400 });
		expect(await prisma.alliance.count({ where: { name: "a".repeat(17) } })).toBe(0);
	});

	it("answers 400 max_characters (same code) for a name the profanity filter rejects", async () => {
		const { agent: a } = await signedIn();
		const res = await a.post("/alliance").send({ name: "fuck" });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "max_characters", status: 400 });
	});

	it("keeps the creator's earlier region stats out of the new alliance (sentinel 0 stays)", async () => {
		const { user, agent: a } = await signedIn();
		const timePeriod = new Date("2026-09-01T00:00:00.000Z");
		await prisma.userRegionStats.create({
			data: { userId: user.id, regionCityId: 1, regionCountryId: 1, allianceId: 0, timePeriod, pixelsPainted: 3 }
		});
		await createAllianceVia(a);
		const stats = await prisma.userRegionStats.findMany({ where: { userId: user.id } });
		expect(stats.map(s => s.allianceId)).toEqual([0]);
	});
});

describe("POST /alliance/rename", () => {
	it("lets a leader rename once a week, logs it, and refuses members, taken names and bad names", async () => {
		const { agent: leader } = await signedIn();
		const id = await createAllianceVia(leader);
		const invite = await inviteFor(leader);
		const { agent: member } = await signedIn();
		await joinVia(member, invite);
		expect((await member.post("/alliance/rename").send({ name: "Mine Now" })).status)
			.toBe(403);
		await prisma.alliance.create({ data: { name: "Taken Name" } });
		const taken = await leader.post("/alliance/rename").send({ name: "Taken Name" });
		expect(taken.status)
			.toBe(400);
		expect(taken.body.error)
			.toBe("name_taken");
		expect((await leader.post("/alliance/rename").send({ name: "   " })).body.error)
			.toBe("empty_name");
		expect((await leader.get("/alliance")).body.renameFrom)
			.toBeNull();

		const res = await leader.post("/alliance/rename").send({ name: "  New Name  " });
		expect(res.status)
			.toBe(200);
		expect(res.body)
			.toEqual({ success: true, name: "New Name" });
		expect((await prisma.alliance.findUnique({ where: { id } }))?.name)
			.toBe("New Name");
		const row = await prisma.allianceActivity.findFirst({ where: { allianceId: id, kind: "renamed" } });
		expect(JSON.parse(row!.data))
			.toMatchObject({ to: "New Name" });
		expect((await leader.get("/alliance")).body.renameFrom)
			.toEqual(expect.any(String));
		expect((await member.get("/alliance")).body.renameFrom)
			.toBeUndefined();

		const again = await leader.post("/alliance/rename").send({ name: "Third Name" });
		expect(again.status)
			.toBe(400);
		expect(again.body.error)
			.toBe("rename_wait");
		await prisma.allianceExtra.update({ where: { allianceId: id }, data: { renamedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000) } });
		expect((await leader.post("/alliance/rename").send({ name: "Third Name" })).status)
			.toBe(200);
	});
});

describe("POST /alliance/update-description", () => {
	it("answers 403 for a plain member and for a user without an alliance", async () => {
		const { agent: none } = await signedIn();
		const res1 = await none.post("/alliance/update-description").send({ description: "x" });
		expect(res1.status).toBe(403);
		expect(res1.body).toEqual({ error: "Forbidden", status: 403 });

		const { agent: admin } = await signedIn();
		await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const { agent: member } = await signedIn();
		await joinVia(member, invite);
		const res2 = await member.post("/alliance/update-description").send({ description: "x" });
		expect(res2.status).toBe(403);
	});

	it("saves an HTML-escaped, trimmed description and GET /alliance returns it", async () => {
		const { agent: a } = await signedIn();
		await createAllianceVia(a);
		const res = await a.post("/alliance/update-description").send({ description: "  <b>Hi & \"bye\" 'x'</b>  " });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		const me = await a.get("/alliance");
		expect(me.body.description).toBe("&lt;b&gt;Hi &amp; &quot;bye&quot; &#39;x&#39;&lt;/b&gt;");
	});

	it("accepts an empty description", async () => {
		const { agent: a } = await signedIn();
		await createAllianceVia(a);
		const res = await a.post("/alliance/update-description").send({ description: "" });
		expect(res.status).toBe(200);
	});

	it("answers 400 when the description is longer than 500 characters", async () => {
		const { agent: a } = await signedIn();
		await createAllianceVia(a);
		const res = await a.post("/alliance/update-description").send({ description: "d".repeat(501) });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Description too long (max 500 characters)", status: 400 });
	});

	it("stores a 500-character description now that the column is VARCHAR(500) (Batch 6, D19)", async () => {
		const { agent: a } = await signedIn();
		await createAllianceVia(a);
		expect((await a.post("/alliance/update-description").send({ description: "d".repeat(500) })).status).toBe(200);
		expect((await a.get("/alliance")).body.description).toBe("d".repeat(500));
		const res = await a.post("/alliance/update-description").send({ description: "d".repeat(501) });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Description too long (max 500 characters)", status: 400 });
	});

	it("answers 400 when the description field is missing (no TypeError on .length any more)", async () => {
		const { agent: a } = await signedIn();
		await createAllianceVia(a);
		const res = await a.post("/alliance/update-description").send({});
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Description must be text", status: 400 });
	});
});

describe("GET /alliance/invites", () => {
	it("answers 403 for a user without an alliance and for a plain member", async () => {
		const { agent: none } = await signedIn();
		expect((await none.get("/alliance/invites")).status).toBe(403);

		const { agent: admin } = await signedIn();
		await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const { agent: member } = await signedIn();
		await joinVia(member, invite);
		expect((await member.get("/alliance/invites")).status).toBe(403);
	});

	it("returns a one-element array with a persisted invite id and reuses it on the next call", async () => {
		const { agent: a } = await signedIn();
		const id = await createAllianceVia(a);
		const first = await a.get("/alliance/invites");
		expect(first.status).toBe(200);
		expect(first.body).toEqual([expect.stringMatching(/^[\da-f-]{36}$/)]);
		const row = await prisma.allianceInvite.findUniqueOrThrow({ where: { id: first.body[0] } });
		expect(row.allianceId).toBe(id);
		const second = await a.get("/alliance/invites");
		expect(second.body).toEqual(first.body);
		expect(await prisma.allianceInvite.count({ where: { allianceId: id } })).toBe(1);
	});
});

describe("GET /alliance/join/:invite", () => {
	it("answers 401 without a session", async () => {
		const res = await (await agent()).get("/alliance/join/anything");
		expect(res.status).toBe(401);
	});

	it("answers 404 Not Found for an unknown invite", async () => {
		const { agent: a } = await signedIn();
		const res = await a.get("/alliance/join/00000000-0000-0000-0000-000000000000");
		expect(res.status).toBe(404);
		expect(res.body).toEqual({ error: "Not Found", status: 404 });
	});

	it("joins the alliance as a member and answers {success: 'true'} (a string)", async () => {
		const { agent: admin } = await signedIn();
		const id = await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const { user, agent: member } = await signedIn();
		const res = await member.get(`/alliance/join/${invite}`);
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: "true" });
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.allianceId).toBe(id);
		expect(row.allianceRole).toBe("member");
		expect(row.allianceJoinedAt).toBeInstanceOf(Date);
	});

	it("answers {success: 'true'} again when the user is already in that alliance", async () => {
		const { agent: admin } = await signedIn();
		await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const res = await admin.get(`/alliance/join/${invite}`);
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: "true" });
	});

	it("answers 400 'Already Reported' when the user is in a different alliance (ValidationError wins over the 208 branch)", async () => {
		const { agent: admin } = await signedIn();
		await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const { agent: other } = await signedIn();
		await createAllianceVia(other);
		const res = await other.get(`/alliance/join/${invite}`);
		// LOCK-IN L-23: the legacy "Already Reported" text is kept for old clients (L-23: flag, keep); change it only together with them
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Already Reported", status: 400 });
	});

	it("answers 403 when the user is banned from that alliance", async () => {
		const { agent: admin } = await signedIn();
		const id = await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const { user, agent: banned } = await signedIn();
		await prisma.bannedUser.create({ data: { userId: user.id, allianceId: id } });
		const res = await banned.get(`/alliance/join/${invite}`);
		expect(res.status).toBe(403);
		expect(res.body).toEqual({ error: "Forbidden", status: 403 });
	});
	it("POST /alliance/join/:invite joins (Batch 3, BUG-5)", async () => {
		const { agent: admin } = await signedIn();
		const id = await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const { user, agent: member } = await signedIn();
		const res = await member.post(`/alliance/join/${invite}`);
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: "true" });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).allianceId).toBe(id);
	});

	it("GET from a cross-site navigation is refused with 403 and joins nothing (Batch 3, BUG-5)", async () => {
		const { agent: admin } = await signedIn();
		await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const { user, agent: member } = await signedIn();
		const bySecFetch = await member.get(`/alliance/join/${invite}`)
			.set("Sec-Fetch-Site", "cross-site")
			.set("Sec-Fetch-Mode", "navigate");
		expect(bySecFetch.status).toBe(403);
		const byReferer = await member.get(`/alliance/join/${invite}`)
			.set("Referer", "https://evil.example/phish");
		expect(byReferer.status).toBe(403);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).allianceId).toBeNull();
		// Same-origin fetches (the SPA) and header-less clients (the userscript) still pass.
		const sameOrigin = await member.get(`/alliance/join/${invite}`)
			.set("Sec-Fetch-Site", "same-origin");
		expect(sameOrigin.status).toBe(200);
	});
});

describe("POST /alliance/update-headquarters", () => {
	it("answers 400 Bad Request when a coordinate is not a number", async () => {
		const { agent: a } = await signedIn();
		await createAllianceVia(a);
		for (const body of [{ latitude: "1", longitude: 2 }, { latitude: 1 }, {}]) {
			const res = await a.post("/alliance/update-headquarters").send(body);
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Bad Request", status: 400 });
		}
	});

	it("answers 403 for a plain member", async () => {
		const { agent: admin } = await signedIn();
		await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const { agent: member } = await signedIn();
		await joinVia(member, invite);
		const res = await member.post("/alliance/update-headquarters").send({ latitude: 1, longitude: 2 });
		expect(res.status).toBe(403);
	});

	it("saves the HQ and GET /alliance reports it", async () => {
		const { agent: a } = await signedIn();
		await createAllianceVia(a);
		const res = await a.post("/alliance/update-headquarters").send({ latitude: 48.85, longitude: 2.35 });
		expect(res.status).toBe(200);
		// The first headquarters is free; the treasury is part of the answer (alliance additions).
		expect(res.body).toEqual({ success: true, treasury: 0 });
		const me = await a.get("/alliance");
		expect(me.body.hq).toEqual({ latitude: 48.85, longitude: 2.35 });
	});
});

describe("GET /alliance/members/:page", () => {
	it("answers 403 for a plain member (listing is admin-only) and for a user without an alliance", async () => {
		const { agent: none } = await signedIn();
		expect((await none.get("/alliance/members/0")).status).toBe(403);
		const { agent: admin } = await signedIn();
		await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const { agent: member } = await signedIn();
		await joinVia(member, invite);
		expect((await member.get("/alliance/members/0")).status).toBe(403);
	});

	it("treats a non-numeric page as page 0", async () => {
		const { agent: a } = await signedIn();
		await createAllianceVia(a);
		const res = await a.get("/alliance/members/abc");
		expect(res.status).toBe(200);
		expect(res.body.data).toHaveLength(1);
	});

	it("answers 400 Bad Request for a negative page", async () => {
		const { agent: a } = await signedIn();
		await createAllianceVia(a);
		const res = await a.get("/alliance/members/-1");
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Bad Request", status: 400 });
	});

	it("lists members with nickname preferred over name, role, and picture only when set", async () => {
		const { user: adminUser, agent: admin } = await signedIn();
		await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const { user: memberUser, agent: member } = await signedIn();
		await joinVia(member, invite);
		await prisma.user.update({ where: { id: memberUser.id }, data: { nickname: "Nick", picture: "data:pic" } });
		const res = await admin.get("/alliance/members/0");
		expect(res.status).toBe(200);
		expect(res.body.hasNext).toBe(false);
		expect(res.body.data).toEqual([
			{ id: adminUser.id, name: adminUser.name, role: "admin" },
			{ id: memberUser.id, name: "Nick", picture: "data:pic", role: "member" }
		]);
	});

	it("paginates 50 per page and sets hasNext", async () => {
		const { agent: a } = await signedIn();
		const id = await createAllianceVia(a);
		await addMembers(id, 50); // 51 members with the admin
		const page0 = await a.get("/alliance/members/0");
		expect(page0.body.data).toHaveLength(50);
		expect(page0.body.hasNext).toBe(true);
		const page1 = await a.get("/alliance/members/1");
		expect(page1.body.data).toHaveLength(1);
		expect(page1.body.hasNext).toBe(false);
	});
});

describe("GET /alliance/members/banned/:page", () => {
	it("answers 403 for a plain member and 400 for a negative page", async () => {
		const { agent: admin } = await signedIn();
		await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const { agent: member } = await signedIn();
		await joinVia(member, invite);
		expect((await member.get("/alliance/members/banned/0")).status).toBe(403);
		expect((await admin.get("/alliance/members/banned/-2")).status).toBe(400);
	});

	it("lists banned users with nickname preference, picture null when unset, and Unknown for missing users", async () => {
		const { agent: admin } = await signedIn();
		const id = await createAllianceVia(admin);
		const banned = await createUser();
		await prisma.user.update({ where: { id: banned.id }, data: { nickname: "Bnick" } });
		await prisma.bannedUser.create({ data: { userId: banned.id, allianceId: id } });
		await prisma.bannedUser.create({ data: { userId: 987_654_321, allianceId: id } });
		const res = await admin.get("/alliance/members/banned/0");
		expect(res.status).toBe(200);
		expect(res.body).toEqual({
			data: [
				{ id: banned.id, name: "Bnick", picture: null },
				{ id: 987_654_321, name: "Unknown", picture: null }
			],
			hasNext: false
		});
	});

	it("paginates 50 per page", async () => {
		const { agent: admin } = await signedIn();
		const id = await createAllianceVia(admin);
		await prisma.bannedUser.createMany({
			data: Array.from({ length: 51 }, (_, i) => ({ userId: 10_000_000 + i, allianceId: id }))
		});
		const page0 = await admin.get("/alliance/members/banned/0");
		expect(page0.body.data).toHaveLength(50);
		expect(page0.body.hasNext).toBe(true);
		const page1 = await admin.get("/alliance/members/banned/1");
		expect(page1.body.data).toHaveLength(1);
		expect(page1.body.hasNext).toBe(false);
	});
});

describe("POST /alliance/leave", () => {
	it("answers 403 when the user is not in an alliance", async () => {
		const { agent: a } = await signedIn();
		const res = await a.post("/alliance/leave");
		expect(res.status).toBe(403);
		expect(res.body).toEqual({ error: "Forbidden", status: 403 });
	});

	it("a member leaves: alliance fields reset, the admin stays", async () => {
		const { user: adminUser, agent: admin } = await signedIn();
		const id = await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const { user, agent: member } = await signedIn();
		await joinVia(member, invite);
		const res = await member.post("/alliance/leave");
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row).toMatchObject({ allianceId: null, allianceRole: "member", allianceJoinedAt: null });
		const adminRow = await prisma.user.findUniqueOrThrow({ where: { id: adminUser.id } });
		expect(adminRow).toMatchObject({ allianceId: id, allianceRole: "admin" });
	});

	it("the last admin leaving hands admin to a remaining member", async () => {
		const { agent: admin } = await signedIn();
		const id = await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const { user, agent: member } = await signedIn();
		await joinVia(member, invite);
		const res = await admin.post("/alliance/leave");
		expect(res.status).toBe(200);
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row).toMatchObject({ allianceId: id, allianceRole: "admin" });
	});

	it("with two members left exactly one of them becomes admin", async () => {
		const { agent: admin } = await signedIn();
		const id = await createAllianceVia(admin);
		await addMembers(id, 2);
		await admin.post("/alliance/leave");
		const admins = await prisma.user.count({ where: { allianceId: id, allianceRole: "admin" } });
		expect(admins).toBe(1);
		expect(await prisma.user.count({ where: { allianceId: id } })).toBe(2);
	});

	it("the heir is the longest-standing member, not the lowest id (Batch 4, S-13, owner decision Q11)", async () => {
		const { agent: admin } = await signedIn();
		const id = await createAllianceVia(admin);
		await addMembers(id, 2);
		const [newer, older] = await prisma.user.findMany({ where: { allianceId: id, allianceRole: "member" }, orderBy: { id: "asc" } });
		// The lower id joined later; the higher id has been in the alliance longest.
		await prisma.user.update({ where: { id: newer!.id }, data: { allianceJoinedAt: new Date(Date.now() - 60_000) } });
		await prisma.user.update({ where: { id: older!.id }, data: { allianceJoinedAt: new Date(Date.now() - 3_600_000) } });
		expect((await admin.post("/alliance/leave")).status).toBe(200);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: older!.id } })).allianceRole).toBe("admin");
		expect((await prisma.user.findUniqueOrThrow({ where: { id: newer!.id } })).allianceRole).toBe("member");
	});

	it("a failed region-stats re-stamp after the leave committed still answers 200 (Batch 4, B-22)", async () => {
		const { user, agent: admin } = await signedIn();
		const id = await createAllianceVia(admin);
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const spy = vi.spyOn(PixelService.prototype, "updateUserRegionStatsForAllianceChange").mockRejectedValueOnce(new Error("stats down"));
		try {
			const res = await admin.post("/alliance/leave");
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ success: true });
		} finally {
			spy.mockRestore();
			errorSpy.mockRestore();
		}
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).allianceId).toBeNull();
		expect(await prisma.alliance.count({ where: { id } })).toBe(0);
	});

	it("an admin who is also the second admin leaves without promoting anyone", async () => {
		const { agent: admin } = await signedIn();
		const id = await createAllianceVia(admin);
		await addMembers(id, 1, "admin");
		await addMembers(id, 1, "member");
		await admin.post("/alliance/leave");
		expect(await prisma.user.count({ where: { allianceId: id, allianceRole: "admin" } })).toBe(1);
		expect(await prisma.user.count({ where: { allianceId: id, allianceRole: "member" } })).toBe(1);
	});

	it("the sole member leaving removes the alliance and its invites, like the ban path (Batch 9)", async () => {
		const { agent: admin } = await signedIn();
		const id = await createAllianceVia(admin);
		await inviteFor(admin);
		const res = await admin.post("/alliance/leave");
		expect(res.status).toBe(200);
		expect(await prisma.alliance.count({ where: { id } })).toBe(0);
		expect(await prisma.allianceInvite.count({ where: { allianceId: id } })).toBe(0);
		expect(await prisma.user.count({ where: { allianceId: id } })).toBe(0);
		expect((await admin.get("/alliance")).status).toBe(404);
	});

	it("leaving un-stamps the alliance id from the user's region stats (Batch 3, BUG-34i)", async () => {
		const { user, agent: admin } = await signedIn();
		const id = await createAllianceVia(admin);
		await prisma.userRegionStats.create({
			data: { userId: user.id, regionCityId: 1, regionCountryId: 1, allianceId: id, timePeriod: new Date("2026-09-02T00:00:00.000Z"), pixelsPainted: 2 }
		});
		await admin.post("/alliance/leave");
		const stats = await prisma.userRegionStats.findMany({ where: { userId: user.id } });
		expect(stats.map(s => s.allianceId)).toEqual([0]);
	});
	
	it("being kicked un-stamps the alliance id too (Batch 3, BUG-34i)", async () => {
		const { agent: admin } = await signedIn();
		const id = await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const { user: member, agent: m } = await signedIn();
		await joinVia(m, invite);
		await prisma.userRegionStats.create({
			data: { userId: member.id, regionCityId: 1, regionCountryId: 1, allianceId: id, timePeriod: new Date("2026-09-02T00:00:00.000Z"), pixelsPainted: 2 }
		});
		expect((await admin.post("/alliance/ban").send({ bannedUserId: member.id })).status).toBe(200);
		const stats = await prisma.userRegionStats.findMany({ where: { userId: member.id } });
		expect(stats.map(s => s.allianceId)).toEqual([0]);
	});
});

describe("POST /alliance/give-admin", () => {
	it("answers 403 for a plain member", async () => {
		const { agent: admin } = await signedIn();
		await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const { agent: member } = await signedIn();
		await joinVia(member, invite);
		const res = await member.post("/alliance/give-admin").send({ promotedUserId: 1 });
		expect(res.status).toBe(403);
	});

	it("promotes a member of the same alliance and answers {}", async () => {
		const { agent: admin } = await signedIn();
		const id = await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const { user, agent: member } = await signedIn();
		await joinVia(member, invite);
		const res = await admin.post("/alliance/give-admin").send({ promotedUserId: user.id });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({});
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row).toMatchObject({ allianceId: id, allianceRole: "admin" });
	});

	it("answers 404 when the target is not in the admin's alliance (Batch 4, B-19: was a P2025 500)", async () => {
		const { agent: admin } = await signedIn();
		await createAllianceVia(admin);
		const outsider = await createUser();
		const res = await admin.post("/alliance/give-admin").send({ promotedUserId: outsider.id });
		expect(res.status).toBe(404);
		expect(res.body).toEqual({ error: "Not Found", status: 404 });
		const row = await prisma.user.findUniqueOrThrow({ where: { id: outsider.id } });
		expect(row.allianceRole).toBe("member");
	});

	it("answers 400 when promotedUserId is missing (Batch 3)", async () => {
		const { agent: admin } = await signedIn();
		await createAllianceVia(admin);
		const res = await admin.post("/alliance/give-admin").send({});
		expect(res.status).toBe(400);
	});
});

describe("POST /alliance/ban", () => {
	it("answers 403 for a plain member and for a user without an alliance", async () => {
		const { agent: none } = await signedIn();
		expect((await none.post("/alliance/ban").send({ bannedUserId: 1 })).status).toBe(403);
		const { agent: admin } = await signedIn();
		await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const { agent: member } = await signedIn();
		await joinVia(member, invite);
		expect((await member.post("/alliance/ban").send({ bannedUserId: 1 })).status).toBe(403);
	});

	it("bans a member: removed from the alliance, listed as banned, cannot rejoin", async () => {
		const { agent: admin } = await signedIn();
		const id = await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const { user, agent: member } = await signedIn();
		await joinVia(member, invite);
		const res = await admin.post("/alliance/ban").send({ bannedUserId: user.id });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row).toMatchObject({ allianceId: null, allianceRole: "member" });
		expect(await prisma.bannedUser.count({ where: { userId: user.id, allianceId: id } })).toBe(1);
		const banned = await admin.get("/alliance/members/banned/0");
		expect(banned.body.data.map((b: { id: number }) => b.id)).toEqual([user.id]);
		expect((await member.get(`/alliance/join/${invite}`)).status).toBe(403);
	});

	it("refuses to touch a member of ANOTHER alliance (Batch 3, BUG-3)", async () => {
		const { agent: adminA } = await signedIn();
		const idA = await createAllianceVia(adminA);
		const { agent: adminB } = await signedIn();
		const idB = await createAllianceVia(adminB);
		const inviteB = await inviteFor(adminB);
		const { user: victim, agent: victimAgent } = await signedIn();
		await joinVia(victimAgent, inviteB);
	
		const res = await adminA.post("/alliance/ban").send({ bannedUserId: victim.id });
		expect(res.status).toBe(403);
		expect(res.body).toEqual({ error: "Forbidden", status: 403 });
		const row = await prisma.user.findUniqueOrThrow({ where: { id: victim.id } });
		expect(row.allianceId).toBe(idB);
		expect(await prisma.bannedUser.count({ where: { userId: victim.id } })).toBe(0);
		expect(await prisma.user.count({ where: { allianceId: idA } })).toBe(1);
		expect(await prisma.user.count({ where: { allianceId: idB } })).toBe(2);
	});

	it("banning a member who is already on the ban list is a no-op success (Batch 3, BUG-34f)", async () => {
		const { agent: admin } = await signedIn();
		const id = await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const { user: member, agent: m } = await signedIn();
		await joinVia(m, invite);
		await prisma.bannedUser.create({ data: { userId: member.id, allianceId: id } });
		const res = await admin.post("/alliance/ban").send({ bannedUserId: member.id });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect(await prisma.bannedUser.count({ where: { userId: member.id, allianceId: id } })).toBe(1);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: member.id } })).allianceId).toBeNull();
	});

	it("banning a banned ex-member again is a no-op success, not 403 (Batch 4, B-26)", async () => {
		const { agent: admin } = await signedIn();
		const id = await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const { user: member, agent: m } = await signedIn();
		await joinVia(m, invite);
		expect((await admin.post("/alliance/ban").send({ bannedUserId: member.id })).status).toBe(200);
		const again = await admin.post("/alliance/ban").send({ bannedUserId: member.id });
		expect(again.status).toBe(200);
		expect(again.body).toEqual({ success: true });
		expect(await prisma.bannedUser.count({ where: { userId: member.id, allianceId: id } })).toBe(1);
		expect(await prisma.user.count({ where: { allianceId: id } })).toBe(1);
	});

	it("answers 404 for a user id that does not exist", async () => {
		const { agent: admin } = await signedIn();
		await createAllianceVia(admin);
		const res = await admin.post("/alliance/ban").send({ bannedUserId: 999_999_999 });
		expect(res.status).toBe(404);
	});


	it("an admin cannot ban themself, so the alliance keeps an admin (Batch 9)", async () => {
		const { user, agent: admin } = await signedIn();
		const id = await createAllianceVia(admin);
		await addMembers(id, 1);
		const res = await admin.post("/alliance/ban").send({ bannedUserId: user.id });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "An alliance admin cannot ban themselves", status: 400 });
		expect(await prisma.user.count({ where: { allianceId: id, allianceRole: "admin" } })).toBe(1);
		expect(await prisma.bannedUser.count({ where: { userId: user.id, allianceId: id } })).toBe(0);
	});
});

describe("POST /alliance/unban", () => {
	it("answers 403 for a plain member", async () => {
		const { agent: admin } = await signedIn();
		await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const { agent: member } = await signedIn();
		await joinVia(member, invite);
		expect((await member.post("/alliance/unban").send({ unbannedUserId: 1 })).status).toBe(403);
	});

	it("removes the ban so the user can join again", async () => {
		const { agent: admin } = await signedIn();
		const id = await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const { user, agent: target } = await signedIn();
		await prisma.bannedUser.create({ data: { userId: user.id, allianceId: id } });
		const res = await admin.post("/alliance/unban").send({ unbannedUserId: user.id });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect(await prisma.bannedUser.count({ where: { userId: user.id, allianceId: id } })).toBe(0);
		expect((await target.get(`/alliance/join/${invite}`)).status).toBe(200);
	});

	it("answers 404 when the user is not banned (Batch 4, B-19: was a P2025 500)", async () => {
		const { agent: admin } = await signedIn();
		await createAllianceVia(admin);
		const res = await admin.post("/alliance/unban").send({ unbannedUserId: 123_456_789 });
		expect(res.status).toBe(404);
		expect(res.body).toEqual({ error: "Not Found", status: 404 });
	});
});

describe("GET /alliance/leaderboard/:mode", () => {
	// Fixed clock so the today/week/month boundaries are stable. Only Date is
	// faked — Prisma and supertest keep their real timers.
	const NOW = new Date(Date.UTC(2026, 8, 15, 12, 0, 0)); // 2026-09-15 12:00 UTC
	beforeAll(() => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(NOW);
	});
	afterAll(() => {
		vi.useRealTimers();
	});

	// UTC days: the period windows are keyed at UTC midnight since Batch 3 (D30).
	function at(daysAgo: number, hour = 10): Date {
		const d = new Date(NOW);
		d.setUTCDate(d.getUTCDate() - daysAgo);
		d.setUTCHours(hour, 0, 0, 0);
		return d;
	}

	it("answers 403 for a user without an alliance", async () => {
		const { agent: a } = await signedIn();
		const res = await a.get("/alliance/leaderboard/all-time");
		expect(res.status).toBe(403);
	});

	it("answers [] when no member painted since joining", async () => {
		const { user, agent: a } = await signedIn();
		await createAllianceVia(a);
		await paintPixel(user.id, { paintedAt: at(400) });
		const res = await a.get("/alliance/leaderboard/all-time");
		expect(res.status).toBe(200);
		expect(res.body).toEqual([]);
	});

	async function seededAlliance() {
		const { user: admin, agent: a } = await signedIn();
		await prisma.user.update({ where: { id: admin.id }, data: { nickname: "Boss", equippedFlag: 7 } });
		const id = await createAllianceVia(a);
		const invite = await inviteFor(a);
		const { user: member, agent: m } = await signedIn();
		await joinVia(m, invite);
		const { user: lurker, agent: l } = await signedIn();
		await joinVia(l, invite);
		// Everyone joined 60 days ago.
		await prisma.user.updateMany({ where: { allianceId: id }, data: { allianceJoinedAt: at(60) } });
		// admin: 1 today, 1 yesterday, 1 eight days ago, 1 twenty days ago, 1 before joining
		const adminPaints = [at(0), at(1, 23), at(8), at(20), at(90)];
		for (const paintedAt of adminPaints) await paintPixel(admin.id, { paintedAt });
		// member: 2 today, 1 thirteen days ago (in month, out of week)
		await paintPixel(member.id, { paintedAt: at(0, 9) });
		await paintPixel(member.id, { paintedAt: at(0, 11), tileX: 1001, tileY: 1001 });
		await paintPixel(member.id, { paintedAt: at(13) });
		return { id, admin, member, lurker, a };
	}

	it("all-time: counts pixels painted since joining, sorted desc, with the expected entry shape", async () => {
		const { admin, member, a } = await seededAlliance();
		const res = await a.get("/alliance/leaderboard/all-time");
		expect(res.status).toBe(200);
		expect(res.body.map((e: { userId: number; pixelsPainted: number }) => [e.userId, e.pixelsPainted]))
			.toEqual([[admin.id, 4], [member.id, 3]]);
		const last = await prisma.pixel.findFirstOrThrow({
			where: { paintedBy: member.id },
			orderBy: [{ paintedAt: "desc" }, { id: "desc" }]
		});
		const coords = RegionService.pixelsToCoordinates([last.tileX, last.tileY], [last.x, last.y]);
		expect(res.body[1]).toEqual({
			userId: member.id,
			name: member.name,
			equippedFlag: 0,
			pixelsPainted: 3,
			lastLatitude: coords.latitude,
			lastLongitude: coords.longitude
		});
		expect(res.body[0]).toMatchObject({ userId: admin.id, name: "Boss", equippedFlag: 7, pixelsPainted: 4 });
		expect(res.body[0]).not.toHaveProperty("picture");
	});

	it("today / week / month apply the UTC-midnight boundaries on top of the join date (Batch 3, D30)", async () => {
		const { admin, member, a } = await seededAlliance();
		const rows = (body: { userId: number; pixelsPainted: number }[]) => body.map(e => [e.userId, e.pixelsPainted]);
		expect(rows((await a.get("/alliance/leaderboard/today")).body)).toEqual([[member.id, 2], [admin.id, 1]]);
		expect(rows((await a.get("/alliance/leaderboard/week")).body)).toEqual([[admin.id, 2], [member.id, 2]]);
		expect(rows((await a.get("/alliance/leaderboard/month")).body)).toEqual([[admin.id, 3], [member.id, 3]]);
	});

	it("an unknown mode behaves like all-time (no date filter)", async () => {
		const { admin, member, a } = await seededAlliance();
		const res = await a.get("/alliance/leaderboard/yesterday");
		expect(res.status).toBe(200);
		expect(res.body.map((e: { userId: number; pixelsPainted: number }) => [e.userId, e.pixelsPainted]))
			.toEqual([[admin.id, 4], [member.id, 3]]);
	});

	it("omits the last-pixel coordinates when showLastPixel is off, includes picture when set", async () => {
		const { admin, a } = await seededAlliance();
		await prisma.user.update({ where: { id: admin.id }, data: { showLastPixel: false, picture: "data:p" } });
		const res = await a.get("/alliance/leaderboard/all-time");
		expect(res.body[0]).toEqual({ userId: admin.id, name: "Boss", picture: "data:p", equippedFlag: 7, pixelsPainted: 4 });
	});

	it("skips members without a join timestamp", async () => {
		const { admin, a } = await seededAlliance();
		await prisma.user.update({ where: { id: admin.id }, data: { allianceJoinedAt: null } });
		const res = await a.get("/alliance/leaderboard/all-time");
		expect(res.body.map((e: { userId: number }) => e.userId)).not.toContain(admin.id);
		expect(res.body).toHaveLength(1);
	});
});
