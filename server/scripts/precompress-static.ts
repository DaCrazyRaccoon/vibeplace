#!/usr/bin/env tsx
/**
 * Writes a Brotli (.br) and a gzip (.gz) copy next to every compressible file
 * in the `assets` folder of the built SPA (audit P-47). The backend serves
 * them with sirv's `brotli` and `gzip` options when the browser accepts the
 * encoding; before,
 * only the Cloudflare edge compressed, so the origin sent every JavaScript
 * and CSS file uncompressed. Node's own zlib: no dependency.
 *
 * Run it after the build is in place and before the backend starts (sirv
 * lists the files at start):
 *
 *   npx tsx scripts/precompress-static.ts frontend
 *
 * Only the hashed files in `assets/` get copies: their names change with
 * their content, so a copy can never be older than its file. Files with a
 * fixed name (index.html, template-overlay.js) get none, and old copies of
 * them are removed: a later in-place copy of a new index.html without a new
 * run of this script would otherwise send the old page to every browser that
 * accepts Brotli. The Cloudflare edge compresses those files, as before.
 *
 * A copy is written only when it is smaller than the file (a larger old copy
 * is removed). Every run compresses every file again: a copy never outlives
 * a change of its file, also when a deploy copies an older file with an older
 * time stamp over it. Copies whose file is gone are removed.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import { isMainModule, runMain } from "./lib/cli.js";

const brotli = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

/** Text formats of a Vite build; images and fonts are compressed already. */
export const COMPRESSIBLE = /\.(?:js|mjs|css|html|svg|json|txt|xml|map|wasm|webmanifest)$/i;
/** Smaller files gain nothing that pays for the extra request header bytes. */
export const MIN_BYTES = 1024;

export interface PrecompressResult {
	files: number;
	written: number;
	removed: number;
	bytesIn: number;
	bytesBrotli: number;
	bytesGzip: number;
}

async function* walk(dir: string): AsyncGenerator<string> {
	for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			yield* walk(full);
		} else if (entry.isFile()) {
			yield full;
		}
	}
}

/** Writes `copy` when it is smaller than the source; removes a stale copy otherwise. */
async function writeCopy(copy: string, data: Buffer, sourceSize: number): Promise<number> {
	if (data.length >= sourceSize) {
		await fs.rm(copy, { force: true });
		return 0;
	}
	await fs.writeFile(copy, data);
	return data.length;
}

export async function precompress(dir: string): Promise<PrecompressResult> {
	const result: PrecompressResult = { files: 0, written: 0, removed: 0, bytesIn: 0, bytesBrotli: 0, bytesGzip: 0 };
	const all: string[] = [];
	for await (const file of walk(dir)) all.push(file);
	const present = new Set(all);
	const assets = path.join(dir, "assets") + path.sep;
	for (const file of all) {
		// A copy of a file that no longer exists (an old build) goes, and so
		// does any copy outside assets/ (see the header).
		if (/\.(?:br|gz)$/i.test(file)) {
			const original = file.slice(0, -3);
			if (COMPRESSIBLE.test(original) && (!present.has(original) || !original.startsWith(assets))) {
				await fs.rm(file, { force: true });
				result.removed++;
			}
			continue;
		}
		if (!COMPRESSIBLE.test(file) || !file.startsWith(assets)) continue;
		const stats = await fs.stat(file);
		if (stats.size < MIN_BYTES) {
			// Too small now: an old copy must not be served instead of it.
			await fs.rm(`${file}.br`, { force: true });
			await fs.rm(`${file}.gz`, { force: true });
			continue;
		}
		result.files++;
		result.bytesIn += stats.size;
		const source = await fs.readFile(file);
		const [br, gz] = await Promise.all([
			brotli(source, {
				params: {
					[constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
					[constants.BROTLI_PARAM_SIZE_HINT]: source.length,
					[constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT
				}
			}),
			gzipAsync(source, { level: constants.Z_BEST_COMPRESSION })
		]);
		result.bytesBrotli += await writeCopy(`${file}.br`, br, source.length);
		result.bytesGzip += await writeCopy(`${file}.gz`, gz, source.length);
		result.written++;
	}
	return result;
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
	const dir = argv[0];
	if (!dir || argv.includes("--help") || argv.includes("-h")) {
		console.log("Usage: npx tsx scripts/precompress-static.ts <directory of the built SPA, e.g. frontend>");
		return dir ? 0 : 1;
	}
	const stats = await fs.stat(dir)
		.catch(() => null);
	if (!stats?.isDirectory()) {
		console.error(`Not a directory: ${dir}`);
		return 1;
	}
	const result = await precompress(dir);
	console.log(`${result.files} compressible file(s) of ${result.bytesIn} bytes compressed; ${result.removed} old cop(ies) removed.`);
	console.log(`Written: ${result.bytesBrotli} bytes Brotli, ${result.bytesGzip} bytes gzip.`);
	return 0;
}

if (isMainModule(import.meta.url)) {
	runMain(() => main());
}
