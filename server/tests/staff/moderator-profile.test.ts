import { beforeAll, describe, expect, it } from "vitest";
import type TestAgent from "supertest/lib/agent.js";
import { agent } from "../helpers/app.js";
import { createUser, DAY_MS, liveProbe, paintPixels, prisma, setupDb, staffAgent, UserRole, waitFor, waitForLog } from "./helpers.js";

const SUSPENSION_EVENT = "event: suspension\ndata: {}\n\n";
const HOUR_MS = 60 * 60 * 1000;

describe("routes/moderator — profile moderation and punish", () => {
	let mod: TestAgent;
	let modUser: Awaited<ReturnType<typeof createUser>>;
	let admin: TestAgent;
	let adminUser: Awaited<ReturnType<typeof createUser>>;
	let player: TestAgent;

	beforeAll(async () => {
		await setupDb();
		({ agent: mod, user: modUser } = await staffAgent(UserRole.Moderator, { name: "pf_mod" }));
		({ agent: admin, user: adminUser } = await staffAgent(UserRole.Admin, { name: "pf_admin" }));
		({ agent: player } = await staffAgent(UserRole.User, { name: "pf_player" }));
	});

	describe("GET /moderator/users/profile", () => {
		it("is staff-only and validates userId", async () => {
			expect((await (await agent()).get("/moderator/users/profile?userId=1")).status).toBe(401);
			expect((await player.get("/moderator/users/profile?userId=1")).status).toBe(403);
			for (const query of ["", "?userId=0", "?userId=abc", "?userId=-2"]) {
				expect((await mod.get(`/moderator/users/profile${query}`)).body).toEqual({ error: "Bad Request", status: 400 });
			}
			expect((await mod.get("/moderator/users/profile?userId=999999")).body).toEqual({ error: "User not found", status: 404 });
		});

		it("shows the profile with the full picture history, deleted ones flagged", async () => {
			const user = await createUser({ name: "pf_subject", banned: true });
			await prisma.user.update({ where: { id: user.id }, data: { nickname: "Subject", picture: "https://x.test/2.png", timeoutUntil: new Date(Date.now() + DAY_MS) } });
			const p1 = await prisma.profilePicture.create({ data: { userId: user.id, url: "https://x.test/1.png", deletedAt: new Date(), deletedBy: modUser.id } });
			const p2 = await prisma.profilePicture.create({ data: { userId: user.id, url: "https://x.test/2.png" } });
			const res = await mod.get(`/moderator/users/profile?userId=${user.id}`);
			expect(res.status).toBe(200);
			expect(res.body).toEqual({
				userId: user.id,
				loginName: "pf_subject",
				nickname: "Subject",
				displayName: "Subject",
				picture: "https://x.test/2.png",
				banned: true,
				timedOut: true,
				role: "user",
				pictures: [
					{ id: p2.id, url: "https://x.test/2.png", deleted: false },
					{ id: p1.id, url: "https://x.test/1.png", deleted: true }
				]
			});
		});

		it("falls back to the login name and reports no timeout for a clean account", async () => {
			const user = await createUser({ name: "pf_clean" });
			const res = await mod.get(`/moderator/users/profile?userId=${user.id}`);
			expect(res.body).toMatchObject({ nickname: null, displayName: "pf_clean", picture: null, banned: false, timedOut: false, pictures: [] });
		});
	});

	describe("POST /moderator/users/pfp/delete", () => {
		it("answers 404 for a missing, zero or unknown picture id", async () => {
			for (const body of [{}, { pictureId: 0 }, { pictureId: "abc" }, { pictureId: 999_999 }]) {
				expect((await mod.post("/moderator/users/pfp/delete").send(body)).body).toEqual({ error: "Picture not found", status: 404 });
			}
		});

		it("soft-deletes the picture and clears it from the profile when it is the current one", async () => {
			const user = await createUser({ name: "pf_del_current" });
			await prisma.user.update({ where: { id: user.id }, data: { picture: "https://x.test/cur.png" } });
			const picture = await prisma.profilePicture.create({ data: { userId: user.id, url: "https://x.test/cur.png" } });
			const res = await mod.post("/moderator/users/pfp/delete").send({ pictureId: String(picture.id) });
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ success: true });
			const row = await prisma.profilePicture.findUnique({ where: { id: picture.id } });
			expect(row!.deletedAt).toBeInstanceOf(Date);
			expect(row!.deletedBy).toBe(modUser.id);
			expect((await prisma.user.findUnique({ where: { id: user.id } }))!.picture).toBeNull();
			const log = await waitForLog("pfp-delete", { targetUserId: user.id });
			expect(log.actorId).toBe(modUser.id);
			expect(JSON.parse(log.details)).toEqual({ pictureId: picture.id });
		});

		it("keeps the profile picture when a different saved picture is deleted", async () => {
			const user = await createUser({ name: "pf_del_other" });
			await prisma.user.update({ where: { id: user.id }, data: { picture: "https://x.test/keep.png" } });
			const picture = await prisma.profilePicture.create({ data: { userId: user.id, url: "https://x.test/old.png" } });
			await mod.post("/moderator/users/pfp/delete").send({ pictureId: picture.id });
			expect((await prisma.user.findUnique({ where: { id: user.id } }))!.picture).toBe("https://x.test/keep.png");
		});
	});

	describe("POST /moderator/users/pfp/restore", () => {
		it("answers 404 for unknown pictures", async () => {
			expect((await mod.post("/moderator/users/pfp/restore").send({ pictureId: 999_999 })).body).toEqual({ error: "Picture not found", status: 404 });
			expect((await mod.post("/moderator/users/pfp/restore").send({})).status).toBe(404);
		});

		it("clears the soft-delete without re-equipping the picture", async () => {
			const user = await createUser({ name: "pf_restore" });
			const picture = await prisma.profilePicture.create({ data: { userId: user.id, url: "https://x.test/r.png", deletedAt: new Date(), deletedBy: modUser.id } });
			const res = await mod.post("/moderator/users/pfp/restore").send({ pictureId: picture.id });
			expect(res.body).toEqual({ success: true });
			const row = await prisma.profilePicture.findUnique({ where: { id: picture.id } });
			expect(row!.deletedAt).toBeNull();
			expect(row!.deletedBy).toBeNull();
			expect((await prisma.user.findUnique({ where: { id: user.id } }))!.picture).toBeNull();
			const log = await waitForLog("pfp-restore", { targetUserId: user.id });
			expect(JSON.parse(log.details)).toEqual({ pictureId: picture.id });
		});
	});

	describe("POST /moderator/users/reset-pfp", () => {
		it("answers 404 for a missing or unknown user", async () => {
			expect((await mod.post("/moderator/users/reset-pfp").send({})).body).toEqual({ error: "User not found", status: 404 });
			expect((await mod.post("/moderator/users/reset-pfp").send({ userId: 999_999 })).status).toBe(404);
		});

		it("clears the current picture and logs it (saved pictures untouched, no refund)", async () => {
			const user = await createUser({ name: "pf_reset_pfp", droplets: 5 });
			await prisma.user.update({ where: { id: user.id }, data: { picture: "https://x.test/p.png" } });
			const picture = await prisma.profilePicture.create({ data: { userId: user.id, url: "https://x.test/p.png" } });
			const res = await mod.post("/moderator/users/reset-pfp").send({ userId: user.id });
			expect(res.body).toEqual({ success: true });
			const row = await prisma.user.findUnique({ where: { id: user.id } });
			expect(row!.picture).toBeNull();
			expect(row!.droplets).toBe(5);
			expect((await prisma.profilePicture.findUnique({ where: { id: picture.id } }))!.deletedAt).toBeNull();
			const log = await waitForLog("pfp-reset", { targetUserId: user.id });
			expect(JSON.parse(log.details)).toEqual({});
		});
	});

	describe("POST /moderator/users/reset-name", () => {
		it("answers 404 for a missing or unknown user", async () => {
			expect((await mod.post("/moderator/users/reset-name").send({ userId: 0 })).body).toEqual({ error: "User not found", status: 404 });
		});

		it("sets the nickname to user<id> and logs the previous display name", async () => {
			const user = await createUser({ name: "pf_reset_name" });
			await prisma.user.update({ where: { id: user.id }, data: { nickname: "Rude Name" } });
			const res = await mod.post("/moderator/users/reset-name").send({ userId: user.id });
			expect(res.body).toEqual({ success: true, name: `user${user.id}` });
			const row = await prisma.user.findUnique({ where: { id: user.id } });
			expect(row!.nickname).toBe(`user${user.id}`);
			expect(row!.name).toBe("pf_reset_name");
			const log = await waitForLog("name-reset", { targetUserId: user.id });
			expect(JSON.parse(log.details)).toEqual({ from: "Rude Name", to: `user${user.id}` });
		});

		it("logs the login name as 'from' when no nickname was set", async () => {
			const user = await createUser({ name: "pf_no_nick" });
			await mod.post("/moderator/users/reset-name").send({ userId: user.id });
			const log = await waitForLog("name-reset", { targetUserId: user.id });
			expect(JSON.parse(log.details).from).toBe("pf_no_nick");
		});
	});

	describe("POST /moderator/users/punish", () => {
		it("validates userId and action", async () => {
			for (const body of [{}, { userId: 0, action: "ban" }, { userId: 5, action: "kick" }, { userId: 5 }, { userId: "abc", action: "ban" }]) {
				expect((await mod.post("/moderator/users/punish").send(body)).body).toEqual({ error: "Bad Request", status: 400 });
			}
		});

		it("answers 404 for an unknown user", async () => {
			expect((await mod.post("/moderator/users/punish").send({ userId: 999_999, action: "ban" })).body).toEqual({ error: "User not found", status: 404 });
		});

		it("never punishes administrators", async () => {
			const target = await createUser({ role: UserRole.Admin });
			expect((await admin.post("/moderator/users/punish").send({ userId: target.id, action: "ban" })).body).toEqual({ error: "Administrators cannot be banned or timed out", status: 403 });
			expect((await mod.post("/moderator/users/punish").send({ userId: target.id, action: "timeout" })).status).toBe(403);
			expect((await prisma.user.findUnique({ where: { id: target.id } }))!.banned).toBe(false);
		});

		it("lets only admins punish moderators", async () => {
			const target = await createUser({ role: UserRole.Moderator });
			expect((await mod.post("/moderator/users/punish").send({ userId: target.id, action: "timeout" })).body).toEqual({ error: "Only admins can punish staff", status: 403 });
			const res = await admin.post("/moderator/users/punish").send({ userId: target.id, action: "timeout" });
			expect(res.body).toEqual({ success: true });
			expect((await prisma.user.findUnique({ where: { id: target.id } }))!.timeoutUntil.getTime()).toBeGreaterThan(Date.now());
			await waitForLog("timeout", { targetUserId: target.id, actorId: adminUser.id });
		});

		it("timeout: 3 days, default reason, logged with the day count", async () => {
			const target = await createUser();
			const before = Date.now();
			const res = await mod.post("/moderator/users/punish").send({ userId: String(target.id), action: "timeout" });
			expect(res.body).toEqual({ success: true });
			const row = await prisma.user.findUnique({ where: { id: target.id } });
			// setDate(+3) counts LOCAL days: across a DST switch the span is 3 days ± 1 hour.
			expect(row!.timeoutUntil.getTime()).toBeGreaterThanOrEqual(before + 3 * DAY_MS - HOUR_MS - 60_000);
			expect(row!.timeoutUntil.getTime()).toBeLessThanOrEqual(Date.now() + 3 * DAY_MS + HOUR_MS + 60_000);
			expect(row!.banned).toBe(false);
			expect(row!.suspendedAt).toBeInstanceOf(Date);
			const log = await waitForLog("timeout", { targetUserId: target.id });
			expect(log.actorId).toBe(modUser.id);
			expect(JSON.parse(log.details)).toEqual({ reason: "inappropriate-content", days: 3 });
		});

		it("timeout: extending an active timeout keeps the original suspension marker", async () => {
			const target = await createUser();
			const marker = new Date("2026-02-02T00:00:00Z");
			await prisma.user.update({ where: { id: target.id }, data: { timeoutUntil: new Date(Date.now() + DAY_MS), suspendedAt: marker } });
			expect((await mod.post("/moderator/users/punish").send({ userId: target.id, action: "timeout" })).body).toEqual({ success: true });
			const row = await prisma.user.findUnique({ where: { id: target.id } });
			expect(row!.suspendedAt).toEqual(marker);
			expect(row!.timeoutUntil.getTime()).toBeGreaterThan(Date.now() + 2 * DAY_MS);
			await waitForLog("timeout", { targetUserId: target.id });
		});

		it("timeout: a banned user keeps the ban's suspension marker too", async () => {
			const target = await createUser({ banned: true });
			const marker = new Date("2026-03-03T00:00:00Z");
			await prisma.user.update({ where: { id: target.id }, data: { suspendedAt: marker } });
			await mod.post("/moderator/users/punish").send({ userId: target.id, action: "timeout" });
			const row = await prisma.user.findUnique({ where: { id: target.id } });
			expect(row!.suspendedAt).toEqual(marker);
			expect(row!.banned).toBe(true);
			expect(row!.timeoutUntil.getTime()).toBeGreaterThan(Date.now());
			await waitForLog("timeout", { targetUserId: target.id });
		});

		it("signals the target's open live streams with 'suspension' on timeout and on ban", async () => {
			const target = await createUser();
			const probe = liveProbe(target.id);
			await mod.post("/moderator/users/punish").send({ userId: target.id, action: "timeout" });
			expect(probe.chunks.filter(c => c === SUSPENSION_EVENT)).toHaveLength(1);
			await mod.post("/moderator/users/punish").send({ userId: target.id, action: "ban" });
			expect(probe.chunks.filter(c => c === SUSPENSION_EVENT)).toHaveLength(2);
			probe.close();
			await waitForLog("ban", { targetUserId: target.id });
			await waitForLog("timeout", { targetUserId: target.id });
		});

		it("ban: bans with the given reason, logs it and wipes pixels in the background", async () => {
			const target = await createUser({ pixelsPainted: 1 });
			await paintPixels({ userId: target.id, tileX: 3, tileY: 3, pixels: [{ x: 1, y: 1 }] });
			const res = await mod.post("/moderator/users/punish").send({ userId: target.id, action: "ban", reason: "bot", opId: "punish-ban-op-1" });
			expect(res.body).toEqual({ success: true });
			const row = await prisma.user.findUnique({ where: { id: target.id } });
			expect(row).toMatchObject({ banned: true, suspensionReason: "bot" });
			expect(row!.suspendedAt).toBeInstanceOf(Date);
			const log = await waitForLog("ban", { targetUserId: target.id });
			expect(log.actorId).toBe(modUser.id);
			expect(JSON.parse(log.details)).toEqual({ reason: "bot", viaIpCascade: false });
			const progress = await waitFor(async () => {
				const p = await mod.get("/moderator/pixels/progress?opId=punish-ban-op-1");
				return p.body.finished ? p.body : null;
			});
			expect(progress).toEqual({ done: 1, total: 1, finished: true });
			expect(await prisma.deletedPixel.count({ where: { paintedBy: target.id, cause: "ban" } })).toBe(1);
			await waitForLog("wipe-user", { targetUserId: target.id });
		});


		it("answers 400 for a reason outside BanReason; an absent reason defaults to inappropriate-content (Batch 3, B1-13)", async () => {
			const target = await createUser();
			for (const reason of [42, "because-i-said-so", ""]) {
				const res = await mod.post("/moderator/users/punish").send({ userId: target.id, action: "ban", reason });
				expect(res.status, String(reason)).toBe(400);
				expect(res.body).toEqual({ error: "Invalid ban reason", status: 400 });
			}
			expect((await prisma.user.findUnique({ where: { id: target.id } }))!.banned).toBe(false);
			await mod.post("/moderator/users/punish").send({ userId: target.id, action: "ban" });
			expect((await prisma.user.findUnique({ where: { id: target.id } }))!.suspensionReason).toBe("inappropriate-content");
			await waitForLog("ban", { targetUserId: target.id });
		});

		it("re-banning an already banned user keeps the suspension marker and logs nothing new", async () => {
			const target = await createUser({ banned: true });
			const marker = new Date("2026-01-01T00:00:00Z");
			await prisma.user.update({ where: { id: target.id }, data: { suspendedAt: marker, suspensionReason: "old" } });
			expect((await mod.post("/moderator/users/punish").send({ userId: target.id, action: "ban", reason: "other" })).body).toEqual({ success: true });
			const row = await prisma.user.findUnique({ where: { id: target.id } });
			expect(row!.suspendedAt).toEqual(marker);
			expect(row!.suspensionReason).toBe("other");
			expect(await prisma.moderationLog.count({ where: { action: "ban", targetUserId: target.id } })).toBe(0);
		});
	});
});
