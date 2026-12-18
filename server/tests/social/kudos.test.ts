import { beforeAll, describe, expect, it } from "vitest";
import { ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { createPainter } from "../paint/helpers.js";
import { KUDOS_PER_WEEK } from "../../src/services/kudos.js";

const DAY_MS = 24 * 60 * 60 * 1000;
let n = 0;

/** A player old enough with enough pixels to give kudos. */
async function veteran(extra: { allianceId?: number | null } = {}) {
	n++;
	const painter = await createPainter({ name: `kudos_${n}`, ...extra });
	await prisma.user.update({
		where: { id: painter.user.id },
		data: { createdAt: new Date(Date.now() - 30 * DAY_MS), pixelsPainted: 1000, registrationIP: `198.51.100.${n}`, lastIP: `198.51.100.${n}` }
	});
	return painter;
}

const give = (from: Awaited<ReturnType<typeof veteran>>, toId: number) => from.agent.post(`/users/${toId}/kudos`)
	.send({});

describe("kudos", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
	});

	it("counts on the profile, gives no droplets, and the same player only once a month", async () => {
		const a = await veteran();
		const b = await veteran();
		const before = (await prisma.user.findUniqueOrThrow({ where: { id: b.user.id } })).droplets;
		let view = (await a.agent.get(`/users/${b.user.id}`)).body.kudos;
		expect(view)
			.toEqual({ count: 0, canGive: true, blocked: null, left: KUDOS_PER_WEEK });
		const res = await give(a, b.user.id);
		expect(res.status)
			.toBe(200);
		expect(res.body)
			.toMatchObject({ success: true, count: 1, left: KUDOS_PER_WEEK - 1 });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: b.user.id } })).droplets)
			.toBe(before);
		expect((await give(a, b.user.id)).status)
			.toBe(429);
		view = (await a.agent.get(`/users/${b.user.id}`)).body.kudos;
		expect(view)
			.toMatchObject({ count: 1, canGive: false, blocked: "recently" });
		// The owner sees the count only.
		expect((await b.agent.get(`/users/${b.user.id}`)).body.kudos)
			.toEqual({ count: 1 });
		expect(await prisma.notification.count({ where: { userId: b.user.id, title: "You got kudos" } }))
			.toBe(1);
	});

	it(`gives at most ${KUDOS_PER_WEEK} a week`, async () => {
		const a = await veteran();
		for (let i = 0; i < KUDOS_PER_WEEK; i++) {
			expect((await give(a, (await veteran()).user.id)).status)
				.toBe(200);
		}
		const res = await give(a, (await veteran()).user.id);
		expect(res.status)
			.toBe(429);
		expect(res.body.error)
			.toContain("a week");
	});

	it("refuses yourself, new accounts, your own alliance and related accounts", async () => {
		const a = await veteran();
		expect((await give(a, a.user.id)).status)
			.toBe(403);

		const fresh = await createPainter({ name: "kudos_fresh" });
		expect((await give(fresh, a.user.id)).status)
			.toBe(403);

		const alliance = await prisma.alliance.create({ data: { name: `KudosCrew${process.pid}` } });
		const m1 = await veteran({ allianceId: alliance.id });
		const m2 = await veteran({ allianceId: alliance.id });
		const res = await give(m1, m2.user.id);
		expect(res.status)
			.toBe(403);
		expect(res.body.error)
			.toContain("outside your alliance");

		const twin = await veteran();
		await prisma.user.update({ where: { id: twin.user.id }, data: { lastIP: "198.51.100.200" } });
		await prisma.user.update({ where: { id: a.user.id }, data: { lastIP: "198.51.100.200" } });
		expect((await give(a, twin.user.id)).status)
			.toBe(403);
		expect(await prisma.kudos.count({ where: { fromId: { in: [a.user.id, fresh.user.id, m1.user.id] } } }))
			.toBe(0);
	});

	it("needs a session and counts toward the Helping hand achievement", async () => {
		const a = await veteran();
		const b = await veteran();
		expect((await (await import("../helpers/app.js")).agent()).post(`/users/${b.user.id}/kudos`)
			.send({})
			.then(r => r.status)).resolves.toBe(401);
		await give(a, b.user.id);
		const { achievementProgress } = await import("../../src/services/achievements.js");
		expect((await achievementProgress(prisma, b.user.id))["kudos"])
			.toBe(1);
	});
});
