/**
 * Day buckets for the per-day stats tables (audit D30). Every writer and
 * reader keys days at UTC midnight: the paint path, the wipe/restore
 * adjustments (SQL DATE() on a UTC DATETIME) and the leaderboard windows.
 * The old code mixed the server's local midnight with UTC days, so on a
 * non-UTC server the wipe adjustments and the alliance re-stamps hit no row.
 */
export function dayBucket(date: Date = new Date()): Date {
	return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

export function startOfUtcWeekWindow(date: Date = new Date()): Date {
	return new Date(dayBucket(date)
		.getTime() - 7 * 24 * 60 * 60 * 1000);
}

export function startOfUtcMonth(date: Date = new Date()): Date {
	return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}
