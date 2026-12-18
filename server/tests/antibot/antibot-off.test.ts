import { beforeAll, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { createPainter, nextTile, paint } from "../paint/helpers.js";
import { runBatchDetectors } from "../../src/services/antibot.js";

/** Without the anti-bot settings (openplace.live today) nothing changes. */
describe("anti-bot layer (not configured)", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
	});

	it("reports no site key and no step-up", async () => {
		const res = await (await agent()).get("/antibot/config");
		expect(res.body)
			.toEqual({ turnstileSiteKey: null, stepUp: false, paintTicket: false });
	});

	it("signs up and in without a human check and sets no device cookie", async () => {
		const res = await (await agent()).post("/register")
			.send({ username: `off${process.pid % 10_000}`, password: "preview1234", rulesAccepted: true, ageConfirmed: true });
		expect(res.status)
			.toBe(200);
		const cookies = [res.headers["set-cookie"] ?? []].flat();
		expect(cookies.some(c => c.startsWith("opd=")))
			.toBe(false);
		expect(await prisma.accountSignal.count())
			.toBe(0);
	});

	it("paints without a log row, a ticket or a step-up", async () => {
		const { agent: a } = await createPainter();
		expect((await paint(a, nextTile(), [5], [1, 1])).status)
			.toBe(200);
		expect(await prisma.paintEvent.count())
			.toBe(0);
		expect(await runBatchDetectors(prisma))
			.toEqual({ rings: 0, farms: 0 });
	});
});
