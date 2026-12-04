import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "@tinyhttp/app";
import { emitToAll, emitToStaff, emitToUser, liveStreamCount, subscribeLive } from "../../src/services/live.js";
import { prisma } from "../../src/config/database.js";

/** A stand-in for the tinyhttp Response: records headers and written chunks. */
class FakeResponse extends EventEmitter {
	statusCode = 0;
	headers = new Map<string, string>();
	chunks: string[] = [];
	ended = false;
	failWrites = false;
	/** Node sets it once end() ran; tests set it to model a socket that finished. */
	writableEnded = false;

	setHeader(name: string, value: string) {
		this.headers.set(name, value);
		return this;
	}

	write(chunk: string) {
		if (this.failWrites) throw new Error("socket gone");
		this.chunks.push(chunk);
		return true;
	}

	end() {
		this.ended = true;
		return this;
	}
}

function fakeClient(userId: number, staff: boolean) {
	const req = new EventEmitter();
	const res = new FakeResponse();
	subscribeLive(req as unknown as Request, res as unknown as Response, userId, staff);
	return { req, res, close: () => req.emit("close") };
}

// Every test closes its streams so the module-level registry starts empty.
const open: { close: () => void }[] = [];
function connect(userId: number, staff: boolean) {
	const client = fakeClient(userId, staff);
	open.push(client);
	return client;
}

describe("services/live", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		for (const client of open.splice(0)) client.close();
		vi.useRealTimers();
	});

	describe("subscribeLive", () => {
		it("sets the SSE headers and greets with a hello event", () => {
			const { res } = connect(1, false);
			expect(res.statusCode).toBe(200);
			expect(res.headers.get("Content-Type")).toBe("text/event-stream");
			expect(res.headers.get("Cache-Control")).toBe("no-cache, no-transform");
			expect(res.headers.get("Connection")).toBe("keep-alive");
			expect(res.headers.get("X-Accel-Buffering")).toBe("no");
			expect(res.chunks).toEqual(["event: hello\ndata: {}\n\n"]);
		});

		it("pings every 25 seconds as an SSE comment", () => {
			const { res } = connect(1, false);
			vi.advanceTimersByTime(24_999);
			expect(res.chunks).toHaveLength(1);
			vi.advanceTimersByTime(1);
			expect(res.chunks[1]).toBe(": ping\n\n");
			vi.advanceTimersByTime(25_000);
			expect(res.chunks).toHaveLength(3);
		});

		it("stops pinging and forgets the client once the request closes", () => {
			const { res, close } = connect(1, false);
			close();
			vi.advanceTimersByTime(60_000);
			expect(res.chunks).toHaveLength(1);
			emitToUser(1, "notification");
			expect(res.chunks).toHaveLength(1);
		});

		it("also cleans up when the response closes", () => {
			const { res } = connect(1, false);
			res.emit("close");
			vi.advanceTimersByTime(60_000);
			emitToUser(1, "notification");
			expect(res.chunks).toHaveLength(1);
		});

		it("cleans up when a ping write throws", () => {
			const { res } = connect(1, false);
			res.failWrites = true;
			vi.advanceTimersByTime(25_000);
			expect(res.chunks).toHaveLength(1);
			res.failWrites = false;
			vi.advanceTimersByTime(25_000);
			expect(res.chunks).toHaveLength(1);
			emitToUser(1, "notification");
			expect(res.chunks).toHaveLength(1);
		});

		it("caps one user at 8 streams by ending the oldest one", () => {
			const streams = Array.from({ length: 8 }, () => connect(7, false));
			expect(streams.every(s => !s.res.ended)).toBe(true);
			const ninth = connect(7, false);
			expect(streams[0]!.res.ended).toBe(true);
			expect(streams.slice(1).every(s => !s.res.ended)).toBe(true);
			expect(ninth.res.ended).toBe(false);
			emitToUser(7, "notification");
			// The dropped stream is out of the registry; the other 8 receive.
			expect(streams[0]!.res.chunks).toHaveLength(1);
			for (const s of [...streams.slice(1), ninth]) expect(s.res.chunks).toHaveLength(2);
		});

		it("ignores an oldest stream whose end() throws", () => {
			const streams = Array.from({ length: 8 }, () => connect(8, false));
			streams[0]!.res.end = () => { throw new Error("already destroyed"); };
			expect(() => connect(8, false)).not.toThrow();
			emitToUser(8, "x");
			expect(streams[0]!.res.chunks).toHaveLength(1);
		});

		it("stops the ping of the stream it evicts (Batch 4, B-21)", () => {
			const streams = Array.from({ length: 8 }, () => connect(9, false));
			connect(9, false);
			vi.advanceTimersByTime(25_000);
			// Only the hello: no ping is written to the ended response.
			expect(streams[0]!.res.chunks).toEqual(["event: hello\ndata: {}\n\n"]);
			expect(streams[1]!.res.chunks[1]).toBe(": ping\n\n");
		});

		it("writes nothing to a response that has ended and forgets the stream (Batch 4, B-21)", () => {
			const { res } = connect(13, false);
			const before = liveStreamCount();
			res.writableEnded = true;
			vi.advanceTimersByTime(25_000);
			emitToUser(13, "notification");
			expect(res.chunks).toHaveLength(1);
			expect(liveStreamCount()).toBe(before - 1);
		});

		it("a response error closes the stream instead of crashing the process (Batch 4, B-21)", () => {
			const { res } = connect(14, false);
			expect(() => res.emit("error", new Error("write EPIPE"))).not.toThrow();
			emitToUser(14, "notification");
			expect(res.chunks).toHaveLength(1);
		});

		describe("global cap (LIVE_MAX_STREAMS, audit X-30)", () => {
			const before = process.env["LIVE_MAX_STREAMS"];
			afterEach(() => {
				if (before === undefined) delete process.env["LIVE_MAX_STREAMS"];
				else process.env["LIVE_MAX_STREAMS"] = before;
			});

			it("refuses a new stream at the cap before writing anything", () => {
				process.env["LIVE_MAX_STREAMS"] = "3";
				for (const userId of [30, 31, 32]) connect(userId, false);
				expect(liveStreamCount()).toBe(3);
				const req = new EventEmitter();
				const res = new FakeResponse();
				expect(subscribeLive(req as unknown as Request, res as unknown as Response, 33, false)).toBe(false);
				expect(res.statusCode).toBe(0);
				expect(res.headers.size).toBe(0);
				expect(res.chunks).toEqual([]);
				expect(liveStreamCount()).toBe(3);
			});

			it("still lets a user at the per-user cap replace their oldest stream (the total does not grow)", () => {
				process.env["LIVE_MAX_STREAMS"] = "8";
				const streams = Array.from({ length: 8 }, () => connect(34, false));
				const ninth = connect(34, false);
				expect(ninth.res.ended).toBe(false);
				expect(ninth.res.chunks).toEqual(["event: hello\ndata: {}\n\n"]);
				expect(streams[0]!.res.ended).toBe(true);
				expect(liveStreamCount()).toBe(8);
			});

			it("falls back to 5,000 when the value is missing, zero or not a number", () => {
				for (const value of ["", "0", "-1", "abc"]) {
					process.env["LIVE_MAX_STREAMS"] = value;
					const client = connect(35, false);
					expect(client.res.statusCode, value).toBe(200);
				}
			});
		});
	});

	describe("emitToUser", () => {
		it("delivers only to that user's streams, with the JSON payload", () => {
			const a1 = connect(1, false);
			const a2 = connect(1, true);
			const b = connect(2, false);
			emitToUser(1, "notification", { count: 3 });
			expect(a1.res.chunks[1]).toBe("event: notification\ndata: {\"count\":3}\n\n");
			expect(a2.res.chunks[1]).toBe("event: notification\ndata: {\"count\":3}\n\n");
			expect(b.res.chunks).toHaveLength(1);
		});

		it("defaults the payload to an empty object", () => {
			const a = connect(1, false);
			emitToUser(1, "suspension");
			expect(a.res.chunks[1]).toBe("event: suspension\ndata: {}\n\n");
		});

		it("is a no-op for a user with no streams", () => {
			expect(() => emitToUser(999, "notification")).not.toThrow();
		});

		it("swallows write failures", () => {
			const a = connect(1, false);
			a.res.failWrites = true;
			expect(() => emitToUser(1, "notification")).not.toThrow();
		});
	});

	describe("emitToStaff", () => {
		/** The accounts the per-signal staff re-check reads (audit B-21). */
		function accounts(rows: { id: number; role: string; banned?: boolean; timeoutUntil?: Date }[]) {
			return vi.spyOn(prisma.user, "findMany").mockResolvedValue(rows.map(r => ({ banned: false, timeoutUntil: new Date(0), ...r })) as never);
		}

		afterEach(() => {
			vi.restoreAllMocks();
		});

		it("reaches staff streams only, regardless of user", async () => {
			accounts([{ id: 10, role: "moderator" }, { id: 11, role: "admin" }]);
			const mod = connect(10, true);
			const admin = connect(11, true);
			const player = connect(12, false);
			const playerStaffTab = connect(10, false);
			await emitToStaff("ticket");
			expect(mod.res.chunks[1]).toBe("event: ticket\ndata: {}\n\n");
			expect(admin.res.chunks[1]).toBe("event: ticket\ndata: {}\n\n");
			expect(player.res.chunks).toHaveLength(1);
			expect(playerStaffTab.res.chunks).toHaveLength(1);
		});

		it("re-checks the account per signal: a demoted, banned or timed-out staff stream gets nothing (Batch 4, B-21)", async () => {
			accounts([
				{ id: 20, role: "user" },
				{ id: 21, role: "moderator", banned: true },
				{ id: 22, role: "moderator", timeoutUntil: new Date(Date.now() + 60_000) },
				{ id: 23, role: "global_moderator" }
			]);
			const [demoted, banned, timedOut, current] = [20, 21, 22, 23].map(id => connect(id, true));
			await emitToStaff("appeal");
			for (const stream of [demoted, banned, timedOut]) expect(stream!.res.chunks).toHaveLength(1);
			expect(current!.res.chunks[1]).toBe("event: appeal\ndata: {}\n\n");
		});

		it("sends nothing when the re-check fails (fail closed)", async () => {
			vi.spyOn(prisma.user, "findMany").mockRejectedValue(new Error("db down"));
			const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
			const mod = connect(24, true);
			await emitToStaff("ticket");
			expect(mod.res.chunks).toHaveLength(1);
			expect(errorSpy).toHaveBeenCalled();
		});

		it("queries nothing when no staff stream is open", async () => {
			const spy = accounts([]);
			connect(25, false);
			await emitToStaff("ticket");
			expect(spy).not.toHaveBeenCalled();
		});
	});

	describe("emitToAll", () => {
		it("reaches every open stream", () => {
			const a = connect(1, false);
			const b = connect(2, true);
			emitToAll("notification", { broadcast: true });
			expect(a.res.chunks[1]).toBe("event: notification\ndata: {\"broadcast\":true}\n\n");
			expect(b.res.chunks[1]).toBe("event: notification\ndata: {\"broadcast\":true}\n\n");
		});
	});
});
