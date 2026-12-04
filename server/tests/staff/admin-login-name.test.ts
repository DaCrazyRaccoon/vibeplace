import { beforeAll, describe, expect, it } from "vitest";
import type TestAgent from "supertest/lib/agent.js";
import { agent } from "../helpers/app.js";
import { login } from "../helpers/session.js";
import { createUser, prisma, setupDb, staffAgent, UserRole, waitForLog } from "./helpers.js";
import { RENAME_NOTIFICATION_TITLE, staffRenameNotificationMessage } from "../../src/services/boot-checks.js";

/*
 * POST /admin/users/set-login-name: an admin changes the name a player signs
 * in with. Sign-up rules, a unique name, one notification, a log entry, and
 * the session and the password stay.
 */

const PATH = "/admin/users/set-login-name";
const BAD_NAME = "Username must be between 3 and 16 characters and cannot contain special characters.";

describe("POST /admin/users/set-login-name", () => {
	let admin: TestAgent;
	let adminId: number;

	beforeAll(async () => {
		await setupDb();
		const staff = await staffAgent(UserRole.Admin, { name: "ln_admin" });
		admin = staff.agent;
		adminId = staff.user.id;
	});

	it("renames the login, keeps the display name, and the player signs in with the new name only", async () => {
		const user = await createUser({ name: "ln_before" });
		await prisma.user.update({ where: { id: user.id }, data: { nickname: "Shown Name" } });
		const session = await agent();
		await login(session, "ln_before", user.password);

		const res = await admin.post(PATH).send({ userId: user.id, name: "ln_after" });
		expect(res.body).toEqual({ success: true, loginName: "ln_after" });

		const stored = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(stored.name).toBe("ln_after");
		expect(stored.nickname).toBe("Shown Name");
		expect(stored.passwordHash).toBe(user.passwordHash);

		// The open session is keyed on the user id and stays valid.
		expect((await session.get("/me")).status).toBe(200);
		// The old name no longer signs in; the new one does, with the same password.
		expect((await (await agent()).post("/login").send({ username: "ln_before", password: user.password })).status).toBe(401);
		expect((await (await agent()).post("/login").send({ username: "ln_after", password: user.password })).status).toBe(200);
		// The admin lookup shows the login name.
		expect((await admin.get(`/admin/users?id=${user.id}`)
			.set("Accept", "application/json")).body).toMatchObject({ name: "Shown Name", login_name: "ln_after" });
	});

	it("tells the player once and writes the moderation log with both names", async () => {
		const user = await createUser({ name: "ln_notice" });
		expect((await admin.post(PATH).send({ userId: user.id, name: "ln_notice2" })).status).toBe(200);
		const notices = await prisma.notification.findMany({ where: { userId: user.id } });
		expect(notices).toHaveLength(1);
		expect(notices[0]).toMatchObject({
			title: RENAME_NOTIFICATION_TITLE,
			message: staffRenameNotificationMessage("ln_notice", "ln_notice2"),
			sendingUserId: adminId
		});
		expect(notices[0]!.message).not.toContain("\u2014");
		const log = await waitForLog("login-name-set", { targetUserId: user.id, actorId: adminId });
		expect(JSON.parse(log!.details as string)).toEqual({ from: "ln_notice", to: "ln_notice2" });
	});

	it("a pending upgrade notice is closed, so the player is not told an outdated name at the next start", async () => {
		const user = await createUser({ name: "ln_dupe_77" });
		await prisma.userNameChange.create({ data: { userId: user.id, oldName: "ln_dupe", newName: "ln_dupe_77" } });
		expect((await admin.post(PATH).send({ userId: user.id, name: "ln_chosen" })).status).toBe(200);
		const record = await prisma.userNameChange.findUniqueOrThrow({ where: { userId: user.id } });
		expect(record.notifiedAt).toBeInstanceOf(Date);
		// The upgrade's undo record keeps its own names.
		expect(record).toMatchObject({ oldName: "ln_dupe", newName: "ln_dupe_77" });
	});

	it("applies the sign-up name rules", async () => {
		const user = await createUser({ name: "ln_rules" });
		for (const name of ["ab", "seventeen_chars_x", "has space", "semi;colon", "<b>", "", "   ", 5, null, undefined]) {
			const res = await admin.post(PATH).send({ userId: user.id, name });
			expect(res.body, String(name)).toEqual({ error: BAD_NAME, status: 400 });
		}
		expect((await admin.post(PATH).send({ userId: user.id, name: "fuck_this" })).body).toEqual({ error: "Username contains offensive words", status: 400 });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).name).toBe("ln_rules");
		expect(await prisma.notification.count({ where: { userId: user.id } })).toBe(0);
	});

	it("refuses a name another account has, in any letter case, and the same name again", async () => {
		const user = await createUser({ name: "ln_mine" });
		await createUser({ name: "ln_Taken" });
		for (const name of ["ln_Taken", "ln_taken", "LN_TAKEN"]) {
			expect((await admin.post(PATH).send({ userId: user.id, name })).body, name).toEqual({ error: "Username already exists", status: 409 });
		}
		expect((await admin.post(PATH).send({ userId: user.id, name: "ln_mine" })).body).toEqual({ error: "That is already the login name", status: 400 });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).name).toBe("ln_mine");
		// Another spelling of the own name is a change the admin may make.
		expect((await admin.post(PATH).send({ userId: user.id, name: "LN_Mine" })).body).toEqual({ success: true, loginName: "LN_Mine" });
	});

	it("answers 400 for a bad id, 404 for an unknown user, and refuses a closed account", async () => {
		expect((await admin.post(PATH).send({ name: "ln_nobody" })).status).toBe(400);
		expect((await admin.post(PATH).send({ userId: -1, name: "ln_nobody" })).status).toBe(400);
		expect((await admin.post(PATH).send({ userId: 999_999, name: "ln_nobody" })).body).toEqual({ error: "User not found", status: 404 });
		const closed = await createUser({ name: "ln_closed", role: UserRole.Deleted });
		expect((await admin.post(PATH).send({ userId: closed.id, name: "ln_reopened" })).body).toEqual({ error: "This account is closed", status: 400 });
	});

	it("is for admins: a moderator and a player get 403; an admin may rename another admin and themselves", async () => {
		const target = await createUser({ name: "ln_target" });
		const { agent: mod } = await staffAgent(UserRole.Moderator, { name: "ln_mod" });
		const { agent: player } = await staffAgent(UserRole.User, { name: "ln_player" });
		expect((await mod.post(PATH).send({ userId: target.id, name: "ln_by_mod" })).status).toBe(403);
		expect((await player.post(PATH).send({ userId: target.id, name: "ln_by_player" })).status).toBe(403);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: target.id } })).name).toBe("ln_target");
		const other = await createUser({ name: "ln_admin2", role: UserRole.Admin });
		expect((await admin.post(PATH).send({ userId: other.id, name: "ln_admin2b" })).status).toBe(200);
		expect((await admin.post(PATH).send({ userId: adminId, name: "ln_admin_new" })).status).toBe(200);
		expect((await admin.get("/moderator/open-tickets-count")).status).toBe(200);
	});
});
