import { EventEmitter } from "node:events";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type TestAgent from "supertest/lib/agent.js";
import type { Request, Response } from "@tinyhttp/app";
import { agent } from "../helpers/app.js";
import { login } from "../helpers/session.js";
import { subscribeLive } from "../../src/services/live.js";
import { UserService } from "../../src/services/user.js";
import { createTicket, createUser, DAY_MS, prisma, setupDb, staffAgent, UserRole, waitFor, waitForLog } from "./helpers.js";

const HOUR = 60 * 60 * 1000;

async function signedIn(input: Parameters<typeof createUser>[0] = {}) {
	const user = await createUser(input);
	const a = await agent();
	await login(a, user.name, user.password);
	return { agent: a, user };
}

async function bannedPlayer(input: { suspendedAt?: Date | null; reason?: string; name?: string } = {}) {
	const { agent: a, user } = await signedIn({ ...(input.name ? { name: input.name } : {}), banned: true });
	await prisma.user.update({
		where: { id: user.id },
		data: { suspensionReason: input.reason ?? "griefing", suspendedAt: input.suspendedAt === undefined ? new Date() : input.suspendedAt }
	});
	return { agent: a, user };
}

async function createAppeal(input: { userId: number; status?: string; createdAt?: Date; suspension?: string; reviewedById?: number | null; reviewNote?: string | null; reviewedAt?: Date | null; claimedById?: number | null; claimedAt?: Date | null }) {
	return prisma.appeal.create({
		data: {
			userId: input.userId,
			suspension: input.suspension ?? "ban",
			suspensionReason: "griefing",
			message: "Please let me back in, it will not happen again.",
			status: input.status ?? "pending",
			...(input.createdAt ? { createdAt: input.createdAt } : {}),
			reviewedById: input.reviewedById ?? null,
			reviewNote: input.reviewNote ?? null,
			reviewedAt: input.reviewedAt ?? null,
			claimedById: input.claimedById ?? null,
			claimedAt: input.claimedAt ?? null
		}
	});
}

/**
 * A fake SSE subscriber so emitToStaff() is observable in-process. The
 * account must really be staff: every staff signal re-reads it (Batch 4, B-21).
 */
function staffStream(staffUserId: number) {
	const req = new EventEmitter();
	const chunks: string[] = [];
	const res = Object.assign(new EventEmitter(), {
		statusCode: 0,
		setHeader() { return res; },
		write(chunk: string) { chunks.push(chunk); return true; },
		end() { return res; }
	});
	subscribeLive(req as unknown as Request, res as unknown as Response, staffUserId, true);
	return { chunks, close: () => req.emit("close") };
}

describe("appeals", () => {
	beforeAll(async () => {
		await setupDb();
	});

	describe("GET /appeal/eligibility", () => {
		it("requires a session", async () => {
			expect((await (await agent()).get("/appeal/eligibility")).status).toBe(401);
		});

		it("refuses players who are not suspended", async () => {
			const { agent: a } = await signedIn();
			const res = await a.get("/appeal/eligibility");
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ canAppeal: false, reason: "Your account is not suspended" });
		});

		it("treats an expired timeout as not suspended", async () => {
			const { agent: a, user } = await signedIn();
			await prisma.user.update({ where: { id: user.id }, data: { timeoutUntil: new Date(Date.now() - 1000) } });
			expect((await a.get("/appeal/eligibility")).body).toEqual({ canAppeal: false, reason: "Your account is not suspended" });
		});

		it("lets a banned player with no appeals appeal", async () => {
			const { agent: a } = await bannedPlayer();
			expect((await a.get("/appeal/eligibility")).body).toEqual({ canAppeal: true });
		});

		it("lets a timed-out player appeal", async () => {
			const { agent: a, user } = await signedIn();
			await prisma.user.update({ where: { id: user.id }, data: { timeoutUntil: new Date(Date.now() + HOUR) } });
			expect((await a.get("/appeal/eligibility")).body).toEqual({ canAppeal: true });
		});

		it("blocks while an appeal is pending", async () => {
			const { agent: a, user } = await bannedPlayer();
			const appeal = await createAppeal({ userId: user.id });
			expect((await a.get("/appeal/eligibility")).body).toEqual({
				canAppeal: false,
				reason: "You already have a pending appeal",
				lastAppealAt: appeal.createdAt.toISOString()
			});
		});

		it("makes a rejection final for the current suspension", async () => {
			const { agent: a, user } = await bannedPlayer({ suspendedAt: new Date(Date.now() - HOUR) });
			const appeal = await createAppeal({ userId: user.id, status: "rejected" });
			expect((await a.get("/appeal/eligibility")).body).toEqual({
				canAppeal: false,
				reason: "Your appeal for this suspension was rejected. That decision is final — you get one appeal per suspension.",
				lastAppealAt: appeal.createdAt.toISOString()
			});
		});

		it("blocks a second appeal for the same suspension even after an approval", async () => {
			// Approved but still banned (e.g. banned again without a new marker).
			const { agent: a, user } = await bannedPlayer({ suspendedAt: new Date(Date.now() - HOUR) });
			await createAppeal({ userId: user.id, status: "approved" });
			expect((await a.get("/appeal/eligibility")).body).toMatchObject({ canAppeal: false, reason: "You have already appealed this suspension." });
		});

		it("allows a fresh appeal when the last one predates the current suspension", async () => {
			const { agent: a, user } = await bannedPlayer({ suspendedAt: new Date() });
			await createAppeal({ userId: user.id, status: "rejected", createdAt: new Date(Date.now() - DAY_MS) });
			expect((await a.get("/appeal/eligibility")).body).toEqual({ canAppeal: true });
		});

		it("counts any earlier appeal against a suspension that has no start marker (strict reading)", async () => {
			const { agent: a, user } = await bannedPlayer({ suspendedAt: null });
			await createAppeal({ userId: user.id, status: "approved", createdAt: new Date(Date.now() - 30 * DAY_MS) });
			expect((await a.get("/appeal/eligibility")).body).toMatchObject({ canAppeal: false, reason: "You have already appealed this suspension." });
		});

		it("still blocks on a pending appeal that predates the current suspension", async () => {
			const { agent: a, user } = await bannedPlayer({ suspendedAt: new Date() });
			await createAppeal({ userId: user.id, status: "pending", createdAt: new Date(Date.now() - DAY_MS) });
			expect((await a.get("/appeal/eligibility")).body).toMatchObject({ canAppeal: false, reason: "You already have a pending appeal" });
		});
	});

	describe("POST /appeal", () => {
		it("requires a session", async () => {
			expect((await (await agent()).post("/appeal").send({ message: "x".repeat(20) })).status).toBe(401);
		});

		it("validates the message length (10–2000 after trimming)", async () => {
			const { agent: a } = await bannedPlayer();
			for (const message of [undefined, 42, "short", "  nine ch  ", "x".repeat(2001)]) {
				const res = await a.post("/appeal").send({ message });
				expect(res.status).toBe(400);
				expect(res.body).toEqual({ error: "Appeals must be 10–2000 characters", status: 400 });
			}
		});

		it("refuses ineligible players with the eligibility reason", async () => {
			const { agent: a } = await signedIn();
			const res = await a.post("/appeal").send({ message: "I did nothing wrong, honest." });
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Your account is not suspended", status: 400 });
		});

		it("creates a ban appeal, answers the serialized row and pings staff streams", async () => {
			const stream = staffStream((await createUser({ role: UserRole.Moderator })).id);
			const { agent: a, user } = await bannedPlayer({ reason: "hate-speech" });
			const res = await a.post("/appeal").send({ message: "  I promise to behave from now on.  " });
			expect(res.status).toBe(200);
			const row = await prisma.appeal.findFirst({ where: { userId: user.id } });
			expect(row).toMatchObject({ suspension: "ban", suspensionReason: "hate-speech", message: "I promise to behave from now on.", status: "pending", reviewedById: null });
			expect(res.body).toEqual({
				id: row!.id,
				userId: user.id,
				userName: user.name,
				suspension: "ban",
				suspensionReason: "hate-speech",
				message: "I promise to behave from now on.",
				status: "pending",
				createdAt: row!.createdAt.toISOString()
			});
			await waitFor(async () => stream.chunks.includes("event: appeal\ndata: {}\n\n"), { label: "staff appeal signal" });
			stream.close();
		});

		it("records a timeout appeal for timed-out players", async () => {
			const { agent: a, user } = await signedIn();
			await prisma.user.update({ where: { id: user.id }, data: { timeoutUntil: new Date(Date.now() + HOUR), suspensionReason: null } });
			const res = await a.post("/appeal").send({ message: "Timeout appeal message here." });
			expect(res.status).toBe(200);
			expect(res.body).toMatchObject({ suspension: "timeout", suspensionReason: null });
		});

		it("refuses a second appeal while the first is pending", async () => {
			const { agent: a } = await bannedPlayer();
			expect((await a.post("/appeal").send({ message: "First appeal message text." })).status).toBe(200);
			const res = await a.post("/appeal").send({ message: "Second appeal message text." });
			expect(res.body).toEqual({ error: "You already have a pending appeal", status: 400 });
		});
	});

	describe("GET /appeal/mine", () => {
		it("lists only the caller's appeals, newest first, without ticket data", async () => {
			const { agent: a, user } = await bannedPlayer();
			const other = await createUser();
			await createAppeal({ userId: other.id });
			const old = await createAppeal({ userId: user.id, status: "rejected", createdAt: new Date(Date.now() - DAY_MS) });
			const fresh = await createAppeal({ userId: user.id });
			const res = await a.get("/appeal/mine");
			expect(res.status).toBe(200);
			expect(res.body.map((r: { id: string }) => r.id)).toEqual([fresh.id, old.id]);
			expect(res.body[0]).not.toHaveProperty("ticket");
		});

		it("returns an empty list for a player with no appeals", async () => {
			const { agent: a } = await signedIn();
			expect((await a.get("/appeal/mine")).body).toEqual([]);
		});
	});

	describe("staff listing", () => {
		let mod: TestAgent;
		let modUser: Awaited<ReturnType<typeof createUser>>;

		beforeAll(async () => {
			await prisma.appeal.deleteMany();
			({ agent: mod, user: modUser } = await staffAgent(UserRole.Moderator, { name: "appeal_mod" }));
			await prisma.user.update({ where: { id: modUser.id }, data: { nickname: "ModNick" } });
		});

		it("is staff-only", async () => {
			expect((await (await agent()).get("/appeal")).status).toBe(401);
			const { agent: player } = await signedIn();
			expect((await player.get("/appeal")).status).toBe(403);
			expect((await player.get("/appeal/pending-count")).status).toBe(403);
			expect((await player.post("/appeal/claim")).status).toBe(403);
			expect((await player.post("/appeal/x/resolve").send({ decision: "approved" })).status).toBe(403);
		});

		it("lists pending appeals oldest first with the causing ticket and reviewer info", async () => {
			const appellant = await createUser({ name: "appellant_1" });
			await prisma.user.update({ where: { id: appellant.id }, data: { nickname: "Appy" } });
			const reporter = await createUser();
			// Older ignore ticket must not win; the newest ban/timeout resolution does.
			await createTicket({ userId: reporter.id, reportedUserId: appellant.id, resolution: "ignore", moderatorUserId: modUser.id });
			const ticket = await createTicket({ userId: reporter.id, reportedUserId: appellant.id, resolution: "ban", reason: "bot", moderatorUserId: modUser.id, latitude: 1.5, longitude: 2.5, zoom: 9 });
			const older = await createAppeal({ userId: appellant.id, createdAt: new Date(Date.now() - HOUR) });
			const noTicket = await createUser({ name: "appellant_2" });
			const newer = await createAppeal({ userId: noTicket.id, suspension: "timeout" });
			await createAppeal({ userId: noTicket.id, status: "rejected", createdAt: new Date(Date.now() - DAY_MS), reviewedById: modUser.id, reviewedAt: new Date(), reviewNote: "no" });

			const res = await mod.get("/appeal");
			expect(res.status).toBe(200);
			expect(res.body.map((r: { id: string }) => r.id)).toEqual([older.id, newer.id]);
			expect(res.body[0]).toEqual({
				id: older.id,
				userId: appellant.id,
				userName: "Appy",
				suspension: "ban",
				suspensionReason: "griefing",
				message: "Please let me back in, it will not happen again.",
				status: "pending",
				createdAt: older.createdAt.toISOString(),
				ticket: {
					id: ticket.id,
					reason: "bot",
					resolution: "ban",
					moderatorName: "ModNick",
					resolvedAt: ticket.updatedAt.toISOString(),
					latitude: 1.5,
					longitude: 2.5,
					zoom: 9
				}
			});
			expect(res.body[1].ticket).toBeNull();
			expect(res.body[1]).not.toHaveProperty("reviewedById");

			const rejected = await mod.get("/appeal?status=rejected");
			expect(rejected.body).toHaveLength(1);
			expect(rejected.body[0]).toMatchObject({ status: "rejected", reviewedById: modUser.id, reviewedByName: "ModNick", reviewNote: "no" });
			expect(typeof rejected.body[0].reviewedAt).toBe("string");
		});

		it("lists everything newest first with status=all", async () => {
			const res = await mod.get("/appeal?status=all");
			expect(res.body).toHaveLength(3);
			const times = res.body.map((r: { createdAt: string }) => new Date(r.createdAt).getTime());
			expect([...times].sort((x, y) => y - x)).toEqual(times);
		});

		it("returns nothing for an unknown status", async () => {
			expect((await mod.get("/appeal?status=bogus")).body).toEqual([]);
		});

		it("counts pending appeals", async () => {
			expect((await mod.get("/appeal/pending-count")).body).toEqual({ count: 2 });
		});

		it("lets global moderators and admins through", async () => {
			const { agent: gm } = await staffAgent(UserRole.GlobalModerator);
			expect((await gm.get("/appeal/pending-count")).status).toBe(200);
			const { agent: admin } = await staffAgent(UserRole.Admin);
			expect((await admin.get("/appeal/pending-count")).status).toBe(200);
		});

		it("refuses a session whose account was since marked 'deleted' (Batch 3, BUG-14; 401 since audit X-1: authMiddleware refuses blocked roles)", async () => {
			const { agent: a, user } = await signedIn();
			await prisma.user.update({ where: { id: user.id }, data: { role: UserRole.Deleted } });
			expect((await a.get("/appeal/pending-count")).status).toBe(401);
		});

	});

	describe("POST /appeal/claim", () => {
		let mod: TestAgent;
		let modUser: Awaited<ReturnType<typeof createUser>>;
		let other: TestAgent;
		let otherUser: Awaited<ReturnType<typeof createUser>>;
		const pending: string[] = [];

		beforeAll(async () => {
			await prisma.appeal.deleteMany();
			({ agent: mod, user: modUser } = await staffAgent(UserRole.Moderator));
			({ agent: other, user: otherUser } = await staffAgent(UserRole.Moderator));
			for (let i = 0; i < 4; i++) {
				const user = await createUser();
				const row = await createAppeal({ userId: user.id, createdAt: new Date(Date.now() - (10 - i) * HOUR) });
				pending.push(row.id);
			}
			const resolvedUser = await createUser();
			await createAppeal({ userId: resolvedUser.id, status: "approved", createdAt: new Date(Date.now() - 20 * HOUR) });
		});

		it("claims the oldest pending appeal by default and stamps the claim", async () => {
			const res = await mod.post("/appeal/claim").send({});
			expect(res.status).toBe(200);
			expect(res.body.claimed.map((r: { id: string }) => r.id)).toEqual([pending[0]]);
			expect(res.body.claimed[0]).toHaveProperty("ticket", null);
			const row = await prisma.appeal.findUnique({ where: { id: pending[0]! } });
			expect(row!.claimedById).toBe(modUser.id);
			expect(row!.claimedAt).toBeInstanceOf(Date);
		});

		it("re-claims the caller's own fresh claims plus more unclaimed ones, clamped to 1..10", async () => {
			const res = await mod.post("/appeal/claim").send({ count: 2 });
			expect(res.body.claimed.map((r: { id: string }) => r.id)).toEqual([pending[0], pending[1]]);
			expect((await mod.post("/appeal/claim").send({ count: 0 })).body.claimed).toHaveLength(1);
			expect((await mod.post("/appeal/claim").send({ count: "abc" })).body.claimed).toHaveLength(1);
			expect((await mod.post("/appeal/claim").send({ count: 50 })).body.claimed).toHaveLength(4);
		});

		it("skips appeals freshly claimed by someone else, but takes stale (15 min) claims", async () => {
			const res = await other.post("/appeal/claim").send({ count: 10 });
			expect(res.body.claimed).toEqual([]);
			await prisma.appeal.update({ where: { id: pending[2]! }, data: { claimedAt: new Date(Date.now() - 16 * 60 * 1000) } });
			const retry = await other.post("/appeal/claim").send({ count: 10 });
			expect(retry.body.claimed.map((r: { id: string }) => r.id)).toEqual([pending[2]]);
			expect((await prisma.appeal.findUnique({ where: { id: pending[2]! } }))!.claimedById).toBe(otherUser.id);
		});
	});

	describe("POST /appeal/:id/resolve", () => {
		let mod: TestAgent;
		let modUser: Awaited<ReturnType<typeof createUser>>;

		beforeAll(async () => {
			({ agent: mod, user: modUser } = await staffAgent(UserRole.Moderator));
			await prisma.user.update({ where: { id: modUser.id }, data: { nickname: "Resolver" } });
		});

		it("validates the decision", async () => {
			for (const decision of [undefined, "approve", "APPROVED", 1]) {
				const res = await mod.post("/appeal/whatever/resolve").send({ decision });
				expect(res.body).toEqual({ error: "Bad Request", status: 400 });
			}
		});

		it("answers 404 for an unknown appeal", async () => {
			expect((await mod.post("/appeal/nope/resolve").send({ decision: "approved" })).body).toEqual({ error: "Appeal not found", status: 404 });
		});

		it("answers 409 once an appeal is resolved", async () => {
			const user = await createUser();
			const appeal = await createAppeal({ userId: user.id, status: "rejected" });
			expect((await mod.post(`/appeal/${appeal.id}/resolve`).send({ decision: "approved" })).body).toEqual({ error: "This appeal is already resolved", status: 409 });
		});

		it("approving lifts the ban, notifies the player and logs the decision", async () => {
			const player = await createUser({ banned: true });
			await prisma.user.update({ where: { id: player.id }, data: { suspensionReason: "griefing", suspendedAt: new Date() } });
			const appeal = await createAppeal({ userId: player.id });
			const res = await mod.post(`/appeal/${appeal.id}/resolve`).send({ decision: "approved", reviewNote: "  Second chance.  " });
			expect(res.status).toBe(200);
			const row = await prisma.appeal.findUnique({ where: { id: appeal.id } });
			expect(row).toMatchObject({ status: "approved", reviewedById: modUser.id, reviewNote: "Second chance." });
			expect(row!.reviewedAt).toBeInstanceOf(Date);
			expect(res.body).toEqual({
				id: appeal.id,
				userId: player.id,
				userName: player.name,
				suspension: "ban",
				suspensionReason: "griefing",
				message: appeal.message,
				status: "approved",
				createdAt: appeal.createdAt.toISOString(),
				reviewedById: modUser.id,
				reviewedByName: "Resolver",
				reviewedAt: row!.reviewedAt!.toISOString(),
				reviewNote: "Second chance."
			});
			const user = await prisma.user.findUnique({ where: { id: player.id } });
			expect(user!.banned).toBe(false);
			expect(user!.suspensionReason).toBeNull();
			const notification = await waitFor(() => prisma.notification.findFirst({ where: { userId: player.id, title: "Appeal approved" } }));
			expect(notification).toMatchObject({
				icon: "info",
				sendingUserId: modUser.id,
				message: "Your appeal has been approved and your suspension lifted. Welcome back! Moderator note: Second chance."
			});
			const log = await waitForLog("appeal-approve", { targetUserId: player.id });
			expect(log.actorId).toBe(modUser.id);
			expect(JSON.parse(log.details)).toEqual({ appealId: appeal.id, suspension: "ban", reviewNote: "Second chance." });
			// Lifting the ban is itself audited by the user service.
			await waitForLog("unban", { targetUserId: player.id });
		});

		it("approving lifts an active timeout too", async () => {
			const player = await createUser();
			await prisma.user.update({ where: { id: player.id }, data: { timeoutUntil: new Date(Date.now() + DAY_MS) } });
			const appeal = await createAppeal({ userId: player.id, suspension: "timeout" });
			await mod.post(`/appeal/${appeal.id}/resolve`).send({ decision: "approved" });
			const user = await prisma.user.findUnique({ where: { id: player.id } });
			expect(user!.timeoutUntil.getTime()).toBeLessThanOrEqual(Date.now());
			const notification = await waitFor(() => prisma.notification.findFirst({ where: { userId: player.id, title: "Appeal approved" } }));
			expect(notification!.message).toBe("Your appeal has been approved and your suspension lifted. Welcome back!");
		});

		it("rejecting keeps the suspension, stores a null note for blank input and notifies with the final-decision text", async () => {
			const player = await createUser({ banned: true });
			const appeal = await createAppeal({ userId: player.id });
			const res = await mod.post(`/appeal/${appeal.id}/resolve`).send({ decision: "rejected", reviewNote: "   " });
			expect(res.status).toBe(200);
			expect(res.body).toMatchObject({ status: "rejected", reviewedById: modUser.id });
			expect(res.body).not.toHaveProperty("reviewNote");
			const row = await prisma.appeal.findUnique({ where: { id: appeal.id } });
			expect(row!.reviewNote).toBeNull();
			expect((await prisma.user.findUnique({ where: { id: player.id } }))!.banned).toBe(true);
			const notification = await waitFor(() => prisma.notification.findFirst({ where: { userId: player.id, title: "Appeal rejected" } }));
			expect(notification).toMatchObject({
				icon: "moderation",
				message: "Your appeal has been reviewed and rejected. This decision is final — you get one appeal per suspension."
			});
			const log = await waitForLog("appeal-reject", { targetUserId: player.id });
			expect(JSON.parse(log.details)).toEqual({ appealId: appeal.id, suspension: "ban" });
		});

		it("truncates the review note to 1000 characters and includes it in the rejection message", async () => {
			const player = await createUser({ banned: true });
			const appeal = await createAppeal({ userId: player.id });
			const res = await mod.post(`/appeal/${appeal.id}/resolve`).send({ decision: "rejected", reviewNote: "n".repeat(1500) });
			expect(res.body.reviewNote).toHaveLength(1000);
			const notification = await waitFor(() => prisma.notification.findFirst({ where: { userId: player.id, title: "Appeal rejected" } }));
			expect(notification!.message).toBe(`Your appeal has been reviewed and rejected. Moderator note: ${"n".repeat(1000)} This decision is final — you get one appeal per suspension.`);
		});

		it("ignores a non-string review note", async () => {
			const player = await createUser({ banned: true });
			const appeal = await createAppeal({ userId: player.id });
			const res = await mod.post(`/appeal/${appeal.id}/resolve`).send({ decision: "rejected", reviewNote: 42 });
			expect(res.status).toBe(200);
			expect(res.body).not.toHaveProperty("reviewNote");
		});

		it("approving a player who is no longer suspended just closes the appeal", async () => {
			const player = await createUser();
			const appeal = await createAppeal({ userId: player.id });
			const res = await mod.post(`/appeal/${appeal.id}/resolve`).send({ decision: "approved" });
			expect(res.status).toBe(200);
			expect(await prisma.moderationLog.count({ where: { action: "unban", targetUserId: player.id } })).toBe(0);
			await waitForLog("appeal-approve", { targetUserId: player.id });
		});

		it("approving a timeout appeal after a later ban answers 409 and keeps the ban (Batch 4, B-4, owner decision Q8j)", async () => {
			const player = await createUser();
			await prisma.user.update({ where: { id: player.id }, data: { timeoutUntil: new Date(Date.now() + DAY_MS), suspendedAt: new Date(Date.now() - 2 * HOUR) } });
			const appeal = await createAppeal({ userId: player.id, suspension: "timeout", createdAt: new Date(Date.now() - HOUR) });
			// A ban lands after the appeal was sent.
			await prisma.user.update({ where: { id: player.id }, data: { banned: true, suspensionReason: "bot", suspendedAt: new Date() } });
			const res = await mod.post(`/appeal/${appeal.id}/resolve`).send({ decision: "approved" });
			expect(res.status).toBe(409);
			expect(res.body).toEqual({ error: "The suspension changed after this appeal was sent. Approving it would lift a different suspension.", status: 409 });
			expect((await prisma.user.findUniqueOrThrow({ where: { id: player.id } })).banned).toBe(true);
			expect((await prisma.appeal.findUniqueOrThrow({ where: { id: appeal.id } })).status).toBe("pending");
			// Rejecting the stale appeal still works.
			expect((await mod.post(`/appeal/${appeal.id}/resolve`).send({ decision: "rejected" })).status).toBe(200);
		});

		it("approving an appeal of an earlier suspension after a new one began answers 409 (Batch 4, B-4)", async () => {
			const player = await createUser({ banned: true });
			const appeal = await createAppeal({ userId: player.id, createdAt: new Date(Date.now() - 2 * HOUR) });
			await prisma.user.update({ where: { id: player.id }, data: { suspensionReason: "griefing", suspendedAt: new Date(Date.now() - HOUR) } });
			const res = await mod.post(`/appeal/${appeal.id}/resolve`).send({ decision: "approved" });
			expect(res.status).toBe(409);
			expect((await prisma.user.findUniqueOrThrow({ where: { id: player.id } })).banned).toBe(true);
		});

		it("approving a ban appeal lifts the ban only, not a timeout that came later (Batch 4, B-4)", async () => {
			const player = await createUser({ banned: true });
			await prisma.user.update({ where: { id: player.id }, data: { suspensionReason: "griefing", suspendedAt: new Date(Date.now() - 2 * HOUR) } });
			const appeal = await createAppeal({ userId: player.id, createdAt: new Date(Date.now() - HOUR) });
			await prisma.user.update({ where: { id: player.id }, data: { timeoutUntil: new Date(Date.now() + DAY_MS) } });
			const res = await mod.post(`/appeal/${appeal.id}/resolve`).send({ decision: "approved" });
			expect(res.status).toBe(200);
			const user = await prisma.user.findUniqueOrThrow({ where: { id: player.id } });
			expect(user.banned).toBe(false);
			expect(user.timeoutUntil.getTime()).toBeGreaterThan(Date.now());
		});

		it("a failure while lifting the ban reopens the appeal, so a retry can decide it (Batch 4, B-3)", async () => {
			const player = await createUser({ banned: true });
			await prisma.user.update({ where: { id: player.id }, data: { suspensionReason: "griefing", suspendedAt: new Date(Date.now() - HOUR) } });
			const appeal = await createAppeal({ userId: player.id });
			const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
			const spy = vi.spyOn(UserService.prototype, "ban").mockRejectedValueOnce(new Error("db timeout"));
			try {
				const res = await mod.post(`/appeal/${appeal.id}/resolve`).send({ decision: "approved" });
				expect(res.status).toBe(500);
			} finally {
				spy.mockRestore();
				errorSpy.mockRestore();
			}
			expect(await prisma.appeal.findUniqueOrThrow({ where: { id: appeal.id } })).toMatchObject({ status: "pending", reviewedById: null, reviewedAt: null });
			expect((await prisma.user.findUniqueOrThrow({ where: { id: player.id } })).banned).toBe(true);
			const retry = await mod.post(`/appeal/${appeal.id}/resolve`).send({ decision: "approved" });
			expect(retry.status).toBe(200);
			expect((await prisma.user.findUniqueOrThrow({ where: { id: player.id } })).banned).toBe(false);
		});
	});
});
