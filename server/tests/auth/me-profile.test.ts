import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
	process.env["EMAIL_ENCRYPTION_KEY"] = "test-email-key-0123456789abcdef";
});

import { agent } from "../helpers/app.js";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { encryptEmail, hashEmail } from "../../src/services/account-security.js";
import { invalidateEventCache } from "../../src/services/game-event.js";
import { createSession, loggedIn, signToken, uniqueDiscordId, uniqueEmail } from "./helpers.js";

const EXPERIMENTS = {
	"2025-09_pawtect": { variant: "disabled" },
	"2025-09_discord_linking": { enabled: false }
};

describe("GET /me", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("401 without a session", async () => {
		const res = await (await agent()).get("/me");
		expect(res.status).toBe(401);
		expect(res.body).toEqual({ error: "Unauthorized", status: 401 });
	});

	it("returns the full profile shape for a fresh account", async () => {
		const { user, agent: a } = await loggedIn({ droplets: 42, pixelsPainted: 7 });
		const res = await a.get("/me");
		expect(res.status).toBe(200);
		expect(res.body).toEqual({
			maxFavoriteLocations: 10,
			experiments: EXPERIMENTS,
			id: user.id,
			email: null,
			emailVerified: false,
			name: user.name,
			username: user.name,
			usernameChangedAt: null,
			discord: "",
			discordUserId: null,
			country: "XX",
			banned: false,
			verified: false,
			suspensionReason: null,
			timeoutUntil: user.timeoutUntil.toISOString(),
			charges: { cooldownMs: 30_000, count: 30, max: 30, boost: null, boosts: { baseMs: 30_000, quietPercent: 0, streakPercent: 0, streakDays: 0, streakStepPercent: 0, streakMaxDays: 6 } },
			droplets: 42,
			equippedFlag: 0,
			extraColorsBitmap: 0,
			ownedColors: [],
			favoriteLocations: [],
			favoriteFolders: [],
			maxFavoriteFolders: 20,
			flagsBitmap: "AA==",
			role: "user",
			isCustomer: false,
			level: 1,
			needsPhoneVerification: false,
			picture: "",
			pixelsPainted: 7,
			// The only painter of this database leads the all-time board.
			topPainter: true,
			streak: { current: 0, best: 0, paintedToday: false, claimedToday: false, nextReward: 50, rewards: [50, 100, 150, 200, 250, 300, 350], resetsAt: expect.any(String) },
			social: { showOnline: true, allowFriendRequests: true, showDiscord: true },
			linked: false,
			linkMethods: { email: false, discord: false, form: false },
			linkForm: { enabled: false, status: "none" },
			paintRequiresLink: false,
			socialRequiresLink: false,
			heldDroplets: 0,
			showLastPixel: true,
			chargesFullDm: false,
			autoBuyProduct: null,
			railButtons: null,
			allianceId: null,
			allianceRole: "member"
		});
	});

	it("name prefers the nickname, email is decrypted, discord/picture fall back to empty strings", async () => {
		const { user, agent: a } = await loggedIn();
		const email = uniqueEmail();
		await prisma.user.update({
			where: { id: user.id },
			data: { nickname: "Nick", email: encryptEmail(email), emailHash: hashEmail(email), emailVerified: true, discord: "disco", picture: "data:image/png;base64,AAAA" }
		});
		const res = await a.get("/me");
		expect(res.body).toMatchObject({ name: "Nick", email, emailVerified: true, discord: "disco", picture: "data:image/png;base64,AAAA" });
	});

	it("charges.boost names the cooldown tier (15 s active, 10 s booster, 5 s special, anything else null); cooldownMs echoes the row", async () => {
		const { user, agent: a } = await loggedIn();
		const cases: [number, string | null][] = [[15_000, "active"], [10_000, "booster"], [5000, "special"], [30_000, null], [12_345, null]];
		for (const [chargesCooldownMs, boost] of cases) {
			await prisma.user.update({ where: { id: user.id }, data: { chargesCooldownMs } });
			const res = await a.get("/me");
			expect(res.body.charges).toEqual({ cooldownMs: chargesCooldownMs, count: 30, max: 30, boost, boosts: { baseMs: chargesCooldownMs, quietPercent: 0, streakPercent: 0, streakDays: 0, streakStepPercent: 0, streakMaxDays: 6 } });
		}
	});

	it("recharges charges from the elapsed time in the response and leaves the row untouched (Batch 2, P26/D24)", async () => {
		const { user, agent: a } = await loggedIn({ currentCharges: 10, maxCharges: 30 });
		const now = Date.now();
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(now);
		await prisma.user.update({ where: { id: user.id }, data: { chargesLastUpdatedAt: new Date(now - 60_000) } });
	
		const res = await a.get("/me");
		expect(res.status).toBe(200);
		expect(res.body.charges).toEqual({ cooldownMs: 30_000, count: 12, max: 30, boost: null, boosts: { baseMs: 30_000, quietPercent: 0, streakPercent: 0, streakDays: 0, streakStepPercent: 0, streakMaxDays: 6 } });
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.currentCharges).toBe(10);
		expect(row.chargesLastUpdatedAt.getTime()).toBe(now - 60_000);
	});

	it("keeps fractional charges (45 s at a 30 s cooldown = 11.5) and caps at max", async () => {
		const { user, agent: a } = await loggedIn({ currentCharges: 10, maxCharges: 30 });
		const now = Date.now();
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(now);
		await prisma.user.update({ where: { id: user.id }, data: { chargesLastUpdatedAt: new Date(now - 45_000) } });
		expect((await a.get("/me")).body.charges.count).toBe(11.5);

		await prisma.user.update({ where: { id: user.id }, data: { currentCharges: 29, chargesLastUpdatedAt: new Date(now - 10 * 60_000) } });
		expect((await a.get("/me")).body.charges.count).toBe(30);
		// The row keeps the stored value: /me no longer writes on read (Batch 2).
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).currentCharges).toBe(29);
	});

	it("at full charges nothing is recomputed or written", async () => {
		const { user, agent: a } = await loggedIn({ currentCharges: 30, maxCharges: 30 });
		const stale = new Date(Date.now() - 24 * 60 * 60 * 1000);
		await prisma.user.update({ where: { id: user.id }, data: { chargesLastUpdatedAt: stale } });
		expect((await a.get("/me")).body.charges.count).toBe(30);
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.chargesLastUpdatedAt.getTime()).toBe(stale.getTime());
	});

	it("while a lower-cooldown game event runs, charges.cooldownMs drops to 2 s and the recharge uses it; boost still names the account tier", async () => {
		const { user, agent: a } = await loggedIn({ currentCharges: 10, maxCharges: 30 });
		const event = await prisma.gameEvent.create({
			data: {
				title: "Speed hour",
				tiles: "[]",
				locationLat: 0,
				locationLng: 0,
				lowerCooldown: true,
				startsAt: new Date(Date.now() - 60_000),
				endsAt: new Date(Date.now() + 60 * 60 * 1000),
				createdBy: user.id
			}
		});
		invalidateEventCache();
		try {
			const now = Date.now();
			vi.useFakeTimers({ toFake: ["Date"] });
			vi.setSystemTime(now);
			await prisma.user.update({ where: { id: user.id }, data: { chargesLastUpdatedAt: new Date(now - 10_000) } });
			const res = await a.get("/me");
			expect(res.status).toBe(200);
			expect(res.body.charges).toEqual({ cooldownMs: 2000, count: 15, max: 30, boost: null, boosts: { baseMs: 30_000, quietPercent: 0, streakPercent: 0, streakDays: 0, streakStepPercent: 0, streakMaxDays: 6 } });
			expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).currentCharges).toBe(10);
		} finally {
			vi.useRealTimers();
			await prisma.gameEvent.delete({ where: { id: event.id } });
			invalidateEventCache();
		}
	});

	it("a corrupt email ciphertext is reported as null (and logged), never as an error", async () => {
		const { user, agent: a } = await loggedIn();
		await prisma.user.update({
			where: { id: user.id },
			data: { email: "enc:v1:AAAAAAAAAAAAAAAA:AAAAAAAAAAAAAAAAAAAAAA==:AAAA", emailHash: hashEmail(uniqueEmail()), emailVerified: true }
		});
		const spy = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const res = await a.get("/me");
			expect(res.status).toBe(200);
			expect(res.body.email).toBeNull();
			expect(res.body.emailVerified).toBe(true);
			expect(spy).toHaveBeenCalledWith("[AccountSecurity] email decrypt failed:", expect.anything());
		} finally {
			spy.mockRestore();
		}
	});

	it("a legacy plaintext email row is passed through as-is", async () => {
		const { user, agent: a } = await loggedIn();
		await prisma.user.update({ where: { id: user.id }, data: { email: "Legacy@Example.com" } });
		expect((await a.get("/me")).body.email).toBe("Legacy@Example.com");
	});

	it("flagsBitmap is the base64 of the stored bytes", async () => {
		const { user, agent: a } = await loggedIn();
		await prisma.user.update({ where: { id: user.id }, data: { flagsBitmap: Buffer.from([1, 2]) } });
		expect((await a.get("/me")).body.flagsBitmap).toBe("AQI=");
	});

	it("lists favourite locations and grows maxFavoriteLocations with pixels painted", async () => {
		const { user, agent: a } = await loggedIn({ pixelsPainted: 900 });
		const home = await prisma.favoriteLocation.create({ data: { userId: user.id, name: "Home", latitude: 1.5, longitude: -2.5 } });
		const work = await prisma.favoriteLocation.create({ data: { userId: user.id, latitude: 3, longitude: 4 } });
		const res = await a.get("/me");
		expect(res.body.maxFavoriteLocations).toBe(11);
		expect(res.body.favoriteLocations).toEqual([
			{ id: home.id, name: "Home", latitude: 1.5, longitude: -2.5, folderId: null },
			{ id: work.id, name: "", latitude: 3, longitude: 4, folderId: null }
		]);
	});

	it("404 'User not found' when the session's user row is gone", async () => {
		const user = await createUser();
		const session = await createSession(user.id);
		await prisma.user.delete({ where: { id: user.id } });
		const res = await (await agent()).get("/me")
			.set("Cookie", `j=${signToken({ userId: user.id, sessionId: session.id })}`);
		expect(res.status).toBe(404);
		expect(res.body).toEqual({ error: "User not found", status: 404 });
	});
});

describe("POST /me/update", () => {
	const RULE = "The display name must be 3 to 16 letters, digits, _ or -";

	it("401 without a session", async () => {
		expect((await (await agent()).post("/me/update")
			.send({ name: "x" })).status).toBe(401);
	});

	it("400 for wrong field types", async () => {
		const { agent: a } = await loggedIn();
		const cases: [object, string][] = [
			[{ name: 5 }, "Invalid name type"],
			[{ showLastPixel: "yes" }, "Invalid showLastPixel type"],
			[{ discord: 7 }, "Invalid discord type"]
		];
		for (const [body, error] of cases) {
			const res = await a.post("/me/update")
				.send(body);
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error, status: 400 });
		}
	});

	it("400 when the display name is empty or whitespace", async () => {
		const { agent: a } = await loggedIn();
		for (const name of ["", "   "]) {
			const res = await a.post("/me/update")
				.send({ name });
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: RULE, status: 400 });
		}
	});

	it("the display name follows the username rule: 3 to 16 letters, digits, _ or -", async () => {
		const { user, agent: a } = await loggedIn();
		for (const name of ["abc", "a".repeat(16), "Cool_Name-42", "MyScript", "Descripta"]) {
			expect((await a.post("/me/update").send({ name })).status, name).toBe(200);
			expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).nickname).toBe(name);
		}
		const refused = ["Tom Jerry", "Neo\u{1F600}", "Zoé", "a.b.c", "ab", "a".repeat(17), "Tom & Jerry", "<b>x</b>", "a>b", "javascript:x", "Jonas=1", `Bob's "quote"`];
		for (const name of refused) {
			const res = await a.post("/me/update")
				.send({ name });
			expect(res.status, name).toBe(400);
			expect(res.body, name).toEqual({ error: RULE, status: 400 });
		}
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).nickname).toBe("Descripta");
	});

	it("400 with the username answer for an offensive display name", async () => {
		const { user, agent: a } = await loggedIn();
		const res = await a.post("/me/update")
			.send({ name: "fuckface" });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "The display name contains offensive words", status: 400 });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).nickname).toBeNull();
	});

	it("display names are not unique: two players may share one", async () => {
		const first = await loggedIn();
		const second = await loggedIn();
		expect((await first.agent.post("/me/update").send({ name: "Twin_Name" })).status).toBe(200);
		expect((await second.agent.post("/me/update").send({ name: "Twin_Name" })).status).toBe(200);
		expect(await prisma.user.count({ where: { nickname: "Twin_Name" } })).toBe(2);
	});

	it("a name stored before the rule is kept: unchanged it passes with other settings, changed it must follow the rule", async () => {
		const { user, agent: a } = await loggedIn();
		await prisma.user.update({ where: { id: user.id }, data: { nickname: "Tom & Jérry \u{1F600}" } });
		const same = await a.post("/me/update")
			.send({ name: "Tom & Jérry \u{1F600}", showLastPixel: false, discord: "tom.j" });
		expect(same.status).toBe(200);
		expect(same.body).toEqual({ success: true });
		expect(await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject({ nickname: "Tom & Jérry \u{1F600}", showLastPixel: false, discord: "tom.j" });
		expect((await a.get("/me")).body.name).toBe("Tom & Jérry \u{1F600}");

		const changed = await a.post("/me/update")
			.send({ name: "Tom & Jerry", showLastPixel: true });
		expect(changed.status).toBe(400);
		expect(changed.body).toEqual({ error: RULE, status: 400 });
		expect(await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject({ nickname: "Tom & Jérry \u{1F600}", showLastPixel: false });

		expect((await a.post("/me/update").send({ name: "Tom_Jerry" })).status).toBe(200);
		// Once replaced, the old name cannot come back.
		expect((await a.post("/me/update").send({ name: "Tom & Jérry \u{1F600}" })).status).toBe(400);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).nickname).toBe("Tom_Jerry");
	});

	it("leading and trailing whitespace is trimmed before the rule and the 16-character value is stored (Batch 9)", async () => {
		const { user, agent: a } = await loggedIn();
		const res = await a.post("/me/update")
			.send({ name: `   ${"a".repeat(16)}` });
		expect(res.status).toBe(200);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).nickname).toBe("a".repeat(16));

		const tooLong = await a.post("/me/update")
			.send({ name: `  ${"b".repeat(17)}  ` });
		expect(tooLong.status).toBe(400);
		expect(tooLong.body).toEqual({ error: RULE, status: 400 });
	});

	it("success: trims and stores the nickname, /me shows it", async () => {
		const { user, agent: a } = await loggedIn();
		const res = await a.post("/me/update")
			.send({ name: "  Neo  " });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).nickname).toBe("Neo");
		expect((await a.get("/me")).body.name).toBe("Neo");
	});

	it("a banned account gets 403 for a new name and keeps its nickname; the unchanged name, showLastPixel and discord still pass (Batch 2, X-18)", async () => {
		const { user, agent: a } = await loggedIn();
		await prisma.user.update({ where: { id: user.id }, data: { nickname: "Before", banned: true, suspensionReason: "griefing" } });
		const res = await a.post("/me/update")
			.send({ name: "After" });
		expect(res.status).toBe(403);
		expect(res.body).toEqual({ error: "Suspended accounts cannot change their name", status: 403 });
		// The suspension answer comes before the display name rule.
		expect((await a.post("/me/update").send({ name: "not valid!" })).body).toEqual({ error: "Suspended accounts cannot change their name", status: 403 });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).nickname).toBe("Before");

		const same = await a.post("/me/update")
			.send({ name: "Before", showLastPixel: false, discord: "neo_1" });
		expect(same.status).toBe(200);
		expect(await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject({ nickname: "Before", showLastPixel: false, discord: "neo_1" });
	});

	it("a nickname of exactly 16 characters is accepted", async () => {
		const { user, agent: a } = await loggedIn();
		const res = await a.post("/me/update")
			.send({ name: "a".repeat(16) });
		expect(res.status).toBe(200);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).nickname).toBe("a".repeat(16));
	});

	it("name, showLastPixel and discord can be changed in one call", async () => {
		const { user, agent: a } = await loggedIn();
		const res = await a.post("/me/update")
			.send({ name: "Trio", showLastPixel: false, discord: "trio.user" });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect(await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject({ nickname: "Trio", showLastPixel: false, discord: "trio.user" });
	});

	it("showLastPixel false is persisted; an empty body is a no-op success", async () => {
		const { user, agent: a } = await loggedIn();
		expect((await a.post("/me/update")
			.send({ showLastPixel: false })).body).toEqual({ success: true });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).showLastPixel).toBe(false);
		expect((await a.post("/me/update")
			.send({})).body).toEqual({ success: true });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).showLastPixel).toBe(false);
	});

	it("discord: valid handles are stored, blank ones clear the field, long or malformed ones are rejected", async () => {
		const { user, agent: a } = await loggedIn();
		expect((await a.post("/me/update")
			.send({ discord: "cool.user_1" })).status).toBe(200);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).discord).toBe("cool.user_1");
		expect((await a.get("/me")).body.discord).toBe("cool.user_1");

		for (const discord of ["", "   "]) {
			expect((await a.post("/me/update")
				.send({ discord })).status).toBe(200);
			expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).discord).toBeNull();
		}

		const tooLong = await a.post("/me/update")
			.send({ discord: "a".repeat(33) });
		expect(tooLong.status).toBe(400);
		expect(tooLong.body).toEqual({ error: "The discord has more than 32 characters", status: 400 });

		const malformed = await a.post("/me/update")
			.send({ discord: "bad name!" });
		expect(malformed.status).toBe(400);
		expect(malformed.body).toEqual({ error: "Invalid discord username format", status: 400 });
	});

	it("discord cannot change while a Discord account is linked (400); resubmitting the same value is fine", async () => {
		const { user, agent: a } = await loggedIn();
		await prisma.user.update({ where: { id: user.id }, data: { discord: "linked", discordUserId: uniqueDiscordId() } });
		const res = await a.post("/me/update")
			.send({ discord: "other" });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Can’t change Discord username while account is linked.", status: 400 });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).discord).toBe("linked");
		expect((await a.post("/me/update")
			.send({ discord: "linked", name: "Same" })).status).toBe(200);
	});
});

describe("DELETE /me/sessions", () => {
	it("401 without a session", async () => {
		expect((await (await agent()).delete("/me/sessions")).status).toBe(401);
	});

	it("revokes every session of the account, including the calling one", async () => {
		const user = await createUser();
		const phone = await agent();
		const laptop = await agent();
		for (const device of [phone, laptop]) {
			await device.post("/login")
				.send({ username: user.name, password: user.password });
		}
		const res = await phone.delete("/me/sessions");
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
		expect((await phone.get("/me")).status).toBe(401);
		expect((await laptop.get("/me")).status).toBe(401);
	});
});

describe("DELETE /me", () => {
	it("401 without a session", async () => {
		expect((await (await agent()).delete("/me")
			.send({ confirmText: "x" })).status).toBe(401);
	});

	it("an account with no nickname confirms the deletion with its login name (Batch 9)", async () => {
		const { user, agent: a } = await loggedIn();
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).nickname).toBeNull();
		expect((await a.delete("/me")
			.send({ confirmText: "something else", password: user.password })).status).toBe(400);
		const res = await a.delete("/me")
			.send({ confirmText: user.name, password: user.password });
		expect(res.status).toBe(200);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).role).toBe("deleted");
	});

	it("400 when the confirm text does not match the nickname (or is missing)", async () => {
		const { user, agent: a } = await loggedIn();
		await prisma.user.update({ where: { id: user.id }, data: { nickname: "Nick" } });
		for (const body of [{}, { confirmText: "nick" }, { confirmText: " Nick" }]) {
			const res = await a.delete("/me")
				.send({ ...body, password: user.password });
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Invalid confirm text", status: 400 });
		}
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).role).toBe("user");
	});

	it("the confirm text is exactly the nickname the player typed (Batch 6, BUG-34k)", async () => {
		const { user, agent: a } = await loggedIn();
		await prisma.user.update({ where: { id: user.id }, data: { nickname: "Tom & Jerry" } });
		const escaped = await a.delete("/me")
			.send({ confirmText: "Tom &amp; Jerry", password: user.password });
		expect(escaped.status).toBe(400);
		expect(escaped.body).toEqual({ error: "Invalid confirm text", status: 400 });
		const typed = await a.delete("/me")
			.send({ confirmText: "Tom & Jerry", password: user.password });
		expect(typed.status).toBe(200);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).role).toBe("deleted");
	});

	it("success: soft-deletes the account, drops sessions and profile pictures and clears email, hashes, IPs and picture (Batch 3, BUG-24)", async () => {
		const { user, agent: a } = await loggedIn();
		const email = uniqueEmail();
		await prisma.user.update({
			where: { id: user.id },
			data: {
				nickname: "Nick",
				discord: "disco",
				discordUserId: uniqueDiscordId(),
				email: encryptEmail(email),
				emailHash: hashEmail(email),
				recoveryCodeHash: "hash",
				registrationIP: "203.0.113.9",
				lastIP: "203.0.113.9",
				picture: "data:image/png;base64,AAAA"
			}
		});
		await prisma.profilePicture.create({ data: { userId: user.id, url: "data:image/png;base64,AAAA" } });

		const res = await a.delete("/me")
			.send({ confirmText: "Nick", password: user.password });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });

		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row).toMatchObject({
			role: "deleted",
			nickname: "Deleted Account",
			discord: null,
			discordUserId: null,
			name: user.name,
			email: null,
			emailHash: null,
			emailVerified: false,
			recoveryCodeHash: null,
			recoveryCodeEnc: null,
			registrationIP: null,
			lastIP: null,
			picture: null
		});
		expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
		expect(await prisma.profilePicture.count({ where: { userId: user.id } })).toBe(0);
		expect((await a.get("/me")).status).toBe(401);
		expect((await (await agent()).post("/login")
			.send({ username: user.name, password: user.password })).status).toBe(403);
	});
});
