#!/usr/bin/env tsx
/**
 * One-time data repair (audit BUG-34k, Batch 6): nicknames used to be
 * HTML-escaped on write, so "Tom & Jerry" was stored as "Tom &amp; Jerry".
 * Since Batch 6 nicknames are stored as typed. This script decodes the three
 * entities the old escaping produced for characters that are still allowed
 * (&amp; &#39; &quot;). &lt; and &gt; are left alone: angle brackets are not
 * allowed in a nickname, so a decoded "<" would be a new risk, not a repair.
 *
 * Dry run by default (prints what would change). Re-run with --yes to apply.
 *
 *   npx tsx scripts/unescape-nicknames.ts
 *   npx tsx scripts/unescape-nicknames.ts --yes
 */
import type { PrismaClient } from "@prisma/client";
import { hasFlag, isMainModule, runMain } from "./lib/cli.js";

export function unescapeNickname(nickname: string): string {
	return nickname
		.replaceAll("&#39;", "'")
		.replaceAll("&quot;", "\"")
		.replaceAll("&amp;", "&");
}

export interface UnescapeResult {
	candidates: number;
	changed: number;
	applied: number;
}

export async function unescapeNicknames(db: PrismaClient, options: { apply: boolean; log?: (line: string) => void }): Promise<UnescapeResult> {
	const log = options.log ?? console.log;
	const rows = await db.user.findMany({
		where: { nickname: { contains: "&" } },
		select: { id: true, nickname: true },
		orderBy: { id: "asc" }
	});

	let changed = 0;
	let applied = 0;
	for (const row of rows) {
		if (!row.nickname) continue;
		const decoded = unescapeNickname(row.nickname);
		if (decoded === row.nickname) continue;
		changed++;
		log(`#${row.id}: ${JSON.stringify(row.nickname)} -> ${JSON.stringify(decoded)}${decoded.length > 16 ? " (longer than 16 characters, left for staff)" : ""}`);
		if (options.apply && decoded.length <= 16) {
			await db.user.update({ where: { id: row.id }, data: { nickname: decoded } });
			applied++;
		}
	}

	log(`${rows.length} nickname(s) contain "&", ${changed} would change. ${options.apply ? `Applied to ${applied}.` : "Dry run: re-run with --yes to apply."}`);
	return { candidates: rows.length, changed, applied };
}

if (isMainModule(import.meta.url)) {
	runMain(async () => {
		const { prisma } = await import("../src/config/database.js");
		await unescapeNicknames(prisma, { apply: hasFlag(process.argv.slice(2), "--yes") });
		return 0;
	}, async () => {
		const { prisma } = await import("../src/config/database.js");
		await prisma.$disconnect();
	});
}
