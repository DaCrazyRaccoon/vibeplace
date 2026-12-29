import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { createTicket, createUser, DAY_MS, prisma, setupDb } from "./helpers.js";

const KEY = "test-deck-key-0123456789-abcdefghijklmno";
const BOT = "test-bot-key-0123456789-abcdefghijklmnop";
const get = async (path: string, key?: string) => {
	const req = (await agent()).get(path);
	return key === undefined ? req : req.set("Authorization", `Bearer ${key}`);
};

describe("GET /deck/counts", () => {
	beforeAll(setupDb);
	beforeEach(() => {
		process.env["DECK_KEY"] = KEY;
		process.env["BOT_API_KEY"] = BOT;
	});
	afterAll(() => {
		process.env["DECK_KEY"] = "";
		process.env["BOT_API_KEY"] = "";
	});

	it("does not exist without a key of 32 characters", async () => {
		for (const key of ["", "short"]) {
			process.env["DECK_KEY"] = key;
			expect((await get("/deck/counts", key || "x")).status).toBe(404);
		}
	});

	it("refuses a missing or wrong key, and the bot key", async () => {
		for (const key of [undefined, "wrong", `${KEY}x`, BOT]) expect((await get("/deck/counts", key)).status).toBe(401);
	});

	it("does not open the bot routes", async () => {
		expect((await get("/bot/digest", KEY)).status).toBe(401);
	});

	it("counts what is open and gives nothing else", async () => {
		const [a, b] = [await createUser(), await createUser()];
		const old = new Date(Date.now() - 2 * DAY_MS);
		await createTicket({ userId: a.id, reportedUserId: b.id });
		const done = await createTicket({ userId: a.id, reportedUserId: b.id });
		await prisma.ticket.update({ where: { id: done.id }, data: { resolution: "ignored" } });
		const ticket = { category: "help", openerId: "1", openerName: "secret name", answers: "[]", createdAt: old };
		await prisma.discordTicket.createMany({ data: [{ ...ticket, id: 1, status: "open" }, { ...ticket, id: 2, status: "closed" }] });
		await prisma.appeal.create({ data: { userId: b.id, suspension: "ban", message: "secret text" } });
		await prisma.botFlag.createMany({ data: [{ userId: b.id, kind: "cadence" }, { userId: b.id, kind: "farm", status: "cleared" }] });
		await prisma.moderationLog.createMany({ data: [{ actorId: 0, action: "raid-alert", details: "{}" }, { actorId: 0, action: "raid-alert", details: "{}", createdAt: old }] });

		const before = await get("/deck/counts", KEY);
		expect(before.status).toBe(200);
		expect(before.headers["cache-control"]).toBe("no-store");
		expect(Object.keys(before.body).sort()).toEqual(["appeals", "bot", "botFlags", "discordTickets", "nextEvent", "now", "raids", "reports", "restoreRequests"]);
		const open = (name: string) => before.body[name].open;
		expect(["discordTickets", "appeals", "restoreRequests", "reports", "botFlags", "raids"].map(open)).toEqual([1, 1, 0, 1, 1, 1]);
		expect(before.body.discordTickets.newest.slice(0, 19)).toBe(old.toISOString().slice(0, 19));
		expect(before.body.restoreRequests.newest).toBeNull();
		expect(JSON.stringify(before.body)).not.toContain("secret");

		await get("/bot/digest", BOT);
		expect(Date.now() - Date.parse((await get("/deck/counts", KEY)).body.bot.lastSeen)).toBeLessThan(10_000);
	});
});
