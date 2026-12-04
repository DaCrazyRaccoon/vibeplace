import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { drainServer, trackInFlightRequests } from "../src/utils/graceful-shutdown.js";

/*
 * Batch 4 (audit B-9): on SIGINT/SIGTERM the server stops taking
 * connections, lets the in-flight requests finish (at most the grace
 * period), and only then closes what is left.
 */

function get(port: number, path: string): Promise<{ status: number; body: string }> {
	return new Promise((resolve, reject) => {
		const req = request({ host: "127.0.0.1", port, path, agent: false }, res => {
			let body = "";
			res.setEncoding("utf8");
			res.on("data", chunk => {
				body += chunk;
			});
			res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
			res.on("error", reject);
		});
		req.on("error", reject);
		req.end();
	});
}

describe("graceful shutdown (Batch 4, B-9)", () => {
	let server: Server | null = null;

	afterEach(() => {
		server?.closeAllConnections();
		server?.close();
		server = null;
	});

	async function start(handler: Parameters<typeof createServer>[1]): Promise<{ port: number; requests: ReturnType<typeof trackInFlightRequests> }> {
		server = createServer(handler);
		const requests = trackInFlightRequests(server);
		await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
		return { port: (server.address() as AddressInfo).port, requests };
	}

	it("lets a request in flight finish before it resolves, and refuses new connections meanwhile", async () => {
		const { port, requests } = await start((req, res) => {
			if (req.url === "/slow") {
				setTimeout(() => res.end("done"), 300);
				return;
			}
			res.end("fast");
		});
		const slow = get(port, "/slow");
		await new Promise(resolve => setTimeout(resolve, 50));
		expect(requests.pending()).toBe(1);

		const started = Date.now();
		const draining = drainServer(server!, requests, 5000);
		await new Promise(resolve => setTimeout(resolve, 50));
		await expect(get(port, "/fast")).rejects.toThrow();
		expect(await draining).toBe(true);
		expect(Date.now() - started).toBeGreaterThanOrEqual(200);
		expect(await slow).toEqual({ status: 200, body: "done" });
		expect(requests.pending()).toBe(0);
	});

	it("gives up after the grace period and closes the remaining connections", async () => {
		const { port, requests } = await start(() => {
			// Never answers.
		});
		const hanging = get(port, "/hang").catch(error => error as Error);
		await new Promise(resolve => setTimeout(resolve, 50));
		const started = Date.now();
		expect(await drainServer(server!, requests, 200)).toBe(false);
		expect(Date.now() - started).toBeGreaterThanOrEqual(190);
		expect(await hanging).toBeInstanceOf(Error);
	});

	it("does not wait for the long-lived event streams of the live feed", async () => {
		const { port, requests } = await start((_req, res) => {
			res.setHeader("Content-Type", "text/event-stream");
			res.write(": open\n\n");
		});
		const stream = new Promise<void>(resolve => {
			const req = request({ host: "127.0.0.1", port, path: "/live", agent: false }, res => {
				res.on("data", () => {});
				res.on("close", () => resolve());
			});
			req.on("error", () => resolve());
			req.end();
		});
		await new Promise(resolve => setTimeout(resolve, 100));
		expect(requests.pending()).toBe(0);
		const started = Date.now();
		expect(await drainServer(server!, requests, 5000)).toBe(true);
		expect(Date.now() - started).toBeLessThan(1000);
		await stream;
	});
});
