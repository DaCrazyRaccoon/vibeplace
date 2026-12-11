// node --test installer/test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	DEFAULT_INSTANCE, accessProblem, buildFiles, cloneSettings, instanceFiles, isInstanceName, isSecretKey, linkAnswers,
	listInstances, nameProblem, nobodyCanPaint, parsePorts, parseSettings, pickPort, portProblem, portsOfOthers, projectName,
	publishedPorts, questionsProblem, quote, tidyQuestions
} from "./instances.mjs";

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const temp = [];
const tempDir = () => {
	const dir = mkdtempSync(path.join(tmpdir(), "vibeplace-test-"));
	temp.push(dir);
	return dir;
};
after(() => temp.forEach(dir => rmSync(dir, { recursive: true, force: true })));

// A different value at every call, like the real secret maker.
let counter = 0;
const secret = bytes => `s${++counter}-${"x".repeat(bytes)}`;
const LOCAL = { siteName: "vibeplace", access: "local", archive: true };
const files = (answers, old = { stack: {}, app: {} }, ctx = {}) => {
	const built = buildFiles(answers, old, { name: DEFAULT_INSTANCE, secret, ...ctx });
	return { ...built, stackValues: parseSettings(built.stack), appValues: parseSettings(built.app) };
};

test("instance names: lowercase letters, digits and dashes", () => {
	for (const name of ["a", "main", "creative", "event-2026", "a1", "x".repeat(32)]) assert.equal(nameProblem(name), "", name);
	for (const name of ["", "Main", "my_site", "-main", "main-", "a b", "\u00e9t\u00e9", "x".repeat(33), "a/b", "..", "a.b"]) {
		assert.notEqual(nameProblem(name), "", name);
	}
	assert.notEqual(nameProblem(undefined), "");
});

test("instance names: reserved words and duplicates are refused", () => {
	assert.match(nameProblem("default"), /reserved/);
	assert.match(nameProblem("all"), /reserved/);
	assert.match(nameProblem("creative", ["default", "creative"]), /already exists/);
	assert.equal(nameProblem("creative", ["default", "main"]), "");
	assert.equal(isInstanceName("default"), true);
	assert.equal(isInstanceName("creative"), true);
	assert.equal(isInstanceName("Creative"), false);
});

test("the default instance keeps the names and files of a single install", () => {
	assert.equal(projectName("default"), "vibeplace");
	assert.deepEqual(instanceFiles("default"), { dir: ".", stack: ".env", app: "app.env", backups: "backups" });
});

test("a named instance has its own project and folder", () => {
	assert.equal(projectName("creative"), "vibeplace-creative");
	assert.deepEqual(instanceFiles("creative"), {
		dir: "instances/creative", stack: "instances/creative/.env", app: "instances/creative/app.env", backups: "instances/creative/backups"
	});
});

test("pickPort gives the first port that nothing holds", () => {
	assert.equal(pickPort([]), 8080);
	assert.equal(pickPort([8080]), 8081);
	assert.equal(pickPort([8080, 8081, 8083]), 8082);
	assert.equal(pickPort(new Set([8081, 9000])), 8080);
	assert.equal(pickPort(["8080", "8081"]), 8082);
	assert.equal(pickPort([3000], 3000), 3001);
});

test("publishedPorts: the http port, or 80 and 443 with automatic HTTPS", () => {
	assert.deepEqual(publishedPorts({ HTTP_PORT: "8090", COMPOSE_PROFILES: "http" }), [8090]);
	assert.deepEqual(publishedPorts({ HTTP_PORT: "8090", COMPOSE_PROFILES: "http,tunnel" }), [8090]);
	assert.deepEqual(publishedPorts({ HTTP_PORT: "8090", COMPOSE_PROFILES: "https" }), [80, 443]);
	assert.deepEqual(publishedPorts({}), [8080]);
});

test("portProblem refuses the port of another instance and a busy port", () => {
	const instances = [
		{ name: "default", stack: { HTTP_PORT: "8080", COMPOSE_PROFILES: "http" } },
		{ name: "creative", stack: { HTTP_PORT: "8081", COMPOSE_PROFILES: "http" } }
	];
	const others = portsOfOthers(instances, "creative");
	assert.deepEqual([...others], [[8080, "default"]]);
	assert.match(portProblem("8080", others), /instance "default"/);
	assert.equal(portProblem("8081", others), "");
	assert.match(portProblem("8085", others, new Set([8085])), /another program/);
	assert.equal(portProblem("8086", others, new Set([8085])), "");
	for (const bad of ["", "abc", "0", "5", "70000", "80 80", undefined]) assert.match(portProblem(bad, others), /port number/);
});

test("accessProblem: one instance at most can have ports 80 and 443", () => {
	const others = portsOfOthers([{ name: "main", stack: { COMPOSE_PROFILES: "https" } }], "creative");
	assert.match(accessProblem("domain", others), /instance "main"/);
	for (const access of ["local", "tunnel", "proxy"]) assert.equal(accessProblem(access, others), "");
	assert.equal(accessProblem("domain", new Map()), "");
});

test("parsePorts reads the list of busy ports", () => {
	assert.deepEqual([...parsePorts("8080 8081,9000\n")], [8080, 8081, 9000]);
	assert.deepEqual([...parsePorts(undefined)], []);
	assert.deepEqual([...parsePorts("x 0 -1")], []);
});

test("settings files: a fresh default install", () => {
	const { stackValues, appValues, url, stack } = files(LOCAL);
	assert.equal(url, "http://localhost:8080");
	assert.equal(stackValues.HTTP_PORT, "8080");
	assert.equal(stackValues.APP_MODE, "development");
	assert.equal(stackValues.COMPOSE_PROFILES, "http");
	assert.equal(appValues.EXTERNAL_URL, "http://localhost:8080");
	assert.equal(appValues.REQUIRE_LINKED_TO_PAINT, "false");
	assert.equal(appValues.LINK_FORM_ENABLED, "false");
	assert.equal(appValues.LINK_FORM_QUESTIONS, "");
	// Docker Compose keeps the names it always used.
	for (const key of ["COMPOSE_PROJECT_NAME", "APP_ENV_FILE", "APP_IMAGE", "SHARE_IMAGE"]) assert.equal(key in stackValues, false, key);
	assert.equal(stack.includes("instances/"), false);
});

test("settings files: running the setup again keeps secrets, the port and added settings", () => {
	const first = files({ ...LOCAL, port: "8090" });
	const again = files(LOCAL, { stack: first.stackValues, app: { ...first.appValues, COOLDOWN_MS: "10000" } });
	for (const key of ["DB_PASSWORD", "DB_ROOT_PASSWORD"]) assert.equal(again.stackValues[key], first.stackValues[key], key);
	for (const key of ["JWT_SECRET", "EMAIL_ENCRYPTION_KEY"]) assert.equal(again.appValues[key], first.appValues[key], key);
	assert.equal(again.stackValues.HTTP_PORT, "8090");
	assert.equal(again.appValues.COOLDOWN_MS, "10000");
	assert.equal(again.stack, files(LOCAL, { stack: again.stackValues, app: again.appValues }).stack);
});

test("settings files: an old install without the new settings gets their defaults and loses nothing", () => {
	const old = {
		stack: { BRAND_NAME: "Old", APP_MODE: "production", HTTP_PORT: "8080", COMPOSE_PROFILES: "https", SITE_ADDRESS: "play.example.com", DB_PASSWORD: "p1", DB_ROOT_PASSWORD: "p2" },
		app: { EXTERNAL_URL: "https://play.example.com", JWT_SECRET: "j", EMAIL_ENCRYPTION_KEY: "e", ARCHIVE_INTERVAL_HOURS: "168", ALLOW_VPN: "true" }
	};
	const { stackValues, appValues } = files({ siteName: "Old", access: "domain", domain: "play.example.com", archive: true }, old);
	assert.equal(stackValues.DB_PASSWORD, "p1");
	assert.equal(stackValues.COMPOSE_PROFILES, "https");
	assert.equal(appValues.JWT_SECRET, "j");
	assert.equal(appValues.ARCHIVE_INTERVAL_HOURS, "168");
	assert.equal(appValues.ALLOW_VPN, "true");
	assert.equal(appValues.REQUIRE_LINKED_TO_PAINT, "false");
	assert.equal("COMPOSE_PROJECT_NAME" in stackValues, false);
});

test("settings files: a named instance names its project, its app.env and its images", () => {
	const { stackValues, appValues, url } = files({ ...LOCAL, siteName: "Creative" }, { stack: {}, app: {} }, { name: "creative", defaultPort: "8081" });
	assert.equal(stackValues.COMPOSE_PROJECT_NAME, "vibeplace-creative");
	assert.equal(stackValues.APP_ENV_FILE, "./instances/creative/app.env");
	assert.equal(stackValues.APP_IMAGE, "vibeplace-app:creative");
	assert.equal(stackValues.SHARE_IMAGE, "vibeplace-share:creative");
	assert.equal(stackValues.HTTP_PORT, "8081");
	assert.equal(url, "http://localhost:8081");
	assert.equal(appValues.EXTERNAL_URL, "http://localhost:8081");
});

test("settings files: every instance gets its own secrets", () => {
	const one = files(LOCAL, { stack: {}, app: {} }, { name: "one" });
	const two = files(LOCAL, { stack: {}, app: {} }, { name: "two" });
	for (const key of ["DB_PASSWORD", "DB_ROOT_PASSWORD"]) assert.notEqual(one.stackValues[key], two.stackValues[key], key);
	for (const key of ["JWT_SECRET", "EMAIL_ENCRYPTION_KEY"]) assert.notEqual(one.appValues[key], two.appValues[key], key);
});

test("settings files: the linking answers are written", () => {
	const { appValues, app } = files({ ...LOCAL, requireLinked: true, linkForm: true, linkQuestions: " Who invited you? | What will you draw?" });
	assert.equal(appValues.REQUIRE_LINKED_TO_PAINT, "true");
	assert.equal(appValues.LINK_FORM_ENABLED, "true");
	assert.equal(appValues.LINK_FORM_QUESTIONS, "Who invited you?|What will you draw?");
	assert.match(app, /^LINK_FORM_QUESTIONS="Who invited you\?\|What will you draw\?"$/m);
	// Saved values stay when the question is not answered.
	const again = files(LOCAL, { stack: {}, app: appValues });
	assert.equal(again.appValues.REQUIRE_LINKED_TO_PAINT, "true");
	assert.equal(again.appValues.LINK_FORM_QUESTIONS, "Who invited you?|What will you draw?");
	assert.deepEqual(linkAnswers({}, { REQUIRE_LINKED_TO_PAINT: "true" }), { requireLinked: true, linkForm: false, linkQuestions: "" });
});

test("form questions: at most five, no characters that break the file", () => {
	assert.equal(tidyQuestions(" a | b ||c "), "a|b|c");
	assert.equal(questionsProblem(""), "");
	assert.equal(questionsProblem("1|2|3|4|5"), "");
	assert.match(questionsProblem("1|2|3|4|5|6"), /at most 5/);
	assert.match(questionsProblem('Say "hi"'), /double quotes/);
	assert.match(questionsProblem("cost in $"), /double quotes/);
	assert.match(questionsProblem("x".repeat(201)), /200/);
});

test("nobodyCanPaint: linked accounts only, and no way to link", () => {
	const none = { requireLinked: true, linkForm: false, email: false, discord: false };
	assert.equal(nobodyCanPaint(none), true);
	assert.equal(nobodyCanPaint({ ...none, linkForm: true }), false);
	assert.equal(nobodyCanPaint({ ...none, email: true }), false);
	assert.equal(nobodyCanPaint({ ...none, discord: true }), false);
	assert.equal(nobodyCanPaint({ ...none, requireLinked: false }), false);
});

test("cloning copies the rules and never a secret, an address or a port", () => {
	const source = {
		name: "main",
		stack: {
			COMPOSE_PROJECT_NAME: "vibeplace-main", APP_ENV_FILE: "./instances/main/app.env", APP_IMAGE: "vibeplace-app:main", SHARE_IMAGE: "vibeplace-share:main",
			BRAND_NAME: "Main", APP_MODE: "production", BIND_ADDRESS: "127.0.0.1", HTTP_PORT: "8080", COMPOSE_PROFILES: "http,tunnel",
			SITE_ADDRESS: ":80", CLIENT_ADDRESS: "cloudflare", TUNNEL_TOKEN: "tunnel-secret", TURNSTILE_SITE_KEY: "site", TURNSTILE_SECRET_KEY: "turnstile-secret",
			DB_PASSWORD: "db-secret", DB_ROOT_PASSWORD: "root-secret"
		},
		app: {
			EXTERNAL_URL: "https://play.example.com", JWT_SECRET: "jwt-secret", EMAIL_ENCRYPTION_KEY: "mail-secret", SMTP_HOST: "smtp.example.com",
			SMTP_USER: "mailer", SMTP_PASS: "smtp-secret", COOLDOWN_MS: "5000", ALLOW_VPN: "true", REQUIRE_LINKED_TO_PAINT: "true",
			DISCORD_CLIENT_ID: "123", DISCORD_CLIENT_SECRET: "discord-secret", DISCORD_BOT_TOKEN: "bot-secret", DISCORD_REDIRECT_URL: "https://play.example.com/discord/callback"
		}
	};
	const cloned = cloneSettings(source);
	assert.deepEqual(cloned.stack, { BRAND_NAME: "Main", APP_MODE: "production", BIND_ADDRESS: "127.0.0.1", COMPOSE_PROFILES: "http,tunnel", CLIENT_ADDRESS: "cloudflare" });
	assert.deepEqual(cloned.app, { SMTP_HOST: "smtp.example.com", SMTP_USER: "mailer", COOLDOWN_MS: "5000", ALLOW_VPN: "true", REQUIRE_LINKED_TO_PAINT: "true", DISCORD_CLIENT_ID: "123" });

	const built = files({ siteName: "Creative", access: "local", archive: true }, cloned, { name: "creative", defaultPort: "8081" });
	const text = built.stack + built.app;
	for (const value of [...Object.values(source.stack), ...Object.values(source.app)].filter(value => value.endsWith("-secret"))) {
		assert.equal(text.includes(value), false, value);
	}
	assert.equal(text.includes("play.example.com"), false);
	assert.equal(built.stackValues.COMPOSE_PROJECT_NAME, "vibeplace-creative");
	assert.equal(built.stackValues.HTTP_PORT, "8081");
	assert.equal(built.appValues.COOLDOWN_MS, "5000");
	assert.equal(built.appValues.REQUIRE_LINKED_TO_PAINT, "true");
	for (const key of ["JWT_SECRET", "DB_PASSWORD", "SMTP_PASS", "TUNNEL_TOKEN", "DISCORD_BOT_TOKEN", "TURNSTILE_SECRET_KEY", "EMAIL_ENCRYPTION_KEY"]) assert.equal(isSecretKey(key), true, key);
	for (const key of ["COOLDOWN_MS", "BRAND_NAME", "SMTP_HOST", "ALLOW_VPN"]) assert.equal(isSecretKey(key), false, key);
});

test("quote and parseSettings agree", () => {
	assert.equal(quote("8080"), "8080");
	assert.equal(quote("My Place <no-reply@example.com>"), '"My Place <no-reply@example.com>"');
	assert.deepEqual(parseSettings('# note\nA=1\nB="two words"\n\nbad line\nC=\n'), { A: "1", B: "two words", C: "" });
});

test("listInstances finds the default instance and the named ones", () => {
	const root = tempDir();
	assert.deepEqual(listInstances(root), []);
	writeFileSync(path.join(root, ".env"), "HTTP_PORT=8080\n");
	writeFileSync(path.join(root, "app.env"), "EXTERNAL_URL=http://localhost:8080\n");
	mkdirSync(path.join(root, "instances", "creative"), { recursive: true });
	writeFileSync(path.join(root, "instances", "creative", ".env"), "HTTP_PORT=8081\n");
	mkdirSync(path.join(root, "instances", "only-backups", "backups"), { recursive: true });
	mkdirSync(path.join(root, "instances", "Not_Valid"), { recursive: true });
	writeFileSync(path.join(root, "instances", "Not_Valid", ".env"), "HTTP_PORT=8082\n");
	const found = listInstances(root.replaceAll("\\", "/"));
	assert.deepEqual(found.map(instance => instance.name), ["default", "creative"]);
	assert.equal(found[1].stack.HTTP_PORT, "8081");
	assert.equal(pickPort(portsOfOthers(found, "new-one").keys()), 8082);
});

// Renders compose.yml for three instances and checks that nothing is shared.
// Rendering reads files only: no container, image, network or volume is made.
test("compose.yml: instances share no project, volume, network, port, image or secret", t => {
	if (spawnSync("docker", ["compose", "version"], { encoding: "utf8" }).status !== 0) return t.skip("Docker Compose is not installed");
	const root = tempDir();
	const write = (name, answers, ctx) => {
		const built = buildFiles(answers, { stack: {}, app: {} }, { name, secret, ...ctx });
		const place = instanceFiles(name);
		mkdirSync(path.join(root, place.dir), { recursive: true });
		writeFileSync(path.join(root, place.stack), built.stack);
		writeFileSync(path.join(root, place.app), built.app);
	};
	write("default", LOCAL, {});
	write("creative", { ...LOCAL, siteName: "Creative" }, { defaultPort: "8081" });
	write("strict", { siteName: "Strict", access: "proxy", domain: "strict.example.com", archive: true, requireLinked: true, linkForm: true }, { defaultPort: "8082" });

	const render = name => {
		const flags = name === "default" ? [] : ["-p", projectName(name), "--env-file", instanceFiles(name).stack];
		const result = spawnSync("docker", ["compose", "-f", path.join(REPO, "compose.yml"), "--project-directory", root, ...flags,
			"--profile", "http", "--profile", "https", "--profile", "tunnel", "--profile", "tools", "config", "--format", "json"], { cwd: root, encoding: "utf8" });
		assert.equal(result.status, 0, result.stderr);
		return JSON.parse(result.stdout);
	};
	const configs = ["default", "creative", "strict"].map(render);
	const [main, creative, strict] = configs;

	assert.deepEqual(configs.map(config => config.name), ["vibeplace", "vibeplace-creative", "vibeplace-strict"]);
	// The default instance has the names of a single install.
	assert.equal(main.services.app.image, "vibeplace-app:local");
	assert.equal(main.services.share.image, "vibeplace-share:local");
	assert.equal(main.volumes["db-data"].name, "vibeplace_db-data");
	assert.equal(main.networks.default.name, "vibeplace_default");
	assert.equal(creative.services.app.image, "vibeplace-app:creative");
	assert.equal(creative.volumes["db-data"].name, "vibeplace-creative_db-data");

	const distinct = (what, values) => assert.equal(new Set(values).size, values.length, `${what}: ${values.join(", ")}`);
	for (const volume of ["db-data", "archive", "event-media", "shares", "caddy-data", "caddy-config"]) {
		distinct(volume, configs.map(config => config.volumes[volume].name));
	}
	distinct("network", configs.map(config => config.networks.default.name));
	distinct("published port", configs.map(config => config.services.front.ports[0].published));
	distinct("app image", configs.map(config => config.services.app.image));
	distinct("share image", configs.map(config => config.services.share.image));
	distinct("database password", configs.map(config => config.services.db.environment.MARIADB_PASSWORD));
	distinct("database root password", configs.map(config => config.services.db.environment.MARIADB_ROOT_PASSWORD));
	distinct("session key", configs.map(config => config.services.app.environment.JWT_SECRET));
	distinct("site address", configs.map(config => config.services.app.environment.EXTERNAL_URL));

	// Each instance has its own rules, and the stack gives each one its event media folder.
	assert.equal(strict.services.app.environment.REQUIRE_LINKED_TO_PAINT, "true");
	assert.equal(creative.services.app.environment.REQUIRE_LINKED_TO_PAINT, "false");
	for (const config of configs) {
		assert.equal(config.services.app.environment.EVENT_MEDIA_DIR, "/event-media");
		const mounts = service => config.services[service].volumes.map(volume => `${volume.source}:${volume.target}`);
		assert.ok(mounts("app").includes("event-media:/event-media"));
		assert.ok(mounts("tools").includes("event-media:/event-media"));
		assert.equal(config.services.app.environment.DATABASE_URL.includes(config.services.db.environment.MARIADB_PASSWORD), true);
	}
});
