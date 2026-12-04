/**
 * Numeric setting with a default. Only an unset, empty or non-numeric value,
 * or a value below `min`, falls back (audit B2-36: `Number(x) || d` made 0
 * unconfigurable). The value is read when this runs: a module-level constant
 * reads it once, at import.
 *
 * `min` keeps the old answer for the settings that used
 * `parseInt(x) || default` (audit R-54): with `min` 1, "0" still means the
 * default. Only malformed values read differently from parseInt: a negative
 * number, a fraction ("1.5" was 1), trailing text ("30s" was 30) and
 * exponent, binary, octal or underscore forms now give the default (or the
 * exact number: "1e3" is 1000, "1.5" is 1.5). Such a value logs a warning,
 * so a changed reading of an old `.env` shows in the log at start.
 */
export function envNumber(name: string, fallback: number, min = Number.NEGATIVE_INFINITY): number {
	const raw = process.env[name];
	if (raw === undefined || raw.trim() === "") return fallback;
	const value = Number(raw);
	if (Number.isFinite(value) && value >= min) return value;
	// "0" below a minimum of 1 is the documented way to ask for the default.
	if (value !== 0) {
		console.warn(`[config] ${name}=${JSON.stringify(raw)} is not a number${Number.isFinite(min) ? ` of at least ${min}` : ""}; using the default ${fallback}`);
	}
	return fallback;
}

/**
 * The site name in player-facing text (emails, Discord messages, the region
 * shown far from any city). BRAND_NAME in .env; unset = "openplace".
 */
export function brandName(): string {
	return process.env["BRAND_NAME"]?.trim() || "openplace";
}
