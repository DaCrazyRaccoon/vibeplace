import { beforeAll, describe, expect, it } from "vitest";
import { createUser } from "../helpers/db.js";
import { prisma, setupDb } from "../staff/helpers.js";
import { ACTIVE_COOLDOWN_MS, applyBaseCooldown, BOOSTER_COOLDOWN_MS, SPECIAL_COOLDOWN_MS } from "../../src/services/user.js";

/** COOLDOWN_APPLY_TO_ALL: a changed COOLDOWN_MS reaches accounts that already exist. */
describe("base cooldown for existing accounts", () => {
	beforeAll(async () => {
		await setupDb();
	});

	const stored = async (id: number) => (await prisma.user.findUniqueOrThrow({ where: { id } })).chargesCooldownMs;

	it("moves old accounts to the new interval and leaves Discord role intervals alone", async () => {
		const old = await createUser();
		const current = await createUser();
		const roles = [await createUser(), await createUser(), await createUser()];
		const roleMs = [ACTIVE_COOLDOWN_MS, BOOSTER_COOLDOWN_MS, SPECIAL_COOLDOWN_MS];
		await prisma.user.update({ where: { id: old.id }, data: { chargesCooldownMs: 30_000 } });
		await prisma.user.update({ where: { id: current.id }, data: { chargesCooldownMs: 12_000 } });
		for (const [index, user] of roles.entries()) {
			await prisma.user.update({ where: { id: user.id }, data: { chargesCooldownMs: roleMs[index]! } });
		}

		expect(await applyBaseCooldown(prisma, 12_000))
			.toBeGreaterThanOrEqual(1);
		expect(await stored(old.id))
			.toBe(12_000);
		expect(await stored(current.id))
			.toBe(12_000);
		for (const [index, user] of roles.entries()) {
			expect(await stored(user.id))
				.toBe(roleMs[index]);
		}
		// A second start changes nothing.
		expect(await applyBaseCooldown(prisma, 12_000))
			.toBe(0);
	});
});
