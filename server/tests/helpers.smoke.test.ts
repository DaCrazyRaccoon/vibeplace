import { beforeAll, describe, expect, it } from "vitest";
import { agent } from "./helpers/app.js";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "./helpers/db.js";
import { login } from "./helpers/session.js";

describe("test helpers", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
	});

	it("creates a user, logs in through /login and reads /me", async () => {
		const user = await createUser({ droplets: 42 });
		const a = await agent();
		await login(a, user.name, user.password);
		const me = await a.get("/me");
		expect(me.status).toBe(200);
		expect(me.body.id).toBe(user.id);
		expect(me.body.droplets).toBe(42);
		expect(await prisma.session.count({ where: { userId: user.id } })).toBe(1);
	});
});
