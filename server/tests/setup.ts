// Runs before every test file, BEFORE any module imports the prisma singleton.
//
// 1. .env never loads in tests: the app calls dotenv.config() at import time,
//    and a developer .env (SMTP_HOST, EMAIL_ENCRYPTION_KEY, …) would change
//    what the tests exercise (audit T-9).
// 2. Every environment variable the app reads is cleared, then the few knobs
//    the suite relies on are pinned. A test that needs another value sets it
//    itself (vi.hoisted before its imports, or vi.resetModules).
// 3. Prisma always points at the guarded test database (audit T-1).
import { vi } from "vitest";
import { testDatabaseUrl } from "./helpers/test-db.js";

vi.mock("dotenv", () => {
	const config = () => ({ parsed: {} });
	return { default: { config }, config };
});

/** Every variable that src/ and scripts/ read (grep `process.env` and `envNumber(`). */
const APP_ENV_KEYS = [
	"ACCOUNT_DELETE_GRACE_DAYS", "ACTIVE_COOLDOWN_MS", "ALLOW_BOTS", "ANTIBOT_ENABLED", "ANTIBOT_LOG_DAYS", "ANTIBOT_NEW_ACCOUNT_HOURS",
	"ANTIBOT_PAINT_TICKET", "ANTIBOT_SIGNUP_48_ATTEMPTS", "ANTIBOT_STEPUP", "ANTIBOT_VERIFY_MINUTES", "ALLOW_EXPLICIT_CONTENT", "ALLOW_GRIEFING", "ALLOW_KIND_GRIEFING",
	"ALLOW_MULTI_ACCOUNT", "ALLOW_OFFENSIVE_CONTENT", "ALLOW_POLITICAL_GRIEFING", "ALLOW_VPN",
	"BACKEND_PORT", "BAN_ON_BANNED_IP", "BLOCK_TOR", "BOT_API_KEY", "BOOSTER_COOLDOWN_MS", "COOLDOWN_MS",
	"COOLDOWN_OVERRIDE_FOR_SPECIAL", "DATABASE_URL", "DEBUG", "DECK_KEY", "DISCORD_ACTIVE_ROLE_IDS",
	"DISCORD_BOOSTER_ROLE_IDS", "DISCORD_BOT_TOKEN", "DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET",
	"DISCORD_REDIRECT_URL", "DISCORD_SERVER_ID", "EMAIL_ENABLED", "EMAIL_ENCRYPTION_KEY", "ENABLE_RATE_LIMIT",
	"EXTERNAL_URL", "EXTRA_RULES", "JWT_SECRET", "LEVEL_BASE_PIXEL", "LEVEL_EXPONENT",
	"LEVEL_UP_DROPLETS_REWARD", "LEVEL_UP_MAX_CHARGES_REWARD", "LINK_FORM_ENABLED", "LINK_FORM_QUESTIONS", "REQUIRE_LINKED_TO_PAINT", "REQUIRE_LINKED_FOR_SOCIAL", "LIVE_MAX_STREAMS", "LOGIN_RATE_LIMIT_ATTEMPTS",
	"LOGIN_RATE_LIMIT_MS", "MAX_PIXELS_PER_REQUEST", "NODE_ENV", "OPTIMIZE_AFTER_DROP", "OVERVIEW_TTL_MS", "OVERVIEW_WAIT_MS",
	"PAINT_RATE_LIMIT_ATTEMPTS", "PAINT_RATE_LIMIT_MS", "PAINTED_DROPLETS_REWARD", "PAINT_AREA",
	"PASSWORD_RESET_RATE_LIMIT_ATTEMPTS", "PASSWORD_RESET_RATE_LIMIT_MS", "PIXEL_APPEAL_DAYS",
	"PROGRESS_REFRESH_MS", "RAID_ALERTS", "RAID_COOLDOWN_MINUTES", "RAID_FACTOR", "RAID_MIN_ACCOUNTS", "RAID_MIN_PIXELS", "RAID_WINDOW_MINUTES", "REGION_BATCH_SIZE", "REGION_CONCURRENCY", "SHADOW_DATABASE_URL",
	"SIGNUP_RATE_LIMIT_ATTEMPTS", "SIGNUP_RATE_LIMIT_MS", "SMTP_FROM", "SMTP_HOST", "SMTP_PASS",
	"SMTP_PORT", "SMTP_SECURE", "SMTP_USER", "SPECIAL_COOLDOWN_MS", "TRUST_PROXY_HEADERS",
	"TURNSTILE_SECRET_KEY", "TURNSTILE_SITE_KEY"
];

/**
 * Kept truly unset: an empty value would not mean "unset" for them
 * (ALLOW_KIND_GRIEFING defaults to true; /checkrobots returns EXTRA_RULES
 * as it is; the Prisma CLI rejects an empty
 * shadow URL). Every other key is set to "", which the app reads exactly
 * like "unset" — and which stops the Prisma client from filling the key
 * from the repo .env: its bundled dotenv loader (not the mocked module)
 * runs in the PrismaClient constructor and never overwrites a key that exists.
 */
const KEEP_UNSET = new Set(["ALLOW_KIND_GRIEFING", "EXTRA_RULES", "SHADOW_DATABASE_URL"]);

for (const key of APP_ENV_KEYS) {
	if (KEEP_UNSET.has(key)) delete process.env[key];
	else process.env[key] = "";
}

Object.assign(process.env, {
	DATABASE_URL: testDatabaseUrl(),
	JWT_SECRET: "test-jwt-secret-not-for-production",
	EXTERNAL_URL: "http://localhost:3010",
	NODE_ENV: "test",
	ENABLE_RATE_LIMIT: "false",
	// Overview renders are awaited in tests; a test of the stale answer passes its own wait.
	OVERVIEW_WAIT_MS: "60000",
	ALLOW_MULTI_ACCOUNT: "true",
	BACKEND_PORT: "0",
	// Older tests expect DELETE /me to delete at once; the grace period has its own tests.
	ACCOUNT_DELETE_GRACE_DAYS: "0"
});
