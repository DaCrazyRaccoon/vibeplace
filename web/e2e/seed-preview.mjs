#!/usr/bin/env node
/**
 * Seed the LOCAL preview stack for the Playwright suite (audit T-20, X-31).
 *
 *   cd app && node e2e/seed-preview.mjs
 *
 * Needs the preview backend on E2E_BASE_URL (default http://localhost:3010;
 * local hosts only, there is no override) and the preview MariaDB container
 * (default openplace-preview-db). Plain Node 18+, no dependencies: HTTP with
 * fetch, SQL with `docker exec <container> mariadb`.
 *
 * Idempotent. Each run:
 *   1. registers player1, staffadmin and modtester through POST /register
 *      when they are missing (synthetic address <name>@e2e.invalid), then
 *      checks that each one signs in with its password;
 *   2. sets their roles: user, admin, moderator;
 *   3. writes the SYNTHETIC player profile of e2e/baseline/player1-me.json
 *      (display name, picture, flags, suspension fields) and adds its
 *      favourite locations when they are missing;
 *   4. paints the pixel of e2e/baseline/known-pixel.json as the player when
 *      the last painter is somebody else (or nobody).
 * The baseline files are the single source of the fixture values.
 *
 * It never deletes a row and never changes a password: an account that
 * exists with another password stops the script with a message. Step 3
 * overwrites the player's display name and picture (a test account).
 *
 * Environment (same names as e2e/helpers.ts):
 *   E2E_BASE_URL, E2E_PLAYER, E2E_ADMIN, E2E_MODERATOR, E2E_PASSWORD,
 *   E2E_PLAYER_PASSWORD, E2E_ADMIN_PASSWORD, E2E_MODERATOR_PASSWORD;
 *   E2E_DB_CONTAINER (openplace-preview-db), E2E_DB_NAME (openplace),
 *   E2E_DB_USER (root), E2E_DB_PASSWORD (testpass, from start-preview.cmd).
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const DEFAULT_PASSWORD = "preview1234";
/** Palette index the seed paints the known pixel with (Red, a free colour). */
const KNOWN_PIXEL_COLOR = 7;
const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** Same rule as the backend's UserService.isValidUsername. */
const USERNAME = /^[\w-]{3,16}$/;

function readEnv(name, fallback) {
  const value = process.env[name]?.trim();
  return value ? value : fallback;
}

function fail(message) {
  console.error(`[seed] ${message}`);
  process.exit(1);
}

/* ------------------------------------------------------------------ */
/* Configuration                                                       */
/* ------------------------------------------------------------------ */

const baseURL = readEnv("E2E_BASE_URL", "http://localhost:3010");
{
  let url;
  try {
    url = new URL(baseURL);
  } catch {
    fail(`E2E_BASE_URL is not a valid URL: ${baseURL}`);
  }
  if (!LOCAL_HOSTNAMES.has(url.hostname)) {
    fail(`refusing to seed ${url.origin}: only localhost, 127.0.0.1 and [::1] are allowed.`);
  }
}

const db = {
  container: readEnv("E2E_DB_CONTAINER", "openplace-preview-db"),
  name: readEnv("E2E_DB_NAME", "openplace"),
  user: readEnv("E2E_DB_USER", "root"),
  password: readEnv("E2E_DB_PASSWORD", "testpass"),
};

const sharedPassword = readEnv("E2E_PASSWORD", DEFAULT_PASSWORD);
const accounts = [
  { key: "player1", username: readEnv("E2E_PLAYER", "player1"), password: readEnv("E2E_PLAYER_PASSWORD", sharedPassword), role: "user" },
  { key: "staffadmin", username: readEnv("E2E_ADMIN", "staffadmin"), password: readEnv("E2E_ADMIN_PASSWORD", sharedPassword), role: "admin" },
  { key: "modtester", username: readEnv("E2E_MODERATOR", "modtester"), password: readEnv("E2E_MODERATOR_PASSWORD", sharedPassword), role: "moderator" },
];
for (const account of accounts) {
  if (!USERNAME.test(account.username)) fail(`invalid username for ${account.key}: ${JSON.stringify(account.username)}`);
  if (account.password.length < 8) fail(`the password for ${account.username} is shorter than 8 characters (the backend refuses it).`);
}

const meBaseline = JSON.parse(readFileSync(new URL("./baseline/player1-me.json", import.meta.url), "utf8"));
const pixelBaseline = JSON.parse(readFileSync(new URL("./baseline/known-pixel.json", import.meta.url), "utf8"));

/* ------------------------------------------------------------------ */
/* SQL through the MariaDB client in the container                      */
/* ------------------------------------------------------------------ */

function sql(statements) {
  try {
    return execFileSync(
      "docker",
      ["exec", "-i", "-e", `MYSQL_PWD=${db.password}`, db.container, "mariadb", `-u${db.user}`, "--batch", "--skip-column-names", db.name],
      { input: statements, encoding: "utf8", windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
    ).trim();
  } catch (error) {
    const stderr = error?.stderr?.toString().trim();
    fail(`SQL failed in container ${db.container}, database ${db.name}: ${stderr || error.message}`);
  }
}

function sqlString(value) {
  const escaped = String(value).replace(/[\0\n\r\x1a\\']/g, (char) => {
    switch (char) {
      case "\0": return "\\0";
      case "\n": return "\\n";
      case "\r": return "\\r";
      case "\x1a": return "\\Z";
      default: return `\\${char}`;
    }
  });
  return `'${escaped}'`;
}

function sqlNullable(value) {
  return value === null || value === undefined || value === "" ? "NULL" : sqlString(value);
}

function sqlInt(value) {
  if (!Number.isInteger(value)) fail(`expected an integer in the baseline, got ${JSON.stringify(value)}`);
  return String(value);
}

function sqlBool(value) {
  if (typeof value !== "boolean") fail(`expected a boolean in the baseline, got ${JSON.stringify(value)}`);
  return value ? "1" : "0";
}

function sqlNumber(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) fail(`expected a number in the baseline, got ${JSON.stringify(value)}`);
  return String(value);
}

/** ISO instant → DATETIME(3) literal in UTC (Prisma stores UTC). */
function sqlDateTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) fail(`expected an ISO date in the baseline, got ${JSON.stringify(iso)}`);
  return sqlString(date.toISOString().replace("T", " ").replace("Z", ""));
}

function userId(username) {
  const out = sql(`SELECT id FROM User WHERE name = ${sqlString(username)};`);
  return out === "" ? null : Number(out);
}

/* ------------------------------------------------------------------ */
/* HTTP                                                                */
/* ------------------------------------------------------------------ */

async function post(path, body, cookie) {
  const headers = { "content-type": "application/json" };
  if (cookie) headers.cookie = cookie;
  const res = await fetch(`${baseURL}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, text, headers: res.headers };
}

/** Signs in; returns the session cookie ("j=…") or null. */
async function login(account) {
  const res = await post("/login", { username: account.username, password: account.password });
  if (res.status !== 200) return null;
  const cookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [res.headers.get("set-cookie") ?? ""];
  const session = cookies.map((line) => line.split(";")[0]).find((pair) => pair.startsWith("j="));
  return session ?? null;
}

/* ------------------------------------------------------------------ */
/* Steps                                                               */
/* ------------------------------------------------------------------ */

async function ensureAccount(account) {
  let id = userId(account.username);
  if (id === null) {
    const res = await post("/register", {
      username: account.username,
      password: account.password,
      email: `${account.username}@e2e.invalid`,
      rulesAccepted: true,
    });
    if (res.status !== 200) fail(`POST /register for ${account.username} answered HTTP ${res.status}: ${res.text}`);
    id = userId(account.username);
    if (id === null) fail(`${account.username} is still missing after POST /register.`);
    console.log(`[seed] ${account.username}: registered (id ${id})`);
  } else {
    console.log(`[seed] ${account.username}: exists (id ${id})`);
  }

  const cookie = await login(account);
  if (!cookie) {
    fail(
      `${account.username} exists but does not sign in with the configured password. ` +
        `The seed never changes a password: reset it by hand, or set E2E_PASSWORD / the account's E2E_*_PASSWORD.`,
    );
  }

  const changed = sql(
    `UPDATE User SET role = ${sqlString(account.role)}, updatedAt = NOW(3) WHERE id = ${id} AND role <> ${sqlString(account.role)};\n` +
      `SELECT ROW_COUNT();`,
  );
  console.log(`[seed] ${account.username}: role ${account.role}${changed === "1" ? " (set)" : ""}`);
  return { id, cookie };
}

/** /me field → User column writer. `experiments` is server config, not stored. */
const PROFILE_COLUMNS = {
  name: (v) => `nickname = ${sqlString(v)}`,
  role: null, // set by ensureAccount
  country: (v) => `country = ${sqlString(v)}`,
  discord: (v) => `discord = ${sqlNullable(v)}`, // /me answers NULL as ""
  discordUserId: (v) => `discordUserId = ${sqlNullable(v)}`,
  banned: (v) => `banned = ${sqlBool(v)}`,
  verified: (v) => `verified = ${sqlBool(v)}`,
  suspensionReason: (v) => `suspensionReason = ${sqlNullable(v)}`,
  timeoutUntil: (v) => `timeoutUntil = ${sqlDateTime(v)}`,
  equippedFlag: (v) => `equippedFlag = ${sqlInt(v)}`,
  extraColorsBitmap: (v) => `extraColorsBitmap = ${sqlInt(v)}`,
  flagsBitmap: (v) => `flagsBitmap = FROM_BASE64(${sqlString(v)})`,
  experiments: null,
  isCustomer: (v) => `isCustomer = ${sqlBool(v)}`,
  needsPhoneVerification: (v) => `needsPhoneVerification = ${sqlBool(v)}`,
  showLastPixel: (v) => `showLastPixel = ${sqlBool(v)}`,
  picture: (v) => `picture = ${sqlNullable(v)}`, // /me answers NULL as ""
};

function writePlayerProfile(id) {
  const assignments = [];
  for (const [key, value] of Object.entries(meBaseline.stable)) {
    if (!(key in PROFILE_COLUMNS)) fail(`baseline/player1-me.json has a stable field the seed does not know: ${key}`);
    const writer = PROFILE_COLUMNS[key];
    if (writer) assignments.push(writer(value));
  }
  sql(`UPDATE User SET ${assignments.join(", ")}, updatedAt = NOW(3) WHERE id = ${id};`);
  console.log(`[seed] player profile: synthetic values written (${assignments.length} columns)`);

  let added = 0;
  for (const favourite of meBaseline.favoriteLocations) {
    const name = sqlString(favourite.name);
    const lat = sqlNumber(favourite.latitude);
    const lng = sqlNumber(favourite.longitude);
    const inserted = sql(
      `INSERT INTO FavoriteLocation (userId, name, latitude, longitude) ` +
        `SELECT ${id}, ${name}, ${lat}, ${lng} FROM DUAL WHERE NOT EXISTS (` +
        `SELECT 1 FROM FavoriteLocation WHERE userId = ${id} AND name = ${name} AND latitude = ${lat} AND longitude = ${lng});\n` +
        `SELECT ROW_COUNT();`,
    );
    if (inserted === "1") added += 1;
  }
  console.log(`[seed] player favourites: ${added} added, ${meBaseline.favoriteLocations.length - added} already present`);
}

async function ensureKnownPixel(playerId, cookie) {
  const { tile, pixel } = pixelBaseline;
  const infoPath = `/s0/pixel/${tile.x}/${tile.y}?x=${pixel.x}&y=${pixel.y}`;
  const res = await fetch(`${baseURL}${infoPath}`);
  if (res.status !== 200) fail(`GET ${infoPath} answered HTTP ${res.status}`);
  const info = await res.json();
  if (JSON.stringify(info.region) !== JSON.stringify(pixelBaseline.region)) {
    console.warn(
      `[seed] WARNING: the region of the known pixel differs from baseline/known-pixel.json ` +
        `(stack: ${JSON.stringify(info.region)}). Is the standard region data loaded?`,
    );
  }
  if (info.paintedBy?.id === playerId) {
    console.log(`[seed] known pixel ${tile.x}/${tile.y} (${pixel.x}, ${pixel.y}): already painted by the player`);
    return;
  }
  const paint = await post(`/s0/pixel/${tile.x}/${tile.y}`, { colors: [KNOWN_PIXEL_COLOR], coords: [pixel.x, pixel.y] }, cookie);
  if (paint.status !== 200) fail(`painting the known pixel answered HTTP ${paint.status}: ${paint.text}`);
  console.log(`[seed] known pixel ${tile.x}/${tile.y} (${pixel.x}, ${pixel.y}): painted by the player`);
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

try {
  const res = await fetch(`${baseURL}/`, { redirect: "manual" });
  if (res.status !== 200) fail(`GET ${baseURL}/ answered HTTP ${res.status}. Start the preview backend first.`);
} catch (error) {
  fail(`${baseURL} is not reachable (${error.message}). Start the preview backend first.`);
}
if (sql("SELECT 1;") !== "1") fail(`unexpected answer from the database ${db.name} in ${db.container}.`);

const sessions = {};
for (const account of accounts) sessions[account.key] = await ensureAccount(account);
writePlayerProfile(sessions.player1.id);
await ensureKnownPixel(sessions.player1.id, sessions.player1.cookie);
console.log("[seed] done");
