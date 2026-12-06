// node --test installer/test/update.test.mjs
// The update command of vibeplace.sh and of installer/vibeplace.ps1, against a real Git
// repository in a temporary folder and a stand-in docker (fake-docker.mjs). Nothing is downloaded.
// The PowerShell half runs on Windows only: that script is made for Windows (it calls cmd).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const windows = process.platform === "win32";

// On Windows "bash" may be the WSL launcher: use the one that ships with Git.
const bash = (() => {
	if (!windows) return "bash";
	const gitCore = execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim();
	return path.resolve(gitCore, "../../../bin/bash.exe");
})();

const REQUIRED = ["compose.yml", "docker/Dockerfile", "docker/share.Dockerfile", "docker/Caddyfile", "installer/wizard.mjs", "share/server.mjs", "server/package.json", "server/prisma/schema.prisma", "web/package.json", "web/index.html"];
const COPIED = ["vibeplace.sh", "vibeplace.cmd", "installer/vibeplace.ps1", ".gitattributes", ".gitignore"];
const OLD_LOG = "# Changelog\n\n## 1.0\n\n- The first version.\n";
const NEW_LOG = "# Changelog\n\n## 1.1\n\n- A brush that paints stars.\n\n## 1.0\n\n- The first version.\n";

const temporary = [];
after(() => {
	for (const dir of temporary) rmSync(dir, { recursive: true, force: true });
});

const put = (root, file, text = "") => {
	mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
	writeFileSync(path.join(root, file), text);
};
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/**
 * A site that runs version 1.0, and a newer version 1.1 ready to be installed.
 * kind "git": the site is a clone and 1.1 is one commit ahead on its remote.
 * kind "zip": the site is a plain folder and 1.1 was unzipped over it.
 * `files` are extra files of version 1.1 (see fake-docker.mjs for what they mean).
 */
function makeSite({ kind = "git", release = true, files = {}, recorded = true } = {}) {
	const root = mkdtempSync(path.join(tmpdir(), "vibeplace-update-"));
	temporary.push(root);
	const origin = path.join(root, "origin");
	const site = path.join(root, "site");
	const fake = path.join(root, "fake");
	for (const file of COPIED) cpSync(path.join(repo, file), path.join(origin, file));
	for (const file of REQUIRED) put(origin, file);
	put(origin, "server/prisma/migrations/0001_first/migration.sql");
	put(origin, "CHANGELOG.md", OLD_LOG);
	git(origin, "init", "--quiet", "--initial-branch=main");
	git(origin, "add", "--all");
	git(origin, "commit", "--quiet", "-m", "1.0");
	const oldCommit = git(origin, "rev-parse", "HEAD");
	const next = target => {
		put(target, "CHANGELOG.md", NEW_LOG);
		for (const [file, text] of Object.entries(files)) put(target, file, text);
	};
	if (kind === "git") {
		git(root, "clone", "--quiet", origin, site);
		if (release) {
			next(origin);
			git(origin, "add", "--all");
			git(origin, "commit", "--quiet", "-m", "1.1");
		}
	} else {
		cpSync(origin, site, { recursive: true, filter: source => path.basename(source) !== ".git" });
		if (release) next(site);
	}
	put(site, ".env", "COMPOSE_PROFILES=http\nHTTP_PORT=8080\n");
	put(site, "app.env", "EXTERNAL_URL=http://localhost:8080\n");
	if (recorded) put(site, ".vibeplace-version", `version=1.0\ncommit=${kind === "git" ? oldCommit : ""}\n`);

	const old = `good:${oldCommit.slice(0, 7)}`;
	put(fake, "state.json", JSON.stringify({ images: { "vibeplace-app:local": old, "vibeplace-share:local": old }, running: old, migrations: 1 }));
	put(fake, "calls.log");
	const stub = path.join(here, "fake-docker.mjs");
	put(fake, "bin/docker", `#!/bin/sh\nexec node "${stub.replaceAll("\\", "/")}" "$@"\n`);
	put(fake, "bin/docker.cmd", `@node "${stub}" %*\r\n`);
	// A failed start waits in steps of 3 seconds: the tests do not.
	put(fake, "bin/sleep", "#!/bin/sh\nexit 0\n");
	chmodSync(path.join(fake, "bin/docker"), 0o755);
	chmodSync(path.join(fake, "bin/sleep"), 0o755);

	const pathKey = Object.keys(process.env).find(key => key.toUpperCase() === "PATH") ?? "PATH";
	const env = { ...process.env, [pathKey]: path.join(fake, "bin") + path.delimiter + process.env[pathKey], FAKE_DOCKER_DIR: fake, VIBEPLACE_START_WAIT: "3", NO_COLOR: "1", MSYS_NO_PATHCONV: "1" };
	delete env.VIBEPLACE_ANSWERS;
	delete env.VIBEPLACE_ASK;

	const run = (shell, args, { input, extra = {} } = {}) => {
		const [command, first] = shell === "sh"
			? [bash, ["vibeplace.sh"]]
			: ["powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "installer\\vibeplace.ps1"]];
		const result = spawnSync(command, [...first, ...args], {
			cwd: site, env: { ...env, ...extra }, encoding: "utf8", timeout: 120_000,
			input, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"]
		});
		const out = `${result.stdout}${result.stderr}`.replaceAll("\r\n", "\n");
		// SHOW_OUTPUT=1 prints what every run wrote.
		if (process.env.SHOW_OUTPUT) console.log(`$ ${shell} ${args.join(" ")}\n${out}`);
		return { status: result.status, timedOut: result.error?.code === "ETIMEDOUT", out };
	};
	return {
		site, oldCommit, old, run,
		newCommit: kind === "git" && release ? git(origin, "rev-parse", "HEAD") : "",
		head: () => git(site, "rev-parse", "HEAD"),
		state: () => JSON.parse(readFileSync(path.join(fake, "state.json"), "utf8")),
		calls: () => readFileSync(path.join(fake, "calls.log"), "utf8").split("\n").filter(Boolean),
		recorded: key => (readFileSync(path.join(site, ".vibeplace-version"), "utf8").match(new RegExp(`^${key}=(.*)$`, "m")) ?? [])[1],
		backups: () => (existsSync(path.join(site, "backups")) ? readdirSync(path.join(site, "backups")) : []),
		breakRemote: () => rmSync(origin, { recursive: true, force: true })
	};
}

// Calls that change the machine. Questions (info, version, inspect, ps) are not in it.
const CHANGES = /^compose (--profile \S+ )*(build|up|run|exec|stop|rm|down)\b|^image (tag|rm)\b/;
const changes = site => site.calls().filter(call => CHANGES.test(call));
const position = (calls, pattern) => calls.findIndex(call => pattern.test(call));
const UPGRADE = { "server/prisma/migrations/0002_second/migration.sql": "" };

for (const shell of ["sh", "ps"]) {
	const skip = shell === "ps" && !windows ? "vibeplace.ps1 is for Windows" : false;
	const cmd = shell === "sh" ? "./vibeplace.sh" : "vibeplace.cmd";

	describe(`update (${shell === "sh" ? "vibeplace.sh" : "vibeplace.ps1"})`, { skip }, () => {
		test("--check shows the versions and the new entries, and changes nothing", () => {
			const site = makeSite();
			const { status, out } = site.run(shell, ["update", "--check"]);
			assert.equal(status, 0, out);
			assert.match(out, new RegExp(`Installed: 1\\.0 \\(${site.oldCommit.slice(0, 7)}\\)`));
			assert.match(out, new RegExp(`Newest: +1\\.1 \\(${site.newCommit.slice(0, 7)}\\)`));
			assert.match(out, /## 1\.1\n\n- A brush that paints stars\./);
			assert.doesNotMatch(out, /The first version/);
			assert.match(out, new RegExp(`Nothing was changed\\. To install it: +${cmd.replace(".", "\\.")} update`));
			assert.equal(site.head(), site.oldCommit);
			assert.deepEqual(changes(site), []);
			assert.deepEqual(site.backups(), []);
			assert.equal(site.recorded("version"), "1.0");
			assert.equal(existsSync(path.join(site.site, ".vibeplace-undo")), false);
		});

		test("--check with nothing new says so", () => {
			const site = makeSite({ release: false });
			const { status, out } = site.run(shell, ["update", "--check"]);
			assert.equal(status, 0, out);
			assert.match(out, /You have the newest version\. Nothing was changed\./);
			assert.deepEqual(changes(site), []);
		});

		test("update with nothing new stops before the backup", () => {
			const site = makeSite({ release: false });
			const { status, out } = site.run(shell, ["update"]);
			assert.equal(status, 0, out);
			assert.match(out, /You have the newest version/);
			assert.deepEqual(changes(site), []);
		});

		test("a run without a terminal does not ask: backup, new files, build, upgrade, start", () => {
			const site = makeSite({ files: UPGRADE });
			const { status, out, timedOut } = site.run(shell, ["update"]);
			assert.equal(timedOut, false, out);
			assert.equal(status, 0, out);
			assert.doesNotMatch(out, /Update now\?/);
			assert.match(out, /- A brush that paints stars\./);
			assert.match(out, /Updated to 1\.1/);
			const calls = site.calls();
			const backup = position(calls, /mariadb-dump/);
			const build = position(calls, /^compose build/);
			assert.ok(backup >= 0 && build > backup, "the backup comes before the build");
			assert.ok(position(calls, /setup\.js/) > build, "the database upgrade comes after the build");
			assert.equal(site.head(), site.newCommit);
			assert.equal(site.backups().length, 1);
			assert.equal(site.state().running, `good:${site.newCommit.slice(0, 7)}`);
			assert.equal(site.state().images["vibeplace-app:previous"], site.old);
			assert.equal(site.state().migrations, 2);
			assert.equal(site.recorded("version"), "1.1");
			assert.equal(site.recorded("commit"), site.newCommit);
		});

		test("--yes, --defaults and VIBEPLACE_ANSWERS skip the question", () => {
			for (const [args, extra] of [[["--yes"], {}], [["--defaults"], {}], [[], { VIBEPLACE_ANSWERS: "{}" }]]) {
				const site = makeSite();
				const { status, out } = site.run(shell, ["update", ...args], { input: "", extra: { VIBEPLACE_ASK: "1", ...extra } });
				assert.equal(status, 0, out);
				assert.doesNotMatch(out, /Update now\?/);
				assert.equal(site.head(), site.newCommit);
			}
		});

		test("the question: no changes nothing, yes updates", () => {
			const no = makeSite();
			let result = no.run(shell, ["update"], { input: "n\n", extra: { VIBEPLACE_ASK: "1" } });
			assert.equal(result.status, 0, result.out);
			assert.match(result.out, /The update makes a backup first/);
			assert.match(result.out, /Nothing was changed\./);
			assert.equal(no.head(), no.oldCommit);
			assert.deepEqual(changes(no), []);

			const yes = makeSite();
			result = yes.run(shell, ["update"], { input: "y\n", extra: { VIBEPLACE_ASK: "1" } });
			assert.equal(result.status, 0, result.out);
			assert.equal(yes.head(), yes.newCommit);
		});

		test("a new version that does not start: the previous one comes back", () => {
			const site = makeSite({ files: { "server/UNHEALTHY": "" } });
			const { status, out, timedOut } = site.run(shell, ["update"]);
			assert.equal(timedOut, false, out);
			assert.notEqual(status, 0, out);
			assert.match(out, /The update did not work\. Going back to 1\.0/);
			assert.match(out, /1\.0 \(\w{7}\) is running again\./);
			assert.match(out, new RegExp(`Backup made before the update: backups[\\\\/]${site.backups()[0]}`));
			assert.equal(site.head(), site.oldCommit);
			assert.equal(existsSync(path.join(site.site, "server/UNHEALTHY")), false);
			assert.equal(site.state().images["vibeplace-app:local"], site.old);
			assert.equal(site.state().running, site.old);
			assert.equal(site.recorded("version"), "1.0");
		});

		test("a new version that does not start after a database upgrade: nothing is put back, the way back is named", () => {
			const site = makeSite({ files: { "server/UNHEALTHY": "", ...UPGRADE } });
			let { status, out } = site.run(shell, ["update"]);
			assert.notEqual(status, 0, out);
			assert.match(out, /the database was already upgraded/);
			assert.match(out, /The previous version was not put back/);
			assert.match(out, new RegExp(`Backup made before the update: backups[\\\\/]${site.backups()[0]}`));
			assert.match(out, new RegExp(`${cmd.replace(".", "\\.")} update --undo`));
			assert.equal(site.head(), site.newCommit, "the code stays on the new version");
			assert.equal(site.state().migrations, 2);
			assert.equal(site.state().restores ?? 0, 0);
			assert.equal(site.recorded("version"), "1.0");

			// The offered command asks before it replaces data...
			({ status, out } = site.run(shell, ["update", "--undo"], { input: "no\n" }));
			assert.notEqual(status, 0, out);
			// Windows PowerShell does not print the prompt when the answer comes from a pipe.
			if (shell === "sh") assert.match(out, /Type RESTORE to continue/);
			assert.match(out, /Nothing was changed\./);
			assert.equal(site.head(), site.newCommit);
			assert.equal(site.state().restores ?? 0, 0);

			// ...and then brings back the code, the image and the backup.
			({ status, out } = site.run(shell, ["update", "--undo"], { input: "RESTORE\n" }));
			assert.equal(status, 0, out);
			assert.match(out, /1\.0 \(\w{7}\) is running again\./);
			assert.equal(site.head(), site.oldCommit);
			assert.equal(site.state().running, site.old);
			assert.equal(site.state().migrations, 1);
			assert.equal(site.state().restores, 1);
		});

		test("a database upgrade that stops half-way: the code is not put back over it", () => {
			const site = makeSite({ files: { "server/prisma/migrations/0002_second/FAILS": "" } });
			const { status, out } = site.run(shell, ["update"]);
			assert.notEqual(status, 0, out);
			assert.match(out, /the database was already upgraded/);
			assert.match(out, /update --undo/);
			assert.equal(site.head(), site.newCommit);
			assert.equal(site.state().running, site.old, "the site was not restarted");
		});

		test("a build that fails: the files go back and the site is not touched", () => {
			const site = makeSite({ files: { "server/BUILD_FAILS": "" } });
			const { status, out } = site.run(shell, ["update"]);
			assert.notEqual(status, 0, out);
			assert.match(out, /Your site was not touched: it still runs 1\.0/);
			assert.equal(site.head(), site.oldCommit);
			assert.equal(site.state().running, site.old);
			assert.equal(site.state().images["vibeplace-app:local"], site.old);
			assert.equal(position(site.calls(), /^compose up -d$/), -1);
			assert.equal(position(site.calls(), /setup\.js/), -1);
		});

		test("--undo after a good update without a database upgrade keeps the data", () => {
			const site = makeSite();
			assert.equal(site.run(shell, ["update"]).status, 0);
			const { status, out } = site.run(shell, ["update", "--undo"]);
			assert.equal(status, 0, out);
			assert.match(out, /did not change the database/);
			assert.equal(site.head(), site.oldCommit);
			assert.equal(site.state().running, site.old);
			assert.equal(site.state().restores ?? 0, 0);
			assert.equal(site.recorded("version"), "1.0");
			const again = site.run(shell, ["update", "--undo"]);
			assert.notEqual(again.status, 0);
			assert.match(again.out, /There is no update to go back from/);
		});

		test("a copy with commits of its own is refused before anything changes", () => {
			const site = makeSite();
			put(site.site, "mine.txt", "mine");
			git(site.site, "add", "--all");
			git(site.site, "commit", "--quiet", "-m", "mine");
			const mine = site.head();
			const { status, out } = site.run(shell, ["update"]);
			assert.notEqual(status, 0, out);
			assert.match(out, /changes of its own/);
			assert.equal(site.head(), mine);
			assert.deepEqual(changes(site), []);
		});

		test("no connection: nothing is changed", () => {
			const site = makeSite();
			site.breakRemote();
			const { status, out } = site.run(shell, ["update"]);
			assert.notEqual(status, 0, out);
			assert.match(out, /Could not look for a new version\. Nothing was changed\./);
			assert.deepEqual(changes(site), []);
		});

		test("a ZIP copy: --check explains the manual step", () => {
			const site = makeSite({ kind: "zip", release: false });
			const { status, out } = site.run(shell, ["update", "--check"]);
			assert.equal(status, 0, out);
			assert.match(out, /Installed: 1\.0\n/);
			assert.match(out, /This folder holds the same version\./);
			assert.match(out, /download the new ZIP, unzip it over this folder/);
			assert.deepEqual(changes(site), []);
		});

		test("a ZIP copy with a newer version unzipped over it: shown, then installed", () => {
			const site = makeSite({ kind: "zip" });
			let { status, out } = site.run(shell, ["update", "--check"]);
			assert.equal(status, 0, out);
			assert.match(out, /In folder: 1\.1/);
			assert.match(out, /- A brush that paints stars\./);
			assert.deepEqual(changes(site), []);

			({ status, out } = site.run(shell, ["update"]));
			assert.equal(status, 0, out);
			assert.equal(site.state().running, "good:folder");
			assert.equal(site.recorded("version"), "1.1");
		});

		test("a ZIP copy whose new version does not start: the previous image runs again", () => {
			const site = makeSite({ kind: "zip", files: { "server/UNHEALTHY": "" } });
			const { status, out } = site.run(shell, ["update"]);
			assert.notEqual(status, 0, out);
			assert.match(out, /1\.0 is running again\./);
			assert.equal(site.state().running, site.old);
			assert.equal(site.recorded("version"), "1.0");
		});

		test("a site installed before versions were recorded", () => {
			const site = makeSite({ recorded: false });
			const { status, out } = site.run(shell, ["update", "--check"]);
			assert.equal(status, 0, out);
			assert.match(out, /Installed: 1\.0 \(/);
			assert.match(out, /- A brush that paints stars\./);
			assert.doesNotMatch(out, /The first version/);
		});
	});
}
