import { beforeAll, describe, expect, it, vi } from "vitest";
import type TestAgent from "supertest/lib/agent.js";


// Email crypto reads EMAIL_ENCRYPTION_KEY once at module load; pin it before
// any app import (vi.hoisted runs ahead of the hoisted imports).
vi.hoisted(() => {
	process.env["EMAIL_ENCRYPTION_KEY"] = "staff-tests-email-key-0123456789";
});

import { parseCidr } from "cidr-tools";
import { agent, useSpaShellFixture } from "../helpers/app.js";
import { hashEmail } from "../../src/services/account-security.js";

import { createTicket, createUser, DAY_MS, paintPixels, prisma, setupDb, staffAgent, UserRole, waitFor, waitForLog } from "./helpers.js";

/** The integer form the ban list stores for a single IPv4 address. */
function ipv4(ip: string): number {
	return Number(parseCidr(`${ip}/32`).start);
}

describe("routes/admin — users", () => {
	let admin: TestAgent;
	let adminUser: Awaited<ReturnType<typeof createUser>>;
	let mod: TestAgent;
	let player: TestAgent;

	// GET /admin/users serves ./frontend/index.html to browser navigations (audit T-26).
	useSpaShellFixture();

	beforeAll(async () => {
		await setupDb();
		({ agent: admin, user: adminUser } = await staffAgent(UserRole.Admin, { name: "au_admin" }));
		({ agent: mod } = await staffAgent(UserRole.Moderator, { name: "au_mod" }));
		({ agent: player } = await staffAgent(UserRole.User, { name: "au_player" }));
	});

	describe("adminMiddleware", () => {
		it("rejects anonymous, players and moderators alike", async () => {
			expect((await (await agent()).get("/admin/users?id=1")).body).toEqual({ error: "Unauthorized", status: 401 });
			expect((await player.get("/admin/users?id=1")).body).toEqual({ error: "Forbidden", status: 403 });
			expect((await mod.get("/admin/users?id=1")).body).toEqual({ error: "Forbidden", status: 403 });
			expect((await mod.get("/admin/users/same-ip?userId=1")).status).toBe(403);
		});

		it("re-reads the role from the database: a demoted admin and a deleted user row both get 403", async () => {
			const { agent: demoted, user: demotedUser } = await staffAgent(UserRole.Admin);
			await prisma.user.update({ where: { id: demotedUser.id }, data: { role: UserRole.Moderator } });
			expect((await demoted.get("/admin/users?id=1")).status).toBe(403);

			const { agent: ghost, user } = await staffAgent(UserRole.Admin);
			// Login fires a background "no recovery method" notification (FK on the
			// user); let it land before the row is removed.
			await waitFor(() => prisma.notification.findFirst({ where: { userId: user.id } }));
			await prisma.notification.deleteMany({ where: { userId: user.id } });
			await prisma.user.delete({ where: { id: user.id } });
			expect((await ghost.get("/admin/users?id=1")).body).toEqual({ error: "Forbidden", status: 403 });
		});
	});

	describe("GET /admin/users", () => {
		it("serves the SPA shell for browser navigations without an id, even signed out", async () => {
			const res = await (await agent()).get("/admin/users").set("Accept", "text/html,application/xhtml+xml");
			expect(res.status).toBe(200);
			expect(res.headers["content-type"]).toMatch(/text\/html/);
			expect(res.text).toContain("<!doctype html>");
		});

		it("falls through to the JSON route when an id is present, even for browser navigations", async () => {
			const res = await (await agent()).get("/admin/users?id=1").set("Accept", "text/html");
			expect(res.status).toBe(401);
		});

		it("validates the id", async () => {
			for (const query of ["", "?id=0", "?id=abc", "?id=-1"]) {
				expect((await admin.get(`/admin/users${query}`).set("Accept", "application/json")).body).toEqual({ error: "Bad Request", status: 400 });
			}
			expect((await admin.get("/admin/users?id=999999")).body).toEqual({ error: "User not found", status: 404 });
		});

		it("says whether the email is verified", async () => {
			const user = await createUser();
			await prisma.user.update({ where: { id: user.id }, data: { email: "enc:v1:x", emailVerified: false } });
			expect((await admin.get(`/admin/users?id=${user.id}`)).body.email_verified).toBe(false);
			await prisma.user.update({ where: { id: user.id }, data: { emailVerified: true } });
			expect((await admin.get(`/admin/users?id=${user.id}`)).body.email_verified).toBe(true);
			await prisma.user.update({ where: { id: user.id }, data: { email: null } });
			expect((await admin.get(`/admin/users?id=${user.id}`)).body.email_verified).toBe(false);
		});

		it("answers the legacy user card with counts, alliance and same-IP accounts", async () => {
			const alliance = await prisma.alliance.create({ data: { name: "AU Alliance" } });
			const user = await createUser({ name: "au_card", droplets: 12, pixelsPainted: 34 });
			await prisma.user.update({
				where: { id: user.id },
				data: { nickname: "Card", picture: "https://x.test/c.png", allianceId: alliance.id, suspensionReason: "bot", discord: "card#1", lastIP: "5.5.5.5", registrationIP: "6.6.6.6" }
			});
			// Every address of this account against every address of another one
			// (Batch 9): the twin on lastIP, the twin on registrationIP and the
			// crossed account all count, as they do in /moderator/tickets.
			const twin = await createUser();
			await prisma.user.update({ where: { id: twin.id }, data: { lastIP: "5.5.5.5" } });
			const twin2 = await createUser();
			await prisma.user.update({ where: { id: twin2.id }, data: { registrationIP: "6.6.6.6" } });
			const crossed = await createUser();
			await prisma.user.update({ where: { id: crossed.id }, data: { lastIP: "6.6.6.6", registrationIP: "5.5.5.5" } });
			const reporter = await createUser();
			await createTicket({ userId: reporter.id, reportedUserId: user.id });
			await createTicket({ userId: reporter.id, reportedUserId: user.id, resolution: "timeout" });
			await createTicket({ userId: reporter.id, reportedUserId: user.id, resolution: "ban" });
			const res = await admin.get(`/admin/users?id=${user.id}`);
			expect(res.status).toBe(200);
			const row = await prisma.user.findUnique({ where: { id: user.id } });
			expect(res.body).toEqual({
				userId: user.id,
				id: user.id,
				name: "Card",
				login_name: "au_card",
				email_verified: false,
				droplets: 12,
				picture: "https://x.test/c.png",
				role: "user",
				timeout_until: row!.timeoutUntil.toISOString(),
				ban_reason: "bot",
				reported_times: 3,
				timeouts_count: 1,
				same_ip_accounts: 3,
				alliance_id: alliance.id,
				alliance_name: "AU Alliance",
				pixels_painted: 34,
				phone_validated: false,
				vpn_allowed: false,
				discord: "card#1"
			});
		});

		it("counts an account that shares an address across the two columns (Batch 9)", async () => {
			const target = await createUser({ name: "au_cross_target" });
			await prisma.user.update({ where: { id: target.id }, data: { lastIP: "203.0.113.77", registrationIP: null } });
			const roommate = await createUser({ name: "au_cross_roommate" });
			await prisma.user.update({ where: { id: roommate.id }, data: { registrationIP: "203.0.113.77", lastIP: null } });
			const res = await admin.get(`/admin/users?id=${target.id}`);
			expect(res.status).toBe(200);
			expect(res.body.same_ip_accounts).toBe(1);
		});

		it("search: finds players by login name or display name, exact first, then prefix, then contains", async () => {
			const exact = await createUser({ name: "zeb" });
			const prefix = await createUser({ name: "zebra_one" });
			await prisma.user.update({ where: { id: prefix.id }, data: { pixelsPainted: 10 } });
			const prefixBig = await createUser({ name: "zebulon" });
			await prisma.user.update({ where: { id: prefixBig.id }, data: { pixelsPainted: 500, banned: true, suspensionReason: "bot" } });
			const nick = await createUser({ name: "au_srch_nick" });
			await prisma.user.update({ where: { id: nick.id }, data: { nickname: "The Zebra", pixelsPainted: 9000 } });
			await createUser({ name: "au_srch_other" });

			const res = await admin.get("/admin/users/search?q=zeb");
			expect(res.status).toBe(200);
			expect(res.body.results.map((r: { id: number }) => r.id)).toEqual([exact.id, prefixBig.id, prefix.id, nick.id]);
			expect(res.body.results[1]).toEqual({
				id: prefixBig.id, name: "zebulon", login_name: "zebulon", role: "user", banned: true,
				timeout_until: expect.any(String), pixels_painted: 500
			});
			expect(res.body.results[3]).toMatchObject({ name: "The Zebra", login_name: "au_srch_nick" });
			expect(Object.keys(res.body.results[0]).sort()).toEqual(["banned", "id", "login_name", "name", "pixels_painted", "role", "timeout_until"]);
		});

		it("search: a percent or underscore is plain text, 20 rows at most, 400 for too short or too long, staff below admin refused", async () => {
			for (let i = 0; i < 22; i++) await createUser({ name: `au_many_${i}` });
			expect((await admin.get("/admin/users/search?q=au_many")).body.results).toHaveLength(20);
			expect((await admin.get("/admin/users/search?q=" + encodeURIComponent("%%"))).body.results).toEqual([]);
			expect((await admin.get("/admin/users/search?q=" + encodeURIComponent("au many"))).body.results).toEqual([]);
			expect((await admin.get("/admin/users/search?q=a")).status).toBe(400);
			expect((await admin.get("/admin/users/search?q=" + "a".repeat(33))).status).toBe(400);
			expect((await admin.get("/admin/users/search")).status).toBe(400);
			expect((await mod.get("/admin/users/search?q=zeb")).status).toBe(403);
		});

		it("lists the accounts behind the same-IP count without their addresses", async () => {
			const target = await createUser({ name: "au_list_target" });
			await prisma.user.update({ where: { id: target.id }, data: { lastIP: "198.51.100.9", registrationIP: "198.51.100.10" } });
			const latest = await createUser({ name: "au_list_latest" });
			await prisma.user.update({ where: { id: latest.id }, data: { lastIP: "198.51.100.9", registrationIP: null, pixelsPainted: 50, nickname: "Latest" } });
			const signup = await createUser({ name: "au_list_signup" });
			await prisma.user.update({ where: { id: signup.id }, data: { lastIP: "192.0.2.1", registrationIP: "198.51.100.10", pixelsPainted: 900, banned: true, suspensionReason: "bot" } });
			const both = await createUser({ name: "au_list_both" });
			await prisma.user.update({ where: { id: both.id }, data: { lastIP: "198.51.100.10", registrationIP: "198.51.100.9", pixelsPainted: 50 } });
			const stranger = await createUser({ name: "au_list_stranger" });
			await prisma.user.update({ where: { id: stranger.id }, data: { lastIP: "192.0.2.77", registrationIP: "192.0.2.78" } });

			const res = await admin.get(`/admin/users/same-ip?userId=${target.id}`);
			expect(res.status).toBe(200);
			expect(res.body.total).toBe(3);
			expect(res.body.accounts.map((a: { id: number }) => a.id)).toEqual([signup.id, latest.id, both.id]);
			expect(res.body.accounts[0]).toEqual({
				id: signup.id, name: "au_list_signup", login_name: "au_list_signup", role: "user", banned: true, ban_reason: "bot",
				timeout_until: expect.any(String), pixels_painted: 900, match: "registration"
			});
			expect(res.body.accounts[1]).toMatchObject({ name: "Latest", login_name: "au_list_latest", banned: false, ban_reason: null, match: "last" });
			expect(res.body.accounts[2]).toMatchObject({ match: "both" });
			expect(JSON.stringify(res.body)).not.toMatch(/198\.51\.100|192\.0\.2/);
			const count = await admin.get(`/admin/users?id=${target.id}`);
			expect(count.body.same_ip_accounts).toBe(res.body.total);
		});

		it("same-IP list: empty for an account without addresses, 400 and 404 for a bad or unknown id", async () => {
			const user = await createUser({ name: "au_list_plain" });
			await prisma.user.update({ where: { id: user.id }, data: { lastIP: null, registrationIP: null } });
			expect((await admin.get(`/admin/users/same-ip?userId=${user.id}`)).body).toEqual({ total: 0, accounts: [] });
			expect((await admin.get("/admin/users/same-ip?userId=abc")).status).toBe(400);
			expect((await admin.get("/admin/users/same-ip?userId=99999999")).status).toBe(404);
		});

		it("omits the alliance name and counts zero same-IP accounts for an IP-less user", async () => {
			const user = await createUser({ name: "au_plain" });
			const res = await admin.get(`/admin/users?id=${user.id}`);
			expect(res.body).not.toHaveProperty("alliance_name");
			expect(res.body).toMatchObject({ alliance_id: null, ban_reason: null, same_ip_accounts: 0, reported_times: 0, timeouts_count: 0, discord: null, picture: null });
		});
	});

	describe("/admin/users/notes", () => {
		it("validates and answers 404 for unknown users on both verbs", async () => {
			for (const query of ["", "?userId=0", "?userId=abc"]) {
				expect((await admin.get(`/admin/users/notes${query}`)).body).toEqual({ error: "Bad Request", status: 400 });
			}
			expect((await admin.get("/admin/users/notes?userId=999999")).body).toEqual({ error: "User not found", status: 404 });
			for (const body of [{}, { userId: 0, note: "x" }, { userId: 5 }, { userId: 5, note: 7 }]) {
				expect((await admin.post("/admin/users/notes").send(body)).body).toEqual({ error: "Bad Request", status: 400 });
			}
			expect((await admin.post("/admin/users/notes").send({ userId: 999_999, note: "x" })).body).toEqual({ error: "User not found", status: 404 });
		});

		it("stores notes by the acting admin and lists them newest first with the author", async () => {
			const user = await createUser({ name: "au_noted" });
			await prisma.user.update({ where: { id: adminUser.id }, data: { nickname: "Boss" } });
			expect((await admin.post("/admin/users/notes").send({ userId: String(user.id), note: "first" })).body).toEqual({});
			expect((await admin.post("/admin/users/notes").send({ userId: user.id, note: "" })).status).toBe(200);
			const rows = await prisma.userNote.findMany({ where: { reportedUserId: user.id }, orderBy: { id: "asc" } });
			expect(rows.map(r => r.content)).toEqual(["first", ""]);
			const older = new Date(Date.now() - DAY_MS);
			await prisma.userNote.update({ where: { id: rows[0]!.id }, data: { createdAt: older } });
			const res = await admin.get(`/admin/users/notes?userId=${user.id}`);
			expect(res.body).toEqual({ notes: [
				{ id: rows[1]!.id, author: { role: "admin", id: adminUser.id, name: "Boss" }, note: "", createdAt: rows[1]!.createdAt.toISOString() },
				{ id: rows[0]!.id, author: { role: "admin", id: adminUser.id, name: "Boss" }, note: "first", createdAt: older.toISOString() }
			] });
			await prisma.user.update({ where: { id: adminUser.id }, data: { nickname: null } });
		});
	});

	describe("GET /admin/users/tickets", () => {
		it("validates and answers 404 for unknown users", async () => {
			expect((await admin.get("/admin/users/tickets")).body).toEqual({ error: "Bad Request", status: 400 });
			expect((await admin.get("/admin/users/tickets?id=0")).status).toBe(400);
			expect((await admin.get("/admin/users/tickets?id=999999")).body).toEqual({ error: "User not found", status: 404 });
		});

		it("answers global and per-user resolution counts", async () => {
			await prisma.ticket.deleteMany();
			const reporter = await createUser();
			const user = await createUser();
			const other = await createUser();
			await createTicket({ userId: reporter.id, reportedUserId: user.id });
			await createTicket({ userId: reporter.id, reportedUserId: user.id, resolution: "ignore" });
			await createTicket({ userId: reporter.id, reportedUserId: user.id, resolution: "timeout" });
			await createTicket({ userId: reporter.id, reportedUserId: user.id, resolution: "ban" });
			await createTicket({ userId: reporter.id, reportedUserId: user.id, resolution: "ban" });
			await createTicket({ userId: reporter.id, reportedUserId: other.id, resolution: "ignore" });
			await createTicket({ userId: reporter.id, reportedUserId: other.id, resolution: "timeout" });
			const res = await admin.get(`/admin/users/tickets?id=${user.id}`);
			expect(res.body).toEqual({ closedTotal: 6, ignored: 2, timeouts: 2, bans: 2, rclosedTotal: 4, rignored: 1, rtimeouts: 1, rbans: 2 });
		});
	});

	describe("GET /admin/users/purchases", () => {
		it("validates, 404s, and otherwise answers an empty object (stub)", async () => {
			expect((await admin.get("/admin/users/purchases")).status).toBe(400);
			expect((await admin.get("/admin/users/purchases?userId=999999")).status).toBe(404);
			const user = await createUser();
			expect((await admin.get(`/admin/users/purchases?userId=${user.id}`)).body).toEqual({});
		});

		it.todo("AUDIT B1-11: /admin/users/purchases must return real purchase data or be removed");
	});

	describe("POST /admin/users/set-user-droplets", () => {
		it("validates the user id and answers 404 for unknown users", async () => {
			expect((await admin.post("/admin/users/set-user-droplets").send({ droplets: 5 })).body).toEqual({ error: "Bad Request", status: 400 });
			expect((await admin.post("/admin/users/set-user-droplets").send({ userId: 0, droplets: 5 })).status).toBe(400);
			expect((await admin.post("/admin/users/set-user-droplets").send({ userId: 999_999, droplets: 5 })).body).toEqual({ error: "User not found", status: 404 });
		});

		it("ADDS the delta to the balance atomically and logs before/after (Batch 3, D34)", async () => {
			const user = await createUser({ droplets: 100 });
			expect((await admin.post("/admin/users/set-user-droplets").send({ userId: String(user.id), droplets: "50" })).body).toEqual({ success: true });
			expect((await prisma.user.findUnique({ where: { id: user.id } }))!.droplets).toBe(150);
			const log = await waitForLog("set-droplets", { targetUserId: user.id });
			expect(log.actorId).toBe(adminUser.id);
			expect(JSON.parse(log.details)).toEqual({ delta: 50, before: 100, after: 150 });
		});

		it("refuses a delta that would make the balance negative, and changes nothing (Batch 4, B-34, owner decision Q8l)", async () => {
			const user = await createUser({ droplets: 150 });
			const res = await admin.post("/admin/users/set-user-droplets").send({ userId: user.id, droplets: -200 });
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "The balance must stay between 0 and 2,147,483,647 droplets", status: 400 });
			expect((await prisma.user.findUnique({ where: { id: user.id } }))!.droplets).toBe(150);
			// Down to exactly 0 is fine.
			expect((await admin.post("/admin/users/set-user-droplets").send({ userId: user.id, droplets: -150 })).status).toBe(200);
			expect((await prisma.user.findUnique({ where: { id: user.id } }))!.droplets).toBe(0);
		});

		it("refuses a delta that would overflow the INT balance, or that is out of INT range, with 400 instead of 500 (Batch 4, B-34)", async () => {
			const user = await createUser({ droplets: 2_147_483_000 });
			for (const droplets of [648, "3000000000", -3_000_000_000]) {
				const res = await admin.post("/admin/users/set-user-droplets").send({ userId: user.id, droplets });
				expect(res.status, String(droplets)).toBe(400);
				expect(res.body.error).toBe("The balance must stay between 0 and 2,147,483,647 droplets");
			}
			expect((await prisma.user.findUnique({ where: { id: user.id } }))!.droplets).toBe(2_147_483_000);
			expect((await admin.post("/admin/users/set-user-droplets").send({ userId: user.id, droplets: 647 })).status).toBe(200);
			expect((await prisma.user.findUnique({ where: { id: user.id } }))!.droplets).toBe(2_147_483_647);
		});

		it("concurrent deltas all land (atomic increment, Batch 3, D34)", async () => {
			const user = await createUser({ droplets: 50 });
			const results = await Promise.all([100, 200, -30, 5].map(droplets =>
				admin.post("/admin/users/set-user-droplets").send({ userId: user.id, droplets })
			));
			expect(results.map(r => r.status)).toEqual([200, 200, 200, 200]);
			expect((await prisma.user.findUnique({ where: { id: user.id } }))!.droplets).toBe(325);
		});

		it("treats a non-numeric or missing delta as 0 and still succeeds", async () => {
			const user = await createUser({ droplets: 7 });
			expect((await admin.post("/admin/users/set-user-droplets").send({ userId: user.id, droplets: "abc" })).status).toBe(200);
			expect((await admin.post("/admin/users/set-user-droplets").send({ userId: user.id })).status).toBe(200);
			expect((await prisma.user.findUnique({ where: { id: user.id } }))!.droplets).toBe(7);
		});
	});

	describe("POST /admin/users/set-role", () => {
		it("validates the payload (positive integer id, assignable role)", async () => {
			for (const body of [{}, { userId: "five", role: "user" }, { userId: -5, role: "user" }, { userId: 0, role: "user" }, { userId: 5, role: "global_moderator" }, { userId: 5, role: "deleted" }, { userId: 5, role: 3 }]) {
				expect((await admin.post("/admin/users/set-role").send(body)).body).toEqual({ error: "Bad Request", status: 400 });
			}
		});

		it("accepts the id as a numeric string, like the older admin routes (Batch 4, B-27)", async () => {
			const user = await createUser({ name: "au_role_str" });
			expect((await admin.post("/admin/users/set-role").send({ userId: String(user.id), role: "moderator" })).body).toEqual({ success: true });
			expect((await prisma.user.findUnique({ where: { id: user.id } }))!.role).toBe("moderator");
		});

		it("refuses to change the caller's own role", async () => {
			expect((await admin.post("/admin/users/set-role").send({ userId: adminUser.id, role: "user" })).body).toEqual({ error: "You cannot change your own role", status: 400 });
		});

		it("answers 404 for unknown users", async () => {
			expect((await admin.post("/admin/users/set-role").send({ userId: 999_999, role: "user" })).body).toEqual({ error: "User not found", status: 404 });
		});

		it("promotes and demotes, logging the transition", async () => {
			const user = await createUser({ name: "au_role" });
			expect((await admin.post("/admin/users/set-role").send({ userId: user.id, role: "moderator" })).body).toEqual({ success: true });
			expect((await prisma.user.findUnique({ where: { id: user.id } }))!.role).toBe("moderator");
			const log = await waitForLog("set-role", { targetUserId: user.id });
			expect(JSON.parse(log.details)).toEqual({ from: "user", to: "moderator" });
			expect((await admin.post("/admin/users/set-role").send({ userId: user.id, role: "admin" })).status).toBe(200);
			expect((await prisma.user.findUnique({ where: { id: user.id } }))!.role).toBe("admin");
		});

		it("is admin-only (moderators cannot reach it)", async () => {
			expect((await mod.post("/admin/users/set-role").send({ userId: 1, role: "admin" })).status).toBe(403);
		});
	});

	describe("POST /admin/users/set-vpn-allowed", () => {
		it("validates the payload and answers 404 for unknown users", async () => {
			for (const body of [{}, { userId: 0, allowed: true }, { userId: 5 }, { userId: 5, allowed: "true" }]) {
				expect((await admin.post("/admin/users/set-vpn-allowed").send(body)).status).toBe(400);
			}
			expect((await admin.post("/admin/users/set-vpn-allowed").send({ userId: 999_999, allowed: true })).status).toBe(404);
		});

		it("turns the allowance on and off, logs each change once and shows it on the account", async () => {
			const user = await createUser({ name: "au_vpn" });
			const set = (allowed: boolean) => admin.post("/admin/users/set-vpn-allowed").send({ userId: user.id, allowed });
			expect((await set(true)).body).toEqual({ success: true });
			expect((await set(true)).status).toBe(200);
			expect((await admin.get(`/admin/users?id=${user.id}`)).body.vpn_allowed).toBe(true);
			await waitForLog("vpn-allow", { targetUserId: user.id });
			expect((await set(false)).body).toEqual({ success: true });
			expect((await admin.get(`/admin/users?id=${user.id}`)).body.vpn_allowed).toBe(false);
			await waitForLog("vpn-disallow", { targetUserId: user.id });
			expect(await prisma.moderationLog.count({ where: { action: "vpn-allow", targetUserId: user.id } })).toBe(1);
		});

		it("is admin-only", async () => {
			expect((await mod.post("/admin/users/set-vpn-allowed").send({ userId: 1, allowed: true })).status).toBe(403);
		});
	});

	describe("POST /admin/users/set-name", () => {
		it("validates the id", async () => {
			for (const body of [{ name: "abcd" }, { userId: "one", name: "abcd" }, { userId: 0, name: "abcd" }]) {
				expect((await admin.post("/admin/users/set-name").send(body)).body).toEqual({ error: "Bad Request", status: 400 });
			}
		});

		it("applies the display name rule: 3 to 16 letters, digits, _ or - after trimming", async () => {
			const RULE = "The display name must be 3 to 16 letters, digits, _ or -";
			const cases: [unknown, string][] = [
				[5, "Invalid nickname format"],
				["   ", RULE],
				["ab", RULE],
				["x".repeat(17), RULE],
				["Nice Name", RULE],
				["Zoé", RULE],
				["dot.name", RULE],
				["smile\u{1F600}", RULE],
				["<b>bold</b>", RULE],
				["javascript:go", RULE]
			];
			for (const [name, error] of cases) {
				expect((await admin.post("/admin/users/set-name").send({ userId: 1, name })).body, String(name)).toEqual({ error, status: 400 });
			}
			// Three characters and exactly 16 are valid; two players may share a name.
			const user = await createUser({ name: "au_short" });
			const twin = await createUser({ name: "au_twin" });
			expect((await admin.post("/admin/users/set-name").send({ userId: String(user.id), name: "a_b" })).body).toEqual({ success: true, name: "a_b" });
			expect((await admin.post("/admin/users/set-name").send({ userId: user.id, name: "y".repeat(16) })).status).toBe(200);
			expect((await admin.post("/admin/users/set-name").send({ userId: twin.id, name: "y".repeat(16) })).body).toEqual({ success: true, name: "y".repeat(16) });
		});

		it("rejects blocked words with the username answer", async () => {
			expect((await admin.post("/admin/users/set-name").send({ userId: 1, name: "fuckface" })).body).toEqual({ error: "The display name contains offensive words", status: 400 });
		});

		it("replaces a name stored before the rule, and refuses to set one that breaks it", async () => {
			const user = await createUser({ name: "au_legacy" });
			await prisma.user.update({ where: { id: user.id }, data: { nickname: "Old Name!" } });
			expect((await admin.post("/admin/users/set-name").send({ userId: user.id, name: "Old Name!" })).status).toBe(400);
			expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).nickname).toBe("Old Name!");
			expect((await admin.post("/admin/users/set-name").send({ userId: user.id, name: "New_Name" })).body).toEqual({ success: true, name: "New_Name" });
		});

		it("answers 404 for unknown users", async () => {
			expect((await admin.post("/admin/users/set-name").send({ userId: 999_999, name: "Nice_Name" })).body).toEqual({ error: "User not found", status: 404 });
		});

		it("sets the trimmed nickname and logs the previous display name", async () => {
			const user = await createUser({ name: "au_named" });
			const res = await admin.post("/admin/users/set-name").send({ userId: user.id, name: "  Fresh_Name  " });
			expect(res.body).toEqual({ success: true, name: "Fresh_Name" });
			const row = await prisma.user.findUnique({ where: { id: user.id } });
			expect(row!.nickname).toBe("Fresh_Name");
			expect(row!.name).toBe("au_named");
			const log = await waitForLog("name-set", { targetUserId: user.id });
			expect(JSON.parse(log.details)).toEqual({ from: "au_named", to: "Fresh_Name" });
		});
	});

	describe("POST /admin/users/set-email (crypto configured)", () => {
		it("validates the user id and answers 404 for unknown users", async () => {
			expect((await admin.post("/admin/users/set-email").send({ email: "a@b.co" })).body).toEqual({ error: "Bad Request", status: 400 });
			expect((await admin.post("/admin/users/set-email").send({ userId: "one", email: "a@b.co" })).status).toBe(400);
			// A numeric string is an id since Batch 4 (B-27).
			expect((await admin.post("/admin/users/set-email").send({ userId: "999999", email: "a@b.co" })).body).toEqual({ error: "User not found", status: 404 });
			expect((await admin.post("/admin/users/set-email").send({ userId: 999_999, email: "a@b.co" })).body).toEqual({ error: "User not found", status: 404 });
		});

		it("rejects malformed and disposable addresses", async () => {
			const user = await createUser();
			expect((await admin.post("/admin/users/set-email").send({ userId: user.id, email: "not-an-email" })).body).toEqual({ error: "Invalid email address", status: 400 });
			expect((await admin.post("/admin/users/set-email").send({ userId: user.id, email: "x@mailinator.com" })).body).toEqual({ error: "Temporary email services can't be linked", status: 400 });
			expect((await admin.post("/admin/users/set-email").send({ userId: user.id, email: "x@sub.mailinator.com" })).status).toBe(400);
		});

		it("links an address encrypted at rest, restarts verification via an in-app notification (no SMTP) and logs it", async () => {
			const user = await createUser({ name: "au_email" });
			await prisma.user.update({ where: { id: user.id }, data: { emailVerified: true } });
			const res = await admin.post("/admin/users/set-email").send({ userId: user.id, email: "  Person@Example.com  " });
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ success: true, delivery: "notification" });
			const row = await prisma.user.findUnique({ where: { id: user.id } });
			expect(row!.email).toMatch(/^enc:v1:/);
			expect(row!.emailHash).toBe(hashEmail("person@example.com"));
			expect(row!.emailVerified).toBe(false);
			expect(await prisma.emailVerificationToken.count({ where: { userId: user.id } })).toBe(1);
			const notification = await prisma.notification.findFirst({ where: { userId: user.id, title: "Verify your email address" } });
			expect(notification!.message).toMatch(/\/verify-email\?token=/);
			const log = await waitForLog("email-set", { targetUserId: user.id });
			expect(JSON.parse(log.details)).toEqual({ delivery: "notification" });
		});

		it("refuses an address already linked to another account, but allows re-linking one's own", async () => {
			const owner = await createUser();
			await admin.post("/admin/users/set-email").send({ userId: owner.id, email: "taken@example.com" });
			const other = await createUser();
			expect((await admin.post("/admin/users/set-email").send({ userId: other.id, email: "TAKEN@example.com" })).body).toEqual({ error: "This email is already linked to another account", status: 409 });
			expect((await admin.post("/admin/users/set-email").send({ userId: owner.id, email: "taken@example.com" })).status).toBe(200);
		});

		it("clears the address (and pending tokens) for a blank email", async () => {
			const user = await createUser();
			await admin.post("/admin/users/set-email").send({ userId: user.id, email: "clear-me@example.com" });
			expect(await prisma.emailVerificationToken.count({ where: { userId: user.id } })).toBe(1);
			const res = await admin.post("/admin/users/set-email").send({ userId: user.id, email: "   " });
			expect(res.body).toEqual({ success: true, cleared: true });
			const row = await prisma.user.findUnique({ where: { id: user.id } });
			expect(row!.email).toBeNull();
			expect(row!.emailHash).toBeNull();
			expect(row!.emailVerified).toBe(false);
			expect(await prisma.emailVerificationToken.count({ where: { userId: user.id } })).toBe(0);
			const log = await waitFor(() => prisma.moderationLog.findFirst({ where: { action: "email-set", targetUserId: user.id, details: { contains: "cleared" } } }));
			expect(JSON.parse(log.details)).toEqual({ cleared: true });
			expect((await admin.post("/admin/users/set-email").send({ userId: user.id })).body).toEqual({ success: true, cleared: true });
		});
	});

	// POST /admin/users/verify-recovery-code: tests/auth/recovery-code.test.ts (audit T-29).

	describe("POST /admin/users/send-password-reset", () => {
		it("answers 404 for a missing or unknown user", async () => {
			expect((await admin.post("/admin/users/send-password-reset").send({})).body).toEqual({ error: "User not found", status: 404 });
			expect((await admin.post("/admin/users/send-password-reset").send({ userId: 999_999 })).status).toBe(404);
		});

		it("falls back to an in-app notification carrying the link when no email/Discord channel works", async () => {
			const user = await createUser({ name: "au_reset" });
			const res = await admin.post("/admin/users/send-password-reset").send({ userId: String(user.id) });
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ delivery: "notification" });
			const token = await prisma.passwordResetToken.findFirst({ where: { userId: user.id } });
			expect(token).not.toBeNull();
			const notification = await prisma.notification.findFirst({ where: { userId: user.id, title: "Password reset link" } });
			expect(notification).toMatchObject({ icon: "moderation", sendingUserId: adminUser.id });
			expect(notification!.message).toContain(`/login/set-password?token=${token!.id}`);
			const log = await waitForLog("password-reset", { targetUserId: user.id });
			expect(JSON.parse(log.details)).toEqual({ delivery: "notification" });
		});

		it("replaces any earlier reset token", async () => {
			const user = await createUser();
			await admin.post("/admin/users/send-password-reset").send({ userId: user.id });
			const first = await prisma.passwordResetToken.findFirst({ where: { userId: user.id } });
			await admin.post("/admin/users/send-password-reset").send({ userId: user.id });
			const tokens = await prisma.passwordResetToken.findMany({ where: { userId: user.id } });
			expect(tokens).toHaveLength(1);
			expect(tokens[0]!.id).not.toBe(first!.id);
		});
	});

	describe("POST /admin/remove-ban", () => {
		it("validates the user id", async () => {
			expect((await admin.post("/admin/remove-ban").send({})).body).toEqual({ error: "Bad Request", status: 400 });
			expect((await admin.post("/admin/remove-ban").send({ userId: "abc" })).status).toBe(400);
		});

		it("answers 404 for an unknown user (Batch 4, B-19: was a P2025 500)", async () => {
			expect((await admin.post("/admin/remove-ban").send({ userId: 999_999 })).body).toEqual({ error: "User not found", status: 404 });
		});

		it("lifts the ban, logs it and restores ban-wiped pixels in the background", async () => {
			const user = await createUser({ name: "au_unban", banned: true, pixelsPainted: 0 });
			await prisma.user.update({ where: { id: user.id }, data: { suspensionReason: "bot", suspendedAt: new Date() } });
			await prisma.deletedPixel.create({
				data: { batchId: "au-ban-batch", season: 0, tileX: 1, tileY: 1, x: 1, y: 1, colorId: 1, paintedBy: user.id, paintedAt: new Date(), deletedBy: 0, cause: "ban", expiresAt: new Date(Date.now() + DAY_MS) }
			});
			const res = await admin.post("/admin/remove-ban").send({ userId: String(user.id), opId: "remove-ban-op-01" });
			expect(res.status).toBe(200);
			expect(res.body).toEqual({});
			const row = await prisma.user.findUnique({ where: { id: user.id } });
			expect(row).toMatchObject({ banned: false, suspensionReason: null });
			const log = await waitForLog("unban", { targetUserId: user.id });
			expect(log.actorId).toBe(adminUser.id);
			expect(JSON.parse(log.details)).toEqual({ reason: null, viaIpCascade: false });
			const progress = await waitFor(async () => {
				const p = await admin.get("/moderator/pixels/progress?opId=remove-ban-op-01");
				return p.body.finished ? p.body : null;
			});
			expect(progress).toEqual({ done: 1, total: 1, finished: true });
			expect(await prisma.pixel.count({ where: { paintedBy: user.id } })).toBe(1);
			await waitForLog("restore-user", { targetUserId: user.id });
		});

		it("deletes only the user's own BannedIP rows (Batch 2, X-13): another banned account's row on the same address stays, and so does that account's ban", async () => {
			const user = await createUser({ banned: true });
			const victim = await createUser({ banned: true });
			await prisma.user.update({ where: { id: victim.id }, data: { suspensionReason: "bot", lastIP: "198.51.100.9" } });
			const shared = ipv4("198.51.100.9");
			await prisma.bannedIP.createMany({
				data: [
					{ cidr: "198.51.100.9/32", suspensionReason: "bot", userId: user.id, ipv4Min: shared, ipv4Max: shared },
					{ cidr: "198.51.100.9/32", suspensionReason: "bot", userId: victim.id, ipv4Min: shared, ipv4Max: shared },
					{ cidr: "198.51.100.10/32", suspensionReason: "bot", userId: victim.id, ipv4Min: shared + 1, ipv4Max: shared + 1 }
				]
			});
			expect((await admin.post("/admin/remove-ban").send({ userId: user.id })).status).toBe(200);
			expect(await prisma.bannedIP.count({ where: { userId: user.id } })).toBe(0);
			expect((await prisma.bannedIP.findMany({ where: { userId: victim.id }, orderBy: { cidr: "asc" } })).map(r => r.cidr)).toEqual(["198.51.100.10/32", "198.51.100.9/32"]);
			expect((await prisma.user.findUnique({ where: { id: victim.id } }))).toMatchObject({ banned: true, suspensionReason: "bot" });
			await waitForLog("unban", { targetUserId: user.id });
		});

		it("lifts the accounts the ban cascaded to over a shared address (Batch 6, BUG-13/B4-1)", async () => {
			const ip = "203.0.113.90";
			const origin = await createUser({ name: "au_cascade_origin" });
			await prisma.user.update({ where: { id: origin.id }, data: { lastIP: ip, registrationIP: ip } });
			const victim = await createUser({ name: "au_cascade_victim" });
			await prisma.user.update({ where: { id: victim.id }, data: { lastIP: ip, registrationIP: ip } });
			expect((await admin.post("/moderator/users/punish").send({ userId: origin.id, action: "ban", reason: "bot" })).status).toBe(200);
			await waitFor(async () => (await prisma.user.findUniqueOrThrow({ where: { id: victim.id } })).banned ? true : null);
			expect((await prisma.user.findUniqueOrThrow({ where: { id: victim.id } })).bannedViaUserId).toBe(origin.id);

			expect((await admin.post("/admin/remove-ban").send({ userId: origin.id })).status).toBe(200);
			await waitFor(async () => !(await prisma.user.findUniqueOrThrow({ where: { id: victim.id } })).banned ? true : null);
			expect(await prisma.user.findUniqueOrThrow({ where: { id: victim.id } })).toMatchObject({ banned: false, bannedViaUserId: null });
			expect(await prisma.bannedIP.count({ where: { cidr: `${ip}/32` } })).toBe(0);
		});

		it("is a silent no-op on a user who is not banned (no audit row)", async () => {
			const user = await createUser();
			expect((await admin.post("/admin/remove-ban").send({ userId: user.id })).status).toBe(200);
			expect(await prisma.moderationLog.count({ where: { action: "unban", targetUserId: user.id } })).toBe(0);
		});

		it("ignores a malformed opId", async () => {
			const user = await createUser({ banned: true });
			expect((await admin.post("/admin/remove-ban").send({ userId: user.id, opId: "bad" })).status).toBe(200);
			await waitForLog("unban", { targetUserId: user.id });
		});
	});

	describe("remove-timeout (both paths)", () => {
		it("is admin-gated on BOTH /moderator/remove-timeout and /admin/remove-timeout", async () => {
			expect((await mod.post("/moderator/remove-timeout").send({ userId: 1 })).status).toBe(403);
			expect((await mod.post("/admin/remove-timeout").send({ userId: 1 })).status).toBe(403);
		});

		it.todo("AUDIT B1-9: /moderator/remove-timeout is an admin-gated duplicate with no caller — drop it or gate it for moderators");

		it("validates the user id and answers 404 for unknown users (Batch 4, B-19: was a P2025 500)", async () => {
			for (const path of ["/moderator/remove-timeout", "/admin/remove-timeout"]) {
				expect((await admin.post(path).send({})).body).toEqual({ error: "Bad Request", status: 400 });
				expect((await admin.post(path).send({ userId: 999_999 })).body).toEqual({ error: "User not found", status: 404 });
			}
		});

		it("lifts the timeout and logs remove-timeout", async () => {
			for (const path of ["/moderator/remove-timeout", "/admin/remove-timeout"]) {
				const user = await createUser();
				await prisma.user.update({ where: { id: user.id }, data: { timeoutUntil: new Date(Date.now() + DAY_MS) } });
				const res = await admin.post(path).send({ userId: String(user.id) });
				expect(res.status).toBe(200);
				expect(res.body).toEqual({});
				expect((await prisma.user.findUnique({ where: { id: user.id } }))!.timeoutUntil.getTime()).toBeLessThanOrEqual(Date.now());
				const log = await waitForLog("remove-timeout", { targetUserId: user.id });
				expect(JSON.parse(log.details)).toEqual({});
			}
		});
	});

	describe("wipes through admin routes", () => {
		it("lets an admin wipe another staff member's pixels via /moderator/pixels/wipe-user", async () => {
			const staff = await createUser({ role: UserRole.Moderator });
			await paintPixels({ userId: staff.id, tileX: 2, tileY: 2, pixels: [{ x: 1, y: 1 }] });
			expect((await admin.post("/moderator/pixels/wipe-user").send({ userId: staff.id })).body.deleted).toBe(1);
			await waitForLog("wipe-user", { targetUserId: staff.id });
		});
	});
});
