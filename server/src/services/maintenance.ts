import { PrismaClient } from "@prisma/client";
import { emitToAll } from "./live.js";

/**
 * Maintenance banner: a short notice at the top of the app. It only informs;
 * painting and every route go on as before.
 *
 * The state is the newest ModerationLog row of action "maintenance" (its
 * details hold `on`, `message` and `endsAt`), so it survives a restart
 * without a table of its own, and every change has its staff member and
 * time in the log. This process keeps the state in memory after the first
 * read; one backend process runs.
 */

export const MAINTENANCE_MESSAGE_MAX = 160;
/** The expected end may be at most this far ahead. */
export const MAINTENANCE_MAX_AHEAD_MS = 30 * 24 * 60 * 60 * 1000;

export interface MaintenanceState {
	on: boolean;
	/** Staff text for the banner, or null (the app then shows its own sentence). */
	message: string | null;
	/** When staff expect it to be over (ISO), or null. The banner does not switch itself off. */
	endsAt: string | null;
	/** When the state last changed (ISO), or null when it never did. */
	updatedAt: string | null;
}

export interface MaintenanceInput {
	on: boolean;
	message: string | null;
	endsAt: string | null;
}

const NEVER: MaintenanceState = { on: false, message: null, endsAt: null, updatedAt: null };

let kept: Promise<MaintenanceState> | null = null;

/** Tests: read the state from the database again. */
export function resetMaintenanceCache(): void {
	kept = null;
}

function fromDetails(details: string, at: Date): MaintenanceState {
	let stored: Record<string, unknown> = {};
	try {
		stored = JSON.parse(details) as Record<string, unknown>;
	} catch { /* an unreadable row counts as "off" */ }
	const on = stored["on"] === true;
	return {
		on,
		message: on && typeof stored["message"] === "string" && stored["message"] !== "" ? stored["message"] : null,
		endsAt: on && typeof stored["endsAt"] === "string" ? stored["endsAt"] : null,
		updatedAt: at.toISOString()
	};
}

export function getMaintenance(prisma: PrismaClient): Promise<MaintenanceState> {
	if (kept) return kept;
	const read = prisma.moderationLog.findFirst({
		where: { action: "maintenance" },
		orderBy: { id: "desc" },
		select: { details: true, createdAt: true }
	})
		.then(row => (row ? fromDetails(row.details, row.createdAt) : NEVER));
	kept = read;
	read.catch(() => {
		if (kept === read) kept = null;
	});
	return read;
}

/** C0 and C1 control characters and the two Unicode line separators. */
function hasControlCharacter(text: string): boolean {
	return [...text].some((char) => {
		const code = char.codePointAt(0)!;
		return code < 0x20 || (code >= 0x7F && code <= 0x9F) || code === 0x20_28 || code === 0x20_29;
	});
}

/**
 * The checked body of a maintenance change, or the reason it is refused.
 * `on`: a boolean. `message`: optional, one line, at most
 * MAINTENANCE_MESSAGE_MAX characters. `endsAt`: optional ISO time in the
 * future, at most 30 days ahead. Switching off drops both.
 */
export function readMaintenanceInput(body: unknown, now = Date.now()): MaintenanceInput | string {
	const raw = (body ?? {}) as Record<string, unknown>;
	if (typeof raw["on"] !== "boolean") return "on must be true or false";
	if (!raw["on"]) return { on: false, message: null, endsAt: null };

	let message: string | null = null;
	if (raw["message"] !== undefined && raw["message"] !== null) {
		if (typeof raw["message"] !== "string") return "message must be text";
		const text = raw["message"].replaceAll(/\s+/gu, " ")
			.trim();
		if ([...text].length > MAINTENANCE_MESSAGE_MAX || hasControlCharacter(text)) {
			return `message must be at most ${MAINTENANCE_MESSAGE_MAX} characters on one line`;
		}
		message = text === "" ? null : text;
	}

	let endsAt: string | null = null;
	if (raw["endsAt"] !== undefined && raw["endsAt"] !== null) {
		const at = typeof raw["endsAt"] === "string" ? Date.parse(raw["endsAt"]) : Number.NaN;
		if (Number.isNaN(at)) return "endsAt must be an ISO-8601 time";
		if (at <= now) return "endsAt must be in the future";
		if (at - now > MAINTENANCE_MAX_AHEAD_MS) return "endsAt must be within 30 days";
		endsAt = new Date(at)
			.toISOString();
	}
	return { on: true, message, endsAt };
}

/**
 * Switches the banner in the name of `actorId` and tells every open tab.
 * The log row IS the state, so a failed write throws and changes nothing.
 */
export async function setMaintenance(prisma: PrismaClient, actorId: number, input: MaintenanceInput, logDetails: Record<string, unknown> = {}): Promise<MaintenanceState> {
	const row = await prisma.moderationLog.create({
		data: {
			actorId,
			action: "maintenance",
			details: JSON.stringify({ on: input.on, message: input.message, endsAt: input.endsAt, ...logDetails })
		},
		select: { details: true, createdAt: true }
	});
	const state = fromDetails(row.details, row.createdAt);
	kept = Promise.resolve(state);
	emitToAll("maintenance");
	return state;
}
