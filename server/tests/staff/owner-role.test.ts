import { beforeAll, describe, expect, it } from "vitest";
import type TestAgent from "supertest/lib/agent.js";
import { agent } from "../helpers/app.js";
import { login } from "../helpers/session.js";
import { pngBuffer } from "../social/helpers.js";
import { createTicket, createUser, paintPixels, prisma, setupDb, staffAgent, UserRole, waitForLog } from "./helpers.js";
import { isAdminRole, isStaffRole, mayActOn, OWNER_PROTECTED } from "../../src/utils/roles.js";

/*
 * The owner role: every admin right, set only by the operator command, and
 * out of reach of every other account. An admin gets 403 on each action
 * against the owner and cannot grant the role.
 */

type Account = Awaited<ReturnType<typeof createUser>>;

const REFUSED = { error: OWNER_PROTECTED, status: 403 };

function globalOf(tile: number, offset: number): number {
	return tile * 1000 + offset;
}

/** The multipart body of /admin/ban-user and /moderator/timeout-user. */
function sanction(a: TestAgent, path: string, reportedUserId: number) {
	return a.post(path)
		.field("reportedUserId", String(reportedUserId))
		.field("latitude", "48.85")
		.field("longitude", "2.35")
		.field("zoom", "14.5")
		.field("reason", "griefing")
		.field("notes", "owner role test")
		.attach("image", pngBuffer(), { filename: "shot.png", contentType: "image/png" });
}

describe("owner role", () => {
	let owner: TestAgent;
	let ownerUser: Account;
	let admin: TestAgent;
	let adminUser: Account;
	let mod: TestAgent;
	let player: Account;

	const storedOwner = () => prisma.user.findUniqueOrThrow({ where: { id: ownerUser.id } });

	beforeAll(async () => {
		await setupDb();
		({ agent: owner, user: ownerUser } = await staffAgent(UserRole.Owner, { name: "ow_owner", droplets: 500 }));
		({ agent: admin, user: adminUser } = await staffAgent(UserRole.Admin, { name: "ow_admin" }));
		({ agent: mod } = await staffAgent(UserRole.Moderator, { name: "ow_mod" }));
		player = await createUser({ name: "ow_player" });
	});

	describe("the role rules", () => {
		it("owner is a staff role with admin rights; only the owner acts on the owner", () => {
			expect(isStaffRole("owner")).toBe(true);
			expect(isAdminRole("owner")).toBe(true);
			expect(isAdminRole("admin")).toBe(true);
			expect(isAdminRole("moderator")).toBe(false);
			for (const actor of ["user", "moderator", "global_moderator", "admin", "helper", null, undefined]) {
				expect(mayActOn(actor, "owner"), String(actor)).toBe(false);
			}
			expect(mayActOn("owner", "owner")).toBe(true);
			expect(mayActOn("owner", "admin")).toBe(true);
			expect(mayActOn("admin", "admin")).toBe(true);
			expect(mayActOn("moderator", "admin")).toBe(false);
			expect(mayActOn("moderator", "user")).toBe(true);
		});
	});

	describe("the owner has every admin and moderator right", () => {
		it("passes the admin, moderator and appeal gates", async () => {
			for (const path of [
				`/admin/users?id=${player.id}`,
				`/admin/users/notes?userId=${player.id}`,
				"/admin/moderation-logs",
				"/admin/open-tickets-count",
				"/admin/game-events",
				"/moderator/open-tickets-count",
				"/moderator/tickets",
				"/appeal/pending-count"
			]) {
				expect((await owner.get(path)
					.set("Accept", "application/json")).status, path).toBe(200);
			}
		});

		it("changes roles, droplets and names of others, admins included", async () => {
			const target = await createUser({ name: "ow_target", role: UserRole.Admin });
			expect((await owner.post("/admin/users/set-role").send({ userId: target.id, role: "moderator" })).body).toEqual({ success: true });
			expect((await owner.post("/admin/users/set-user-droplets").send({ userId: target.id, droplets: 5 })).body).toEqual({ success: true });
			expect((await owner.post("/admin/users/set-name").send({ userId: target.id, name: "Renamed" })).body).toEqual({ success: true, name: "Renamed" });
			expect((await owner.post("/moderator/users/punish").send({ userId: target.id, action: "timeout" })).body).toEqual({ success: true });
			const stored = await prisma.user.findUniqueOrThrow({ where: { id: target.id } });
			expect(stored.role).toBe("moderator");
			expect(stored.droplets).toBe(5);
			expect(stored.nickname).toBe("Renamed");
		});

		it("wipes an admin's pixels in an area", async () => {
			await paintPixels({ userId: adminUser.id, tileX: 610, tileY: 610, pixels: [{ x: 1, y: 1 }] });
			const res = await owner.post("/moderator/pixels/clear-area").send({ x0: globalOf(610, 0), y0: globalOf(610, 0), x1: globalOf(610, 5), y1: globalOf(610, 5) });
			expect(res.body).toMatchObject({ cleared: 1 });
		});
	});

	describe("nobody grants the owner role", () => {
		it("set-role refuses \"owner\" for an admin and for the owner, and changes nothing", async () => {
			for (const actor of [admin, owner]) {
				const res = await actor.post("/admin/users/set-role").send({ userId: player.id, role: "owner" });
				expect(res.body).toEqual({ error: "The owner role is set on the server, not on the site", status: 403 });
			}
			expect((await admin.post("/admin/users/set-role").send({ userId: adminUser.id, role: "owner" })).status).toBe(403);
			expect((await prisma.user.findUniqueOrThrow({ where: { id: player.id } })).role).toBe("user");
			expect((await prisma.user.findUniqueOrThrow({ where: { id: adminUser.id } })).role).toBe("admin");
			expect(await prisma.user.count({ where: { role: "owner" } })).toBe(1);
		});

		it("a moderator and a player cannot reach set-role at all", async () => {
			expect((await mod.post("/admin/users/set-role").send({ userId: player.id, role: "owner" })).status).toBe(403);
			const a = await agent();
			await login(a, player.name, player.password);
			expect((await a.post("/admin/users/set-role").send({ userId: player.id, role: "owner" })).status).toBe(403);
		});

		it("the owner cannot give up the role on the site", async () => {
			const res = await owner.post("/admin/users/set-role").send({ userId: ownerUser.id, role: "admin" });
			expect(res.body).toEqual({ error: "You cannot change your own role", status: 400 });
			expect((await storedOwner()).role).toBe("owner");
		});
	});

	describe("an admin gets 403 on every action against the owner", () => {
		it("the admin routes that change an account", async () => {
			const before = await storedOwner();
			const calls: [string, object][] = [
				["/admin/users/set-role", { userId: ownerUser.id, role: "user" }],
				["/admin/users/set-role", { userId: ownerUser.id, role: "moderator" }],
				["/admin/users/set-role", { userId: ownerUser.id, role: "admin" }],
				["/admin/users/set-user-droplets", { userId: ownerUser.id, droplets: -100 }],
				["/admin/users/set-name", { userId: ownerUser.id, name: "Hacked" }],
				["/admin/users/set-login-name", { userId: ownerUser.id, name: "hacked_login" }],
				["/admin/users/set-email", { userId: ownerUser.id, email: "taken@example.org" }],
				["/admin/users/set-email", { userId: ownerUser.id, email: "" }],
				["/admin/users/verify-recovery-code", { userId: ownerUser.id, code: "AAAA-BBBB" }],
				["/admin/users/send-password-reset", { userId: ownerUser.id }]
			];
			for (const [path, body] of calls) {
				expect((await admin.post(path).send(body)).body, `${path} ${JSON.stringify(body)}`).toEqual(REFUSED);
			}
			const after = await storedOwner();
			expect(after.role).toBe("owner");
			expect(after.droplets).toBe(before.droplets);
			expect(after.nickname).toBe(before.nickname);
			expect(after.name).toBe("ow_owner");
			expect(after.passwordHash).toBe(before.passwordHash);
			expect(await prisma.passwordResetToken.count({ where: { userId: ownerUser.id } })).toBe(0);
		});

		it("the moderator routes that act on an account", async () => {
			await prisma.user.update({ where: { id: ownerUser.id }, data: { nickname: "TheOwner", picture: "https://x.test/owner.png" } });
			const live = await prisma.profilePicture.create({ data: { userId: ownerUser.id, url: "https://x.test/owner-live.png" } });
			const removed = await prisma.profilePicture.create({ data: { userId: ownerUser.id, url: "https://x.test/owner-removed.png", deletedAt: new Date(), deletedBy: ownerUser.id } });
			await paintPixels({ userId: ownerUser.id, tileX: 620, tileY: 620, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }] });
			const area = { x0: globalOf(620, 0), y0: globalOf(620, 0), x1: globalOf(620, 5), y1: globalOf(620, 5) };
			const calls: [string, object][] = [
				["/moderator/users/reset-name", { userId: ownerUser.id }],
				["/moderator/users/reset-pfp", { userId: ownerUser.id }],
				["/moderator/users/pfp/delete", { pictureId: live.id }],
				["/moderator/users/pfp/restore", { pictureId: removed.id }],
				["/moderator/pixels/wipe-user", { userId: ownerUser.id }],
				["/moderator/pixels/clear-area", { ...area, userIds: [ownerUser.id] }]
			];
			for (const actor of [admin, mod]) {
				for (const [path, body] of calls) {
					expect((await actor.post(path).send(body)).body, path).toEqual(REFUSED);
				}
			}
			const after = await storedOwner();
			expect(after.nickname).toBe("TheOwner");
			expect(after.picture).toBe("https://x.test/owner.png");
			expect((await prisma.profilePicture.findUniqueOrThrow({ where: { id: live.id } })).deletedAt).toBeNull();
			expect((await prisma.profilePicture.findUniqueOrThrow({ where: { id: removed.id } })).deletedAt).toBeInstanceOf(Date);
			expect(await prisma.pixel.count({ where: { tileX: 620, tileY: 620, paintedBy: ownerUser.id } })).toBe(2);
		});

		it("an admin's area wipe keeps the owner's pixels and clears the rest", async () => {
			await paintPixels({ userId: ownerUser.id, tileX: 621, tileY: 621, pixels: [{ x: 1, y: 1 }] });
			await paintPixels({ userId: player.id, tileX: 621, tileY: 621, pixels: [{ x: 2, y: 1 }] });
			await paintPixels({ userId: adminUser.id, tileX: 621, tileY: 621, pixels: [{ x: 3, y: 1 }] });
			const res = await admin.post("/moderator/pixels/clear-area").send({ x0: globalOf(621, 0), y0: globalOf(621, 0), x1: globalOf(621, 5), y1: globalOf(621, 5) });
			expect(res.body).toMatchObject({ cleared: 2, keptStaffPixels: 1 });
			expect(await prisma.pixel.count({ where: { tileX: 621, tileY: 621, paintedBy: ownerUser.id } })).toBe(1);
		});

		it("no ban and no timeout: punish, a ticket resolution, ban-user and timeout-user", async () => {
			for (const actor of [admin, mod, owner]) {
				for (const action of ["ban", "timeout"]) {
					const res = await actor.post("/moderator/users/punish").send({ userId: ownerUser.id, action, reason: "griefing" });
					expect(res.status, action).toBe(403);
				}
			}
			for (const status of ["ban", "timeout"]) {
				const ticket = await createTicket({ userId: player.id, reportedUserId: ownerUser.id });
				expect((await admin.post("/moderator/set-ticket-status").send({ ticketId: ticket.id, status })).status, status).toBe(403);
				expect((await prisma.ticket.findUniqueOrThrow({ where: { id: ticket.id } })).resolution).toBeNull();
			}
			const tickets = await prisma.ticket.count({ where: { reportedUserId: ownerUser.id } });
			expect((await sanction(admin, "/admin/ban-user", ownerUser.id)).body).toEqual(REFUSED);
			expect((await sanction(admin, "/moderator/timeout-user", ownerUser.id)).body).toEqual(REFUSED);
			expect(await prisma.ticket.count({ where: { reportedUserId: ownerUser.id } })).toBe(tickets);
			const after = await storedOwner();
			expect(after.banned).toBe(false);
			expect(after.timeoutUntil.getTime()).toBeLessThanOrEqual(Date.now());
		});

		it("the alliance the owner leads keeps its name and its leader", async () => {
			const alliance = await prisma.alliance.create({ data: { name: "OwnersClub" } });
			const member = await createUser({ name: "ow_member" });
			await prisma.user.update({ where: { id: ownerUser.id }, data: { allianceId: alliance.id, allianceRole: "admin" } });
			await prisma.user.update({ where: { id: member.id }, data: { allianceId: alliance.id, allianceRole: "member" } });
			expect((await admin.post("/admin/alliances/rename").send({ allianceId: alliance.id, name: "Taken" })).body).toEqual(REFUSED);
			expect((await admin.post("/admin/alliances/set-owner").send({ allianceId: alliance.id, userId: member.id })).body).toEqual(REFUSED);
			// ban-all skips staff, the owner included.
			expect((await admin.post("/admin/alliances/ban-all").send({ allianceId: alliance.id })).body).toMatchObject({ banned: 1, skipped: 1 });
			expect((await prisma.alliance.findUniqueOrThrow({ where: { id: alliance.id } })).name).toBe("OwnersClub");
			const after = await storedOwner();
			expect(after.allianceRole).toBe("admin");
			expect(after.banned).toBe(false);
			// The owner may do both.
			expect((await owner.post("/admin/alliances/rename").send({ allianceId: alliance.id, name: "Renamed" })).body).toEqual({ success: true, name: "Renamed" });
		});
	});

	describe("what stays allowed", () => {
		it("an admin still looks the owner up, leaves a note and sends a notice", async () => {
			expect((await admin.get(`/admin/users?id=${ownerUser.id}`)
				.set("Accept", "application/json")).body).toMatchObject({ id: ownerUser.id, role: "owner" });
			expect((await admin.post("/admin/users/notes").send({ userId: ownerUser.id, note: "hello" })).status).toBe(200);
			expect((await admin.post("/admin/notifications").send({ target: "user", userId: ownerUser.id, icon: "info", title: "Hi", message: "Hello" })).body).toEqual({ success: true });
		});

		it("an admin still acts on another admin", async () => {
			const other = await createUser({ name: "ow_admin2", role: UserRole.Admin });
			expect((await admin.post("/admin/users/set-role").send({ userId: other.id, role: "user" })).body).toEqual({ success: true });
			await waitForLog("set-role", { targetUserId: other.id });
		});

		it("the owner is never bot-flagged or challenged, like other staff", async () => {
			const { requiresChallenge } = await import("../../src/services/antibot.js");
			expect(await requiresChallenge(prisma, { id: ownerUser.id, role: "owner", createdAt: new Date() })).toBe(false);
		});
	});
});
