import { describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";

describe("app factory", () => {
	it("serves /health and answers 401 on /me without a session", async () => {
		const app = await createApp({ staticDir: null });
		const handler = app.attach as Parameters<typeof request>[0];
		const health = await request(handler).get("/health");
		expect(health.status).toBe(200);
		const me = await request(handler).get("/me");
		expect(me.status).toBe(401);
	});
});
