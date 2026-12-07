import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { appHandler } from "../helpers/app.js";
import { emitToStaff, emitToUser, liveStreamCount } from "../../src/services/live.js";
import { createUser, prisma, setupDb, UserRole, waitFor } from "./helpers.js";

/**
 * GET /live never ends, so supertest's promise API cannot read it. The
 * app is bound to an ephemeral loopback port and the stream is read with
 * a raw http request, chunk by chunk.
 */
let server: http.Server;
let port: number;

interface Stream {
	status: number;
	headers: http.IncomingHttpHeaders;
	chunks: string[];
	/** Resolves once the buffered text contains `needle`. */
	waitFor(needle: string): Promise<string>;
	/** Resolves when the server ends the response (error bodies do; streams never). */
	ended: Promise<string>;
	close(): void;
}

function openStream(cookie: string | undefined): Promise<Stream> {
	return new Promise((resolve, reject) => {
		const req = http.get({ host: "127.0.0.1", port, path: "/live", headers: cookie ? { cookie } : {} }, res => {
			const chunks: string[] = [];
			const waiters: { needle: string; resolve: (text: string) => void }[] = [];
			res.setEncoding("utf8");
			res.on("data", (chunk: string) => {
				chunks.push(chunk);
				const text = chunks.join("");
				for (const waiter of waiters.splice(0)) {
					if (text.includes(waiter.needle)) waiter.resolve(text);
					else waiters.push(waiter);
				}
			});
			const ended = new Promise<string>(resolveEnd => res.on("end", () => resolveEnd(chunks.join(""))));
			resolve({
				status: res.statusCode ?? 0,
				headers: res.headers,
				chunks,
				ended,
				waitFor: needle => new Promise(resolveWait => {
					const text = chunks.join("");
					if (text.includes(needle)) resolveWait(text);
					else waiters.push({ needle, resolve: resolveWait });
				}),
				close: () => { req.destroy(); }
			});
		});
		req.on("error", reject);
	});
}

async function sessionCookie(name: string, password: string): Promise<string> {
	const res = await request(await appHandler()).post("/login")
		.send({ username: name, password });
	expect(res.status).toBe(200);
	const setCookie = res.headers["set-cookie"] as unknown as string[] | string | undefined;
	const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
	return (first ?? "").split(";")[0] ?? "";
}

describe("GET /live", () => {
	beforeAll(async () => {
		await setupDb();
		server = http.createServer(await appHandler() as http.RequestListener);
		await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
		port = (server.address() as AddressInfo).port;
	});

	afterAll(async () => {
		// Open SSE sockets would keep close() waiting forever.
		server.closeAllConnections();
		await new Promise<void>(resolve => server.close(() => resolve()));
	});

	it("answers 401 without a session", async () => {
		const stream = await openStream(undefined);
		expect(stream.status).toBe(401);
		expect(JSON.parse(await stream.ended)).toEqual({ error: "Unauthorized", status: 401 });
		stream.close();
	});

	it("opens an event stream and greets with hello", async () => {
		const user = await createUser();
		const stream = await openStream(await sessionCookie(user.name, user.password));
		expect(stream.status).toBe(200);
		expect(stream.headers["content-type"]).toBe("text/event-stream");
		expect(stream.headers["cache-control"]).toBe("no-cache, no-transform");
		expect(stream.headers["x-accel-buffering"]).toBe("no");
		const text = await stream.waitFor("event: hello");
		expect(text).toContain("event: hello\ndata: {}\n\n");
		stream.close();
	});

	it("delivers emitToUser signals to the signed-in user's stream only", async () => {
		const alice = await createUser();
		const bob = await createUser();
		const a = await openStream(await sessionCookie(alice.name, alice.password));
		const b = await openStream(await sessionCookie(bob.name, bob.password));
		await a.waitFor("event: hello");
		await b.waitFor("event: hello");
		// "probe" is not an event the app emits itself (login fires a
		// "notification" nudge in the background), so the assertions are exact.
		emitToUser(alice.id, "probe", { n: 1 });
		emitToUser(bob.id, "probe-b");
		expect(await a.waitFor("event: probe")).toContain("event: probe\ndata: {\"n\":1}\n\n");
		expect(await b.waitFor("event: probe-b")).toContain("event: probe-b\ndata: {}\n\n");
		expect(a.chunks.join("")).not.toContain("probe-b");
		expect(b.chunks.join("")).not.toContain("event: probe\n");
		a.close();
		b.close();
	});

	it("marks moderator and admin sessions as staff (they receive ticket/appeal signals)", async () => {
		const mod = await createUser({ role: UserRole.Moderator });
		const admin = await createUser({ role: UserRole.Admin });
		const player = await createUser();
		const m = await openStream(await sessionCookie(mod.name, mod.password));
		const ad = await openStream(await sessionCookie(admin.name, admin.password));
		const p = await openStream(await sessionCookie(player.name, player.password));
		await Promise.all([m.waitFor("event: hello"), ad.waitFor("event: hello"), p.waitFor("event: hello")]);
		emitToStaff("ticket");
		expect(await m.waitFor("event: ticket")).toContain("event: ticket\ndata: {}\n\n");
		expect(await ad.waitFor("event: ticket")).toContain("event: ticket\ndata: {}\n\n");
		// A player-only signal proves the player stream is alive and did not get "ticket".
		emitToUser(player.id, "probe");
		await p.waitFor("event: probe");
		expect(p.chunks.join("")).not.toContain("event: ticket");
		m.close();
		ad.close();
		p.close();
	});

	it("uses the shared staff list: an admin receives staff signals (audit X-1, B-21)", async () => {
		const admin = await createUser({ role: UserRole.Admin });
		const stream = await openStream(await sessionCookie(admin.name, admin.password));
		await stream.waitFor("event: hello");
		emitToStaff("appeal");
		expect(await stream.waitFor("event: appeal")).toContain("event: appeal\ndata: {}\n\n");
		stream.close();
	});

	it("an account with a role string that is not on the staff list (the removed global_moderator) gets no staff signals", async () => {
		const former = await createUser();
		const cookie = await sessionCookie(former.name, former.password);
		await prisma.user.update({ where: { id: former.id }, data: { role: "global_moderator" } });
		const stream = await openStream(cookie);
		await stream.waitFor("event: hello");
		await emitToStaff("ticket");
		emitToUser(former.id, "probe");
		await stream.waitFor("event: probe");
		expect(stream.chunks.join("")).not.toContain("event: ticket");
		stream.close();
	});

	it("a suspended moderator's stream gets no staff signals (audit X-2)", async () => {
		const mod = await createUser({ role: UserRole.Moderator });
		const cookie = await sessionCookie(mod.name, mod.password);
		await prisma.user.update({ where: { id: mod.id }, data: { timeoutUntil: new Date(Date.now() + 60_000) } });
		const stream = await openStream(cookie);
		await stream.waitFor("event: hello");
		await emitToStaff("ticket");
		emitToUser(mod.id, "probe");
		await stream.waitFor("event: probe");
		expect(stream.chunks.join("")).not.toContain("event: ticket");
		stream.close();
	});

	it("a moderator demoted while the stream is open stops receiving staff signals at once (Batch 4, B-21)", async () => {
		const mod = await createUser({ role: UserRole.Moderator });
		const stream = await openStream(await sessionCookie(mod.name, mod.password));
		await stream.waitFor("event: hello");
		await emitToStaff("ticket");
		await stream.waitFor("event: ticket");
		await prisma.user.update({ where: { id: mod.id }, data: { role: UserRole.User } });
		await emitToStaff("appeal");
		emitToUser(mod.id, "probe");
		await stream.waitFor("event: probe");
		expect(stream.chunks.join("")).not.toContain("event: appeal");
		stream.close();
	});

	it("a staff stream whose session signed out (or expired) gets no staff signals (Batch 4, B-21)", async () => {
		const mod = await createUser({ role: UserRole.Moderator });
		const stream = await openStream(await sessionCookie(mod.name, mod.password));
		await stream.waitFor("event: hello");
		await prisma.session.deleteMany({ where: { userId: mod.id } });
		await emitToStaff("ticket");
		emitToUser(mod.id, "probe");
		await stream.waitFor("event: probe");
		expect(stream.chunks.join("")).not.toContain("event: ticket");
		stream.close();
	});

	it("refuses a deleted or disabled session with 401 (audit X-1)", async () => {
		const user = await createUser();
		const cookie = await sessionCookie(user.name, user.password);
		await prisma.user.update({ where: { id: user.id }, data: { role: "disabled" } });
		const stream = await openStream(cookie);
		expect(stream.status).toBe(401);
		expect(JSON.parse(await stream.ended)).toEqual({ error: "Unauthorized", status: 401 });
		stream.close();
	});

	it("reads the staff flag from the current role: a user promoted after signing in receives staff signals (Batch 3, BUG-14)", async () => {
		const user = await createUser();
		const cookie = await sessionCookie(user.name, user.password);
		await prisma.user.update({ where: { id: user.id }, data: { role: UserRole.Moderator } });
		const stream = await openStream(cookie);
		await stream.waitFor("event: hello");
		emitToStaff("ticket");
		expect(await stream.waitFor("event: ticket")).toContain("event: ticket");
		stream.close();
	});

	it("a demoted moderator no longer receives staff signals (Batch 3, BUG-14)", async () => {
		const mod = await createUser({ role: UserRole.Moderator });
		const cookie = await sessionCookie(mod.name, mod.password);
		await prisma.user.update({ where: { id: mod.id }, data: { role: UserRole.User } });
		const stream = await openStream(cookie);
		await stream.waitFor("event: hello");
		await emitToStaff("ticket");
		emitToUser(mod.id, "probe");
		await stream.waitFor("event: probe");
		expect(stream.chunks.join("")).not.toContain("event: ticket");
		stream.close();
	});

	it("answers 503 JSON above the global stream cap and accepts again once a stream closes (audit X-30)", async () => {
		// Earlier tests closed their streams; the server drops them asynchronously.
		await waitFor(async () => liveStreamCount() === 0, { label: "earlier streams gone" });
		const [a, b, c] = await Promise.all([createUser(), createUser(), createUser()]);
		const [cookieA, cookieB, cookieC] = await Promise.all([a, b, c].map(u => sessionCookie(u.name, u.password)));
		const before = process.env["LIVE_MAX_STREAMS"];
		process.env["LIVE_MAX_STREAMS"] = "2";
		try {
			const first = await openStream(cookieA);
			const second = await openStream(cookieB);
			await Promise.all([first.waitFor("event: hello"), second.waitFor("event: hello")]);
			const refused = await openStream(cookieC);
			expect(refused.status).toBe(503);
			expect(refused.headers["content-type"]).toMatch(/^application\/json/);
			expect(JSON.parse(await refused.ended)).toEqual({ error: "Service Unavailable", status: 503 });
			expect(liveStreamCount()).toBe(2);
			first.close();
			await waitFor(async () => liveStreamCount() === 1, { label: "first stream gone" });
			const retry = await openStream(cookieC);
			expect(retry.status).toBe(200);
			await retry.waitFor("event: hello");
			second.close();
			retry.close();
		} finally {
			if (before === undefined) delete process.env["LIVE_MAX_STREAMS"];
			else process.env["LIVE_MAX_STREAMS"] = before;
		}
	});
});
