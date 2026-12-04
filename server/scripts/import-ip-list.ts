#!/usr/bin/env tsx
/**
 * Imports a list of banned IP addresses or ranges into BannedIP (reason
 * "ip-list"). One entry per line: a single address (1.2.3.4, 2001:db8::1) or
 * a CIDR range (1.2.3.0/24). Empty lines and lines that start with # are
 * ignored. Entries that already exist are skipped. Writes BannedIP rows.
 *
 *   npx tsx scripts/import-ip-list.ts <file>
 */
import type { PrismaClient } from "@prisma/client";
import { normalizeCidr, parseCidr } from "cidr-tools";
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { BanReason } from "../src/types/index.js";
import { isMainModule, runMain } from "./lib/cli.js";

/** Lines per transaction. */
export const BATCH_SIZE = 100;

export interface IpListEntry {
	cidr: string;
	isIPv6: boolean;
	start: bigint;
	end: bigint;
}

function ipv6ToUint8Array(value: bigint): Uint8Array {
	const bytes = new Uint8Array(16);
	for (let i = 15; i >= 0; i--) {
		bytes[i] = Number(value & 0xFFn);
		value >>= 8n;
	}
	return bytes;
}

/** null for an empty line or a comment; throws for an entry that is not an address or a range. */
export function parseIpListLine(line: string): IpListEntry | null {
	const trimmed = line.trim();
	if (trimmed === "" || trimmed.startsWith("#")) {
		return null;
	}
	const isIPv6 = trimmed.includes(":");
	const cidr = normalizeCidr(trimmed.includes("/") ? trimmed : `${trimmed}/${isIPv6 ? "128" : "32"}`);
	const { start, end } = parseCidr(cidr);
	if (!start || !end) {
		throw new Error("Invalid IP");
	}
	return { cidr, isIPv6, start, end };
}

/** Imports one batch in one transaction. Returns the number of new rows. */
async function processLines(db: PrismaClient, lines: readonly string[], log: (line: string) => void): Promise<number> {
	let created = 0;
	await db.$transaction(async (tx) => {
		for (const line of lines) {
			let entry: IpListEntry | null;
			try {
				entry = parseIpListLine(line);
			} catch (error) {
				log(`Invalid line skipped: ${line.trim()} (${error instanceof Error ? error.message : String(error)})`);
				continue;
			}
			if (!entry) continue;

			try {
				const exists = (await tx.bannedIP.count({ where: { cidr: entry.cidr } })) > 0;
				if (exists) continue;
				await tx.bannedIP.create({
					data: {
						cidr: entry.cidr,
						suspensionReason: BanReason.IPList,
						...(entry.isIPv6
							? {
									ipv6Min: Buffer.from(ipv6ToUint8Array(entry.start)),
									ipv6Max: Buffer.from(ipv6ToUint8Array(entry.end))
								}
							: {
									ipv4Min: Number(entry.start),
									ipv4Max: Number(entry.end)
								})
					}
				});
				created++;
			} catch (error) {
				if ((error as { code?: string } | null)?.code !== "P2002") {
					log(`Line skipped: ${line.trim()} (${error instanceof Error ? error.message : String(error)})`);
				}
			}
		}
	}, {
		timeout: 120_000
	});
	return created;
}

/** Reads the file line by line (every line once) and imports it in batches. */
export async function importIpList(db: PrismaClient, file: string, log: (line: string) => void = console.log): Promise<{ lines: number; created: number }> {
	const reader = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
	let batch: string[] = [];
	let lines = 0;
	let created = 0;
	for await (const line of reader) {
		batch.push(line);
		if (batch.length >= BATCH_SIZE) {
			created += await processLines(db, batch, log);
			lines += batch.length;
			batch = [];
			process.stdout.write(`\rRead ${lines} lines`);
		}
	}
	if (batch.length > 0) {
		created += await processLines(db, batch, log);
		lines += batch.length;
	}
	log(`\nRead ${lines} lines, added ${created} new entries.`);
	return { lines, created };
}

if (isMainModule(import.meta.url)) {
	const file = process.argv[2];
	if (!file) {
		console.error("Usage: import-ip-list.ts <file>");
		console.error("One IP per line, either a single IP (1.2.3.4), or CIDR (1.2.3.0/24).");
		console.error("Lines starting with # are ignored.");
		process.exitCode = 1;
	} else {
		runMain(async () => {
			const { prisma } = await import("../src/config/database.js");
			await importIpList(prisma, file);
			return 0;
		}, async () => {
			const { prisma } = await import("../src/config/database.js");
			await prisma.$disconnect();
		});
	}
}
