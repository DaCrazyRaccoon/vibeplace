#!/usr/bin/env node
// vibeplace setup wizard. Asks a few questions and writes .env and app.env.
// No packages needed. install.sh / install.cmd run it in a Node container:
//
//   node installer/wizard.mjs               ask the questions
//   node installer/wizard.mjs --defaults    no questions: a local test site
//   VIBEPLACE_ANSWERS='{"access":"domain","domain":"example.com"}' node installer/wizard.mjs
//
// Running it again keeps the passwords and keys that are already in the files.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const STACK_FILE = `${ROOT}.env`;
const APP_FILE = `${ROOT}app.env`;

const useDefaults = process.argv.includes("--defaults");
const preset = process.env.VIBEPLACE_ANSWERS ? JSON.parse(process.env.VIBEPLACE_ANSWERS) : null;
const interactive = !useDefaults && preset === null;

// Colours: on a terminal, or when the caller says the output ends on one (FORCE_COLOR=1).
// NO_COLOR turns them off. Only plain ASCII is printed, so every console shows it right.
const colorOn = !process.env.NO_COLOR && (process.stdout.isTTY || process.env.FORCE_COLOR === "1");
const color = (code, text) => (colorOn ? `\u001B[${code}m${text}\u001B[0m` : text);
const bold = text => color("1", text);
const dim = text => color("2", text);
const green = text => color("32", text);
const yellow = text => color("33", text);
const cyan = text => color("36", text);
const red = text => color("31", text);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const BANNER = [
	String.raw`       _ _                _`,
	String.raw`__   _(_) |__   ___ _ __ | | __ _  ___ ___`,
	"\\ \\ / / | '_ \\ / _ \\ '_ \\| |/ _` |/ __/ _ \\",
	String.raw` \ V /| | |_) |  __/ |_) | | (_| | (_|  __/`,
	String.raw`  \_/ |_|_.__/ \___| .__/|_|\__,_|\___\___|`,
	String.raw`                   |_|`
];
// The colours of the logo, from pink to teal.
const STOPS = [[255, 92, 170], [170, 100, 255], [80, 150, 255], [60, 215, 200]];

/** The banner with a colour band across it; `phase` (0 to 1) slides the band. */
function paintBanner(phase) {
	const width = Math.max(...BANNER.map(line => line.length));
	return BANNER.map(line => {
		let out = "";
		for (let x = 0; x < line.length; x++) {
			if (line[x] === " ") {
				out += " ";
				continue;
			}
			const t = ((x / width + phase) % 1 + 1) % 1;
			const along = (1 - Math.abs(2 * t - 1)) * (STOPS.length - 1);
			const from = STOPS[Math.min(Math.floor(along), STOPS.length - 2)];
			const to = STOPS[Math.min(Math.floor(along), STOPS.length - 2) + 1];
			const mix = along - Math.min(Math.floor(along), STOPS.length - 2);
			const [r, g, b] = from.map((value, i) => Math.round(value + (to[i] - value) * mix));
			out += `\u001B[38;2;${r};${g};${b}m${line[x]}`;
		}
		return `  ${out}\u001B[0m`;
	}).join("\n");
}

/** The name in colour; on a terminal the colours slide into place for a moment. */
async function showBanner() {
	if (!colorOn) {
		console.log(`\n${BANNER.map(line => `  ${line}`).join("\n")}`);
		return;
	}
	console.log("");
	const frames = interactive ? 16 : 1;
	process.stdout.write("\u001B[?25l");
	try {
		for (let frame = 0; frame < frames; frame++) {
			if (frame > 0) process.stdout.write(`\u001B[${BANNER.length}A`);
			console.log(paintBanner((frames - 1 - frame) / frames * 0.9));
			if (frame < frames - 1) await sleep(55);
		}
	} finally {
		process.stdout.write("\u001B[?25h");
	}
}

/** KEY=value lines of a settings file; missing file = empty. */
function readSettings(file) {
	const values = {};
	if (!existsSync(file)) return values;
	for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
		const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
		if (!match) continue;
		let value = match[2];
		if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
		values[match[1]] = value;
	}
	return values;
}

const oldStack = readSettings(STACK_FILE);
const oldApp = readSettings(APP_FILE);
const secret = bytes => randomBytes(bytes).toString("hex");

// Lines are read through one iterator, so answers that arrive early (a pipe) are not lost.
// When the input ends, every remaining question takes its default.
// Ctrl+C: the wizard is the first process of its container, where a signal
// without a handler is ignored. Nothing is written before the last question.
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));

const rl = interactive ? createInterface({ input: process.stdin }) : null;
const lines = rl ? rl[Symbol.asyncIterator]() : null;
let inputEnded = false;

async function ask(question, fallback = "", hidden = false, mark = "?") {
	if (!lines) return fallback;
	// A saved secret is never printed, neither as the default nor as an echoed answer.
	const hint = fallback === "" ? "" : dim(hidden ? " [keep the saved one]" : ` [${fallback}]`);
	const gap = /^\n*/.exec(question)[0];
	process.stdout.write(`${gap}${cyan(mark)} ${bold(question.slice(gap.length))}${hint}: `);
	// What is typed shows in cyan.
	const typed = colorOn && process.stdin.isTTY;
	if (typed) process.stdout.write("\u001B[36m");
	try {
		return await readAnswer(fallback, hidden);
	} finally {
		if (typed) process.stdout.write("\u001B[0m");
	}
}

async function readAnswer(fallback, hidden) {
	if (inputEnded) {
		console.log("");
		return fallback;
	}
	const next = await lines.next();
	if (next.done) {
		inputEnded = true;
		console.log("");
		return fallback;
	}
	const answer = String(next.value).trim();
	// Typed answers are shown by the terminal; answers from a pipe or a file are shown here.
	if (!process.stdin.isTTY) console.log(cyan(hidden && answer !== "" ? "(hidden)" : answer));
	return answer === "" ? fallback : answer;
}

async function askYesNo(question, fallback) {
	for (;;) {
		const answer = (await ask(`${question} (y/n)`, fallback ? "y" : "n")).toLowerCase();
		if (["y", "yes"].includes(answer)) return true;
		if (["n", "no"].includes(answer)) return false;
		if (inputEnded) return fallback;
		console.log(yellow("  Please type y or n."));
	}
}

async function askChoice(question, choices, fallback) {
	console.log(`\n${cyan("?")} ${bold(question)}`);
	choices.forEach((choice, index) => console.log(`  ${cyan(`${index + 1}.`)} ${choice.label}`));
	const fallbackNumber = String(choices.findIndex(choice => choice.value === fallback) + 1);
	for (;;) {
		const answer = await ask("Type a number", fallbackNumber, false, ">");
		const picked = choices[Number(answer) - 1];
		if (picked) return picked.value;
		if (inputEnded) return fallback;
		console.log(yellow(`  Please type a number from 1 to ${choices.length}.`));
	}
}

async function askMatching(question, fallback, pattern, message, tidy = value => value) {
	for (;;) {
		const answer = tidy(await ask(question, fallback));
		if (pattern.test(answer)) return answer;
		if (!rl || inputEnded) throw new Error(`${question}: "${answer}" is not valid. ${message}`);
		console.log(yellow(`  ${message}`));
	}
}

const DOMAIN = /^(?=.{4,253}$)(?:[\da-z](?:[\da-z-]{0,61}[\da-z])?\.)+[a-z]{2,63}$/i;
const PORT = { test: value => /^[1-9]\d{1,4}$/.test(value) && Number(value) <= 65535 };
/** "https://Play.Example.com/" is taken as play.example.com. */
const bareDomain = value => String(value).trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/?#].*$/, "").replace(/\.$/, "");
const NAME = /^[^"'\\$`\r\n]{1,40}$/;

function oldAccess() {
	const profiles = oldStack.COMPOSE_PROFILES ?? "";
	if (profiles.includes("https")) return "domain";
	if (profiles.includes("tunnel")) return "tunnel";
	if (oldStack.APP_MODE === "production") return "proxy";
	return "local";
}

/** The domain of the previous setup, from the site address in app.env. */
function oldDomain() {
	try {
		const url = new URL(oldApp.EXTERNAL_URL ?? "");
		return url.protocol === "https:" ? url.hostname : "";
	} catch {
		return "";
	}
}

async function collect() {
	const a = { ...preset };
	const pick = async (key, getter) => {
		if (a[key] === undefined) a[key] = await getter();
		return a[key];
	};

	await showBanner();
	console.log(dim("  Your own pixel canvas."));
	const step = process.env.VIBEPLACE_STEP ? `[${process.env.VIBEPLACE_STEP}] ` : "";
	console.log(`\n${cyan(bold("==>"))} ${bold(`${step}A few questions`)}`);
	console.log(dim("Press Enter to accept the value in [brackets]. You can run this again at any time.\n"));

	await pick("siteName", () => askMatching("Name of your site", oldStack.BRAND_NAME ?? "vibeplace", NAME,
		"Use up to 40 characters, without quotes, $ or backslashes."));

	await pick("access", () => askChoice("How will people reach your site?", [
		{ value: "local", label: "Only this computer or my home network (a test site, no domain needed)" },
		{ value: "domain", label: "My own domain, this machine is reachable from the internet (automatic HTTPS)" },
		{ value: "tunnel", label: "My own domain through a Cloudflare Tunnel (no open ports, works at home)" },
		{ value: "proxy", label: "My own domain behind a reverse proxy I already run" }
	], oldAccess()));

	if (a.access !== "local") {
		await pick("domain", () => askMatching("Domain of the site, without https://", oldDomain(), DOMAIN,
			"Type a domain such as play.example.com.", bareDomain));
		a.domain = bareDomain(a.domain);
	}
	if (a.access === "local" || a.access === "proxy") {
		await pick("port", () => askMatching("Port on this machine", oldStack.HTTP_PORT ?? "8080", PORT,
			"Type a port number from 10 to 65535."));
	}
	if (a.access === "local") {
		await pick("lan", () => askYesNo("Let other devices on your home network open the site", oldStack.BIND_ADDRESS === "0.0.0.0"));
	}
	if (a.access === "tunnel") {
		console.log(dim("\nThe tunnel token comes from the Cloudflare dashboard (docs/cloudflare-tunnel.md)."));
		console.log(dim("Leave it empty to add it later as TUNNEL_TOKEN in the .env file."));
		await pick("tunnelToken", () => ask("Cloudflare Tunnel token", oldStack.TUNNEL_TOKEN ?? "", true));
	}

	await pick("archive", () => askYesNo("\nSave a daily snapshot of the canvas (the Archive page)",
		oldApp.ARCHIVE_INTERVAL_HOURS === undefined || Number(oldApp.ARCHIVE_INTERVAL_HOURS) > 0));

	console.log(dim("\nEmail lets players reset a forgotten password. You can set it up later (docs/email.md)."));
	const wantsEmail = a.smtp !== undefined || await pick("email", () => askYesNo("Set up email now", Boolean(oldApp.SMTP_HOST)));
	if (wantsEmail && a.smtp === undefined) {
		a.smtp = {
			host: await ask("SMTP server", oldApp.SMTP_HOST ?? ""),
			port: await askMatching("SMTP port", oldApp.SMTP_PORT ?? "587", PORT, "Type a port number."),
			user: await ask("SMTP user name", oldApp.SMTP_USER ?? ""),
			pass: await ask("SMTP password", oldApp.SMTP_PASS ?? "", true),
			from: await ask("Sender address", oldApp.SMTP_FROM ?? `${a.siteName} <no-reply@${a.domain ?? "example.com"}>`)
		};
	}
	return a;
}

function quote(value) {
	return /^[\w./:@+-]*$/.test(value) ? value : `"${String(value).replaceAll('"', "")}"`;
}

function render(title, entries) {
	const lines = [`# ${title}`, "# Written by the vibeplace installer. You can edit it; restart afterwards.", ""];
	for (const entry of entries) {
		if (typeof entry === "string") lines.push(entry === "" ? "" : `# ${entry}`);
		else lines.push(`${entry[0]}=${quote(entry[1] ?? "")}`);
	}
	return `${lines.join("\n")}\n`;
}

function build(a) {
	const local = a.access === "local";
	const port = a.port ?? oldStack.HTTP_PORT ?? "8080";
	const url = local ? `http://localhost:${port}` : `https://${a.domain}`;
	const profiles = { domain: "https", tunnel: "http,tunnel" }[a.access] ?? "http";
	const smtp = a.smtp ?? {};

	const stack = render("Stack settings (Docker Compose reads this file)", [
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
		["DB_PASSWORD", oldStack.DB_PASSWORD || secret(24)],
		["DB_ROOT_PASSWORD", oldStack.DB_ROOT_PASSWORD || secret(24)]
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
		["JWT_SECRET", oldApp.JWT_SECRET || secret(48)],
		["EMAIL_ENCRYPTION_KEY", oldApp.EMAIL_ENCRYPTION_KEY || secret(32)],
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
		...(carried.length > 0 ? ["", "Your own settings, kept from the previous file.", ...carried] : [])
	]);
	return { stack, app, url, profiles };
}

/** Keys the wizard writes itself; any other key in an existing app.env is carried over. */
const MANAGED = new Set(["EXTERNAL_URL", "TRUST_PROXY_HEADERS", "JWT_SECRET", "EMAIL_ENCRYPTION_KEY", "SMTP_HOST", "SMTP_PORT",
	"SMTP_USER", "SMTP_PASS", "SMTP_FROM", "DISPOSABLE_EMAIL_REFRESH", "ARCHIVE_INTERVAL_HOURS", "ANTIBOT_ENABLED",
	"TURNSTILE_SITE_KEY", "TURNSTILE_SECRET_KEY"]);

try {
	const answers = await collect();
	if (!NAME.test(answers.siteName ?? "")) throw new Error("siteName is missing or not valid.");
	if (!["local", "domain", "tunnel", "proxy"].includes(answers.access)) throw new Error("access must be local, domain, tunnel or proxy.");
	if (answers.access !== "local" && !DOMAIN.test(answers.domain ?? "")) throw new Error("domain is missing or not valid.");
	if (answers.shareOrigin && !/^https:\/\/[\da-z.-]+(:\d+)?$/i.test(answers.shareOrigin)) throw new Error("shareOrigin must look like https://share.example.com.");
	const { stack, app, url } = build(answers);
	writeFileSync(STACK_FILE, stack, { mode: 0o600 });
	writeFileSync(APP_FILE, app, { mode: 0o600 });
	console.log(`\n${green("ok")} Settings saved to .env and app.env.`);
	console.log(`${green("ok")} Site address: ${cyan(url)}`);
	const rebuilt = ["BRAND_NAME", "SHARE_SERVICE_ORIGIN"].some(key => oldStack[key] !== undefined && oldStack[key] !== readSettings(STACK_FILE)[key]);
	if (rebuilt && !process.env.VIBEPLACE_STEP) console.log(yellow("The site name changed: run the rebuild command, not just restart (docs/branding.md)."));
	if (answers.access === "tunnel" && !(answers.tunnelToken ?? oldStack.TUNNEL_TOKEN)) {
		console.log(yellow("Add TUNNEL_TOKEN to .env before the site can be reached (docs/cloudflare-tunnel.md)."));
	}
} catch (error) {
	console.error(`\n${red("Setup stopped:")} ${error.message}`);
	process.exitCode = 1;
} finally {
	rl?.close();
}
