#!/usr/bin/env node
// vibeplace setup wizard. Asks a few questions and writes the two settings files of
// one instance (.env and app.env; docs/instances.md says where they live).
// No packages needed. install.sh / install.cmd run it in a Node container:
//
//   node installer/wizard.mjs               ask the questions
//   node installer/wizard.mjs --defaults    no questions: a local test site
//   VIBEPLACE_ANSWERS='{"access":"domain","domain":"example.com"}' node installer/wizard.mjs
//
//   --name <name>   the instance (without it: the default one)
//   --new           the instance must not exist yet
//   --from <name>   with --new: start from the settings of that instance
//
// VIBEPLACE_BUSY_PORTS lists ports that other programs on the machine hold; the
// wizard runs in a container and cannot look itself.
//
// Running it again keeps the passwords and keys that are already in the files.
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import {
	DEFAULT_INSTANCE, accessProblem, buildFiles, cloneSettings, instanceFiles, isInstanceName, linkAnswers, listInstances,
	nameProblem, NAME_RULE, nobodyCanPaint, parsePorts, pickPort, portProblem, portsOfOthers, questionsProblem,
	readSettings, tidyQuestions
} from "./instances.mjs";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

const args = process.argv.slice(2);
const option = name => (args.includes(name) ? args[args.indexOf(name) + 1] ?? "" : undefined);
const instance = option("--name") ?? DEFAULT_INSTANCE;
const isNew = args.includes("--new");
const FILES = instanceFiles(instance);
const STACK_FILE = `${ROOT}${FILES.stack}`;
const APP_FILE = `${ROOT}${FILES.app}`;

const useDefaults = args.includes("--defaults");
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

// What is saved for this instance. For a new instance made from another one: that one's
// settings without its passwords, keys, address and port.
let oldStack = readSettings(STACK_FILE);
let oldApp = readSettings(APP_FILE);
const instances = listInstances(ROOT);
const others = portsOfOthers(instances, instance);
// The instance's own port is no obstacle: when the site runs, the machine reports it as held.
const busy = parsePorts(process.env.VIBEPLACE_BUSY_PORTS);
busy.delete(Number(oldStack.HTTP_PORT));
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
	// Some terminals break accented letters when one is erased; the broken half never belongs in a setting.
	const answer = String(next.value).replaceAll("\uFFFD", "").trim();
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

/** Asks until `problem(answer)` is "". */
async function askValid(question, fallback, problem, tidy = value => value) {
	for (;;) {
		const answer = tidy(await ask(question, fallback));
		const message = problem(answer);
		if (message === "") return answer;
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

/** Email or Discord is set up, so accounts can be linked without the form. */
// A server that turned email off cannot link accounts by email, whatever SMTP settings remain.
const hasEmail = a => String(oldApp.EMAIL_ENABLED ?? "").trim().toLowerCase() !== "false" && (a.smtp?.host ?? oldApp.SMTP_HOST ?? "") !== "";
const hasDiscord = () => Boolean(oldApp.DISCORD_CLIENT_ID);
const cannotPaint = a => nobodyCanPaint({ ...linkAnswers(a, oldApp), email: hasEmail(a), discord: hasDiscord() });

/** Takes the settings of another instance as the starting values of this new one. */
function startFrom(name) {
	const source = instances.find(entry => entry.name === name);
	if (!source) throw new Error(`There is no instance named "${name}" to copy the settings from.`);
	({ stack: oldStack, app: oldApp } = cloneSettings(source));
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
	const title = instance === DEFAULT_INSTANCE ? "A few questions" : `A few questions for the instance "${instance}"`;
	console.log(`\n${cyan(bold("==>"))} ${bold(`${step}${title}`)}`);
	console.log(dim("Press Enter to accept the value in [brackets]. You can run this again at any time.\n"));

	if (isNew) {
		const from = option("--from") ?? a.from ?? (instances.length > 0 && interactive
			? await askChoice("Start from the settings of an existing instance?", [
				{ value: "", label: "No, start with the usual settings" },
				...instances.map(entry => ({ value: entry.name, label: `Copy the settings of "${entry.name}"` }))
			], "")
			: "");
		if (from !== "") {
			startFrom(from);
			console.log(dim(`\nThe settings of "${from}" are the values in [brackets]. Passwords, keys, tokens, the address and the data are not copied.\n`));
		}
	}

	await pick("siteName", () => askMatching("Name of your site", oldStack.BRAND_NAME ?? "vibeplace", NAME,
		"Use up to 40 characters, without quotes, $ or backslashes."));

	const savedAccess = accessProblem(oldAccess(), others) === "" ? oldAccess() : "local";
	for (;;) {
		await pick("access", () => askChoice("How will people reach your site?", [
			{ value: "local", label: "Only this computer or my home network (a test site, no domain needed)" },
			{ value: "domain", label: "My own domain, this machine is reachable from the internet (automatic HTTPS)" },
			{ value: "tunnel", label: "My own domain through a Cloudflare Tunnel (no open ports, works at home)" },
			{ value: "proxy", label: "My own domain behind a reverse proxy I already run" }
		], savedAccess));
		const problem = accessProblem(a.access, others);
		if (problem === "") break;
		if (!interactive || inputEnded) throw new Error(problem);
		console.log(yellow(`  ${problem}`));
		a.access = undefined;
	}

	if (a.access !== "local") {
		await pick("domain", () => askMatching("Domain of the site, without https://", oldDomain(), DOMAIN,
			"Type a domain such as play.example.com.", bareDomain));
		a.domain = bareDomain(a.domain);
	}
	// The saved port, or the first one from 8080 that no instance and no other program holds.
	const freePort = String(pickPort([...others.keys(), ...busy]));
	const savedPort = portProblem(oldStack.HTTP_PORT, others, busy) === "" ? oldStack.HTTP_PORT : freePort;
	if (a.access === "local" || a.access === "proxy") {
		await pick("port", () => askValid("Port on this machine", savedPort, port => portProblem(port, others, busy)));
	}
	a.defaultPort = savedPort;
	if (a.access === "local") {
		await pick("lan", () => askYesNo("Let other devices on your home network open the site", oldStack.BIND_ADDRESS === "0.0.0.0"));
	}
	if (a.access === "tunnel") {
		console.log(dim("\nThe tunnel token comes from the Cloudflare dashboard (docs/cloudflare-tunnel.md)."));
		console.log(dim(`Leave it empty to add it later as TUNNEL_TOKEN in ${FILES.stack}.`));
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

	const saved = linkAnswers({}, oldApp);
	const askQuestions = () => pick("linkQuestions", () => askValid("Questions of the form, up to 5, separated by | (optional)",
		saved.linkQuestions, questionsProblem, tidyQuestions));
	console.log(dim("\nA player links an account with an email, with Discord or with a form."));
	await pick("requireLinked", () => askYesNo("Only linked accounts can paint", saved.requireLinked));
	await pick("linkForm", () => askYesNo("Let players link with a form reviewed by an admin, for servers without email or a Discord bot", saved.linkForm));
	if (a.linkForm) await askQuestions();
	if (cannotPaint(a) && interactive && !inputEnded) {
		console.log(yellow("  Nobody could paint: this site has no email, no Discord and no form, so no account can be linked."));
		if (await askYesNo("Turn on the form", true)) {
			a.linkForm = true;
			await askQuestions();
		}
	}
	return a;
}

try {
	if (!isInstanceName(instance)) throw new Error(`"${instance}" is not a valid instance name. ${NAME_RULE}`);
	if (isNew) {
		const problem = nameProblem(instance, instances.map(entry => entry.name));
		if (problem !== "") throw new Error(problem);
	}
	const answers = await collect();
	if (!NAME.test(answers.siteName ?? "")) throw new Error("siteName is missing or not valid.");
	if (!["local", "domain", "tunnel", "proxy"].includes(answers.access)) throw new Error("access must be local, domain, tunnel or proxy.");
	if (answers.access !== "local" && !DOMAIN.test(answers.domain ?? "")) throw new Error("domain is missing or not valid.");
	if (answers.shareOrigin && !/^https:\/\/[\da-z.-]+(:\d+)?$/i.test(answers.shareOrigin)) throw new Error("shareOrigin must look like https://share.example.com.");
	if (answers.port !== undefined) {
		const problem = portProblem(answers.port, others, busy);
		if (problem !== "") throw new Error(problem);
	}
	const questions = questionsProblem(answers.linkQuestions ?? "");
	if (questions !== "") throw new Error(`linkQuestions is not valid. ${questions}`);
	const { stack, app, url } = buildFiles(answers, { stack: oldStack, app: oldApp }, { name: instance, secret, defaultPort: answers.defaultPort });
	const before = readSettings(STACK_FILE);
	if (instance !== DEFAULT_INSTANCE) {
		mkdirSync(`${ROOT}${FILES.dir}`, { recursive: true, mode: 0o700 });
		// Its own logo folder (docs/branding.md); the image build reads it.
		mkdirSync(`${ROOT}${FILES.dir}/branding`, { recursive: true });
	}
	writeFileSync(STACK_FILE, stack, { mode: 0o600 });
	writeFileSync(APP_FILE, app, { mode: 0o600 });
	console.log(`\n${green("ok")} Settings saved to ${FILES.stack} and ${FILES.app}.`);
	console.log(`${green("ok")} Site address: ${cyan(url)}`);
	const rebuilt = ["BRAND_NAME", "SHARE_SERVICE_ORIGIN"].some(key => before[key] !== undefined && before[key] !== readSettings(STACK_FILE)[key]);
	if (rebuilt && !process.env.VIBEPLACE_STEP) console.log(yellow("The site name changed: run the rebuild command, not just restart (docs/branding.md)."));
	if (answers.access === "tunnel" && !(answers.tunnelToken ?? oldStack.TUNNEL_TOKEN)) {
		console.log(yellow(`Add TUNNEL_TOKEN to ${FILES.stack} before the site can be reached (docs/cloudflare-tunnel.md).`));
	}
	if (cannotPaint(answers)) {
		console.log(yellow("Nobody can paint yet: only linked accounts may, and this site has no email, no Discord and no form."));
		console.log(yellow(`Set LINK_FORM_ENABLED=true in ${FILES.app}, or run the setup again and turn on the form.`));
	}
} catch (error) {
	console.error(`\n${red("Setup stopped:")} ${error.message}`);
	process.exitCode = 1;
} finally {
	rl?.close();
}
