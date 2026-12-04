import type { IncomingMessage, Server, ServerResponse } from "node:http";

/**
 * Graceful stop of the HTTP server (audit B-9). A paint answers only after
 * its tile draw, so letting the in-flight requests finish keeps a deploy
 * from losing draws. Docker and pm2 kill the process 10 s after the signal.
 */

export interface InFlightRequests {
	/** Open responses, without the long-lived event streams of the live feed. */
	pending(): number;
}

/** Counts the requests that have not finished yet. Call once, right after listen(). */
export function trackInFlightRequests(server: Server): InFlightRequests {
	const open = new Set<ServerResponse>();
	server.on("request", (_req: IncomingMessage, res: ServerResponse) => {
		open.add(res);
		res.once("close", () => open.delete(res));
	});
	return {
		pending() {
			let count = 0;
			for (const res of open) {
				const type = res.getHeader("content-type");
				if (typeof type === "string" && type.startsWith("text/event-stream")) continue;
				count += 1;
			}
			return count;
		}
	};
}

/**
 * Stops accepting connections, waits up to `graceMs` for the pending
 * requests, then closes every remaining connection (event streams included;
 * their clients reconnect to the next process). Resolves true when all
 * requests finished in time.
 */
export async function drainServer(server: Server, requests: InFlightRequests, graceMs: number, pollMs = 25): Promise<boolean> {
	server.close();
	server.closeIdleConnections();
	const deadline = Date.now() + graceMs;
	while (requests.pending() > 0 && Date.now() < deadline) {
		await new Promise(resolve => setTimeout(resolve, pollMs));
	}
	const drained = requests.pending() === 0;
	server.closeAllConnections();
	return drained;
}
