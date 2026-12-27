import dotenv from "dotenv";
dotenv.config();

import { sweepAccountDeletions } from "./services/account-deletion.js";
import { runRegionClaims } from "./services/region-claims.js";
import { ONLINE_SAMPLE_INTERVAL_MS, recordOnlineSample } from "./services/activity.js";
import { startQuietBoost } from "./services/quiet-boost.js";
import { startUptimeSampler } from "./services/uptime.js";
import { createApp } from "./app.js";
import { leaderboardService } from "./services/leaderboard.js";
import { PIXEL_APPEAL_DAYS, purgeExpiredDeletions, resumeInterruptedBanOps } from "./services/pixel-moderation.js";
import { advanceEvents, settleDueEvents } from "./services/game-event.js";
import { releaseHeldDroplets } from "./services/held-droplets.js";
import { runBootChecks } from "./services/boot-checks.js";
import { warnIfNobodyCanLink } from "./services/link.js";
import { purgeExpiredSessions } from "./services/session-cleanup.js";
import { purgeOldMissionClaims } from "./services/alliance-additions.js";
import { antibotEnabled, backfillCanonicalEmails, liveDetector, logDays, purgePaintLog, runBatchDetectors } from "./services/antibot.js";
import { detectRaids, RAID_CHECK_INTERVAL_MS, raidAlertsEnabled } from "./services/raid.js";
import { decryptEmail } from "./services/account-security.js";
import { archiveDir, archiveIntervalHours, runScheduledSnapshot } from "./services/archive.js";
import { prisma } from "./config/database.js";
import { applyBaseCooldown, COOLDOWN_APPLY_TO_ALL, COOLDOWN_MS } from "./services/user.js";
import { startDisposableDomainRefresh } from "./services/disposable-domains.js";
import { remindHours, remindWaitingTickets } from "./services/ticket-reminder.js";
import { discordBot } from "./discord/bot.js";
import { drainServer, trackInFlightRequests } from "./utils/graceful-shutdown.js";
import { loadPalette, startPaletteRefresh } from "./utils/colors.js";

// A rejected promise that nobody handles is logged; it does not stop the
// server (audit B-1). Node's default since v15 is to exit, and a crash
// between a paint's commit and its tile draw leaves a stale PNG.
process.on("unhandledRejection", reason => {
	console.error("[Process] Unhandled promise rejection (logged, the server keeps running):", reason);
});

const app = await createApp();

const port = Number(process.env["BACKEND_PORT"]) || 3000;

/** Longest wait for in-flight requests on SIGINT/SIGTERM; Docker and pm2 kill after 10 s. */
const SHUTDOWN_GRACE_MS = 8000;

// Legacy-email sweep and sentinel checks run BEFORE the server listens
// (audit B5-30, D20); a failure here stops the start.
await runBootChecks(prisma);
// REQUIRE_LINKED_TO_PAINT without any way to link an account (services/link.ts).
warnIfNobodyCanLink();
// The palette (built-in colours plus the owner's, utils/colors.ts) is read
// before the first request, then again every minute.
await loadPalette(prisma);

const timers: NodeJS.Timeout[] = [startPaletteRefresh(prisma)];

const server = app.listen(port, async () => {
	console.log(`Server running on port ${port}`);

	if (COOLDOWN_APPLY_TO_ALL) {
		applyBaseCooldown(prisma)
			.then(count => console.log(`COOLDOWN_MS (${COOLDOWN_MS} ms) applied to ${count} existing accounts`))
			.catch(error => console.error("Applying COOLDOWN_MS to existing accounts failed:", error));
	}

	console.log("Starting global leaderboard warmup scheduler (every 1 minute)");
	leaderboardService.warmupGlobalLeaderboards()
		.catch(error => {
			console.error("Initial warmup failed:", error);
		});

	timers.push(setInterval(async () => {
		try {
			await leaderboardService.warmupGlobalLeaderboards();
		} catch (error) {
			const timestamp = new Date()
				.toISOString();
			console.error(`[${timestamp}] Leaderboard warmup error:`, error);
		}
	}, 1 * 60 * 1000));

	// Event settlement: ended events pay out their droplet reward
	// proportionally and notify participants (services/game-event.ts).
	settleDueEvents(prisma)
		.catch(error => console.error("Initial event settlement failed:", error));
	// Typed events move forward first (milestones, the next stop, team
	// scores); a stop that ends its event is settled in the same pass.
	timers.push(setInterval(() => {
		advanceEvents(prisma)
			.catch(error => console.error("Event progress error:", error))
			.then(() => settleDueEvents(prisma))
			// Droplets held for accounts that have linked since (services/held-droplets.ts).
			.then(() => releaseHeldDroplets(prisma))
			.catch(error => console.error("Event settlement error:", error));
	}, 30 * 1000));

	// Recycle-bin sweep: deleted pixels stay restorable for the appeal window,
	// then are purged for good (services/pixel-moderation.ts).
	console.log(`Starting pixel recycle-bin purge scheduler (hourly, ${PIXEL_APPEAL_DAYS}-day appeal window)`);
	purgeExpiredDeletions(prisma)
		.catch(error => console.error("Initial recycle-bin purge failed:", error));
	timers.push(setInterval(() => {
		purgeExpiredDeletions(prisma)
			.catch(error => console.error("Recycle-bin purge error:", error));
	}, 60 * 60 * 1000));

	// Ban wipes and unban restores that a restart dropped from the in-memory
	// queue run again (audit B-7).
	resumeInterruptedBanOps(prisma)
		.catch(error => console.error("Boot sweep of interrupted ban operations failed:", error));

	// Alliance region claims: counted once a day (the run skips itself when
	// the last one is under 20 h old, so the hourly check is cheap).
	runRegionClaims(prisma)
		.catch(error => console.error("Region claim run failed:", error));
	timers.push(setInterval(() => {
		runRegionClaims(prisma)
			.catch(error => console.error("Region claim run failed:", error));
	}, 60 * 60 * 1000));

	// Tickets that wait for staff too long (services/ticket-reminder.ts).
	if (remindHours() > 0) {
		timers.push(setInterval(() => {
			remindWaitingTickets(prisma)
				.catch(error => console.error("Ticket reminders failed:", error));
		}, 15 * 60 * 1000));
	}

	// Accounts whose deletion grace period is over are deleted hourly.
	timers.push(setInterval(() => {
		sweepAccountDeletions(prisma)
			.catch(error => console.error("Account deletion sweep failed:", error));
	}, 60 * 60 * 1000));

	// Expired sessions and one-time tokens are dropped hourly (audit B2-8/D2).
	purgeExpiredSessions(prisma)
		.catch(error => console.error("Initial session cleanup failed:", error));
	timers.push(setInterval(() => {
		purgeExpiredSessions(prisma)
			.catch(error => console.error("Session cleanup error:", error));
	}, 60 * 60 * 1000));

	// Alliance mission claims of periods long over are dropped hourly
	// (services/alliance-additions.ts); goal claims stay.
	purgeOldMissionClaims(prisma)
		.catch(error => console.error("Initial alliance claim cleanup failed:", error));
	timers.push(setInterval(() => {
		purgeOldMissionClaims(prisma)
			.catch(error => console.error("Alliance claim cleanup error:", error));
	}, 60 * 60 * 1000));

	// Anti-bot layer (services/antibot.ts): batch detectors every 10 minutes,
	// paint-log purge hourly, the canonical-email backfill once.
	if (antibotEnabled()) {
		console.log(`Starting anti-bot detectors (every 10 minutes, ${logDays()}-day paint log)`);
		backfillCanonicalEmails(prisma, decryptEmail)
			.then(count => count > 0 && console.log(`[antibot] canonical email hash filled for ${count} account(s)`))
			.catch(error => console.error("Canonical email backfill failed:", error));
		timers.push(setInterval(() => {
			runBatchDetectors(prisma)
				.catch(error => console.error("Anti-bot batch detectors error:", error));
			liveDetector.sweep();
		}, 10 * 60 * 1000));
		// Raid alerts for the Discord bot's staff feed (services/raid.ts): they
		// read the paint log, so they run only with the anti-bot layer.
		if (raidAlertsEnabled()) {
			console.log("Starting raid alerts (every 5 minutes)");
			timers.push(setInterval(() => {
				detectRaids(prisma)
					.catch(error => console.error("Raid alert error:", error));
			}, RAID_CHECK_INTERVAL_MS));
		}
		purgePaintLog(prisma)
			.catch(error => console.error("Initial paint-log purge failed:", error));
		timers.push(setInterval(() => {
			purgePaintLog(prisma)
				.catch(error => console.error("Paint-log purge error:", error));
		}, 60 * 60 * 1000));
	}

	// Players online over time for the staff activity page (services/activity.ts),
	// and uptime for the public status page (services/uptime.ts): one row per
	// five-minute slot.
	timers.push(setInterval(() => {
		recordOnlineSample(prisma)
			.catch(error => console.error("Online sample error:", error));
	}, ONLINE_SAMPLE_INTERVAL_MS), startUptimeSampler(prisma), startQuietBoost(prisma));

	// Canvas archive (services/archive.ts): one snapshot per period of
	// ARCHIVE_INTERVAL_HOURS. The check is cheap; the snapshot itself runs
	// when a new period has begun since the last one.
	if (archiveIntervalHours() > 0) {
		console.log(`Starting canvas archive scheduler (a snapshot every ${archiveIntervalHours()} h, in ${archiveDir()})`);
		const archiveTick = () => {
			runScheduledSnapshot(prisma)
				.catch(error => console.error("Archive snapshot error:", error));
		};
		timers.push(setTimeout(archiveTick, 60 * 1000), setInterval(archiveTick, 5 * 60 * 1000));
	}

	// Throwaway email domains: a larger list, downloaded now and weekly
	// (off unless DISPOSABLE_EMAIL_REFRESH=1).
	const disposableTimer = startDisposableDomainRefresh();
	if (disposableTimer) timers.push(disposableTimer);

	await discordBot.start();
});
const requests = trackInFlightRequests(server);

let stopping = false;

/**
 * Graceful stop (audit B-9): no new connections, the in-flight requests
 * finish (at most SHUTDOWN_GRACE_MS), then the Discord bot and the database
 * connections close before the exit.
 */
async function shutdown(signal: NodeJS.Signals) {
	if (stopping) return;
	stopping = true;
	console.log(`[Shutdown] ${signal}: no new connections; waiting up to ${SHUTDOWN_GRACE_MS / 1000} s for ${requests.pending()} request(s)`);
	for (const timer of timers) clearInterval(timer);
	const drained = await drainServer(server, requests, SHUTDOWN_GRACE_MS);
	if (!drained) {
		console.warn(`[Shutdown] ${requests.pending()} request(s) still open after ${SHUTDOWN_GRACE_MS / 1000} s; their connections are closed`);
	}
	try {
		await discordBot.stop();
	} catch (error) {
		console.error("[Shutdown] Discord bot stop failed:", error);
	}
	try {
		await prisma.$disconnect();
	} catch (error) {
		console.error("[Shutdown] database disconnect failed:", error);
	}
	// eslint-disable-next-line unicorn/no-process-exit
	process.exit(0);
}

process.on("SIGINT", signal => void shutdown(signal));
process.on("SIGTERM", signal => void shutdown(signal));
