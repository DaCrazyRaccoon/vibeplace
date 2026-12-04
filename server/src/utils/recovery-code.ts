import crypto from "crypto";

/**
 * Account-recovery secret codes — generated at registration, shown once,
 * stored only as a bcrypt hash. Format XXXX-XXXX-XXXX-XXXX from an
 * alphabet without ambiguous glyphs (no 0/O, 1/I/L) — players write
 * these down.
 */

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 16;

export function generateRecoveryCode(): string {
	const bytes = crypto.randomBytes(CODE_LENGTH);
	let raw = "";
	for (let i = 0; i < CODE_LENGTH; i++) {
		raw += ALPHABET[bytes[i]! % ALPHABET.length];
	}
	return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
}

/** Comparison form: case-insensitive, separators ignored. */
export function normalizeRecoveryCode(code: string): string {
	return code.toUpperCase()
		.replaceAll(/[^\dA-Z]/g, "");
}
