import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type TestAgent from "supertest/lib/agent.js";
import { holdCalls, holdCommits } from "../helpers/race.js";
import { login } from "../helpers/session.js";
import { agent } from "../helpers/app.js";
import { TicketService } from "../../src/services/ticket.js";
import { createTicket, createUser, prisma, setupDb, staffAgent, UserRole, waitFor } from "./helpers.js";

/*
 * Parallel staff and alliance writes (audit T-4). Each test holds the
 * requests at the point where the source checks and then writes, so the
 * bad interleaving happens every run instead of by chance. A barrier gives
 * up after 2 s, so a fix that serializes the requests does not hang the test.
 *
 * Correct behavior that the source does not have yet is declared with
 * it.fails (it turns red when the fix lands). What already holds is a
 * plain it. Batch 4 fixed every race of this file; where the fix moved
 * the write (an updateMany, a locked transaction), the barrier moved with
 * it, so both requests still reach the point before the write together.
 */

async function bannedAppellant(name: string) {
	const { agent: a, user } = await staffAgent(UserRole.User, { name, banned: true });
	await prisma.user.update({ where: { id: user.id }, data: { suspensionReason: "griefing", suspendedAt: new Date() } });
	return { agent: a, user };
}

describe("parallel staff and alliance writes", () => {
	let modA: TestAgent;
	let modAUser: Awaited<ReturnType<typeof createUser>>;
	let modB: TestAgent;
	let modBUser: Awaited<ReturnType<typeof createUser>>;

	beforeAll(async () => {
		await setupDb();
		({ agent: modA, user: modAUser } = await staffAgent(UserRole.Moderator, { name: "rc_mod_a" }));
		({ agent: modB, user: modBUser } = await staffAgent(UserRole.Moderator, { name: "rc_mod_b" }));
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe("POST /moderator/set-ticket-status on one ticket", () => {
		async function raceOnTicket(statusA: string, statusB: string) {
			vi.spyOn(console, "error").mockImplementation(() => {});
			const reporter = await createUser();
			const reported = await createUser();
			const ticket = await createTicket({ userId: reporter.id, reportedUserId: reported.id, reason: "griefing" });
			// Both requests pass the "already resolved?" read before either claims the ticket.
			const { gate } = holdCalls(TicketService.prototype, "resolve");
			const [a, b] = await Promise.all([
				modA.post("/moderator/set-ticket-status").send({ ticketId: ticket.id, status: statusA }),
				modB.post("/moderator/set-ticket-status").send({ ticketId: ticket.id, status: statusB })
			]);
			expect(gate.arrived).toBe(2);
			return { a: a!, b: b!, ticket, reported };
		}

		it("only one resolution is applied: one 200, the ticket holds the winner's decision and one audit row", async () => {
			const { a, b, ticket, reported } = await raceOnTicket("ignore", "timeout");
			const statuses = [a.status, b.status];
			expect(statuses.filter(s => s === 200)).toHaveLength(1);
			const winnerIsA = a.status === 200;
			const row = await prisma.ticket.findUniqueOrThrow({ where: { id: ticket.id } });
			expect(row.resolution).toBe(winnerIsA ? "ignore" : "timeout");
			expect(row.moderatorUserId).toBe(winnerIsA ? modAUser.id : modBUser.id);
			const timedOut = (await prisma.user.findUniqueOrThrow({ where: { id: reported.id } })).timeoutUntil.getTime() > Date.now();
			expect(timedOut).toBe(!winnerIsA);
			const logs = await waitFor(async () => {
				const count = await prisma.moderationLog.count({ where: { targetUserId: reported.id, action: { in: ["ticket-ignore", "ticket-timeout"] } } });
				return count > 0 ? count : null;
			});
			expect(logs).toBe(1);
		});

		it("B-19 (fixed in Batch 4): the loser of two parallel resolves gets 409 \"Ticket already resolved\", not 500", async () => {
			const { a, b } = await raceOnTicket("ignore", "ignore");
			expect([a.status, b.status].sort()).toEqual([200, 409]);
			const loser = a.status === 409 ? a : b;
			expect(loser.body).toEqual({ error: "Ticket already resolved", status: 409 });
		});

		it("B-19 (fixed in Batch 4): of two parallel bans with different reasons, the ticket keeps the winner's reason", async () => {
			vi.spyOn(console, "error").mockImplementation(() => {});
			const reporter = await createUser();
			const reported = await createUser();
			const ticket = await createTicket({ userId: reporter.id, reportedUserId: reported.id, reason: "griefing" });
			const { gate } = holdCalls(TicketService.prototype, "resolve");
			const [a, b] = await Promise.all([
				modA.post("/moderator/set-ticket-status").send({ ticketId: ticket.id, status: "ban", assignedReason: "bot" }),
				modB.post("/moderator/set-ticket-status").send({ ticketId: ticket.id, status: "ban", assignedReason: "hate-speech" })
			]);
			expect(gate.arrived).toBe(2);
			expect([a!.status, b!.status].sort()).toEqual([200, 409]);
			const row = await prisma.ticket.findUniqueOrThrow({ where: { id: ticket.id } });
			expect(row.reason).toBe(a!.status === 200 ? "bot" : "hate-speech");
			expect(row.moderatorUserId).toBe(a!.status === 200 ? modAUser.id : modBUser.id);
		});
	});

	describe("appeals", () => {
		it("B-3 (fixed in Batch 4): two parallel resolutions with different decisions: exactly one wins, the other gets 409", async () => {
			const { user } = await bannedAppellant("rc_appeal_resolve");
			const appeal = await prisma.appeal.create({ data: { userId: user.id, suspension: "ban", suspensionReason: "griefing", message: "Please let me back in, it will not happen again." } });
			// Both requests pass the "still pending?" read before either writes the decision.
			const { gate } = holdCalls(prisma.appeal, "updateMany");
			const [approve, reject] = await Promise.all([
				modA.post(`/appeal/${appeal.id}/resolve`).send({ decision: "approved" }),
				modB.post(`/appeal/${appeal.id}/resolve`).send({ decision: "rejected" })
			]);
			expect(gate.arrived).toBeGreaterThanOrEqual(1);
			expect([approve!.status, reject!.status].sort()).toEqual([200, 409]);
			const approvedWon = approve!.status === 200;
			const row = await prisma.appeal.findUniqueOrThrow({ where: { id: appeal.id } });
			expect(row.status).toBe(approvedWon ? "approved" : "rejected");
			expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).banned).toBe(!approvedWon);
		});

		it("B-3 (fixed in Batch 4): two parallel submissions leave exactly one pending appeal", async () => {
			const { agent: a, user } = await bannedAppellant("rc_appeal_submit");
			// Both requests reach the check-and-insert transaction together; the
			// player's row lock then runs them one after the other.
			const { gate } = holdCalls(prisma, "$transaction");
			const results = await Promise.all([
				a.post("/appeal").send({ message: "First copy of my appeal text." }),
				a.post("/appeal").send({ message: "Second copy of my appeal text." })
			]);
			expect(gate.arrived).toBeGreaterThanOrEqual(1);
			expect(results.map(r => r.status).sort()).toEqual([200, 400]);
			expect(await prisma.appeal.count({ where: { userId: user.id, status: "pending" } })).toBe(1);
		});

		// Not in the audit report (found while writing these tests): claims
		// are read-then-write too, so two moderators can both "claim" the same
		// appeal and both get it in their answer.
		it("NEW (appeal claim race, no report ID; fixed in Batch 4): two parallel claims never hand the same appeal to both moderators", async () => {
			await prisma.appeal.deleteMany({ where: { status: "pending" } });
			const { user } = await bannedAppellant("rc_appeal_claim");
			const appeal = await prisma.appeal.create({ data: { userId: user.id, suspension: "ban", suspensionReason: "griefing", message: "Claim race appeal message text." } });
			// Both requests list the unclaimed appeal before either stamps its claim.
			const { gate } = holdCalls(prisma.appeal, "updateMany");
			const [a, b] = await Promise.all([
				modA.post("/appeal/claim").send({ count: 1 }),
				modB.post("/appeal/claim").send({ count: 1 })
			]);
			expect(gate.arrived).toBeGreaterThanOrEqual(1);
			const idsA = (a!.body.claimed as { id: string }[]).map(r => r.id);
			const idsB = (b!.body.claimed as { id: string }[]).map(r => r.id);
			expect([...idsA, ...idsB]).toEqual([appeal.id]);
		});
	});

	describe("alliance joins and leaves", () => {
		async function allianceWith(members: { role: string }[]) {
			const alliance = await prisma.alliance.create({ data: { name: `rc${Date.now() % 1_000_000}${Math.floor(Math.random() * 1000)}` } });
			const invite = await prisma.allianceInvite.create({ data: { allianceId: alliance.id } });
			const agents: { agent: TestAgent; user: Awaited<ReturnType<typeof createUser>> }[] = [];
			for (const member of members) {
				const user = await createUser();
				await prisma.user.update({ where: { id: user.id }, data: { allianceId: alliance.id, allianceRole: member.role, allianceJoinedAt: new Date() } });
				const a = await agent();
				await login(a, user.name, user.password);
				agents.push({ agent: a, user });
			}
			return { alliance, invite, agents };
		}

		it("two players joining one alliance at once: both join and the member count is exact", async () => {
			const { alliance, invite, agents: [admin] } = await allianceWith([{ role: "admin" }]);
			const joiners = await Promise.all([staffAgent(UserRole.User), staffAgent(UserRole.User)]);
			const results = await Promise.all(joiners.map(j => j.agent.get(`/alliance/join/${invite.id}`)));
			expect(results.map(r => r.status)).toEqual([200, 200]);
			expect(await prisma.user.count({ where: { allianceId: alliance.id } })).toBe(3);
			expect((await admin!.agent.get("/alliance")).body.members).toBe(3);
		});

		it("two members leaving at once while others stay: both leave, the alliance keeps its admin", async () => {
			const { alliance, agents } = await allianceWith([{ role: "admin" }, { role: "member" }, { role: "member" }]);
			const results = await Promise.all([agents[1]!.agent.post("/alliance/leave"), agents[2]!.agent.post("/alliance/leave")]);
			expect(results.map(r => r.status)).toEqual([200, 200]);
			expect(await prisma.user.count({ where: { allianceId: alliance.id } })).toBe(1);
			expect(await prisma.alliance.count({ where: { id: alliance.id } })).toBe(1);
		});

		it("B-22 (fixed in Batch 4): one player joining two alliances at once ends in one of them, and the other join is refused", async () => {
			const first = await allianceWith([{ role: "admin" }]);
			const second = await allianceWith([{ role: "admin" }]);
			const { agent: joiner, user } = await staffAgent(UserRole.User);
			// Both joins pass the "already in an alliance?" read before either writes.
			const { gate } = holdCalls(prisma, "$transaction");
			const results = await Promise.all([
				joiner.get(`/alliance/join/${first.invite.id}`),
				joiner.get(`/alliance/join/${second.invite.id}`)
			]);
			expect(gate.arrived).toBeGreaterThanOrEqual(1);
			expect(results.map(r => r.status).sort()).toEqual([200, 400]);
			const joinedFirst = results[0]!.status === 200;
			expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).allianceId).toBe(joinedFirst ? first.alliance.id : second.alliance.id);
		});

		it("B-22 (fixed in Batch 4): the last two members leaving at once remove the alliance", async () => {
			// Two alliance admins, so neither leave goes through the heir hand-over.
			const { alliance, invite, agents } = await allianceWith([{ role: "admin" }, { role: "admin" }]);
			// Each leave counts the remaining members before the other commits.
			const { gate } = holdCommits();
			const results = await Promise.all([agents[0]!.agent.post("/alliance/leave"), agents[1]!.agent.post("/alliance/leave")]);
			expect(gate.arrived).toBeGreaterThanOrEqual(1);
			expect(results.map(r => r.status)).toEqual([200, 200]);
			expect(await prisma.user.count({ where: { allianceId: alliance.id } })).toBe(0);
			expect(await prisma.alliance.count({ where: { id: alliance.id } })).toBe(0);
			expect(await prisma.allianceInvite.count({ where: { id: invite.id } })).toBe(0);
		});

		it("B-22 (fixed in Batch 4): two players creating one alliance name at once: one wins, the other gets 409, no orphan alliance", async () => {
			vi.spyOn(console, "error").mockImplementation(() => {});
			const [p1, p2] = await Promise.all([staffAgent(UserRole.User), staffAgent(UserRole.User)]);
			const name = `rcn${Date.now() % 100_000}`;
			// Both creates pass the "name taken?" read before either inserts.
			const { gate } = holdCalls(prisma, "$transaction");
			const results = await Promise.all([
				p1.agent.post("/alliance").send({ name }),
				p2.agent.post("/alliance").send({ name })
			]);
			expect(gate.arrived).toBe(2);
			expect(results.map(r => r.status).sort()).toEqual([200, 409]);
			const loser = results[0]!.status === 409 ? results[0]! : results[1]!;
			expect(loser.body).toEqual({ error: "name_taken", status: 409 });
			const alliance = await prisma.alliance.findUniqueOrThrow({ where: { name } });
			expect(await prisma.user.count({ where: { allianceId: alliance.id } })).toBe(1);
		});

		it("B-22 (fixed in Batch 4): one player creating two alliances at once ends in one of them and leaves no empty alliance", async () => {
			vi.spyOn(console, "error").mockImplementation(() => {});
			const { agent: creator, user } = await staffAgent(UserRole.User);
			const names = [`rcx${Date.now() % 100_000}`, `rcy${Date.now() % 100_000}`];
			const { gate } = holdCalls(prisma, "$transaction");
			const results = await Promise.all(names.map(name => creator.post("/alliance").send({ name })));
			expect(gate.arrived).toBe(2);
			expect(results.map(r => r.status).sort()).toEqual([200, 400]);
			const refused = results.find(r => r.status === 400)!;
			expect(refused.body).toEqual({ error: "Already in alliance", status: 400 });
			const created = await prisma.alliance.findMany({ where: { name: { in: names } } });
			expect(created).toHaveLength(1);
			expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).allianceId).toBe(created[0]!.id);
		});

		it("B-22 (fixed in Batch 4): parallel favourite saves never pass the cap", async () => {
			const { agent: saver, user } = await staffAgent(UserRole.User);
			// One slot left below the 10-slot cap of a new player.
			await prisma.favoriteLocation.createMany({ data: Array.from({ length: 9 }, (_, i) => ({ userId: user.id, latitude: i, longitude: i })) });
			const { gate } = holdCalls(prisma, "$transaction", 3);
			const results = await Promise.all([1, 2, 3].map(i => saver.post("/favorite-location").send({ latitude: 40 + i, longitude: 2 })));
			expect(gate.arrived).toBe(3);
			expect(results.map(r => r.status).sort()).toEqual([200, 403, 403]);
			expect(await prisma.favoriteLocation.count({ where: { userId: user.id } })).toBe(10);
		});
	});
});
