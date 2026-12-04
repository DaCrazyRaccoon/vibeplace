/**
 * Small helpers for the operator scripts (audit T-11).
 *
 * A script exports its work as functions and runs `main()` only when it is the
 * file that node or tsx was started with. A test can then import the script,
 * call the functions on the test database, and nothing runs at import time.
 */
import path from "node:path";
import { pathToFileURL } from "node:url";

/** True when `moduleUrl` (pass `import.meta.url`) is the entry file of this process. */
export function isMainModule(moduleUrl: string): boolean {
	const entry = process.argv[1];
	return entry !== undefined && moduleUrl === pathToFileURL(path.resolve(entry)).href;
}

/** True when any of the given flags is on the command line. */
export function hasFlag(argv: readonly string[], ...names: string[]): boolean {
	return names.some(name => argv.includes(name));
}

/**
 * Runs `main` as the process entry point: prints an uncaught error, calls
 * `cleanup` (for example `prisma.$disconnect()`), then exits with the code.
 * The explicit exit is needed because some services start timers at import
 * (the leaderboard cache cleanup), which would keep the process alive.
 */
export function runMain(main: () => Promise<number>, cleanup?: () => Promise<void>): void {
	let code = 1;
	main()
		.then((result) => {
			code = result;
		}, (error: unknown) => {
			console.error(error);
			code = 1;
		})
		.finally(async () => {
			try {
				await cleanup?.();
			} catch (error) {
				console.error(error);
			}
			// eslint-disable-next-line unicorn/no-process-exit
			process.exit(code);
		});
}
