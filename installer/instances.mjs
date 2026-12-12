// The parts of the setup wizard that only compute: instance names, ports, the
// settings files. No questions and no output here, so installer/test.mjs can test them.
//
// One machine can hold several instances. Each has its own settings files:
//
//   default    .env                    app.env                    backups/
//   <name>     instances/<name>/.env   instances/<name>/app.env   instances/<name>/backups/
//
// The default instance is the single install that vibeplace always had.
import { existsSync, readdirSync, readFileSync } from "node:fs";

export const DEFAULT_INSTANCE = "default";
export const INSTANCES_DIR = "instances";
export const FIRST_PORT = 8080;

const INSTANCE_NAME = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
/** Words with a meaning of their own on the command line. */
const RESERVED_NAMES = new Set([DEFAULT_INSTANCE, "all"]);

export const NAME_RULE = "Use lowercase letters, digits and dashes, at most 32 characters, with a letter or digit first and last.";

/** "" when `name` can be the name of a new instance, else what is wrong with it. */
export function nameProblem(name, existing = []) {
	if (typeof name !== "string" || !INSTANCE_NAME.test(name)) return NAME_RULE;
	if (RESERVED_NAMES.has(name)) return `"${name}" is a reserved word. Pick another name.`;
	if (existing.includes(name)) return `An instance named "${name}" already exists. Pick another name.`;
	return "";
}

/** True for the default instance and for any well-formed name. */
export const isInstanceName = name => name === DEFAULT_INSTANCE || nameProblem(name) === "";

/** The Docker Compose project: containers, network and volumes carry this prefix. */
export const projectName = name => (name === DEFAULT_INSTANCE ? "vibeplace" : `vibeplace-${name}`);

/** Where an instance keeps its files, relative to the vibeplace folder. */
export function instanceFiles(name) {
	if (name === DEFAULT_INSTANCE) return { dir: ".", stack: ".env", app: "app.env", backups: "backups" };
	const dir = `${INSTANCES_DIR}/${name}`;
	return { dir, stack: `${dir}/.env`, app: `${dir}/app.env`, backups: `${dir}/backups` };
}

/** KEY=value lines of a settings file. */
export function parseSettings(text) {
	const values = {};
	for (const line of String(text).split(/\r?\n/)) {
		const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
		if (!match) continue;
		let value = match[2];
		if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
		values[match[1]] = value;
	}
	return values;
}

/** Settings of a file; missing file = empty. */
export function readSettings(file) {
	return existsSync(file) ? parseSettings(readFileSync(file, "utf8")) : {};
}

/** Every instance that has a settings file: [{ name, stack, app }], the default one first. */
export function listInstances(root) {
	const base = root.endsWith("/") ? root : `${root}/`;
	const found = [];
	if (existsSync(`${base}.env`)) found.push(DEFAULT_INSTANCE);
	const folder = `${base}${INSTANCES_DIR}`;
	if (existsSync(folder)) {
		const names = readdirSync(folder, { withFileTypes: true })
			.filter(entry => entry.isDirectory() && nameProblem(entry.name) === "" && existsSync(`${folder}/${entry.name}/.env`))
			.map(entry => entry.name);
		found.push(...names.sort());
	}
	return found.map(name => {
		const files = instanceFiles(name);
		return { name, stack: readSettings(`${base}${files.stack}`), app: readSettings(`${base}${files.app}`) };
	});
}

/** The ports an instance publishes on the machine, from its .env values. */
export function publishedPorts(stack) {
	if (String(stack.COMPOSE_PROFILES ?? "").split(",").includes("https")) return [80, 443];
	const port = Number(stack.HTTP_PORT ?? FIRST_PORT);
	return Number.isInteger(port) && port > 0 ? [port] : [];
}

/** port -> name of the instance that holds it, for every instance except `self`. */
export function portsOfOthers(instances, self) {
	const taken = new Map();
	for (const instance of instances) {
		if (instance.name === self) continue;
		for (const port of publishedPorts(instance.stack)) if (!taken.has(port)) taken.set(port, instance.name);
	}
	return taken;
}

/** The lowest port from `first` up that is not in `used` (numbers). */
export function pickPort(used, first = FIRST_PORT) {
	const taken = new Set([...used].map(Number));
	for (let port = first; port <= 65535; port++) if (!taken.has(port)) return port;
	throw new Error("No free port is left.");
}

/** "" when this instance may publish `port`, else why not. `others`: Map port -> instance, `busy`: ports other programs hold. */
export function portProblem(port, others = new Map(), busy = new Set()) {
	const number = Number(port);
	if (!/^[1-9]\d{1,4}$/.test(String(port)) || number > 65535) return "Type a port number from 10 to 65535.";
	if (others.has(number)) return `Port ${number} belongs to the instance "${others.get(number)}". Pick another port.`;
	if (busy.has(number)) return `Port ${number} is used by another program on this machine. Pick another port.`;
	return "";
}

/** "" when the way of reaching the site is possible next to the other instances. */
export function accessProblem(access, others = new Map()) {
	if (access !== "domain") return "";
	const holder = others.get(80) ?? others.get(443);
	if (holder === undefined) return "";
	return `Automatic HTTPS needs ports 80 and 443, and the instance "${holder}" has them. Pick a Cloudflare Tunnel or a reverse proxy for this one.`;
}

/** Numbers of a space or comma separated list (VIBEPLACE_BUSY_PORTS). */
export function parsePorts(text) {
	return new Set(String(text ?? "").split(/[\s,]+/).map(Number).filter(port => Number.isInteger(port) && port > 0));
}

/** Passwords, keys and tokens: never copied from one instance to another. */
export function isSecretKey(key) {
	return /(?:SECRET|PASSWORD|PASS|TOKEN|KEY)$/.test(key) || key.startsWith("JWT_");
}

/** Settings that name one instance (its address, its port, its Docker names): never copied either. */
const OWN_KEYS = new Set(["COMPOSE_PROJECT_NAME", "APP_ENV_FILE", "APP_IMAGE", "SHARE_IMAGE", "BRAND_DIR", "SESSION_COOKIE_NAME", "HTTP_PORT", "SITE_ADDRESS",
	"EXTERNAL_URL", "DISCORD_REDIRECT_URL"]);

/** The settings of another instance as starting values for a new one: rules and options, no secrets, no address. */
export function cloneSettings(source) {
	const keep = values => Object.fromEntries(Object.entries(values).filter(([key]) => !isSecretKey(key) && !OWN_KEYS.has(key)));
	return { stack: keep(source.stack), app: keep(source.app) };
}

export const MAX_LINK_QUESTIONS = 5;

/** "Age? | Why? " -> "Age?|Why?" */
export function tidyQuestions(text) {
	return String(text ?? "").split("|").map(part => part.trim()).filter(part => part !== "").join("|");
}

/** "" when the form questions can be saved, else what is wrong. */
export function questionsProblem(text) {
	const parts = tidyQuestions(text).split("|").filter(part => part !== "");
	if (parts.length > MAX_LINK_QUESTIONS) return `Type at most ${MAX_LINK_QUESTIONS} questions.`;
	if (parts.some(part => part.length > 200)) return "Keep each question under 200 characters.";
	if (/["\\$`\r\n]/.test(String(text ?? ""))) return 'Do not use double quotes, $, backslashes or backticks.';
	return "";
}

/** True when only linked accounts may paint and there is no way to link one. */
export function nobodyCanPaint({ requireLinked, linkForm, email, discord }) {
	return Boolean(requireLinked) && !linkForm && !email && !discord;
}

export function quote(value) {
	return /^[\w./:@+-]*$/.test(value) ? value : `"${String(value).replaceAll('"', "")}"`;
}

/** A settings file: strings are comments, pairs are KEY=value lines. */
export function render(title, entries) {
	const lines = [`# ${title}`, "# Written by the vibeplace installer. You can edit it; restart afterwards.", ""];
	for (const entry of entries) {
		if (typeof entry === "string") lines.push(entry === "" ? "" : `# ${entry}`);
		else lines.push(`${entry[0]}=${quote(entry[1] ?? "")}`);
	}
	return `${lines.join("\n")}\n`;
}

/** Keys the wizard writes itself; any other key in an existing app.env is carried over. */
export const MANAGED = new Set(["EXTERNAL_URL", "TRUST_PROXY_HEADERS", "JWT_SECRET", "EMAIL_ENCRYPTION_KEY", "SMTP_HOST", "SMTP_PORT",
	"SMTP_USER", "SMTP_PASS", "SMTP_FROM", "DISPOSABLE_EMAIL_REFRESH", "ARCHIVE_INTERVAL_HOURS", "ANTIBOT_ENABLED",
	"TURNSTILE_SITE_KEY", "TURNSTILE_SECRET_KEY", "REQUIRE_LINKED_TO_PAINT", "LINK_FORM_ENABLED", "LINK_FORM_QUESTIONS"]);

const yesNo = value => (value ? "true" : "false");
const isOn = value => ["true", "1"].includes(String(value ?? "").toLowerCase());

/** The answers about linking, with the saved values for what was not answered. */
export function linkAnswers(a, oldApp) {
	const linkForm = a.linkForm ?? isOn(oldApp.LINK_FORM_ENABLED);
	return {
		requireLinked: a.requireLinked ?? isOn(oldApp.REQUIRE_LINKED_TO_PAINT),
		linkForm,
		linkQuestions: tidyQuestions(a.linkQuestions ?? oldApp.LINK_FORM_QUESTIONS ?? "")
	};
}

/**
 * The text of the two settings files.
 *   a     the answers
 *   old   { stack, app }: the values already saved (or cloned), used where nothing was answered
 *   ctx   { name, secret(bytes), defaultPort }
 */
export function buildFiles(a, old, ctx) {
	const { stack: oldStack, app: oldApp } = old;
	const name = ctx.name ?? DEFAULT_INSTANCE;
	const local = a.access === "local";
	const port = String(a.port ?? oldStack.HTTP_PORT ?? ctx.defaultPort ?? FIRST_PORT);
	const url = local ? `http://localhost:${port}` : `https://${a.domain}`;
	const profiles = { domain: "https", tunnel: "http,tunnel" }[a.access] ?? "http";
	const smtp = a.smtp ?? {};
	const link = linkAnswers(a, oldApp);

	// The default instance has none of these lines: Docker Compose then uses the names it always used.
	const own = name === DEFAULT_INSTANCE
		? (oldStack.COMPOSE_PROJECT_NAME ? [["COMPOSE_PROJECT_NAME", oldStack.COMPOSE_PROJECT_NAME], ""] : [])
		: [
			`Instance "${name}" (docs/instances.md). Do not change these lines.`,
			["COMPOSE_PROJECT_NAME", projectName(name)],
			["APP_ENV_FILE", `./${instanceFiles(name).app}`],
			["APP_IMAGE", `vibeplace-app:${name}`],
			["SHARE_IMAGE", `vibeplace-share:${name}`],
			["BRAND_DIR", `${instanceFiles(name).dir}/branding`],
			["SESSION_COOKIE_NAME", `j-${name}`],
			""
		];

	const stack = render("Stack settings (Docker Compose reads this file)", [
		...own,
		"Site name. Changing it needs a rebuild (docs/branding.md).",
		["BRAND_NAME", a.siteName],
		"",
		"development = a test site over plain http. production = a public site over https.",
		["APP_MODE", local ? "development" : "production"],
		"",
		"Where the site listens on this machine (not used with your own domain and automatic HTTPS).",
		"127.0.0.1 = this machine only, 0.0.0.0 = the network too.",
		["BIND_ADDRESS", local && a.lan ? "0.0.0.0" : "127.0.0.1"],
		["HTTP_PORT", port],
		"",
		"http = plain http on the port above. https = own domain with automatic HTTPS (ports 80 and 443).",
		"http,tunnel = a Cloudflare Tunnel.",
		["COMPOSE_PROFILES", profiles],
		"The domain for automatic HTTPS, or :80 for plain http.",
		["SITE_ADDRESS", a.access === "domain" ? a.domain : ":80"],
		"Where the visitor's address comes from: direct = the connection, proxy = your own",
		"reverse proxy, cloudflare = the Cloudflare Tunnel.",
		["CLIENT_ADDRESS", { proxy: "proxy", tunnel: "cloudflare" }[a.access] ?? "direct"],
		["TUNNEL_TOKEN", a.tunnelToken ?? oldStack.TUNNEL_TOKEN ?? ""],
		"",
		"Human check, Cloudflare Turnstile (docs/anti-bot.md). Both keys or none.",
		["TURNSTILE_SITE_KEY", oldStack.TURNSTILE_SITE_KEY ?? oldApp.TURNSTILE_SITE_KEY ?? ""],
		["TURNSTILE_SECRET_KEY", oldStack.TURNSTILE_SECRET_KEY ?? oldApp.TURNSTILE_SECRET_KEY ?? ""],
		"",
		"Template share codes (docs/template-sharing.md). Empty = stored by this stack.",
		"An https address = another share service. Changing it needs a rebuild.",
		["SHARE_SERVICE_ORIGIN", a.shareOrigin ?? oldStack.SHARE_SERVICE_ORIGIN ?? ""],
		"",
		"Database passwords, made by the installer. Do not change them after the first start.",
		["DB_PASSWORD", oldStack.DB_PASSWORD || ctx.secret(24)],
		["DB_ROOT_PASSWORD", oldStack.DB_ROOT_PASSWORD || ctx.secret(24)]
	]);

	const carried = Object.entries(oldApp).filter(([key]) => !MANAGED.has(key));
	const app = render("Game server settings (docs/configuration.md lists every setting)", [
		"Public address of the site. Email links use it.",
		["EXTERNAL_URL", url],
		"",
		"Who tells the server the visitor's address: cloudflare (a Cloudflare Tunnel) or true (the stack's front proxy).",
		["TRUST_PROXY_HEADERS", a.access === "tunnel" ? "cloudflare" : "true"],
		"",
		"Secret keys, made by the installer. Keep them with your backups and never share them.",
		"Changing JWT_SECRET signs everyone out. Never change EMAIL_ENCRYPTION_KEY once players have emails.",
		["JWT_SECRET", oldApp.JWT_SECRET || ctx.secret(48)],
		["EMAIL_ENCRYPTION_KEY", oldApp.EMAIL_ENCRYPTION_KEY || ctx.secret(32)],
		"",
		"Email (docs/email.md). Empty SMTP_HOST = no email.",
		["SMTP_HOST", smtp.host ?? oldApp.SMTP_HOST ?? ""],
		["SMTP_PORT", smtp.port ?? oldApp.SMTP_PORT ?? "587"],
		["SMTP_USER", smtp.user ?? oldApp.SMTP_USER ?? ""],
		["SMTP_PASS", smtp.pass ?? oldApp.SMTP_PASS ?? ""],
		["SMTP_FROM", smtp.from ?? oldApp.SMTP_FROM ?? `${a.siteName} <no-reply@${a.domain ?? "example.com"}>`],
		"Refuse throwaway email addresses, with a list that is refreshed weekly.",
		["DISPOSABLE_EMAIL_REFRESH", oldApp.DISPOSABLE_EMAIL_REFRESH ?? "1"],
		"",
		"Canvas archive: hours between snapshots. 24 = daily, 0 = off.",
		["ARCHIVE_INTERVAL_HOURS", a.archive ? (Number(oldApp.ARCHIVE_INTERVAL_HOURS) > 0 ? oldApp.ARCHIVE_INTERVAL_HOURS : "24") : "0"],
		"",
		"Bot detectors (docs/anti-bot.md). The human-check keys are in .env.",
		["ANTIBOT_ENABLED", oldApp.ANTIBOT_ENABLED ?? ""],
		"",
		"Linked accounts (docs/configuration.md). true = only linked accounts can paint.",
		["REQUIRE_LINKED_TO_PAINT", yesNo(link.requireLinked)],
		"true = players can link with a form that an admin reviews, for servers without email or a Discord bot.",
		["LINK_FORM_ENABLED", yesNo(link.linkForm)],
		"Questions of that form: up to 5, separated by |.",
		["LINK_FORM_QUESTIONS", link.linkQuestions],
		...(carried.length > 0 ? ["", "Your own settings, kept from the previous file.", ...carried] : [])
	]);
	return { stack, app, url, profiles, port };
}
