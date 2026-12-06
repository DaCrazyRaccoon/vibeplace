// A stand-in for the docker command, for installer/test/update.test.mjs.
// It answers what vibeplace.sh and vibeplace.ps1 ask and keeps a small "machine" in
// $FAKE_DOCKER_DIR/state.json: image tags, what runs, how many database upgrades were taken.
// The code in the current folder decides how a version behaves:
//   server/BUILD_FAILS                       the build stops
//   server/UNHEALTHY                         the built image never reports healthy
//   server/prisma/migrations/<name>/         one database upgrade each
//   server/prisma/migrations/<name>/FAILS    that upgrade stops half-way
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const dir = process.env.FAKE_DOCKER_DIR;
const stateFile = path.join(dir, "state.json");
const state = JSON.parse(readFileSync(stateFile, "utf8"));
const save = () => writeFileSync(stateFile, JSON.stringify(state, null, "\t"));
const done = (code = 0, text = "") => {
	if (text) process.stdout.write(`${text}\n`);
	save();
	process.exit(code);
};

let args = process.argv.slice(2);
appendFileSync(path.join(dir, "calls.log"), `${args.join(" ")}\n`);
const all = args.join(" ");
const has = text => all.includes(text);

const stdin = () => {
	try {
		return readFileSync(0, "utf8");
	} catch {
		return "";
	}
};
const head = () => {
	try {
		return execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
	} catch {
		return "folder";
	}
};
const migrationDirs = () => {
	const root = "server/prisma/migrations";
	if (!existsSync(root)) return [];
	return readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
};
// The host folder mounted at /backup (the Windows script writes backups inside a container).
const backupDir = () => {
	const index = args.indexOf("-v");
	const mount = index >= 0 ? args[index + 1] : "";
	return mount.endsWith(":/backup") ? mount.slice(0, -":/backup".length) : "";
};
const dump = () => {
	state.dumped = state.migrations;
	return `-- dump with ${state.migrations} upgrades`;
};
const restore = () => {
	state.migrations = state.dumped ?? state.migrations;
	state.restores = (state.restores ?? 0) + 1;
};

if (args[0] === "info") {
	if (has("OSType")) done(0, "linux");
	if (has("MemTotal")) done(0, "8000000000");
	if (has("DockerRootDir")) done(0, "/");
	done();
}
if (args[0] === "version") done(0, "27.0.0");
if (args[0] === "inspect") done(0, state.running && !state.running.startsWith("unhealthy") ? "healthy" : "starting");
if (args[0] === "image") {
	const [, verb, first, second] = args;
	if (verb === "inspect") done(state.images[first] ? 0 : 1);
	if (verb === "tag") {
		if (!state.images[first]) done(1);
		state.images[second] = state.images[first];
	}
	if (verb === "rm") for (const name of args.slice(2)) delete state.images[name];
	done();
}
if (args[0] !== "compose") done();

args = args.slice(1);
while (args[0] === "--profile") args = args.slice(2);
const [verb] = args;
if (verb === "version") done(0, "2.29.0");
if (verb === "build") {
	if (existsSync("server/BUILD_FAILS")) done(1, "ERROR: the build stops here");
	const id = `${existsSync("server/UNHEALTHY") ? "unhealthy" : "good"}:${head()}`;
	state.images["vibeplace-app:local"] = id;
	state.images["vibeplace-share:local"] = id;
	done();
}
if (verb === "up") {
	// "up -d db" starts the database only; anything else (re)creates the site from the current image.
	if (args.at(-1) !== "db") state.running = state.images["vibeplace-app:local"] ?? "";
	done();
}
if (verb === "stop") {
	state.running = "";
	done();
}
if (verb === "ps") done(0, state.running ? "app-container" : "");
if (verb === "exec") {
	const input = stdin();
	if (has("mariadb-dump")) done(0, dump());
	if (has("-N -B")) {
		if (input.includes("_prisma_migrations")) done(0, String(state.migrations));
		if (input.includes("FROM User")) done(0, "1");
		done();
	}
	restore();
	done();
}
if (verb === "run") {
	if (has("setup.js")) {
		const names = migrationDirs();
		for (const name of names.slice(state.migrations)) {
			state.migrations += 1;
			if (existsSync(`server/prisma/migrations/${name}/FAILS`)) done(1, "Error: P3018 a migration failed to apply");
		}
		done(0, "All migrations have been successfully applied.");
	}
	const folder = backupDir();
	if (has("mariadb-dump")) writeFileSync(path.join(folder, "database.sql.gz"), dump());
	else if (has("gunzip")) restore();
	else if (has("-cf /backup/archive.tar")) writeFileSync(path.join(folder, "archive.tar"), "archive");
	else if (has("-cf /backup/shares.tar")) writeFileSync(path.join(folder, "shares.tar"), "shares");
	else if (has("-cf -")) done(0, "tar");
	done();
}
done();
