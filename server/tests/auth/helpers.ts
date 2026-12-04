import jwt from "jsonwebtoken";
import { vi } from "vitest";
import { agent } from "../helpers/app.js";
import { createUser, prisma, type TestUserInput } from "../helpers/db.js";
import { login } from "../helpers/session.js";

/**
 * Helpers private to the accounts area (tests/auth). Every test file sets
 * EMAIL_ENCRYPTION_KEY itself via vi.hoisted() BEFORE importing app code —
 * account-security.ts reads the key once at module load.
 */

/** Long enough for emailCryptoConfigured() (>= 16 chars). */
export const TEST_EMAIL_KEY = "test-email-key-0123456789abcdef";
/**
 * Too short for emailCryptoConfigured(). Deliberately NOT "" — dotenv only
 * skips keys that already exist in process.env, and the repo's .env carries a
 * real EMAIL_ENCRYPTION_KEY that would otherwise be loaded.
 */
export const NO_EMAIL_KEY = "short";

export const RECOVERY_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const RECOVERY_CODE_RE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}(?:-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}){3}$/;
/** Exactly what /login and /register emit today (no Secure attribute — AUDIT B2-37). */
export const SESSION_COOKIE_RE = /^j=[\w.-]+; HttpOnly; Path=\/; Max-Age=2592000; SameSite=Lax$/;
export const CLEARED_COOKIE = "j=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax";

let ipCounter = 0;
/** A fresh IPv4 per call so per-IP state (rate limiter, IP bans) never crosses tests. */
export function uniqueIp(): string {
	ipCounter += 1;
	return `10.${(ipCounter >> 16) & 255}.${(ipCounter >> 8) & 255}.${ipCounter & 255}`;
}

/** The numeric form services/auth.ts stores in BannedIP.ipv4Min/Max. */
export function ipv4ToNumber(ip: string): number {
	return ip.split(".")
		.reduce((acc, part) => acc * 256 + Number(part), 0);
}

let emailCounter = 0;
export function uniqueEmail(): string {
	emailCounter += 1;
	return `user${emailCounter}.${process.pid}@example.com`;
}

let discordCounter = 0;
export function uniqueDiscordId(): string {
	discordCounter += 1;
	return `${process.pid}${String(discordCounter).padStart(4, "0")}`;
}

/** A logged-in supertest agent for a freshly created user. */
export async function loggedIn(input: TestUserInput = {}) {
	const user = await createUser(input);
	const a = await agent();
	await login(a, user.name, user.password);
	return { user, agent: a };
}

export interface TokenClaims {
	userId?: number;
	sessionId?: string;
	role?: string;
	exp?: number;
	iat?: number;
	iss?: string;
}

/** Signs a session token the way routes/auth.ts does (claims can be overridden to build bad tokens). */
export function signToken(claims: TokenClaims, secret = process.env["JWT_SECRET"]!): string {
	const now = Math.floor(Date.now() / 1000);
	return jwt.sign({ iss: "openplace", iat: now, exp: now + 3600, role: "user", ...claims }, secret);
}

export async function createSession(userId: number, expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000)) {
	return prisma.session.create({ data: { userId, expiresAt } });
}

/**
 * Waits (bounded, polling) for a fire-and-forget side effect such as the
 * `void sendEmailVerification(...)` in /register. Deterministic: it asserts a
 * final DB state and fails loudly after 5 s instead of sleeping blindly.
 */
export async function eventually<T>(fn: () => Promise<T> | T): Promise<T> {
	return vi.waitFor(fn, { timeout: 5000, interval: 25 });
}

/**
 * RateLimiter.checkRateLimit reads ENABLE_RATE_LIMIT on every call, so the
 * limiter can be switched on for one test without touching the app.
 */
export async function withRateLimit(fn: () => Promise<void>): Promise<void> {
	const previous = process.env["ENABLE_RATE_LIMIT"];
	process.env["ENABLE_RATE_LIMIT"] = "true";
	try {
		await fn();
	} finally {
		process.env["ENABLE_RATE_LIMIT"] = previous;
	}
}

/** Minimal byte blobs that satisfy routes/me.ts validateImageContent (magic bytes only). */
export const FAKE_PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.alloc(24, 1)]);
export const FAKE_JPEG = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(24, 1)]);
export const FAKE_GIF = Buffer.concat([Buffer.from("GIF89a", "ascii"), Buffer.alloc(24, 1)]);
export const FAKE_WEBP = Buffer.concat([Buffer.from("RIFF", "ascii"), Buffer.alloc(4, 0), Buffer.from("WEBP", "ascii"), Buffer.alloc(20, 1)]);
