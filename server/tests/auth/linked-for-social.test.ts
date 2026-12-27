import { readFileSync } from "node:fs";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { solidPng } from "../helpers/png.js";
import { signedIn } from "../social/helpers.js";
import { invalidateEventCache, resetEventScans, settleDueEvents } from "../../src/services/game-event.js";
import { HELD_LINE, releaseHeldDroplets } from "../../src/services/held-droplets.js";
import { warnIfNobodyCanLink } from "../../src/services/link.js";
import { paintPixels, UserRole } from "../staff/helpers.js";

const HOUR = 60 * 60 * 1000;
const REFUSED = { error: "Link your account to do this.", code: "link_required", status: 403 };
const RULE = "REQUIRE_LINKED_FOR_SOCIAL";

/** Columns createUser does not take. */
interface Links { emailVerified?: boolean; discordUserId?: string; role?: UserRole }

async function withLinks<T extends { id: number }>(user: T, { emailVerified = false, discordUserId }: Links): Promise<T> {
	await prisma.user.update({ where: { id: user.id }, data: { emailVerified, ...(discordUserId ? { discordUserId } : {}) } });
	return user;
}
const player = async (links: Links = {}) => withLinks(await createUser(links.role ? { role: links.role } : {}), links);
async function session(links: Links = {}) {
	const signed = await signedIn(links.role ? { role: links.role } : {});
	await withLinks(signed.user, links);
	return signed;
}

const droplets = async (id: number) => (await prisma.user.findUniqueOrThrow({ where: { id } })).droplets;

/** An event that is over: `a` painted three pixels, `b` one, for 100 droplets. */
async function endedEvent(title: string, tile: number, a: number, b: number) {
	const at = new Date(Date.now() - HOUR);
	await paintPixels({ userId: a, tileX: tile, tileY: 50, paintedAt: at, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 3, y: 1 }] });
	await paintPixels({ userId: b, tileX: tile, tileY: 50, paintedAt: at, pixels: [{ x: 9, y: 9 }] });
	invalidateEventCache();
	return prisma.gameEvent.create({
		data: { title, tiles: JSON.stringify([{ x: tile, y: 50 }]), startsAt: new Date(Date.now() - 2 * HOUR), endsAt: new Date(Date.now() - 1000), rewardDroplets: 100, createdBy: a, locationLat: 1, locationLng: 2 }
	});
}

beforeAll(async () => {
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion();
});

beforeEach(() => {
	process.env[RULE] = "true";
});

afterEach(() => {
	process.env[RULE] = "";
	invalidateEventCache();
	resetEventScans();
	vi.restoreAllMocks();
});

describe("REQUIRE_LINKED_FOR_SOCIAL", () => {
	it("refuses every locked action to an account that is not linked, and leaves the rest open", async () => {
		const { agent: a } = await session();
		const other = await createUser();
		// One at a time: supertest closes the server they share when the first one ends.
		const locked = [
			() => a.post("/alliance")
				.send({ name: "locked" }),
			() => a.post("/alliance/treasury/donate")
				.send({ amount: 1 }),
			() => a.post("/alliance/chat")
				.send({ body: "hi" }),
			() => a.post(`/users/${other.id}/kudos`),
			() => a.put("/me/showcase/0")
				.send({ title: "x", x: 0, y: 0, w: 10, h: 10 }),
			() => a.post("/friends/request")
				.send({ userId: other.id }),
			() => a.post("/event/polls/1/vote")
				.send({ optionId: 1 }),
			() => a.post("/gallery")
				.send({ templateId: 1, title: "x" })
		];
		for (const send of locked) {
			const res = await send();
			expect(res.status, res.text)
				.toBe(403);
			expect(res.body)
				.toEqual(REFUSED);
		}
		const picture = await a.post("/me/profile-picture")
			.attach("image", solidPng(32, 32, [255, 0, 0, 255]), { filename: "a.png", contentType: "image/png" });
		expect(picture.body)
			.toEqual(REFUSED);
		// Taking a picture off, and answering or cancelling a request, stay open.
		expect((await a.post("/me/profile-picture/change")
			.send({})).status)
			.toBe(200);
		expect((await a.post("/friends/decline")
			.send({ userId: other.id })).body.code)
			.toBeUndefined();
	});

	it.each([
		["a verified email", { emailVerified: true }],
		["a Discord account", { emailVerified: false, discordUserId: "123456789012345678" }],
		["staff", { emailVerified: false, role: UserRole.Moderator }]
	])("lets %s through", async (_name, input) => {
		const { agent: a } = await session(input);
		const other = await createUser();
		const res = await a.post("/friends/request")
			.send({ userId: other.id });
		expect(res.status, res.text)
			.toBe(200);
	});

	it("lets an approved form through, and everyone when the rule is off", async () => {
		const { user, agent: a } = await session();
		const [one, two] = [await createUser(), await createUser()];
		process.env[RULE] = "";
		expect((await a.post("/friends/request")
			.send({ userId: one.id })).status)
			.toBe(200);
		process.env[RULE] = "true";
		await prisma.userLink.create({ data: { userId: user.id } as never });
		expect((await a.post("/friends/request")
			.send({ userId: two.id })).status)
			.toBe(200);
	});

	it("holds the event droplets of an unlinked player and pays them once after linking", async () => {
		const linked = await player({ emailVerified: true });
		const { user, agent: a } = await session();
		const before = { linked: await droplets(linked.id), user: await droplets(user.id) };
		await endedEvent("Held", 50, user.id, linked.id);
		await settleDueEvents(prisma);

		expect(await droplets(linked.id))
			.toBe(before.linked + 25);
		expect(await droplets(user.id))
			.toBe(before.user);
		const notice = (id: number) => prisma.notification.findFirstOrThrow({ where: { userId: id, title: "Event ended: Held" } });
		expect((await notice(user.id)).message)
			.toContain(HELD_LINE);
		expect((await notice(linked.id)).message).not
			.toContain(HELD_LINE);
		expect((await a.get("/me")).body)
			.toMatchObject({ linked: false, socialRequiresLink: true, heldDroplets: 75 });

		// Still not linked: the sweep leaves it alone.
		await releaseHeldDroplets(prisma);
		expect(await droplets(user.id))
			.toBe(before.user);

		await prisma.user.update({ where: { id: user.id }, data: { emailVerified: true } });
		await Promise.all([releaseHeldDroplets(prisma), releaseHeldDroplets(prisma)]);
		await releaseHeldDroplets(prisma);
		expect(await droplets(user.id))
			.toBe(before.user + 75);
		expect(await prisma.notification.count({ where: { userId: user.id, title: "Your event droplets are here" } }))
			.toBe(1);
		expect((await a.get("/me")).body.heldDroplets)
			.toBe(0);
	});

	it("pays at once with the rule off, and pays what was held when the rule goes off", async () => {
		const [one, two] = [await player(), await player()];
		const before = await droplets(one.id);
		await endedEvent("Off later", 51, one.id, two.id);
		await settleDueEvents(prisma);
		expect(await droplets(one.id))
			.toBe(before);
		process.env[RULE] = "";
		await releaseHeldDroplets(prisma);
		expect(await droplets(one.id))
			.toBe(before + 75);

		await endedEvent("Off", 52, one.id, two.id);
		await settleDueEvents(prisma);
		expect(await droplets(one.id))
			.toBe(before + 150);
		expect(await prisma.heldDroplets.count({ where: { paidAt: null } }))
			.toBe(0);
	});

	it("tells the public config, and warns when nobody can link", async () => {
		const { agent: a } = await session();
		expect((await a.get("/link/config")).body)
			.toMatchObject({ paintRequiresLink: false, socialRequiresLink: true });
		const warn = vi.fn();
		const keys = ["SMTP_HOST", "BOT_API_KEY", "DISCORD_CLIENT_ID", "LINK_FORM_ENABLED"];
		const saved = keys.map(key => process.env[key]);
		for (const key of keys) process.env[key] = "";
		expect(warnIfNobodyCanLink({ warn }))
			.toBe(true);
		for (const [index, key] of keys.entries()) process.env[key] = saved[index] ?? "";
		expect(warn.mock.calls[0]![0])
			.toContain(RULE);
	});

	it("documents the setting", () => {
		expect(readFileSync(".env.example", "utf8"))
			.toContain(`${RULE}=false`);
	});
});
