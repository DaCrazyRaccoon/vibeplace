import { beforeAll, describe, expect, it, vi } from "vitest";
import { calculateChargeRecharge } from "../../src/utils/charges.js";

vi.hoisted(() => {
	process.env["EMAIL_ENCRYPTION_KEY"] = "test-email-key-0123456789abcdef";
});

import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb, type TestUserInput } from "../helpers/db.js";
import {
	ACTIVE_COOLDOWN_MS,
	BOOSTER_COOLDOWN_MS,
	COOLDOWN_MS,
	COOLDOWN_OVERRIDE_FOR_SPECIAL,
	MAX_FAVORITE_LOCATIONS,
	SPECIAL_COOLDOWN_MS,
	UserService
} from "../../src/services/user.js";
import { AuthService } from "../../src/services/auth.js";
import { ValidationError } from "../../src/utils/error.js";
import { BanReason, UserRole } from "../../src/types/index.js";
import { FAKE_PNG, ipv4ToNumber, uniqueDiscordId, uniqueIp } from "./helpers.js";

const service = new UserService(prisma);
const authService = new AuthService(prisma);
const HOUR = 60 * 60 * 1000;

async function userAt(ip: string, extra: TestUserInput = {}) {
	const user = await createUser(extra);
	await prisma.user.update({ where: { id: user.id }, data: { registrationIP: ip, lastIP: ip } });
	return user;
}

async function row(id: number) {
	return prisma.user.findUniqueOrThrow({ where: { id } });
}

describe("UserService constants and static validators", () => {
	it("exports the base favourite cap and the default cooldown", () => {
		expect(MAX_FAVORITE_LOCATIONS).toBe(10);
		expect(COOLDOWN_MS).toBe(30_000);
	});

	it("exports the cooldown tiers and the special-cooldown override default", () => {
		expect(ACTIVE_COOLDOWN_MS).toBe(15_000);
		expect(BOOSTER_COOLDOWN_MS).toBe(10_000);
		expect(SPECIAL_COOLDOWN_MS).toBe(5000);
		expect(COOLDOWN_OVERRIDE_FOR_SPECIAL).toBe(false);
	});

	it("isValidUsername: 3-16 word characters or dashes", () => {
		expect(UserService.isValidUsername("abc")).toBe(true);
		expect(UserService.isValidUsername("a-b_C9")).toBe(true);
		expect(UserService.isValidUsername("a".repeat(16))).toBe(true);
		expect(UserService.isValidUsername("ab")).toBe(false);
		expect(UserService.isValidUsername("a".repeat(17))).toBe(false);
		expect(UserService.isValidUsername("a b")).toBe(false);
		expect(UserService.isValidUsername("ab@c")).toBe(false);
	});

	it("isAcceptableUsername: rejects obscenities and throws for non-strings", () => {
		expect(UserService.isAcceptableUsername("alice")).toBe(true);
		expect(UserService.isAcceptableUsername("fuckface")).toBe(false);
		expect(UserService.isAcceptableUsername("shithead")).toBe(false);
		expect(() => UserService.isAcceptableUsername(123 as unknown as string)).toThrow();
	});
});

describe("UserService lookups and session helpers", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
	});

	it("getUserName prefers the nickname, falls back to the name, null for unknown users", async () => {
		const user = await createUser();
		expect(await service.getUserName(user.id)).toBe(user.name);
		await prisma.user.update({ where: { id: user.id }, data: { nickname: "Nick" } });
		expect(await service.getUserName(user.id)).toBe("Nick");
		expect(await service.getUserName(99_999_999)).toBeNull();
	});

	it("getNickname returns the nickname, or the login name when none is set (Batch 9)", async () => {
		const user = await createUser();
		expect(await service.getNickname(user.id)).toBe(user.name);
		await prisma.user.update({ where: { id: user.id }, data: { nickname: "Nick" } });
		expect(await service.getNickname(user.id)).toBe("Nick");
		expect(await service.getNickname(99_999_999)).toBeNull();
	});

	it("setLastIP writes lastIP only", async () => {
		const user = await userAt("203.0.113.1");
		await service.setLastIP(user.id, "203.0.113.2");
		expect(await row(user.id)).toMatchObject({ registrationIP: "203.0.113.1", lastIP: "203.0.113.2" });
	});

	it("logoutFromAllDevices deletes every session of the user and nobody else's", async () => {
		const user = await createUser();
		const other = await createUser();
		await prisma.session.createMany({
			data: [
				{ userId: user.id, expiresAt: new Date(Date.now() + HOUR) },
				{ userId: user.id, expiresAt: new Date(Date.now() + HOUR) },
				{ userId: other.id, expiresAt: new Date(Date.now() + HOUR) }
			]
		});
		expect(await service.logoutFromAllDevices(user.id)).toEqual({ success: true });
		expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
		expect(await prisma.session.count({ where: { userId: other.id } })).toBe(1);
	});

	it("deleteAccount throws 'User not found' for an unknown id", async () => {
		await expect(service.deleteAccount(99_999_999)).rejects.toThrow("User not found");
	});

	it("updateUser: the display name rule applies to the trimmed, changed nickname as a ValidationError; a linked Discord handle throws a plain Error", async () => {
		const user = await createUser();
		const RULE = "The display name must be 3 to 16 letters, digits, _ or -";
		expect(await service.updateUser(user.id, { nickname: `   ${"a".repeat(16)}` })).toEqual({ success: true });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).nickname).toBe("a".repeat(16));
		for (const nickname of ["b".repeat(17), "   ", "", "ab", "two words", "dot.name"]) {
			await expect(service.updateUser(user.id, { nickname }), nickname).rejects.toThrow(RULE);
			await expect(service.updateUser(user.id, { nickname }), nickname).rejects.toBeInstanceOf(ValidationError);
		}
		await expect(service.updateUser(user.id, { nickname: "fuckface" })).rejects.toThrow("The display name contains offensive words");
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).nickname).toBe("a".repeat(16));
		// A name stored before the rule passes while it is unchanged, alone or with another setting.
		await prisma.user.update({ where: { id: user.id }, data: { nickname: "Old Näme \u{1F600}" } });
		expect(await service.updateUser(user.id, { nickname: "Old Näme \u{1F600}", showLastPixel: false })).toEqual({ success: true });
		expect(await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject({ nickname: "Old Näme \u{1F600}", showLastPixel: false });
		await expect(service.updateUser(user.id, { nickname: "Old Näme" })).rejects.toThrow(RULE);
		// No nickname yet: the login name sent back is no change and nothing is stored.
		await prisma.user.update({ where: { id: user.id }, data: { nickname: null } });
		expect(await service.updateUser(user.id, { nickname: user.name })).toEqual({ success: true });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).nickname).toBeNull();
		await prisma.user.update({ where: { id: user.id }, data: { discord: "linked", discordUserId: uniqueDiscordId() } });
		await expect(service.updateUser(user.id, { discord: "other" })).rejects.toThrow("Can’t change Discord username while account is linked.");
		await expect(service.updateUser(user.id, { discord: "other" })).rejects.not.toBeInstanceOf(ValidationError);
		expect(await service.updateUser(user.id, { discord: "linked" })).toEqual({ success: true });
	});

	it("updateUser HTML-escapes the Discord handle at the service level too (the route validator normally blocks these characters)", async () => {
		const user = await createUser();
		expect(await service.updateUser(user.id, { discord: "a&b<c>" })).toEqual({ success: true });
		expect((await row(user.id)).discord).toBe("a&amp;b&lt;c&gt;");
	});

	it("deleteAccount leaves the alliance: an empty alliance is dissolved, otherwise the seat passes to the longest-standing member (Batch 3, BUG-34h)", async () => {
		const sole = await createUser();
		const empty = await prisma.alliance.create({ data: { name: `Ghosts${process.pid}_${sole.id}` } });
		await prisma.user.update({ where: { id: sole.id }, data: { allianceId: empty.id, allianceRole: "admin", allianceJoinedAt: new Date() } });
		expect(await service.deleteAccount(sole.id)).toEqual({ success: true });
		expect(await row(sole.id)).toMatchObject({ role: "deleted", allianceId: null, allianceRole: "member" });
		expect(await prisma.alliance.count({ where: { id: empty.id } })).toBe(0);
	
		const admin = await createUser();
		const elder = await createUser();
		const newer = await createUser();
		const crew = await prisma.alliance.create({ data: { name: `Crew${process.pid}_${admin.id}` } });
		await prisma.user.update({ where: { id: admin.id }, data: { allianceId: crew.id, allianceRole: "admin", allianceJoinedAt: new Date(Date.now() - 3000) } });
		await prisma.user.update({ where: { id: elder.id }, data: { allianceId: crew.id, allianceRole: "member", allianceJoinedAt: new Date(Date.now() - 2000) } });
		await prisma.user.update({ where: { id: newer.id }, data: { allianceId: crew.id, allianceRole: "member", allianceJoinedAt: new Date(Date.now() - 1000) } });
		expect(await service.deleteAccount(admin.id)).toEqual({ success: true });
		expect(await row(admin.id)).toMatchObject({ allianceId: null, allianceRole: "member" });
		expect((await row(elder.id)).allianceRole).toBe("admin");
		expect((await row(newer.id)).allianceRole).toBe("member");
		expect(await prisma.alliance.count({ where: { id: crew.id } })).toBe(1);
	});
});

describe("UserService.updateProfilePicture", () => {
	const png = `data:image/png;base64,${FAKE_PNG.toString("base64")}`;

	it("rejects bad inputs with a ValidationError carrying the specific message", async () => {
		const user = await createUser({ droplets: 50_000 });
		const cases: [unknown, string][] = [
			["", "Invalid picture URL"],
			[42, "Invalid picture URL"],
			[`data:image/png;base64,${"A".repeat(100_001)}`, "Picture URL too long"],
			["data:image/png", "Invalid data URL format"],
			["data:image/png;base64,a,b", "Invalid data URL format - missing data part"],
			["data:text/plain;base64,QUJD", "Invalid image type in data URL"],
			["data:image/png;base64,", "Invalid data URL format - empty data"],
			["data:image/png;base64,not base64!", "Invalid base64 data in URL"],
			["ftp://cdn.example.com/a.png", "Only HTTP/HTTPS URLs are allowed"],
			["http://localhost/a.png", "Local URLs are not allowed"],
			["http://127.0.0.1/a.png", "Local URLs are not allowed"],
			["not a url", "Invalid URL format"]
		];
		for (const [input, message] of cases) {
			const attempt = service.updateProfilePicture(user.id, input as string);
			await expect(attempt).rejects.toBeInstanceOf(ValidationError);
			await expect(attempt).rejects.toThrow(message);
		}
		expect(await prisma.profilePicture.count({ where: { userId: user.id } })).toBe(0);
		expect((await row(user.id)).droplets).toBe(50_000);
	});

	it("stores data URLs and https URLs, sets the picture and charges 20 000 droplets only while the balance covers it (Batch 3, BUG-34a)", async () => {
		const user = await createUser({ droplets: 40_000 });
		const first = await service.updateProfilePicture(user.id, png);
		expect(first).toEqual({ success: true, pictureId: expect.any(Number) });
		const second = await service.updateProfilePicture(user.id, "https://cdn.example.com/avatar.png");
		expect(second.pictureId).toBeGreaterThan(first.pictureId);
		expect(await row(user.id)).toMatchObject({ picture: "https://cdn.example.com/avatar.png", droplets: 0 });
		await expect(service.updateProfilePicture(user.id, png)).rejects.toThrow("You do not have enough droplets.");
		expect(await row(user.id)).toMatchObject({ picture: "https://cdn.example.com/avatar.png", droplets: 0 });
		expect(await service.getProfilePictures(user.id)).toEqual([
			{ id: second.pictureId, url: "https://cdn.example.com/avatar.png" },
			{ id: first.pictureId, url: png }
		]);
	});

	it("changeProfilePicture: null clears, own live picture selects, anything else is a ValidationError", async () => {
		const user = await createUser();
		const other = await createUser();
		const mine = await prisma.profilePicture.create({ data: { userId: user.id, url: png } });
		const binned = await prisma.profilePicture.create({ data: { userId: user.id, url: png, deletedAt: new Date() } });
		const theirs = await prisma.profilePicture.create({ data: { userId: other.id, url: png } });
		expect(await service.changeProfilePicture(user.id, mine.id)).toEqual({ success: true });
		expect((await row(user.id)).picture).toBe(png);
		for (const id of [binned.id, theirs.id, 99_999_999]) {
			await expect(service.changeProfilePicture(user.id, id)).rejects.toThrow("Profile picture not found or access denied");
		}
		expect(await service.changeProfilePicture(user.id, null)).toEqual({ success: true });
		expect((await row(user.id)).picture).toBeNull();
		expect(await service.getProfilePictures(user.id)).toEqual([{ id: mine.id, url: png }]);
	});
});

describe("UserService.ban — state machine and IP cascade", () => {
	it("ban(true): flags the user, stores the reason, stamps suspendedAt, bans the IP once and cascades to every unbanned account on it", async () => {
		const ip = uniqueIp();
		const target = await userAt(ip);
		const roommate = await createUser();
		await prisma.user.update({ where: { id: roommate.id }, data: { lastIP: ip } });
		const alreadyBanned = await userAt(ip, { banned: true });
		const bystander = await userAt(uniqueIp());
		const before = Date.now();

		await service.ban(target.id, true, BanReason.Griefing, false, 42);

		const banned = await row(target.id);
		expect(banned).toMatchObject({ banned: true, suspensionReason: "griefing" });
		expect(banned.suspendedAt!.getTime()).toBeGreaterThanOrEqual(before - 1000);
		const victim = await row(roommate.id);
		expect(victim).toMatchObject({ banned: true, suspensionReason: "griefing" });
		expect(victim.suspendedAt).not.toBeNull();
		expect(await row(alreadyBanned.id)).toMatchObject({ banned: true, suspendedAt: null });
		expect(await row(bystander.id)).toMatchObject({ banned: false, suspensionReason: null });

		// One BannedIP row for the target (registrationIP and lastIP are the same address) — none for the victim.
		const rows = await prisma.bannedIP.findMany({ where: { cidr: `${ip}/32` } });
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ userId: target.id, ipv4Min: ipv4ToNumber(ip), ipv4Max: ipv4ToNumber(ip), suspensionReason: "griefing", ipv6Min: null });
		expect(await prisma.bannedIP.count({ where: { userId: roommate.id } })).toBe(0);
		expect(await authService.getBan({ ip })).toEqual({ reason: BanReason.Griefing });

		const targetLog = await prisma.moderationLog.findFirstOrThrow({ where: { action: "ban", targetUserId: target.id } });
		expect(targetLog.actorId).toBe(42);
		expect(JSON.parse(targetLog.details)).toEqual({ reason: "griefing", viaIpCascade: false });
		const victimLog = await prisma.moderationLog.findFirstOrThrow({ where: { action: "ban", targetUserId: roommate.id } });
		expect(victimLog.actorId).toBe(0);
		expect(JSON.parse(victimLog.details)).toEqual({ reason: "griefing", viaIpCascade: true });
		expect(await prisma.moderationLog.count({ where: { targetUserId: alreadyBanned.id } })).toBe(0);
	});

	it("re-banning an already banned user keeps suspendedAt, may change the reason, and logs nothing new", async () => {
		const target = await userAt(uniqueIp());
		await service.ban(target.id, true, BanReason.Bot);
		const first = await row(target.id);
		await service.ban(target.id, true, BanReason.Doxxing);
		const second = await row(target.id);
		expect(second.suspendedAt!.getTime()).toBe(first.suspendedAt!.getTime());
		expect(second.suspensionReason).toBe("doxxing");
		// LOCK-IN T-6: a re-ban changes the reason without an audit row (no fix ID yet); a fix will log the change (count 2)
		expect(await prisma.moderationLog.count({ where: { action: "ban", targetUserId: target.id } })).toBe(1);
	});

	it("administrators cannot be banned: silent no-op, no IP rows, no log", async () => {
		const ip = uniqueIp();
		const admin = await userAt(ip, { role: UserRole.Admin });
		await service.ban(admin.id, true, BanReason.Other, false, 42);
		expect(await row(admin.id)).toMatchObject({ banned: false, suspensionReason: null, suspendedAt: null });
		expect(await prisma.bannedIP.count({ where: { cidr: `${ip}/32` } })).toBe(0);
		expect(await prisma.moderationLog.count({ where: { targetUserId: admin.id } })).toBe(0);
	});

	it("unbanning the ORIGINAL lifts the IP rows for that address AND the cascade victims (Batch 6, BUG-13)", async () => {
		const ip = uniqueIp();
		const target = await userAt(ip);
		const roommate = await userAt(ip);
		await service.ban(target.id, true, BanReason.Griefing, false, 42);
		expect((await row(roommate.id)).banned).toBe(true);

		await service.ban(target.id, false, null, false, 42);

		expect(await row(target.id)).toMatchObject({ banned: false, suspensionReason: null });
		expect(await prisma.bannedIP.count({ where: { cidr: `${ip}/32` } })).toBe(0);
		expect(await authService.getBan({ ip })).toBeNull();
		expect(await row(roommate.id)).toMatchObject({ banned: false, suspensionReason: null, bannedViaUserId: null });
		expect(await prisma.moderationLog.count({ where: { action: "unban", targetUserId: roommate.id } })).toBe(1);
		const log = await prisma.moderationLog.findFirstOrThrow({ where: { action: "unban", targetUserId: target.id } });
		expect(log.actorId).toBe(42);
		expect(JSON.parse(log.details)).toEqual({ reason: null, viaIpCascade: false });
	});

	it("a cascade victim is stamped with the user whose ban reached them (Batch 6, BUG-13)", async () => {
		const ip = uniqueIp();
		const target = await userAt(ip);
		const roommate = await userAt(ip);
		await service.ban(target.id, true, BanReason.Griefing);
		expect(await row(roommate.id)).toMatchObject({ banned: true, bannedViaUserId: target.id });
		expect((await row(target.id)).bannedViaUserId).toBeNull();
	});

	it("unbanning a cascade VICTIM on their own clears their flag; the origin's row keeps the shared address banned (Batch 2, X-13; was: released it, Batch 6)", async () => {
		const ip = uniqueIp();
		const target = await userAt(ip);
		const roommate = await userAt(ip);
		await service.ban(target.id, true, BanReason.Griefing);

		await service.ban(roommate.id, false, null, false, 7);

		expect(await row(roommate.id)).toMatchObject({ banned: false, suspensionReason: null, bannedViaUserId: null });
		expect(await row(target.id)).toMatchObject({ banned: true });
		expect((await prisma.bannedIP.findMany({ where: { cidr: `${ip}/32` } })).map(r => r.userId)).toEqual([target.id]);
		expect(await authService.getBan({ ip })).toEqual({ reason: BanReason.Griefing });
		expect(await prisma.moderationLog.count({ where: { action: "unban", targetUserId: roommate.id } })).toBe(1);

		await service.ban(target.id, false, null, false, 7);
		expect(await authService.getBan({ ip })).toBeNull();
	});

	it("unbans leave imported IP-list ranges alone", async () => {
		const ip = uniqueIp();
		const num = ipv4ToNumber(ip);
		await prisma.bannedIP.create({ data: { cidr: `${ip}/24`, ipv4Min: num - 8, ipv4Max: num + 8, suspensionReason: BanReason.IPList } });
		try {
			const target = await userAt(ip);
			const roommate = await userAt(ip);
			await service.ban(target.id, true, BanReason.Griefing);
			await service.ban(roommate.id, false, null, false, 7);
			expect(await prisma.bannedIP.count({ where: { cidr: `${ip}/32` } })).toBe(1);
			await service.ban(target.id, false, null, false, 7);
			expect(await prisma.bannedIP.count({ where: { cidr: `${ip}/32` } })).toBe(0);
			expect(await prisma.bannedIP.count({ where: { cidr: `${ip}/24` } })).toBe(1);
		} finally {
			await prisma.bannedIP.deleteMany({ where: { cidr: `${ip}/24` } });
		}
	});

	it("bans BOTH addresses when registration and last IP differ, and cascades over either of them", async () => {
		const ip1 = uniqueIp();
		const ip2 = uniqueIp();
		const target = await createUser();
		await prisma.user.update({ where: { id: target.id }, data: { registrationIP: ip1, lastIP: ip2 } });
		const viaRegistration = await userAt(ip1);
		const viaLast = await createUser();
		await prisma.user.update({ where: { id: viaLast.id }, data: { registrationIP: uniqueIp(), lastIP: ip2 } });

		await service.ban(target.id, true, BanReason.MultiAccounting, false, 42);

		const rows = await prisma.bannedIP.findMany({ where: { userId: target.id }, orderBy: { id: "asc" } });
		expect(rows.map(r => r.cidr)).toEqual([`${ip1}/32`, `${ip2}/32`]);
		expect((await row(viaRegistration.id)).banned).toBe(true);
		expect((await row(viaLast.id)).banned).toBe(true);
		expect(await authService.getBan({ ip: ip1 })).toEqual({ reason: BanReason.MultiAccounting });
		expect(await authService.getBan({ ip: ip2 })).toEqual({ reason: BanReason.MultiAccounting });
	});

	it("an account with no recorded IPs is flagged without any BannedIP row", async () => {
		const user = await createUser();
		expect(await row(user.id)).toMatchObject({ registrationIP: null, lastIP: null });
		await service.ban(user.id, true, BanReason.Other, false, 42);
		expect(await row(user.id)).toMatchObject({ banned: true, suspensionReason: "other" });
		expect(await prisma.bannedIP.count({ where: { userId: user.id } })).toBe(0);
	});

	it("a direct recursive call (isRecursive=true) flags and logs the user as a cascade victim without touching BannedIP", async () => {
		const ip = uniqueIp();
		const user = await userAt(ip);
		await service.ban(user.id, true, BanReason.Bot, true);
		expect(await row(user.id)).toMatchObject({ banned: true, suspensionReason: "bot" });
		expect(await prisma.bannedIP.count({ where: { cidr: `${ip}/32` } })).toBe(0);
		const log = await prisma.moderationLog.findFirstOrThrow({ where: { action: "ban", targetUserId: user.id } });
		expect(log.actorId).toBe(0);
		expect(JSON.parse(log.details)).toEqual({ reason: "bot", viaIpCascade: true });
	});

	it("ban(true) with a null reason is refused before anything is written (Batch 9)", async () => {
		const ip = uniqueIp();
		const user = await userAt(ip);
		await expect(service.ban(user.id, true, null, false, 42)).rejects.toThrow("A ban needs a reason");
		expect(await row(user.id)).toMatchObject({ banned: false, suspensionReason: null, suspendedAt: null });
		expect(await prisma.bannedIP.count({ where: { cidr: `${ip}/32` } })).toBe(0);
		expect(await prisma.moderationLog.count({ where: { targetUserId: user.id } })).toBe(0);
	});

	it("ban(unknown user) rejects at the row update, in both directions", async () => {
		await expect(service.ban(99_999_999, true, BanReason.Other)).rejects.toThrow();
		await expect(service.ban(99_999_999, false, null)).rejects.toThrow();
	});

	it("an administrator who is somehow flagged CAN be unbanned — only state=true is refused", async () => {
		const admin = await createUser({ role: UserRole.Admin, banned: true });
		await prisma.user.update({ where: { id: admin.id }, data: { suspensionReason: BanReason.Other } });
		await service.ban(admin.id, false, null, false, 42);
		expect(await row(admin.id)).toMatchObject({ banned: false, suspensionReason: null });
		expect(await prisma.moderationLog.count({ where: { action: "unban", targetUserId: admin.id } })).toBe(1);
	});

	it("re-banning with another reason leaves the existing BannedIP row — and its ORIGINAL reason — untouched", async () => {
		const ip = uniqueIp();
		const target = await userAt(ip);
		await service.ban(target.id, true, BanReason.Bot);
		await service.ban(target.id, true, BanReason.Doxxing);
		const rows = await prisma.bannedIP.findMany({ where: { userId: target.id } });
		expect(rows).toHaveLength(1);
		expect(rows[0]!.suspensionReason).toBe("bot");
		expect((await row(target.id)).suspensionReason).toBe("doxxing");
		expect(await authService.getBan({ ip })).toEqual({ reason: BanReason.Bot });
	});

	it("unbanning one account deletes only its own BannedIP rows (Batch 2, X-13): another banned account keeps its row on the same address", async () => {
		const ip = uniqueIp();
		const first = await userAt(ip);
		const second = await userAt(ip);
		await service.ban(first.id, true, BanReason.Griefing); // first gets a row; second is cascaded without one
		await service.ban(second.id, true, BanReason.Griefing); // explicit re-ban: now second gets its own row
		expect(await prisma.bannedIP.count({ where: { cidr: `${ip}/32` } })).toBe(2);

		await service.ban(first.id, false, null);

		expect((await prisma.bannedIP.findMany({ where: { cidr: `${ip}/32` } })).map(r => r.userId)).toEqual([second.id]);
		expect(await row(second.id)).toMatchObject({ banned: true, suspensionReason: "griefing" });
		// The address stays banned while second is banned.
		expect(await authService.getBan({ ip })).toEqual({ reason: BanReason.Griefing });
	});

	it("an unban keeps an imported single-address list row (userId NULL) and another user's row for the same address (Batch 2, X-13)", async () => {
		const ip = uniqueIp();
		const num = ipv4ToNumber(ip);
		const listRow = await prisma.bannedIP.create({ data: { cidr: `${ip}/32`, ipv4Min: num, ipv4Max: num, suspensionReason: BanReason.IPList } });
		try {
			const other = await createUser({ banned: true });
			const otherRow = await prisma.bannedIP.create({ data: { cidr: `${ip}/32`, ipv4Min: num, ipv4Max: num, suspensionReason: BanReason.Bot, userId: other.id } });
			const user = await userAt(ip);
			await service.ban(user.id, true, BanReason.Griefing);
			expect(await prisma.bannedIP.count({ where: { userId: user.id } })).toBe(1);

			await service.ban(user.id, false, null);

			expect(await prisma.bannedIP.count({ where: { userId: user.id } })).toBe(0);
			expect((await prisma.bannedIP.findMany({ where: { cidr: `${ip}/32` }, orderBy: { id: "asc" } })).map(r => r.id)).toEqual([listRow.id, otherRow.id]);
			expect(await authService.getBan({ ip })).not.toBeNull();
		} finally {
			await prisma.bannedIP.deleteMany({ where: { cidr: `${ip}/32` } });
		}
	});

	it("unbanning a user who is not banned is a silent no-op with no log", async () => {
		const user = await userAt(uniqueIp());
		await service.ban(user.id, false, null);
		expect(await row(user.id)).toMatchObject({ banned: false, suspensionReason: null, suspendedAt: null });
		expect(await prisma.moderationLog.count({ where: { targetUserId: user.id } })).toBe(0);
	});

	it("bans and looks up IPv6 addresses through the byte-range columns", async () => {
		const ip = "2001:db8:1234::1";
		const user = await userAt(ip);
		await service.ban(user.id, true, BanReason.Bot);
		const rows = await prisma.bannedIP.findMany({ where: { userId: user.id } });
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ cidr: `${ip}/128`, ipv4Min: null, ipv4Max: null });
		expect(rows[0]!.ipv6Min).toHaveLength(16);
		expect(await authService.getBan({ ip })).toEqual({ reason: BanReason.Bot });
		expect(await authService.getBan({ ip: "2001:db8:1234::2" })).toBeNull();
	});
});

describe("IP cascade policy (Batch 2, X-11, owner decision Q7)", () => {
	it("skips every staff role, bans the other accounts, and logs the list of cascaded accounts", async () => {
		const ip = uniqueIp();
		const target = await userAt(ip);
		const player = await userAt(ip);
		const moderator = await userAt(ip, { role: UserRole.Moderator });
		const admin = await userAt(ip, { role: UserRole.Admin });
		const spy = vi.spyOn(console, "log");
		try {
			await service.ban(target.id, true, BanReason.MultiAccounting, false, 42);
			expect(spy).toHaveBeenCalledWith(`[Ban] IP cascade from user ${target.id} on ${ip}/32 banned 1 account(s): ${player.name}#${player.id}`);
			expect(spy).toHaveBeenCalledWith(`[Ban] IP cascade from user ${target.id} on ${ip}/32 skips 2 staff account(s): #${moderator.id}, #${admin.id}`);
		} finally {
			spy.mockRestore();
		}
		expect(await row(player.id)).toMatchObject({ banned: true, bannedViaUserId: target.id });
		for (const staff of [moderator, admin]) {
			expect(await row(staff.id)).toMatchObject({ banned: false, bannedViaUserId: null });
			expect(await prisma.moderationLog.count({ where: { targetUserId: staff.id } })).toBe(0);
		}
	});

	it("bans all five other accounts at the cap; staff accounts do not count towards it", async () => {
		const ip = uniqueIp();
		const target = await userAt(ip);
		const others = [];
		for (let i = 0; i < 5; i++) others.push(await userAt(ip));
		await userAt(ip, { role: UserRole.Moderator });
		await service.ban(target.id, true, BanReason.Bot);
		for (const other of others) {
			expect(await row(other.id)).toMatchObject({ banned: true, suspensionReason: "bot", bannedViaUserId: target.id });
		}
	});

	it("bans none of them when more than five other accounts share the address, logs why, and still bans the address", async () => {
		const ip = uniqueIp();
		const target = await userAt(ip);
		const others = [];
		for (let i = 0; i < 6; i++) others.push(await userAt(ip));
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			await service.ban(target.id, true, BanReason.Bot);
			expect(warn).toHaveBeenCalledWith(`[Ban] IP cascade from user ${target.id} on ${ip}/32 bans nobody: 6 accounts share the address (limit 5)`);
		} finally {
			warn.mockRestore();
		}
		expect(await row(target.id)).toMatchObject({ banned: true });
		for (const other of others) {
			expect(await row(other.id)).toMatchObject({ banned: false, bannedViaUserId: null });
		}
		expect(await authService.getBan({ ip })).toEqual({ reason: BanReason.Bot });
	});

	it("the cap applies per address: a crowded registration address bans nobody while the quiet last address still cascades", async () => {
		const crowded = uniqueIp();
		const quiet = uniqueIp();
		const target = await createUser();
		await prisma.user.update({ where: { id: target.id }, data: { registrationIP: crowded, lastIP: quiet } });
		const crowd = [];
		for (let i = 0; i < 6; i++) crowd.push(await userAt(crowded));
		const roommate = await userAt(quiet);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			await service.ban(target.id, true, BanReason.Griefing);
		} finally {
			warn.mockRestore();
		}
		expect(await row(roommate.id)).toMatchObject({ banned: true, bannedViaUserId: target.id });
		for (const other of crowd) expect((await row(other.id)).banned).toBe(false);
	});
});

describe("UserService.timeout", () => {
	it("keeps the charges earned before a timeout and gains none during it", async () => {
		const user = await createUser();
		// 10 charges, 5 minutes old at 30 s each: 20 now (the default maximum).
		await prisma.user.update({ where: { id: user.id }, data: { currentCharges: 4, maxCharges: 100, chargesCooldownMs: 30_000, chargesLastUpdatedAt: new Date(Date.now() - 5 * 60_000) } });
		await service.timeout(user.id, true);
		const during = await row(user.id);
		expect(during.currentCharges).toBeGreaterThanOrEqual(14);
		expect(during.currentCharges).toBeLessThan(14.5);
		// An hour into the timeout the player still has the same charges.
		await prisma.user.update({ where: { id: user.id }, data: { chargesLastUpdatedAt: new Date(Date.now() - HOUR) } });
		expect(calculateChargeRecharge(during.currentCharges, 100, new Date(Date.now() - HOUR), 30_000, during)).toBe(during.currentCharges);
		await service.timeout(user.id, false);
		const after = await row(user.id);
		expect(after.currentCharges).toBe(during.currentCharges);
		expect(Date.now() - after.chargesLastUpdatedAt.getTime()).toBeLessThan(5000);
	});

	it("a ban freezes the charges and an unban restarts the clock", async () => {
		const user = await createUser();
		await prisma.user.update({ where: { id: user.id }, data: { currentCharges: 4, maxCharges: 100, chargesCooldownMs: 30_000, chargesLastUpdatedAt: new Date(Date.now() - 5 * 60_000) } });
		await service.ban(user.id, true, BanReason.Other, false, 42);
		const banned = await row(user.id);
		expect(banned.currentCharges).toBeGreaterThanOrEqual(14);
		expect(banned.currentCharges).toBeLessThan(14.5);
		await prisma.user.update({ where: { id: user.id }, data: { chargesLastUpdatedAt: new Date(Date.now() - HOUR) } });
		await service.ban(user.id, false, null, false, 42);
		const after = await row(user.id);
		expect(after.currentCharges).toBe(banned.currentCharges);
		expect(Date.now() - after.chargesLastUpdatedAt.getTime()).toBeLessThan(5000);
	});

	it("timeout(true) on a clean account: timeoutUntil is three days out and suspendedAt is stamped", async () => {
		const user = await createUser();
		const before = Date.now();
		await service.timeout(user.id, true);
		const after = await row(user.id);
		// 70-74 h: setDate(+3) spans 71 or 73 h across a DST change.
		expect(after.timeoutUntil.getTime() - before).toBeGreaterThan(70 * HOUR);
		expect(after.timeoutUntil.getTime() - before).toBeLessThan(74 * HOUR);
		expect(after.suspendedAt!.getTime()).toBeGreaterThanOrEqual(before - 1000);
	});

	it("extending an active timeout moves timeoutUntil but keeps suspendedAt", async () => {
		const user = await createUser();
		await service.timeout(user.id, true);
		const first = await row(user.id);
		await prisma.user.update({ where: { id: user.id }, data: { timeoutUntil: new Date(Date.now() + HOUR) } });
		await service.timeout(user.id, true);
		const second = await row(user.id);
		expect(second.timeoutUntil.getTime()).toBeGreaterThan(Date.now() + 71 * HOUR);
		expect(second.suspendedAt!.getTime()).toBe(first.suspendedAt!.getTime());
	});

	it("timeout(true) on a banned account sets the date without stamping suspendedAt", async () => {
		const user = await createUser({ banned: true });
		await service.timeout(user.id, true);
		const after = await row(user.id);
		expect(after.timeoutUntil.getTime()).toBeGreaterThan(Date.now() + 71 * HOUR);
		expect(after.suspendedAt).toBeNull();
	});

	it("administrators cannot be timed out (no-op)", async () => {
		const admin = await createUser({ role: UserRole.Admin });
		const before = await row(admin.id);
		await service.timeout(admin.id, true);
		const after = await row(admin.id);
		expect(after.timeoutUntil.getTime()).toBe(before.timeoutUntil.getTime());
		expect(after.suspendedAt).toBeNull();
	});

	it("timeout(false) sets timeoutUntil to now — admins included — and leaves suspendedAt alone", async () => {
		const user = await createUser();
		await service.timeout(user.id, true);
		const stamped = (await row(user.id)).suspendedAt;
		const before = Date.now();
		await service.timeout(user.id, false);
		const lifted = await row(user.id);
		expect(lifted.timeoutUntil.getTime()).toBeGreaterThanOrEqual(before - 1000);
		expect(lifted.timeoutUntil.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
		expect(lifted.suspendedAt!.getTime()).toBe(stamped!.getTime());

		const admin = await createUser({ role: UserRole.Admin });
		await prisma.user.update({ where: { id: admin.id }, data: { timeoutUntil: new Date(Date.now() + HOUR) } });
		await service.timeout(admin.id, false);
		expect((await row(admin.id)).timeoutUntil.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
	});

	it("timeout(unknown user) rejects at the row update, in both directions", async () => {
		await expect(service.timeout(99_999_999, true)).rejects.toThrow();
		await expect(service.timeout(99_999_999, false)).rejects.toThrow();
	});
});

describe("AuthService.getBan / messageForBanReason", () => {
	it("returns null for a clean address and for malformed input", async () => {
		expect(await authService.getBan({ ip: uniqueIp() })).toBeNull();
		expect(await authService.getBan({ ip: "abc" })).toBeNull();
		expect(await authService.getBan({ ip: "" })).toBeNull();
		expect(await authService.getBan({ ip: "1.2.3.4", country: "T1" })).toBeNull(); // BLOCK_TOR is off
	});

	it("finds userless range rows and per-user rows keyed on the same /32", async () => {
		// A dedicated documentation block, well away from the 10.x.x.x addresses uniqueIp() hands out.
		await prisma.bannedIP.create({
			data: { cidr: "192.0.2.0/24", ipv4Min: ipv4ToNumber("192.0.2.0"), ipv4Max: ipv4ToNumber("192.0.2.255"), suspensionReason: BanReason.IPList }
		});
		expect(await authService.getBan({ ip: "192.0.2.77" })).toEqual({ reason: BanReason.IPList });
		expect(await authService.getBan({ ip: "192.0.3.1" })).toBeNull();
		const owner = await createUser();
		const ip2 = uniqueIp();
		await prisma.bannedIP.create({ data: { cidr: `${ip2}/32`, ipv4Min: ipv4ToNumber(ip2), ipv4Max: ipv4ToNumber(ip2), suspensionReason: BanReason.Bot, userId: owner.id } });
		expect(await authService.getBan({ ip: ip2 })).toEqual({ reason: BanReason.Bot });
	});

	it("a user-keyed row covering a RANGE never matches: user-keyed rows only match on the exact /32 cidr", async () => {
		// TEST-NET-2, well away from the 10.x.x.x addresses uniqueIp() hands out and the 192.0.2.x block above.
		const owner = await createUser();
		await prisma.bannedIP.create({
			data: { cidr: "198.51.100.0/24", ipv4Min: ipv4ToNumber("198.51.100.0"), ipv4Max: ipv4ToNumber("198.51.100.255"), suspensionReason: BanReason.Bot, userId: owner.id }
		});
		expect(await authService.getBan({ ip: "198.51.100.7" })).toBeNull();
		await prisma.bannedIP.create({
			data: { cidr: "198.51.100.7/32", ipv4Min: ipv4ToNumber("198.51.100.7"), ipv4Max: ipv4ToNumber("198.51.100.7"), suspensionReason: BanReason.Doxxing, userId: owner.id }
		});
		expect(await authService.getBan({ ip: "198.51.100.7" })).toEqual({ reason: BanReason.Doxxing });
	});

	it("banUser(true) throws 'User not found' for an unknown id; banUser(false) for an unknown id does nothing", async () => {
		await expect(authService.banUser(99_999_999, true, BanReason.Other)).rejects.toThrow("User not found");
		await expect(authService.banUser(99_999_999, false, null)).resolves.toBeUndefined();
	});

	it("maps every reason to its message and unknown reasons to Other", () => {
		const expected: Record<string, string> = {
			[BanReason.InappropriateContent]: "Inappropriate content",
			[BanReason.HateSpeech]: "Hate speech",
			[BanReason.Doxxing]: "Doxxing",
			[BanReason.Bot]: "Botting",
			[BanReason.Griefing]: "Griefing",
			[BanReason.MultiAccounting]: "Multi-accounting",
			[BanReason.Other]: "Other",
			[BanReason.IPList]: "VPNs are not permitted"
		};
		for (const [reason, message] of Object.entries(expected)) {
			expect(authService.messageForBanReason(reason as BanReason)).toBe(message);
		}
		expect(authService.messageForBanReason("nonsense" as BanReason)).toBe("Other");
	});
});
