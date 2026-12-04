import { beforeAll, describe, expect, it, vi } from "vitest";
import type TestAgent from "supertest/lib/agent.js";

// An EMPTY key counts as "not configured" (dotenv never overrides a set
// variable, so the .env value cannot leak in). Pinned before app imports.
vi.hoisted(() => {
	process.env["EMAIL_ENCRYPTION_KEY"] = "";
});

import { createUser, setupDb, staffAgent, UserRole } from "./helpers.js";

describe("POST /admin/users/set-email without EMAIL_ENCRYPTION_KEY", () => {
	let admin: TestAgent;

	beforeAll(async () => {
		await setupDb();
		({ agent: admin } = await staffAgent(UserRole.Admin));
	});

	it("answers 503 before looking the user up", async () => {
		const user = await createUser();
		const res = await admin.post("/admin/users/set-email").send({ userId: user.id, email: "a@example.com" });
		expect(res.status).toBe(503);
		expect(res.body).toEqual({ error: "Email linking is not configured on this server (EMAIL_ENCRYPTION_KEY missing)", status: 503 });
		expect((await admin.post("/admin/users/set-email").send({ userId: 999_999, email: "a@example.com" })).status).toBe(503);
	});

	it("still validates the user id first", async () => {
		expect((await admin.post("/admin/users/set-email").send({ email: "a@example.com" })).status).toBe(400);
	});
});
