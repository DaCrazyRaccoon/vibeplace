import { beforeAll, describe, expect, it } from "vitest";
import type TestAgent from "supertest/lib/agent.js";
import { agent } from "../helpers/app.js";
import { login } from "../helpers/session.js";
import { createUser, DAY_MS, paintPixels, prisma, setupDb, staffAgent, UserRole, waitFor, waitForLog } from "./helpers.js";

/*
 * Staff authorization boundaries (audit T-8). X-1 (staff allow-list,
 * blocked roles), X-2 (suspended staff) and X-12 (staff targets need an
 * admin) were fixed in Batch 2 (security); these tests keep them fixed.
 */

type Account = Awaited<ReturnType<typeof createUser>>;

/**
 * A signed-in user whose stored role is then set by hand (e.g. "disabled").
 * The role changes AFTER the login: it models a session that outlived the
 * change (or won the login race), whatever /login itself refuses.
 */
async function signedInWithRole(role: string, input: { banned?: boolean } = {}): Promise<{ agent: TestAgent; user: Account }> {
	const user = await createUser({ banned: input.banned ?? false });
	const a = await agent();
	await login(a, user.name, user.password);
	await prisma.user.update({ where: { id: user.id }, data: { role } });
	return { agent: a, user };
}

/** Global canvas coordinates of a pixel (tile * 1000 + offset), as clear-area takes them. */
function globalOf(tile: number, offset: number): number {
	return tile * 1000 + offset;
}

async function binRows(batchId: string): Promise<number> {
	return prisma.deletedPixel.count({ where: { batchId } });
}

/** Recycle-bin rows as a wipe would leave them (no Pixel rows, no DeletionBatch summary needed). */
async function binBatch(input: { batchId: string; painterId: number; deletedBy: number; cause: string; tileX: number; count: number }): Promise<void> {
	await prisma.tile.upsert({
		where: { season_x_y: { season: 0, x: input.tileX, y: input.tileX } },
		update: {},
		create: { season: 0, x: input.tileX, y: input.tileX }
	});
	await prisma.deletedPixel.createMany({
		data: Array.from({ length: input.count }, (_, i) => ({
			batchId: input.batchId,
			season: 0,
			tileX: input.tileX,
			tileY: input.tileX,
			x: i,
			y: 0,
			colorId: 5,
			paintedBy: input.painterId,
			paintedAt: new Date(Date.now() - DAY_MS),
			deletedBy: input.deletedBy,
			cause: input.cause,
			expiresAt: new Date(Date.now() + 30 * DAY_MS)
		}))
	});
}

describe("staff authorization boundaries", () => {
	let mod: TestAgent;
	let otherMod: Account;
	let admin: TestAgent;
	let adminUser: Account;
	let player: TestAgent;

	beforeAll(async () => {
		await setupDb();
		({ agent: mod } = await staffAgent(UserRole.Moderator, { name: "az_mod" }));
		otherMod = await createUser({ name: "az_mod2", role: UserRole.Moderator });
		({ agent: admin, user: adminUser } = await staffAgent(UserRole.Admin, { name: "az_admin" }));
		({ agent: player } = await staffAgent(UserRole.User, { name: "az_player" }));
	});

	describe("role gates that are right today", () => {
		it("a player gets 403 from every /moderator/* and staff /appeal route, and 401 without a session", async () => {
			const anonymous = await agent();
			const calls: [string, string, object?][] = [
				["get", "/moderator/tickets"],
				["get", "/moderator/open-tickets-count"],
				["post", "/moderator/users", { userIds: [1] }],
				["get", "/moderator/users/profile?userId=1"],
				["post", "/moderator/users/reset-name", { userId: 1 }],
				["post", "/moderator/users/reset-pfp", { userId: 1 }],
				["post", "/moderator/users/pfp/delete", { pictureId: 1 }],
				["post", "/moderator/users/pfp/restore", { pictureId: 1 }],
				["post", "/moderator/users/punish", { userId: 1, action: "ban" }],
				["post", "/moderator/pixels/clear-area", { x0: 0, y0: 0, x1: 1, y1: 1 }],
				["post", "/moderator/pixels/wipe-user", { userId: 1 }],
				["post", "/moderator/pixels/restore", { batchId: "x" }],
				["post", "/moderator/pixels/restore-user", { userId: 1 }],
				["post", "/moderator/set-ticket-status", { ticketId: "x", status: "ignore" }],
				["get", "/appeal"],
				["post", "/appeal/claim", {}],
				["post", "/appeal/x/resolve", { decision: "approved" }]
			];
			for (const [method, path, body] of calls) {
				const send = (a: TestAgent) => method === "get" ? a.get(path) : a.post(path).send(body ?? {});
				expect((await send(player)).body, `${method} ${path}`).toEqual({ error: "Forbidden", status: 403 });
				expect((await send(anonymous)).status, `${method} ${path} anonymous`).toBe(401);
			}
		});

		it("a moderator gets 403 from the admin routes", async () => {
			expect((await mod.get(`/admin/users/notes?userId=${adminUser.id}`)).status).toBe(403);
			expect((await mod.post("/admin/users/set-role").send({ userId: otherMod.id, role: "user" })).status).toBe(403);
			expect((await mod.post("/admin/remove-ban").send({ userId: otherMod.id })).status).toBe(403);
		});

		it("the removed role string global_moderator is not staff: an account that still has it gets 403 at every staff gate", async () => {
			const { agent: former } = await signedInWithRole("global_moderator");
			expect((await former.get("/moderator/open-tickets-count")).body).toEqual({ error: "Forbidden", status: 403 });
			expect((await former.get("/appeal/pending-count")).body).toEqual({ error: "Forbidden", status: 403 });
			expect((await former.get(`/admin/users/notes?userId=${adminUser.id}`)).status).toBe(403);
		});

		it("the staff gates are allow-lists: an unknown role gets 403; deleted and disabled sessions get 401 before them", async () => {
			const { agent: unknown } = await signedInWithRole("helper");
			expect((await unknown.get("/appeal/pending-count")).body).toEqual({ error: "Forbidden", status: 403 });
			expect((await unknown.get("/moderator/open-tickets-count")).body).toEqual({ error: "Forbidden", status: 403 });
			const { agent: disabled } = await signedInWithRole("disabled");
			expect((await disabled.get("/appeal/pending-count")).body).toEqual({ error: "Unauthorized", status: 401 });
			const { agent: deleted } = await signedInWithRole(UserRole.Deleted);
			expect((await deleted.get("/appeal/pending-count")).body).toEqual({ error: "Unauthorized", status: 401 });
		});

		it("an admin may reset a moderator's name and wipe a moderator's pixels in an area", async () => {
			const target = await createUser({ name: "az_mod_target", role: UserRole.Moderator });
			const res = await admin.post("/moderator/users/reset-name").send({ userId: target.id });
			expect(res.body).toEqual({ success: true, name: `user${target.id}` });
			await paintPixels({ userId: target.id, tileX: 410, tileY: 410, pixels: [{ x: 1, y: 1 }] });
			const clear = await admin.post("/moderator/pixels/clear-area").send({ x0: globalOf(410, 0), y0: globalOf(410, 0), x1: globalOf(410, 5), y1: globalOf(410, 5), userIds: [target.id] });
			expect(clear.body).toMatchObject({ cleared: 1 });
			await waitForLog("area-wipe", { targetUserId: target.id });
		});

		it("a moderator may still reset a player's name and wipe a player's pixels (the controls for the X-12 cases below)", async () => {
			const target = await createUser({ name: "az_player_target" });
			expect((await mod.post("/moderator/users/reset-name").send({ userId: target.id })).body).toEqual({ success: true, name: `user${target.id}` });
			await paintPixels({ userId: target.id, tileX: 411, tileY: 411, pixels: [{ x: 1, y: 1 }] });
			const clear = await mod.post("/moderator/pixels/clear-area").send({ x0: globalOf(411, 0), y0: globalOf(411, 0), x1: globalOf(411, 5), y1: globalOf(411, 5), userIds: [target.id] });
			expect(clear.body).toMatchObject({ cleared: 1 });
			await waitForLog("area-wipe", { targetUserId: target.id });
		});

		it("an admin can restore their own erase batch", async () => {
			await binBatch({ batchId: "az-erase-admin-own", painterId: otherMod.id, deletedBy: adminUser.id, cause: "erase", tileX: 412, count: 2 });
			const res = await admin.post("/moderator/pixels/restore").send({ batchId: "az-erase-admin-own" });
			expect(res.body).toEqual({ restored: 2, skipped: 0, tiles: 1 });
			expect(await binRows("az-erase-admin-own")).toBe(0);
		});
	});

	describe("moderator against admin and moderator targets (X-12)", () => {
		it("X-12: clear-area with an admin in userIds answers 403 and moves none of the admin's pixels", async () => {
			await paintPixels({ userId: adminUser.id, tileX: 420, tileY: 420, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }] });
			const res = await mod.post("/moderator/pixels/clear-area").send({ x0: globalOf(420, 0), y0: globalOf(420, 0), x1: globalOf(420, 5), y1: globalOf(420, 5), userIds: [adminUser.id] });
			expect(res.status).toBe(403);
			expect(await prisma.pixel.count({ where: { tileX: 420, tileY: 420, paintedBy: adminUser.id } })).toBe(2);
		});

		it("X-12: clear-area over an area never moves an admin's pixels", async () => {
			const bystander = await createUser({ name: "az_area_player" });
			await paintPixels({ userId: adminUser.id, tileX: 421, tileY: 421, pixels: [{ x: 1, y: 1 }] });
			await paintPixels({ userId: bystander.id, tileX: 421, tileY: 421, pixels: [{ x: 2, y: 1 }] });
			const res = await mod.post("/moderator/pixels/clear-area").send({ x0: globalOf(421, 0), y0: globalOf(421, 0), x1: globalOf(421, 5), y1: globalOf(421, 5) });
			// The wipe skips the staff painter and still clears the player.
			expect(res.body).toMatchObject({ cleared: 1, tiles: 1, keptStaffPixels: 1 });
			expect(await prisma.pixel.count({ where: { tileX: 421, tileY: 421, paintedBy: adminUser.id } })).toBe(1);
			expect(await prisma.pixel.count({ where: { tileX: 421, tileY: 421, paintedBy: bystander.id } })).toBe(0);
			// The wipe is by area with the staff painters excluded inside the move
			// (Batch 4, excludeUserIds), so its log entry names no single target.
			const entry = await waitForLog("area-wipe", { targetUserId: null });
			expect(entry).toBeTruthy();
		});

		it("X-12: a moderator's clear-area over pixels of staff only clears nothing and creates no batch", async () => {
			await paintPixels({ userId: otherMod.id, tileX: 424, tileY: 424, pixels: [{ x: 1, y: 1 }, { x: 2, y: 2 }] });
			const res = await mod.post("/moderator/pixels/clear-area").send({ x0: globalOf(424, 0), y0: globalOf(424, 0), x1: globalOf(424, 5), y1: globalOf(424, 5) });
			expect(res.body).toEqual({ cleared: 0, batchId: null, tiles: 0, keptStaffPixels: 2 });
			expect(await prisma.pixel.count({ where: { tileX: 424, tileY: 424, paintedBy: otherMod.id } })).toBe(2);
			// An admin's clear-area over the same area still clears everything.
			expect((await admin.post("/moderator/pixels/clear-area").send({ x0: globalOf(424, 0), y0: globalOf(424, 0), x1: globalOf(424, 5), y1: globalOf(424, 5) })).body).toMatchObject({ cleared: 2 });
		});

		for (const target of ["admin", "moderator"] as const) {
			const targetOf = () => target === "admin" ? adminUser : otherMod;
			const an = target === "admin" ? "an admin" : "a moderator";

			it(`X-12: reset-name on ${an} answers 403 and keeps the name`, async () => {
				const victim = targetOf();
				await prisma.user.update({ where: { id: victim.id }, data: { nickname: `Keep${target}` } });
				const res = await mod.post("/moderator/users/reset-name").send({ userId: victim.id });
				expect(res.status).toBe(403);
				expect((await prisma.user.findUniqueOrThrow({ where: { id: victim.id } })).nickname).toBe(`Keep${target}`);
			});

			it(`X-12: reset-pfp on ${an} answers 403 and keeps the picture`, async () => {
				const victim = targetOf();
				await prisma.user.update({ where: { id: victim.id }, data: { picture: `https://x.test/${target}.png` } });
				const res = await mod.post("/moderator/users/reset-pfp").send({ userId: victim.id });
				expect(res.status).toBe(403);
				expect((await prisma.user.findUniqueOrThrow({ where: { id: victim.id } })).picture).toBe(`https://x.test/${target}.png`);
			});

			it(`X-12: pfp/delete of ${an}'s picture answers 403 and leaves it live`, async () => {
				const victim = targetOf();
				const picture = await prisma.profilePicture.create({ data: { userId: victim.id, url: `https://x.test/${target}-saved.png` } });
				const res = await mod.post("/moderator/users/pfp/delete").send({ pictureId: picture.id });
				expect(res.status).toBe(403);
				expect((await prisma.profilePicture.findUniqueOrThrow({ where: { id: picture.id } })).deletedAt).toBeNull();
			});

			it(`X-12: pfp/restore of ${an}'s picture that an admin removed answers 403 and keeps it removed`, async () => {
				const victim = targetOf();
				const picture = await prisma.profilePicture.create({ data: { userId: victim.id, url: `https://x.test/${target}-removed.png`, deletedAt: new Date(), deletedBy: adminUser.id } });
				const res = await mod.post("/moderator/users/pfp/restore").send({ pictureId: picture.id });
				expect(res.status).toBe(403);
				expect((await prisma.profilePicture.findUniqueOrThrow({ where: { id: picture.id } })).deletedAt).toBeInstanceOf(Date);
			});
		}

		it("X-12: restoring an admin's erase batch answers 403 and keeps the rows in the bin", async () => {
			const griefer = await createUser({ name: "az_erased" });
			await binBatch({ batchId: "az-erase-by-admin", painterId: griefer.id, deletedBy: adminUser.id, cause: "erase", tileX: 422, count: 3 });
			const res = await mod.post("/moderator/pixels/restore").send({ batchId: "az-erase-by-admin" });
			expect(res.status).toBe(403);
			expect(await binRows("az-erase-by-admin")).toBe(3);
			expect(await prisma.pixel.count({ where: { paintedBy: griefer.id } })).toBe(0);
		});

		it("X-12: a moderator cannot restore the ban batch of a player who is still banned", async () => {
			const banned = await createUser({ name: "az_still_banned", banned: true });
			await binBatch({ batchId: "az-ban-still-banned", painterId: banned.id, deletedBy: adminUser.id, cause: "ban", tileX: 423, count: 2 });
			const res = await mod.post("/moderator/pixels/restore").send({ batchId: "az-ban-still-banned" });
			expect(res.body).toEqual({ error: "Only admins can restore the pixels of a player who is still banned", status: 403 });
			expect(await binRows("az-ban-still-banned")).toBe(2);
			expect(await prisma.pixel.count({ where: { paintedBy: banned.id } })).toBe(0);
			// restore-user takes the same rule.
			expect((await mod.post("/moderator/pixels/restore-user").send({ userId: banned.id })).status).toBe(403);
			expect(await binRows("az-ban-still-banned")).toBe(2);
			// Once the player is unbanned, a moderator may restore the batch.
			await prisma.user.update({ where: { id: banned.id }, data: { banned: false } });
			expect((await mod.post("/moderator/pixels/restore").send({ batchId: "az-ban-still-banned" })).body).toEqual({ restored: 2, skipped: 0, tiles: 1 });
		});

		it("X-12: restore-user of a staff member's pixels needs an admin", async () => {
			await binBatch({ batchId: "az-wipe-staff", painterId: otherMod.id, deletedBy: adminUser.id, cause: "user-wipe", tileX: 425, count: 2 });
			expect((await mod.post("/moderator/pixels/restore-user").send({ userId: otherMod.id })).body).toEqual({ error: "Only admins can restore staff pixels", status: 403 });
			expect(await binRows("az-wipe-staff")).toBe(2);
			expect((await admin.post("/moderator/pixels/restore-user").send({ userId: otherMod.id })).body).toEqual({ restored: 2, skipped: 0, tiles: 1 });
		});

		it("X-12: a moderator cannot lift an admin-issued ban by approving the appeal", async () => {
			const { agent: appellant, user } = await staffAgent(UserRole.User, { name: "az_admin_banned" });
			expect((await admin.post("/moderator/users/punish").send({ userId: user.id, action: "ban", reason: "griefing" })).status).toBe(200);
			await waitForLog("ban", { targetUserId: user.id });
			const appeal = await appellant.post("/appeal").send({ message: "Please lift the ban an admin gave me." });
			expect(appeal.status).toBe(200);
			const res = await mod.post(`/appeal/${appeal.body.id}/resolve`).send({ decision: "approved" });
			expect(res.body).toEqual({ error: "Only admins can resolve the appeal of a ban an admin issued", status: 403 });
			expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).banned).toBe(true);
			// A rejection is final for the suspension, so it needs the admin too.
			expect((await mod.post(`/appeal/${appeal.body.id}/resolve`).send({ decision: "rejected" })).status).toBe(403);
			expect((await prisma.appeal.findUniqueOrThrow({ where: { id: appeal.body.id } })).status).toBe("pending");
			expect((await admin.post(`/appeal/${appeal.body.id}/resolve`).send({ decision: "approved" })).status).toBe(200);
			expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).banned).toBe(false);
		});

		it("X-12: the appeal of a same-IP cascade ban caused by an admin's ban needs an admin too", async () => {
			const primary = await createUser({ name: "az_cascade_primary" });
			const { agent: twinAgent, user: twin } = await staffAgent(UserRole.User, { name: "az_cascade_twin" });
			await prisma.user.update({ where: { id: primary.id }, data: { lastIP: "198.51.100.61" } });
			await prisma.user.update({ where: { id: twin.id }, data: { lastIP: "198.51.100.61" } });
			expect((await admin.post("/moderator/users/punish").send({ userId: primary.id, action: "ban", reason: "bot" })).status).toBe(200);
			await waitFor(async () => (await prisma.user.findUniqueOrThrow({ where: { id: twin.id } })).bannedViaUserId === primary.id, { label: "cascade ban of the twin" });
			const appeal = await twinAgent.post("/appeal").send({ message: "I only share an address with that player." });
			expect(appeal.status).toBe(200);
			const res = await mod.post(`/appeal/${appeal.body.id}/resolve`).send({ decision: "approved" });
			expect(res.body).toEqual({ error: "Only admins can resolve the appeal of a ban an admin issued", status: 403 });
			expect((await prisma.user.findUniqueOrThrow({ where: { id: twin.id } })).banned).toBe(true);
		});

		it("X-12: a moderator may resolve the appeal of a ban a moderator issued (the control)", async () => {
			const { agent: appellant, user } = await staffAgent(UserRole.User, { name: "az_mod_banned" });
			expect((await mod.post("/moderator/users/punish").send({ userId: user.id, action: "ban", reason: "griefing" })).status).toBe(200);
			await waitForLog("ban", { targetUserId: user.id });
			const appeal = await appellant.post("/appeal").send({ message: "Please lift the ban a moderator gave me." });
			expect((await mod.post(`/appeal/${appeal.body.id}/resolve`).send({ decision: "approved" })).status).toBe(200);
			expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).banned).toBe(false);
		});
	});

	describe("sessions whose role is not a staff role (X-1)", () => {
		// authMiddleware refuses a blocked role (deleted, disabled) outright, so
		// these sessions get 401 before any staff gate runs (owner decision Q5).
		it("X-1: a session whose account became \"deleted\" gets 401 from /moderator/*", async () => {
			// DELETE /me sets role "deleted"; a session created in the login race must not keep working.
			const { agent: ghost, user } = await staffAgent(UserRole.User, { name: "az_deleted" });
			await prisma.user.update({ where: { id: user.id }, data: { role: UserRole.Deleted } });
			expect((await ghost.get("/moderator/open-tickets-count")).body).toEqual({ error: "Unauthorized", status: 401 });
		});

		it("X-1: a \"disabled\" account (a role UserRole does not list) gets 401 from /moderator/* and changes nothing", async () => {
			const { agent: disabled } = await signedInWithRole("disabled", { banned: true });
			const victim = await createUser({ name: "az_disabled_victim" });
			await prisma.user.update({ where: { id: victim.id }, data: { nickname: "Victim" } });
			expect((await disabled.get("/moderator/tickets")).status).toBe(401);
			expect((await disabled.post("/moderator/users/reset-name").send({ userId: victim.id })).status).toBe(401);
			expect((await prisma.user.findUniqueOrThrow({ where: { id: victim.id } })).nickname).toBe("Victim");
		});

		it("X-1: a deleted or disabled session gets 401 on any signed-in route, not only the staff ones", async () => {
			for (const role of [UserRole.Deleted, UserRole.Disabled]) {
				const { agent: blocked } = await signedInWithRole(role);
				expect((await blocked.get("/me")).body, role).toEqual({ error: "Unauthorized", status: 401 });
				expect((await blocked.get("/appeal/eligibility")).status, role).toBe(401);
				expect((await blocked.get("/moderator/open-tickets-count")).status, role).toBe(401);
			}
		});
	});

	describe("banned and timed-out staff (X-2)", () => {
		it("X-2: a banned moderator gets 403 from /moderator/* and changes nothing", async () => {
			const { agent: bannedMod, user } = await staffAgent(UserRole.Moderator, { name: "az_banned_mod" });
			await prisma.user.update({ where: { id: user.id }, data: { banned: true, suspensionReason: "griefing", suspendedAt: new Date() } });
			const victim = await createUser({ name: "az_banned_mod_victim" });
			await prisma.user.update({ where: { id: victim.id }, data: { nickname: "Victim2" } });
			expect((await bannedMod.get("/moderator/tickets")).status).toBe(403);
			expect((await bannedMod.post("/moderator/users/reset-name").send({ userId: victim.id })).status).toBe(403);
			expect((await prisma.user.findUniqueOrThrow({ where: { id: victim.id } })).nickname).toBe("Victim2");
		});

		it("X-2: a timed-out moderator gets 403 from /moderator/* and from the staff appeal routes, and passes again once the timeout ends", async () => {
			const { agent: timedOut, user } = await staffAgent(UserRole.Moderator, { name: "az_timeout_mod" });
			await prisma.user.update({ where: { id: user.id }, data: { timeoutUntil: new Date(Date.now() + DAY_MS), suspendedAt: new Date() } });
			expect((await timedOut.get("/moderator/open-tickets-count")).body).toEqual({ error: "Forbidden", status: 403 });
			expect((await timedOut.get("/appeal/pending-count")).status).toBe(403);
			await prisma.user.update({ where: { id: user.id }, data: { timeoutUntil: new Date(Date.now() - 1000) } });
			expect((await timedOut.get("/moderator/open-tickets-count")).status).toBe(200);
		});

		it("X-2: a banned admin gets 403 from the admin routes and changes nothing; a timed-out admin too", async () => {
			const { agent: bannedAdmin, user } = await staffAgent(UserRole.Admin, { name: "az_banned_admin" });
			// Admins cannot be banned through the tools; the production copy holds one such row anyway (D-15).
			await prisma.user.update({ where: { id: user.id }, data: { banned: true, suspensionReason: "griefing", suspendedAt: new Date() } });
			const target = await createUser({ name: "az_banned_admin_target" });
			expect((await bannedAdmin.get(`/admin/users/notes?userId=${target.id}`)).body).toEqual({ error: "Forbidden", status: 403 });
			expect((await bannedAdmin.post("/admin/users/set-role").send({ userId: target.id, role: UserRole.Moderator })).status).toBe(403);
			expect((await prisma.user.findUniqueOrThrow({ where: { id: target.id } })).role).toBe(UserRole.User);
			expect((await bannedAdmin.get("/moderator/open-tickets-count")).status).toBe(403);

			const { agent: timedOutAdmin, user: other } = await staffAgent(UserRole.Admin, { name: "az_timeout_admin" });
			await prisma.user.update({ where: { id: other.id }, data: { timeoutUntil: new Date(Date.now() + DAY_MS) } });
			expect((await timedOutAdmin.get(`/admin/users/notes?userId=${target.id}`)).status).toBe(403);
		});

		it("X-2: nobody resolves their own appeal, even after the suspension ended", async () => {
			const { agent: modAgent, user } = await staffAgent(UserRole.Moderator, { name: "az_own_appeal_later" });
			await prisma.user.update({ where: { id: user.id }, data: { timeoutUntil: new Date(Date.now() + DAY_MS), suspendedAt: new Date() } });
			const appeal = await modAgent.post("/appeal").send({ message: "My timeout was a mistake, please lift it." });
			expect(appeal.status).toBe(200);
			// The timeout runs out while the appeal is still pending: the gate lets the moderator back in.
			await prisma.user.update({ where: { id: user.id }, data: { timeoutUntil: new Date(Date.now() - 1000) } });
			const res = await modAgent.post(`/appeal/${appeal.body.id}/resolve`).send({ decision: "approved" });
			expect(res.body).toEqual({ error: "You cannot resolve your own appeal", status: 403 });
			expect((await prisma.appeal.findUniqueOrThrow({ where: { id: appeal.body.id } })).status).toBe("pending");
		});

		it("X-2: a banned moderator cannot approve their own appeal", async () => {
			const { agent: bannedMod, user } = await staffAgent(UserRole.Moderator, { name: "az_self_appeal" });
			await prisma.user.update({ where: { id: user.id }, data: { banned: true, suspensionReason: "griefing", suspendedAt: new Date() } });
			const appeal = await bannedMod.post("/appeal").send({ message: "I appeal my own ban, and I approve it too." });
			expect(appeal.status).toBe(200);
			const res = await bannedMod.post(`/appeal/${appeal.body.id}/resolve`).send({ decision: "approved" });
			expect(res.status).toBe(403);
			expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).banned).toBe(true);
			expect((await prisma.appeal.findUniqueOrThrow({ where: { id: appeal.body.id } })).status).toBe("pending");
		});

		it("X-2: the appeal of a staff member needs an admin, not another moderator", async () => {
			const { agent: bannedMod, user } = await staffAgent(UserRole.Moderator, { name: "az_staff_appeal" });
			await prisma.user.update({ where: { id: user.id }, data: { banned: true, suspensionReason: "griefing", suspendedAt: new Date() } });
			const appeal = await bannedMod.post("/appeal").send({ message: "A fellow moderator should not decide this." });
			expect(appeal.status).toBe(200);
			const res = await mod.post(`/appeal/${appeal.body.id}/resolve`).send({ decision: "approved" });
			expect(res.status).toBe(403);
			expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).banned).toBe(true);
		});

		it("an admin can approve a staff member's appeal", async () => {
			const { agent: bannedMod, user } = await staffAgent(UserRole.Moderator, { name: "az_staff_appeal_ok" });
			await prisma.user.update({ where: { id: user.id }, data: { banned: true, suspensionReason: "griefing", suspendedAt: new Date() } });
			const appeal = await bannedMod.post("/appeal").send({ message: "An admin should decide this one." });
			const res = await admin.post(`/appeal/${appeal.body.id}/resolve`).send({ decision: "approved" });
			expect(res.status).toBe(200);
			expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).banned).toBe(false);
			await waitForLog("unban", { targetUserId: user.id });
		});
	});
});
