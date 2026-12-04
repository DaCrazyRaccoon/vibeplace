import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import request from "supertest";
import type TestAgent from "supertest/lib/agent.js";
import { afterAll, beforeAll } from "vitest";
import { createApp } from "../../src/app.js";

let cached: Promise<Parameters<typeof request>[0]> | null = null;

/** The HTTP app without static serving or listeners — one instance per test file. */
export async function appHandler() {
	cached ??= createApp({ staticDir: null }).then((app) => app.attach as Parameters<typeof request>[0]);
	return cached;
}

/** A supertest agent that keeps cookies between requests (session cookie `j`). */
export async function agent(): Promise<TestAgent> {
	return request.agent(await appHandler());
}

/** The SPA shell that routes/admin.ts reads for browser navigations of admin pages. */
const SPA_SHELL = path.resolve("frontend", "index.html");

/**
 * Makes ./frontend/index.html exist for the tests of a file (audit T-26): the
 * admin page routes read it on every browser navigation, and a checkout
 * without the built SPA (an empty `frontend` submodule) has none. A minimal
 * shell is written only when the file is missing, and removed after the
 * file's tests; an existing build is never touched.
 */
export function useSpaShellFixture(): void {
	let created = false;
	beforeAll(() => {
		if (existsSync(SPA_SHELL)) return;
		mkdirSync(path.dirname(SPA_SHELL), { recursive: true });
		writeFileSync(SPA_SHELL, "<!doctype html>\n<html><head><title>openplace</title></head><body><div id=\"root\"></div></body></html>\n");
		created = true;
	});
	afterAll(() => {
		if (created) rmSync(SPA_SHELL);
	});
}
