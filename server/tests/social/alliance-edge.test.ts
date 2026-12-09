import { beforeAll, describe, expect, it } from "vitest";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { AllianceService } from "../../src/services/alliance.js";
import { ValidationError } from "../../src/utils/error.js";
import { addMembers, createAllianceVia, ensureTile, inviteFor, joinVia, signedIn } from "./helpers.js";

// Edge cases of routes/alliance.ts + services/alliance.ts that alliance.test.ts
// does not reach: service branches no route can hit, malformed inputs, the
// missing range/type validation and the 50-entry leaderboard cap.

beforeAll(async () => {
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion();
});

const service = new AllianceService(prisma);
const UNKNOWN_USER = 999_999_999;

describe("AllianceService — branches the routes cannot reach", () => {
	it("joinAlliance rejects an empty invite id with a ValidationError before any invite lookup", async () => {
		const user = await createUser();
		await expect(service.joinAlliance(user.id, "")).rejects.toThrow(ValidationError);
		await expect(service.joinAlliance(user.id, "")).rejects.toThrow("Invalid invite");
	});

	it("joinAlliance throws 'User not found' for an unknown user id, even with a valid invite", async () => {
		const { agent: admin } = await signedIn();
		await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		await expect(service.joinAlliance(UNKNOWN_USER, invite)).rejects.toThrow("User not found");
	});

	it("getUserAlliance throws 'No Alliance' for an unknown user id", async () => {
		await expect(service.getUserAlliance(UNKNOWN_USER)).rejects.toThrow("No Alliance");
	});

	it("createAlliance throws empty_name for an empty or non-string name before touching the database", async () => {
		const before = await prisma.alliance.count();
		await expect(service.createAlliance(UNKNOWN_USER, { name: "" })).rejects.toThrow("empty_name");
		await expect(service.createAlliance(UNKNOWN_USER, { name: 42 as unknown as string })).rejects.toThrow("empty_name");
		expect(await prisma.alliance.count()).toBe(before);
	});

	it("every membership-gated method throws 'Forbidden' for an unknown user id", async () => {
		await expect(service.getInvites(UNKNOWN_USER)).rejects.toThrow("Forbidden");
		await expect(service.updateDescription(UNKNOWN_USER, { description: "x" })).rejects.toThrow("Forbidden");
		await expect(service.updateHeadquarters(UNKNOWN_USER, { latitude: 1, longitude: 2 })).rejects.toThrow("Forbidden");
		await expect(service.getMembers(UNKNOWN_USER, 0)).rejects.toThrow("Forbidden");
		await expect(service.getBannedMembers(UNKNOWN_USER, 0)).rejects.toThrow("Forbidden");
		await expect(service.promoteUser(UNKNOWN_USER, 1)).rejects.toThrow("Forbidden");
		await expect(service.banUser(UNKNOWN_USER, 1)).rejects.toThrow("Forbidden");
		await expect(service.unbanUser(UNKNOWN_USER, 1)).rejects.toThrow("Forbidden");
		await expect(service.leaveAlliance(UNKNOWN_USER)).rejects.toThrow("Forbidden");
		await expect(service.getLeaderboard(UNKNOWN_USER, "all-time")).rejects.toThrow("Forbidden");
	});
});

describe("GET /alliance/join/ without an invite segment", () => {
	it("is an unmatched route: the JSON not-found answer (Batch 4, B-47; it was the HTML page), nothing joined", async () => {
		const { user, agent: a } = await signedIn();
		const res = await a.get("/alliance/join/");
		expect(res.status).toBe(404);
		expect(res.body).toEqual({ error: "Not Found", status: 404 });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).allianceId).toBeNull();
	});
});

describe("POST /alliance — name edge cases", () => {
	it("refuses a whitespace-only name and stores every other name trimmed (Batch 9)", async () => {
		const { agent: a } = await signedIn();
		const blank = await a.post("/alliance").send({ name: "   " });
		expect(blank.status).toBe(400);
		const res = await a.post("/alliance").send({ name: "  Trimmed Crew  " });
		expect(res.status).toBe(200);
		const row = await prisma.alliance.findUniqueOrThrow({ where: { id: res.body.id } });
		expect(row.name).toBe("Trimmed Crew");
	});

	it("keeps inner spaces and capitals verbatim and GET /alliance echoes the name", async () => {
		const { agent: a } = await signedIn();
		const name = `Big Team ${process.pid % 1000}`;
		const res = await a.post("/alliance").send({ name });
		expect(res.status).toBe(200);
		expect((await prisma.alliance.findUniqueOrThrow({ where: { id: res.body.id } })).name).toBe(name);
		expect((await a.get("/alliance")).body.name).toBe(name);
	});
});

describe("POST /alliance/update-description — type and width edges", () => {
	it("answers 400 for a non-string description (Batch 9)", async () => {
		const { agent: a } = await signedIn();
		await createAllianceVia(a);
		const res = await a.post("/alliance/update-description").send({ description: 42 });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Description must be text", status: 400 });
	});

	it("the length check applies to the escaped text: 125 '<' fit, 126 answer 400 (Batch 3 D19; a 500-character column since Batch 6)", async () => {
		const { agent: a } = await signedIn();
		await createAllianceVia(a);
		const fits = await a.post("/alliance/update-description").send({ description: "<".repeat(125) });
		expect(fits.status).toBe(200);
		expect((await a.get("/alliance")).body.description).toBe("&lt;".repeat(125));
		const overflow = await a.post("/alliance/update-description").send({ description: "<".repeat(126) });
		expect(overflow.status).toBe(400);
		expect(overflow.body).toEqual({ error: "Description too long (max 500 characters after escaping)", status: 400 });
		expect((await a.get("/alliance")).body.description).toBe("&lt;".repeat(125));
	});
});

describe("POST /alliance/update-headquarters — range validation", () => {
	it("refuses coordinates off the globe and keeps the stored position (Batch 9)", async () => {
		const { agent: a } = await signedIn();
		await createAllianceVia(a);
		expect((await a.post("/alliance/update-headquarters").send({ latitude: 48.85, longitude: 2.35 })).status).toBe(200);
		for (const body of [{ latitude: 999, longitude: -999 }, { latitude: 91, longitude: 0 }, { latitude: 0, longitude: 181 }]) {
			const res = await a.post("/alliance/update-headquarters").send(body);
			expect(res.status, JSON.stringify(body)).toBe(400);
			expect(res.body, JSON.stringify(body)).toEqual({ error: "Invalid coordinates", status: 400 });
		}
		// A non-number never reaches the service: the route refuses it first.
		const text = await a.post("/alliance/update-headquarters").send({ latitude: "x", longitude: 0 });
		expect(text.status).toBe(400);
		expect(text.body).toEqual({ error: "Bad Request", status: 400 });
		expect((await a.get("/alliance")).body.hq).toEqual({ latitude: 48.85, longitude: 2.35 });
	});

	it("overwrites a previous HQ", async () => {
		const { agent: a } = await signedIn();
		const allianceId = await createAllianceVia(a);
		await a.post("/alliance/update-headquarters").send({ latitude: 1, longitude: 2 });
		// A move is paid from the treasury (alliance additions).
		await prisma.allianceExtra.create({ data: { allianceId, treasury: 5000 } });
		await a.post("/alliance/update-headquarters").send({ latitude: 3.5, longitude: 4.5 });
		expect((await a.get("/alliance")).body.hq).toEqual({ latitude: 3.5, longitude: 4.5 });
	});
});

describe("GET /alliance/members/:page and /members/banned/:page beyond the last page", () => {
	it("answer an empty page with hasNext false", async () => {
		const { agent: a } = await signedIn();
		const id = await createAllianceVia(a);
		await prisma.bannedUser.create({ data: { userId: 30_000_001, allianceId: id } });
		const members = await a.get("/alliance/members/99");
		expect(members.status).toBe(200);
		expect(members.body).toEqual({ data: [], hasNext: false });
		const banned = await a.get("/alliance/members/banned/99");
		expect(banned.status).toBe(200);
		expect(banned.body).toEqual({ data: [], hasNext: false });
	});

	it("a page of exactly 50 members reports hasNext false", async () => {
		const { agent: a } = await signedIn();
		const id = await createAllianceVia(a);
		await addMembers(id, 49); // 50 with the admin
		const res = await a.get("/alliance/members/0");
		expect(res.body.data).toHaveLength(50);
		expect(res.body.hasNext).toBe(false);
		expect((await a.get("/alliance/members/1")).body).toEqual({ data: [], hasNext: false });
	});
});

describe("POST /alliance/give-admin — edge inputs", () => {
	it("promoting an admin (including oneself) is a no-op success", async () => {
		const { user, agent: a } = await signedIn();
		const id = await createAllianceVia(a);
		const res = await a.post("/alliance/give-admin").send({ promotedUserId: user.id });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({});
		expect(await prisma.user.count({ where: { allianceId: id, allianceRole: "admin" } })).toBe(1);
	});

	it("accepts the target id as a numeric string, like every other id field (Batch 4, B-27)", async () => {
		const { agent: admin } = await signedIn();
		await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const { user: member, agent: m } = await signedIn();
		await joinVia(m, invite);
		const res = await admin.post("/alliance/give-admin").send({ promotedUserId: String(member.id) });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({});
		expect((await prisma.user.findUniqueOrThrow({ where: { id: member.id } })).allianceRole).toBe("admin");
	});

	it("a promoted member gains every admin right (invites, member list, ban)", async () => {
		const { agent: admin } = await signedIn();
		await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const { user: member, agent: m } = await signedIn();
		await joinVia(m, invite);
		expect((await m.get("/alliance/invites")).status).toBe(403);
		await admin.post("/alliance/give-admin").send({ promotedUserId: member.id });
		expect((await m.get("/alliance/invites")).status).toBe(200);
		expect((await m.get("/alliance/members/0")).status).toBe(200);
		expect((await m.get("/alliance")).body.role).toBe("admin");
	});
});

describe("POST /alliance/ban and /alliance/unban without a target id", () => {
	it("answer 400 Bad Request and change nothing (Batch 3; numeric strings are ids since Batch 4, B-27)", async () => {
		const { agent: a } = await signedIn();
		const id = await createAllianceVia(a);
		for (const path of ["/alliance/ban", "/alliance/unban", "/alliance/give-admin"]) {
			for (const body of [{}, { bannedUserId: "five", unbannedUserId: "five", promotedUserId: "five" }, { bannedUserId: 0, unbannedUserId: -1, promotedUserId: "0" }]) {
				const res = await a.post(path).send(body);
				expect(res.status, path).toBe(400);
				expect(res.body, path).toEqual({ error: "Bad Request", status: 400 });
			}
		}
		expect(await prisma.bannedUser.count({ where: { allianceId: id } })).toBe(0);
		expect(await prisma.user.count({ where: { allianceId: id } })).toBe(1);
	});

	it("a banned user answers 404 No Alliance on GET /alliance afterwards", async () => {
		const { agent: admin } = await signedIn();
		await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const { user: member, agent: m } = await signedIn();
		await joinVia(m, invite);
		expect((await m.get("/alliance")).status).toBe(200);
		await admin.post("/alliance/ban").send({ bannedUserId: member.id });
		expect((await m.get("/alliance")).status).toBe(404);
	});
});

describe("GET /alliance/leaderboard/:mode — membership and cap", () => {
	it("a plain member can read the board (only membership is required)", async () => {
		const { agent: admin } = await signedIn();
		await createAllianceVia(admin);
		const invite = await inviteFor(admin);
		const { agent: m } = await signedIn();
		await joinVia(m, invite);
		for (const mode of ["today", "week", "month", "all-time"]) {
			const res = await m.get(`/alliance/leaderboard/${mode}`);
			expect(res.status).toBe(200);
			expect(res.body).toEqual([]);
		}
	});

	it("caps the board at 50 entries, keeping the highest counts", async () => {
		const { agent: a } = await signedIn();
		const id = await createAllianceVia(a);
		await addMembers(id, 52);
		const members = await prisma.user.findMany({ where: { allianceId: id, allianceRole: "member" }, select: { id: true } });
		expect(members).toHaveLength(52);
		await ensureTile(1002, 1002);
		// Painted after the join timestamps addMembers just wrote.
		const paintedAt = new Date(Date.now() + 60_000);
		const heavy = [members[0]!.id, members[1]!.id];
		const rows = members.map((m, i) => ({ season: 0, tileX: 1002, tileY: 1002, x: i, y: 0, colorId: 5, paintedBy: m.id, paintedAt }));
		for (const [i, userId] of heavy.entries()) {
			rows.push({ season: 0, tileX: 1002, tileY: 1002, x: i, y: 1, colorId: 5, paintedBy: userId, paintedAt });
			rows.push({ season: 0, tileX: 1002, tileY: 1002, x: i, y: 2, colorId: 5, paintedBy: userId, paintedAt });
		}
		await prisma.pixel.createMany({ data: rows });

		const res = await a.get("/alliance/leaderboard/all-time");
		expect(res.status).toBe(200);
		expect(res.body).toHaveLength(50);
		const counts = res.body.map((e: { userId: number; pixelsPainted: number }) => [e.userId, e.pixelsPainted]) as [number, number][];
		expect(new Set(counts.slice(0, 2).map(([userId]) => userId))).toEqual(new Set(heavy));
		expect(counts.slice(0, 2).map(([, n]) => n)).toEqual([3, 3]);
		expect(counts.slice(2).every(([, n]) => n === 1)).toBe(true);
	});
});
