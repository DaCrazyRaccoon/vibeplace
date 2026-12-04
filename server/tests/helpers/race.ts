import { vi } from "vitest";
import { prisma } from "./db.js";

/**
 * Tools that make race tests deterministic (audit T-4). Two parallel HTTP
 * requests often run one after the other by chance, so a check-then-write
 * race only shows sometimes. A barrier holds the first `parties` callers at
 * one point until all of them arrived, which forces the bad interleaving
 * every time.
 *
 * Every barrier has a timeout: once a fix serializes the requests (a row
 * lock, or a conditional update that no longer reaches the barrier twice),
 * the first caller is released after `timeoutMs` instead of hanging.
 */
export interface Barrier {
	wait(): Promise<void>;
	/** How many callers reached the barrier so far (including pass-throughs). */
	readonly arrived: number;
}

export function barrier(parties = 2, timeoutMs = 2_000): Barrier {
	let arrived = 0;
	let release: () => void = () => {};
	const open = new Promise<void>(resolve => {
		release = resolve;
	});
	return {
		async wait() {
			arrived += 1;
			if (arrived > parties) return;
			if (arrived === parties) {
				release();
				return;
			}
			const timer = setTimeout(release, timeoutMs);
			await open;
			clearTimeout(timer);
		},
		get arrived() {
			return arrived;
		}
	};
}

type AnyFunction = (...args: unknown[]) => unknown;

/**
 * Holds the first `parties` calls of `target[method]` at a barrier, then
 * runs the real method. Restore with vi.restoreAllMocks() (or the returned
 * spy's mockRestore()).
 */
export function holdCalls<T extends object>(target: T, method: keyof T & string, parties = 2, timeoutMs = 2_000) {
	const original = target[method] as unknown as AnyFunction;
	const gate = barrier(parties, timeoutMs);
	const spy = vi.spyOn(target as Record<string, AnyFunction>, method).mockImplementation(async function (this: unknown, ...args: unknown[]) {
		await gate.wait();
		return await original.apply(this, args);
	});
	return { spy, gate };
}

/**
 * Holds the first `parties` interactive transactions (the callback form of
 * prisma.$transaction) after their body ran and before they commit, so
 * each one reads the database before the other commits. Array-form
 * transactions pass straight through.
 */
export function holdCommits(parties = 2, timeoutMs = 2_000) {
	const original = prisma.$transaction.bind(prisma) as unknown as (arg: unknown, options?: unknown) => Promise<unknown>;
	const gate = barrier(parties, timeoutMs);
	const spy = vi.spyOn(prisma as unknown as Record<string, AnyFunction>, "$transaction").mockImplementation((arg: unknown, options?: unknown) => {
		if (typeof arg !== "function") return original(arg, options);
		const body = arg as (tx: unknown) => Promise<unknown>;
		return original(async (tx: unknown) => {
			const result = await body(tx);
			await gate.wait();
			return result;
		}, options);
	});
	return { spy, gate };
}
