import { Request, Response } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { isStaffRole } from "../utils/roles.js";

/**
 * Live updates — one Server-Sent-Events stream per signed-in tab
 * (GET /live). The server pushes tiny "something changed" signals the
 * moment they happen; clients react by refetching through the normal
 * REST routes, so no payloads are duplicated here.
 *
 * Event types:
 *   "notification" — the receiving user has a new notification
 *   "ticket"       — a new report/ticket was filed (staff streams only)
 *   "discord-ticket" — a Discord ticket changed (staff streams only)
 *   "appeal"       — a new appeal was submitted (staff streams only)
 *   "suspension"   — the receiving user's ban/timeout state changed
 *                    (banned, timed out, or lifted — e.g. appeal approved);
 *                    clients refetch /me so the gate updates instantly
 */

interface LiveClient {
	userId: number;
	staff: boolean;
	/** The session the stream was opened with; staff signals re-check it (audit B-21). */
	sessionId: string | undefined;
	res: Response;
	/** Stops the ping and removes the stream from the registry. */
	cleanup: () => void;
}

/** Every open stream by connection id (insertion order = oldest first). */
const clients = new Map<number, LiveClient>();
/**
 * The same streams per user, oldest first (audit S-5): subscribe and
 * emitToUser read one user's streams without a scan of every stream.
 */
const clientsByUser = new Map<number, Set<LiveClient>>();
let nextConnectionId = 1;

const PING_MS = 25_000;
/** Per-user connection cap so one browser can't hold the server hostage. */
const MAX_CONNECTIONS_PER_USER = 8;
/** Default global cap on open streams (env LIVE_MAX_STREAMS). */
const DEFAULT_MAX_STREAMS = 5000;

/**
 * Global cap (audit X-30): every stream holds a socket, a timer and a
 * registry entry, and the per-user cap alone does not bound many accounts.
 * Read per connection, so the .env load order does not matter.
 */
function maxStreams(): number {
	const value = Number.parseInt(process.env["LIVE_MAX_STREAMS"] ?? "", 10);
	return Number.isInteger(value) && value > 0 ? value : DEFAULT_MAX_STREAMS;
}

/** Signed-in players with at least one open stream right now. */
export function liveUserCount(): number {
	return clientsByUser.size;
}

/** True while the player has at least one open stream (a tab on the site). */
export function hasLiveStream(userId: number): boolean {
	return clientsByUser.has(userId);
}

/** Open streams right now, all users together. */
export function liveStreamCount(): number {
	return clients.size;
}

/**
 * Writes one chunk, or cleans the stream up when it is gone (audit B-21):
 * a write after end() emits an "error" event on the response, and a
 * throwing write means the socket died.
 */
function write(client: LiveClient, chunk: string): void {
	if (client.res.writableEnded) {
		client.cleanup();
		return;
	}
	try {
		client.res.write(chunk);
	} catch {
		client.cleanup();
	}
}

/**
 * Registers the stream and writes the SSE preamble. Returns false, before
 * anything is written, when the server is at its global cap; the caller
 * then answers 503.
 */
export function subscribeLive(req: Request, res: Response, userId: number, staff: boolean, sessionId?: string): boolean {
	const mine = clientsByUser.get(userId);
	if (mine && mine.size >= MAX_CONNECTIONS_PER_USER) {
		// Drop the oldest stream for this user rather than refusing the new one
		// (the total stays the same, so this also works at the global cap).
		// Its ping timer stops here too (audit B-21): it used to run on and
		// write to the ended response.
		const oldest = mine.values()
			.next().value!;
		oldest.cleanup();
		try { oldest.res.end() } catch { /* already gone */ }
	} else if (clients.size >= maxStreams()) {
		return false;
	}

	res.statusCode = 200;
	res.setHeader("Content-Type", "text/event-stream");
	res.setHeader("Cache-Control", "no-cache, no-transform");
	res.setHeader("Connection", "keep-alive");
	// Defeat proxy buffering (nginx honours this; Caddy streams SSE natively).
	res.setHeader("X-Accel-Buffering", "no");
	res.write(`event: hello\ndata: {}\n\n`);

	const id = nextConnectionId++;
	const cleanup = () => {
		clearInterval(ping);
		clients.delete(id);
		const own = clientsByUser.get(userId);
		if (own?.delete(client) && own.size === 0) clientsByUser.delete(userId);
	};
	const client: LiveClient = { userId, staff, sessionId, res, cleanup };
	clients.set(id, client);
	let own = clientsByUser.get(userId);
	if (!own) {
		own = new Set();
		clientsByUser.set(userId, own);
	}
	own.add(client);

	const ping = setInterval(() => write(client, `: ping\n\n`), PING_MS);
	req.on("close", cleanup);
	res.on("close", cleanup);
	// A socket error without a listener crashes the process (audit B-21).
	res.on("error", cleanup);
	return true;
}

function send(client: LiveClient, event: string, data: unknown): void {
	write(client, `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export function emitToUser(userId: number, event: string, data: unknown = {}): void {
	// A failed write removes its own stream from the set; a Set iteration
	// goes on with the next entry, as the Map iteration before did.
	for (const client of clientsByUser.get(userId) ?? []) {
		send(client, event, data);
	}
}

/**
 * The staff streams whose account is still staff right now (audit B-21):
 * the staff flag is set when the stream opens, so the role, the suspension
 * and the session are read again. A demoted, suspended or signed-out staff
 * member stops receiving staff signals at once, without a reconnect.
 */
async function stillStaff(candidates: LiveClient[]): Promise<LiveClient[]> {
	const userIds = [...new Set(candidates.map(c => c.userId))];
	const sessionIds = [...new Set(candidates.flatMap(c => (c.sessionId ? [c.sessionId] : [])))];
	const [users, sessions] = await Promise.all([
		prisma.user.findMany({
			where: { id: { in: userIds } },
			select: { id: true, role: true, banned: true, timeoutUntil: true }
		}),
		sessionIds.length > 0
			? prisma.session.findMany({ where: { id: { in: sessionIds }, expiresAt: { gt: new Date() } }, select: { id: true } })
			: Promise.resolve([])
	]);
	const now = Date.now();
	const staffIds = new Set(users
		.filter(u => isStaffRole(u.role) && !u.banned && u.timeoutUntil.getTime() <= now)
		.map(u => u.id));
	const liveSessions = new Set(sessions.map(s => s.id));
	return candidates.filter(c => staffIds.has(c.userId) && (c.sessionId === undefined || liveSessions.has(c.sessionId)));
}

/**
 * Sends a staff signal to every stream whose account is still staff. The
 * promise settles once the signal is out; callers do not need to wait. A
 * failed re-check sends nothing (fail closed) and logs the error.
 */
export async function emitToStaff(event: string, data: unknown = {}): Promise<void> {
	const candidates = [...clients.values()].filter(c => c.staff);
	if (candidates.length === 0) return;
	let recipients: LiveClient[];
	try {
		recipients = await stillStaff(candidates);
	} catch (error) {
		console.error(`[Live] staff re-check failed, "${event}" not sent:`, error);
		return;
	}
	const open = new Set(clients.values());
	for (const client of recipients) {
		// A stream can close while the check runs.
		if (open.has(client)) send(client, event, data);
	}
}

/** Up to this many streams, a broadcast goes out at once. */
export const BROADCAST_BURST_STREAMS = 100;
/** Longest spread of one broadcast over the streams (audit P-48). */
export const BROADCAST_SPREAD_MAX_MS = 10_000;
/** Spread per open stream above the burst size. */
const BROADCAST_SPREAD_PER_STREAM_MS = 2;

/**
 * Sends a signal to every open stream. Each tab answers a broadcast with
 * its own refetch (a "notification" costs two COUNTs per tab), so on a busy
 * server the signal goes out over a random delay per stream, at most
 * BROADCAST_SPREAD_MAX_MS (audit P-48). The event and its data do not
 * change; with few streams it goes out at once, as before.
 */
export function emitToAll(event: string, data: unknown = {}): void {
	const targets = [...clients.entries()];
	const spreadMs = targets.length <= BROADCAST_BURST_STREAMS
		? 0
		: Math.min(BROADCAST_SPREAD_MAX_MS, targets.length * BROADCAST_SPREAD_PER_STREAM_MS);
	for (const [id, client] of targets) {
		if (spreadMs === 0) {
			send(client, event, data);
			continue;
		}
		const timer = setTimeout(() => {
			// The stream can close during the delay.
			if (clients.get(id) === client) send(client, event, data);
		}, Math.floor(Math.random() * spreadMs));
		timer.unref?.();
	}
}
