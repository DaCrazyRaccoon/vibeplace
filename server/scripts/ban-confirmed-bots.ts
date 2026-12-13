#!/usr/bin/env tsx
/**
 * Bans the accounts whose bot flag staff confirmed before "Confirm bot"
 * banned by itself. Each gets the regular staff ban (reason "bot"), which
 * moves its pixels to the recycle bin; an unban brings them back.
 *
 * DRY RUN BY DEFAULT: it lists the accounts. Re-run with --yes to ban.
 * Staff accounts and accounts that are already banned are left alone.
 * Run it once: an account that staff unban afterwards would be banned again.
 *
 *   npx tsx scripts/ban-confirmed-bots.ts          # dry run
 *   npx tsx scripts/ban-confirmed-bots.ts --yes    # ban
 */
import type { PrismaClient } from "@prisma/client";
import { hasFlag, isMainModule, runMain } from "./lib/cli.js";

export interface ConfirmedBot {
	userId: number;
	actorId: number;
	pixels: number;
}

/** Unbanned, non-staff accounts with a confirmed ("actioned") bot flag. */
export async function listConfirmedBots(db: PrismaClient): Promise<ConfirmedBot[]> {
	const { isStaffRole } = await import("../src/utils/roles.js");
	const flags = await db.botFlag.findMany({
		where: { status: "actioned" },
		select: { userId: true, resolvedById: true },
		orderBy: { id: "asc" }
	});
	const actorOf = new Map<number, number>();
	for (const flag of flags) actorOf.set(flag.userId, flag.resolvedById ?? 0);
	const users = await db.user.findMany({
		where: { id: { in: [...actorOf.keys()] }, banned: false },
		select: { id: true, role: true },
		orderBy: { id: "asc" }
	});
	const bots: ConfirmedBot[] = [];
	for (const user of users) {
		if (isStaffRole(user.role)) continue;
		bots.push({ userId: user.id, actorId: actorOf.get(user.id) ?? 0, pixels: await db.pixel.count({ where: { paintedBy: user.id } }) });
	}
	return bots;
}

export async function banConfirmedBots(
	db: PrismaClient,
	options: { apply: boolean; log?: (line: string) => void }
): Promise<{ found: number; banned: number; pixels: number }> {
	const log = options.log ?? console.log;
	const bots = await listConfirmedBots(db);
	const pixels = bots.reduce((sum, bot) => sum + bot.pixels, 0);
	for (const bot of bots) log(`Account #${bot.userId}: ${bot.pixels} pixel(s), confirmed by #${bot.actorId}`);
	if (!options.apply) {
		log(`Dry run: ${bots.length} account(s) with ${pixels} pixel(s) would be banned. Re-run with --yes.`);
		return { found: bots.length, banned: 0, pixels };
	}
	const { UserService } = await import("../src/services/user.js");
	const { BanReason } = await import("../src/types/index.js");
	const { enqueueBackgroundOp, redrawTiles } = await import("../src/services/pixel-moderation.js");
	const userService = new UserService(db);
	let banned = 0;
	for (const bot of bots) {
		// The tiles are read first: after the wipe the pixels are in the bin.
		const tiles = await db.pixel.groupBy({ by: ["season", "tileX", "tileY"], where: { paintedBy: bot.userId } });
		await userService.ban(bot.userId, true, BanReason.Bot, false, bot.actorId);
		// The ban wipes in the background queue: wait for it, then draw the tiles
		// here too, because the process ends when this function returns.
		await enqueueBackgroundOp(`wait for the wipe of user ${bot.userId}`, () => Promise.resolve());
		await redrawTiles(db, tiles, `ban-confirmed-bots ${bot.userId}`);
		const left = await db.pixel.count({ where: { paintedBy: bot.userId } });
		log(`Account #${bot.userId}: banned, ${bot.pixels - left} pixel(s) moved to the recycle bin, ${tiles.length} tile(s) redrawn`);
		banned++;
	}
	// The audit entry of each wipe (with its picture) is written after the wipe.
	const deadline = Date.now() + 60_000;
	const wiped = bots.filter(bot => bot.pixels > 0)
		.map(bot => bot.userId);
	while (Date.now() < deadline) {
		const entries = await db.moderationLog.groupBy({ by: ["targetUserId"], where: { action: "wipe-user", targetUserId: { in: wiped } } });
		if (entries.length >= wiped.length) break;
		await new Promise(resolve => setTimeout(resolve, 500));
	}
	log(`Banned ${banned} account(s).`);
	return { found: bots.length, banned, pixels };
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
	const { prisma } = await import("../src/config/database.js");
	await banConfirmedBots(prisma, { apply: hasFlag(argv, "--yes") });
	return 0;
}

if (isMainModule(import.meta.url)) {
	runMain(() => main(), async () => {
		const { prisma } = await import("../src/config/database.js");
		await prisma.$disconnect();
	});
}
