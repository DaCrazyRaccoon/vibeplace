#!/usr/bin/env bash
# vibeplace: day-to-day commands for Linux and macOS. Run ./vibeplace.sh help.
set -euo pipefail
cd "$(dirname "$0")"

ROLES="user moderator global_moderator admin owner"
NODE_IMAGE=node:22-alpine

# Colours only on a terminal; NO_COLOR turns them off.
COLOR=0
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then COLOR=1; fi
paint() { if [ "$COLOR" = 1 ]; then printf '\033[%sm%s\033[0m' "$1" "$2"; else printf '%s' "$2"; fi; }

# A step header. During install the steps are numbered ([2/4] ...).
STEPS=0
STEP=0
say() {
	local label="$*"
	if [ "$STEPS" -gt 0 ]; then
		STEP=$((STEP + 1))
		label="[$STEP/$STEPS] $label"
	fi
	printf '\n'; paint '1;36' '==>'; printf ' '; paint 1 "$label"; printf '\n'
}
ok() { paint 32 'ok'; printf ' %s\n' "$*"; }
warn() { paint 33 '!!'; printf ' %s\n' "$*"; }

# Ctrl+C: say that nothing is lost instead of a build error.
trap 'printf "\n"; warn "Stopped by you. Nothing is lost: run the same command again and it continues."; exit 130' INT

# A problem the person can act on: what happened, why, what to do, and a code
# that docs/troubleshooting.md lists.   die CODE "what" "why" "fix"
die() {
	{
		printf '\n'; paint '1;31' "xx $2"; printf '\n'
		printf '   Why:  %s\n   Fix:  %s\n   Code: %s  (docs/troubleshooting.md, "Error codes")\n' "$3" "$4" "$1"
	} >&2
	exit 1
}
fail() { paint 31 "$*" >&2; printf '\n' >&2; exit 1; }

# A green frame around a title and the site address.
box() {
	local title="$1" url="$2" width=${#1} bar
	[ ${#2} -gt "$width" ] && width=${#2}
	bar=$(printf '%*s' $((width + 4)) '' | tr ' ' '-')
	printf '\n'
	paint 32 "+$bar+"; printf '\n'
	paint 32 '|'; printf '  '; paint '1;32' "$title"; printf '%*s  ' $((width - ${#title})) ''; paint 32 '|'; printf '\n'
	paint 32 '|'; printf '  '; paint 36 "$url"; printf '%*s  ' $((width - ${#url})) ''; paint 32 '|'; printf '\n'
	paint 32 "+$bar+"; printf '\n'
}

need_docker() {
	command -v docker >/dev/null 2>&1 || die VP-DOCKER-MISSING "Docker is not installed." \
		"vibeplace runs inside Docker." "Run ./install.sh (it offers to install Docker on Ubuntu and Debian), or follow docs/install-linux.md."
	local out engine compose
	if ! out=$(docker info 2>&1); then
		case "$out" in
			*"permission denied"*) die VP-DOCKER-PERMISSION "Your user may not use Docker yet." \
				"Docker only lets members of the docker group talk to it." \
				"Run:  sudo usermod -aG docker ${USER:-$(id -un)}   then sign out and in again (or restart), and run this again." ;;
			*) die VP-DOCKER-STOPPED "Docker is installed but not running." \
				"The Docker service did not answer." "Start it with:  sudo systemctl start docker   (macOS: open Docker Desktop and wait until it is running)." ;;
		esac
	fi
	docker compose version >/dev/null 2>&1 || die VP-COMPOSE-MISSING "The Docker Compose plugin (version 2) is missing." \
		"This Docker was installed without it; vibeplace starts its parts with Compose." \
		"$(if dpkg -s docker.io >/dev/null 2>&1; then echo 'Run:  sudo apt-get install docker-compose-v2'; else echo 'On Ubuntu or Debian run:  sudo apt-get install docker-compose-plugin'; fi)   then run this again."
	engine=$(docker version --format '{{.Server.Version}}' 2>/dev/null || echo 0)
	compose=$(docker compose version --short 2>/dev/null || echo 0)
	compose=${compose#v}
	[ "${engine%%.*}" -ge 20 ] 2>/dev/null || die VP-DOCKER-OLD "Docker $engine is too old." \
		"vibeplace needs Docker 20.10 or newer." "Update Docker: https://docs.docker.com/engine/install/"
	[ "${compose%%.*}" -ge 2 ] 2>/dev/null || die VP-DOCKER-OLD "Docker Compose $compose is too old." \
		"vibeplace needs Compose 2 or newer." "Update Docker: https://docs.docker.com/engine/install/"
	[ "$(docker info --format '{{.OSType}}' 2>/dev/null)" = linux ] || die VP-WINDOWS-CONTAINERS "Docker is set to Windows containers." \
		"vibeplace is made of Linux containers." "Switch Docker Desktop to Linux containers."
}

# Files the build needs. A broken download or a half-extracted archive stops here.
REQUIRED_FILES="compose.yml docker/Dockerfile docker/share.Dockerfile docker/Caddyfile installer/wizard.mjs share/server.mjs server/package.json server/prisma/schema.prisma web/package.json web/index.html"
need_files() {
	local file missing=""
	for file in $REQUIRED_FILES; do [ -f "$file" ] || missing="$missing $file"; done
	[ -z "$missing" ] || die VP-FILES "This copy of vibeplace is incomplete." \
		"These files are missing:$missing. The download or the extraction did not finish." "Download vibeplace again and extract the whole archive."
}

project() { local name=""; [ -f .env ] && name=$(setting COMPOSE_PROJECT_NAME); echo "${name:-vibeplace}"; }

# Checks before an install. Nothing is changed yet.
# A site made from another folder that still exists is another copy. A folder that
# is gone means this one was moved or renamed: that is fine.
one_copy() {
	local other
	other=$(docker ps -a --filter "label=com.docker.compose.project=$(project)" --format '{{.Label "com.docker.compose.project.working_dir"}}' | head -n 1)
	if [ -n "$other" ] && [ "$other" != "$PWD" ] && [ "$other" != "$(pwd -P)" ] && [ -d "$other" ]; then
		die VP-OTHER-FOLDER "vibeplace is already installed from another folder." \
			"A site made from $other is on this machine, and two copies cannot share one name." \
			"Use that folder. To move here instead: run ./vibeplace.sh uninstall there first (make a backup before)."
	fi
}

preflight() {
	need_files
	local name memory free root
	name=$(project)
	one_copy
	if [ ! -f .env ] && docker volume inspect "${name}_db-data" >/dev/null 2>&1; then
		die VP-SETTINGS-LOST "A database of an earlier install exists, but its settings are gone." \
			"The file .env held the database password. Without it the old database cannot be opened." \
			"Put .env and app.env back (every backup folder has them). To throw the old data away: ./vibeplace.sh uninstall, then install again."
	fi
	if [ -f .env ]; then ok "An install was found in this folder. Your earlier answers are the defaults, and your data is kept."; fi
	memory=$(docker info --format '{{.MemTotal}}' 2>/dev/null || echo 0)
	if [ "$memory" -gt 0 ] 2>/dev/null && [ "$memory" -lt 1900000000 ]; then
		warn "Docker has less than 2 GB of memory. The build may stop with \"Killed\" (docs/troubleshooting.md)."
	fi
	root=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null || true)
	free=$(df -Pk "${root:-/}" 2>/dev/null | awk 'NR==2 {print $4}' || true)
	if [ -n "$free" ] && [ "$free" -lt 4000000 ] 2>/dev/null; then
		warn "Less than 4 GB of free disk space. The build needs about 3 GB."
	fi
}

# The ports the site will listen on must be free, unless the site itself holds them.
check_ports() {
	local ports port
	[ -z "$(docker ps -q --filter "name=^$(project)-front")" ] || return 0
	case "$(setting COMPOSE_PROFILES)" in
		*https*) ports="80 443" ;;
		*) ports=$(setting HTTP_PORT) ;;
	esac
	for port in $ports; do
		if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
			die VP-PORT "Port $port is already in use." \
				"Another program on this machine listens on that port." "Stop that program, or run ./vibeplace.sh setup and pick another port."
		fi
	done
}

need_settings() {
	[ -f .env ] && [ -f app.env ] || fail "Not set up yet. Run ./install.sh first."
}

setting() { sed -n "s/^$1=//p" .env | tail -n 1 | sed 's/^"//; s/"$//'; }

wizard() {
	if ! docker image inspect "$NODE_IMAGE" >/dev/null 2>&1; then
		docker pull "$NODE_IMAGE" || die VP-NETWORK "Could not download from Docker Hub." \
			"The machine did not reach the internet, or Docker Hub limits downloads from your address for a while." "Check the connection and run this again. If it says \"too many requests\", wait an hour."
	fi
	local tty=(-i)
	[ -t 0 ] && tty=(-it)
	local force=0
	[ "$COLOR" = 1 ] && force=1
	local status=0
	docker run --rm "${tty[@]}" -u "$(id -u):$(id -g)" -e VIBEPLACE_ANSWERS -e VIBEPLACE_STEP -e NO_COLOR -e FORCE_COLOR="$force" \
		-v "$PWD":/work -w /work \
		"$NODE_IMAGE" node installer/wizard.mjs "$@" || status=$?
	case "$status" in
		0) ;;
		130) printf '\n'; warn "Setup was cancelled. Nothing was changed."; exit 130 ;;
		*) die VP-SETUP "The setup questions did not finish." "See the line above." "Run this again. If the folder is read-only, move vibeplace to a folder you may write to." ;;
	esac
}

db_sql() {
	docker compose exec -T db sh -c 'MYSQL_PWD=$MARIADB_ROOT_PASSWORD exec mariadb -uroot vibeplace -N -B' <<<"$1"
}

site_url() { sed -n 's/^EXTERNAL_URL=//p' app.env | tail -n 1 | sed 's/^"//; s/"$//'; }

site_healthy() {
	[ "$(docker inspect -f '{{.State.Health.Status}}' "$(docker compose ps -q app)" 2>/dev/null)" = healthy ]
}

# How long a start may take, in seconds.
START_WAIT=${VIBEPLACE_START_WAIT:-180}

# Waits until the site answers. When it does not: the last log lines, and status 1.
site_ready() {
	local i
	if [ "$COLOR" = 1 ]; then
		# A spinner that walks through the logo colours; the site is checked every 3 seconds.
		local frames='|/-\' colors=(95 35 94 34 96 36)
		for i in $(seq 0 $((START_WAIT * 4 - 1))); do
			if [ $((i % 12)) -eq 0 ] && site_healthy; then
				printf '\r\033[K'; ok "The site is ready."
				return 0
			fi
			printf '\r\033[%sm%s\033[0m Waiting for the site to start' "${colors[$((i / 2 % 6))]}" "${frames:$((i % 4)):1}"
			sleep 0.25
		done
		printf '\r\033[K'
	else
		printf 'Waiting for the site to start'
		for i in $(seq 1 $((START_WAIT / 3))); do
			if site_healthy; then
				printf ' ready.\n'
				return 0
			fi
			printf '.'
			sleep 3
		done
		printf '\n'
	fi
	printf '\nLast lines of the server log:\n' >&2
	docker compose logs --tail 12 --no-log-prefix app >&2 2>&1 || true
	return 1
}

wait_healthy() {
	site_ready && return 0
	die VP-START "The site did not start within 3 minutes." \
		"The server did not report ready. The log lines above usually name the reason." "Run ./vibeplace.sh logs for the full log, fix what it names, then ./vibeplace.sh start."
}

# After a failed build: find the usual causes without asking the person to read the build output.
diagnose_build() {
	local free memory probe
	# The disk first: on a full disk every other check fails too.
	probe=$(docker run --rm "$NODE_IMAGE" df -Pk / 2>&1) || true
	free=$(printf '%s\n' "$probe" | awk 'NR==2 {print $4}')
	if printf '%s' "$probe" | grep -qi 'no space left' || { [ -n "$free" ] && [ "$free" -lt 1500000 ] 2>/dev/null; }; then
		die VP-DISK "The disk is full." "Docker has less than 1.5 GB left; the build needs about 3 GB." \
			"Free some space (docker system prune removes unused Docker data), then run this again."
	fi
	if ! docker run --rm "$NODE_IMAGE" wget -q -T 10 -O /dev/null https://registry.npmjs.org/ >/dev/null 2>&1; then
		die VP-NETWORK "The build could not download what it needs." \
			"The internet connection dropped, or a firewall blocks Docker." "Check the connection and run this again: it continues where it stopped."
	fi
	memory=$(docker info --format '{{.MemTotal}}' 2>/dev/null || echo 0)
	if [ "$memory" -gt 0 ] 2>/dev/null && [ "$memory" -lt 1900000000 ]; then
		die VP-MEMORY "The build ran out of memory." "Docker has less than 2 GB of memory." \
			"Close other programs or add swap (docs/troubleshooting.md), then run this again."
	fi
	die VP-BUILD "The build stopped." "The lines above name the step that failed (look for ERROR)." \
		"Run this again: it continues where it stopped. If it stops at the same step, see docs/troubleshooting.md."
}

cmd_build() {
	say "Building vibeplace (the first time takes 5 to 15 minutes)"
	docker compose build app share || diagnose_build
}

# True when nobody has an account: the database holds nothing worth keeping.
database_unused() {
	local out
	if out=$(db_sql "SELECT COUNT(*) FROM User WHERE id > 0;" 2>&1); then [ "$out" = 0 ]; return; fi
	case "$out" in *"doesn't exist"*) return 0 ;; *) return 1 ;; esac
}

run_migrations() { docker compose run --rm tools node dist/scripts/setup.js --yes 2>&1 | tee "$1"; }

cmd_migrate() {
	say "Preparing the database"
	local log
	log=$(mktemp)
	docker compose up -d db || die VP-DATABASE "The database did not start." "See the lines above." "Run:  docker compose logs db   and fix what it names."
	if run_migrations "$log"; then rm -f "$log"; return 0; fi
	if grep -q 'P3009\|failed migrations' "$log" && database_unused; then
		warn "An earlier install stopped while the database was being created. Nobody has an account yet, so the database is created again from empty."
		docker compose rm -sf db >/dev/null 2>&1 || true
		docker volume rm "$(project)_db-data" >/dev/null
		docker compose up -d db
		if run_migrations "$log"; then rm -f "$log"; return 0; fi
	fi
	local text
	text=$(cat "$log"); rm -f "$log"
	case "$text" in
		*P3009* | *"failed migrations"*) die VP-DATABASE-UPGRADE "The database upgrade stopped half-way." \
			"An earlier upgrade step failed, and the database takes no new steps until that is settled. The data of your players is still there." \
			"Put the last backup back (./vibeplace.sh restore backups/<folder>), then run the update again. Help: docs/troubleshooting.md." ;;
		*P1000* | *"Access denied for user"*) die VP-DATABASE-PASSWORD "The database refused the password." \
			"The passwords in .env are not the ones this database was created with: the file was replaced or edited." \
			"Put the original .env back (every backup folder has it). For a site without data: ./vibeplace.sh uninstall, then install again." ;;
		*P1001* | *"Can't reach database"*) die VP-DATABASE "The database did not answer." \
			"It is still starting, or it stopped." "Wait a minute and run this again. If it repeats: docker compose logs db" ;;
		*) die VP-DATABASE "Preparing the database failed." "The lines above show the error." "Run this again. If it repeats, see docs/troubleshooting.md." ;;
	esac
}

# Starts every part and waits until the site answers.
# Every way of reaching the site, to address containers of a way that is not chosen now.
ALL_WAYS=(--profile http --profile https --profile tunnel)

# After setup changed how the site is reached: remove the containers of the old way.
drop_unused() {
	local profiles unused=()
	profiles=",$(setting COMPOSE_PROFILES),"
	case "$profiles" in *,http,*) ;; *) unused+=(front) ;; esac
	case "$profiles" in *,https,*) ;; *) unused+=(front-https) ;; esac
	case "$profiles" in *,tunnel,*) ;; *) unused+=(cloudflared) ;; esac
	[ ${#unused[@]} -eq 0 ] || docker compose "${ALL_WAYS[@]}" rm -sf "${unused[@]}" >/dev/null 2>&1 || true
}

# What a running site still needs from the person before others can open it.
access_notes() {
	case ",$(setting COMPOSE_PROFILES)," in
		*,tunnel,*)
			[ -n "$(setting TUNNEL_TOKEN)" ] || warn "No tunnel token yet: nobody can reach the site. Add TUNNEL_TOKEN to .env (docs/cloudflare-tunnel.md), then: ./vibeplace.sh restart" ;;
		*,https,*)
			printf 'The first visit can take a minute while the certificate is made. A certificate error means the\n'
			printf 'domain does not point to this machine yet, or ports 80 and 443 are closed (docs/troubleshooting.md).\n' ;;
	esac
}

start_stack() {
	local log
	log=$(mktemp)
	if ! docker compose up -d 2>&1 | tee "$log"; then
		# A front container whose port was refused would start without its port next time.
		docker compose "${ALL_WAYS[@]}" rm -sf front front-https >/dev/null 2>&1 || true
		if grep -qi 'port is already allocated\|address already in use\|ports are not available' "$log"; then
			rm -f "$log"
			die VP-PORT "A port the site needs is already in use." "Another program on this machine listens on it (the line above names the port)." \
				"Stop that program, or run ./vibeplace.sh setup and pick another port."
		fi
		rm -f "$log"
		die VP-START "The site could not be started." "The lines above show what Docker refused." "Fix what they name, then run ./vibeplace.sh start."
	fi
	rm -f "$log"
	wait_healthy
	access_notes
}

cmd_start() { need_settings; one_copy; drop_unused; check_ports; start_stack; printf 'Open '; paint 36 "$(site_url)"; printf '\n'; }
cmd_stop() { need_settings; docker compose "${ALL_WAYS[@]}" stop; ok "Stopped. Your data is kept. Start again with ./vibeplace.sh start"; }
cmd_restart() { need_settings; one_copy; drop_unused; docker compose up -d --force-recreate; wait_healthy; access_notes; }

cmd_install() {
	preflight
	VIBEPLACE_STEP=1/4 wizard "$@"
	drop_unused
	check_ports
	STEPS=4
	STEP=1
	cmd_build
	cmd_migrate
	say "Starting the site"
	start_stack
	STEPS=0
	box "vibeplace is running" "$(site_url)"
	printf '\nOpen the address and create your account. Then make yourself the owner:\n\n    '
	paint 33 './vibeplace.sh promote YOUR_NAME owner'
	printf '\n\nMore: README.md and the docs folder.\n'
	record_version
	offer_regions "$@"
}

# City names (GeoNames) feed the regional leaderboards and the region shown under the map.
# They are an optional download, so the install asks once and never on an unattended run.
offer_regions() {
	local answer=""
	case " $* " in *" --defaults "*) answer=skip ;; esac
	[ -n "${VIBEPLACE_ANSWERS:-}" ] && answer=skip
	{ [ -t 0 ] && [ -t 1 ]; } || answer=skip
	if [ -z "$answer" ]; then
		printf '\nDownload city names for the regional leaderboards now? It asks which size next. (y/N) '
		read -r answer || answer=""
	fi
	case "$answer" in
		y | Y | yes | Yes | YES)
			docker compose run --rm tools npx tsx scripts/setup.ts || warn "City names were not added. Try again with ./vibeplace.sh regions"
			;;
		*)
			printf '\nCity names for the regional leaderboards are not installed. Add them any time:\n\n    '
			paint 33 './vibeplace.sh regions'
			printf '\n'
			;;
	esac
}

# ---- Updating -------------------------------------------------------------------------------
# .vibeplace-version  the version that is installed (version=, commit=)
# .vibeplace-undo     what the last update replaced (backup=, commit=, version=, migrated=)
# The images of the version before are kept as vibeplace-app:previous and vibeplace-share:previous.
VERSION_FILE=.vibeplace-version
UNDO_FILE=.vibeplace-undo
SAVED_IMAGES="vibeplace-app vibeplace-share"
ZIP_HOWTO="This copy was not made with Git, so it cannot look for a new version itself. To get one: download the new ZIP, unzip it over this folder (your settings, logo and backups stay), then run ./vibeplace.sh update."

state() { if [ -f "$1" ]; then sed -n "s/^$2=//p" "$1" | tail -n 1; fi; }
is_git_copy() { [ -e .git ] && command -v git >/dev/null 2>&1; }

# CHANGELOG.md: one "## <version>" heading per release, newest first.
changelog_top() { awk '{ sub(/\r$/, "") } /^## / { print substr($0, 4); exit }' <<<"$1"; }
# The releases of changelog $1 that are newer than version $2 (all of them when $2 is not in it).
changelog_news() { awk -v have="$2" '{ sub(/\r$/, "") } /^## / { if (substr($0, 4) == have) exit; show = 1 } show' <<<"$1"; }
folder_version() { local text=""; if [ -f CHANGELOG.md ]; then text=$(cat CHANGELOG.md); fi; changelog_top "$text"; }

# "2026-12-06 (192ea8c)", or what to call a version nobody recorded.
version_label() {
	local label=${1:-}
	if [ -n "${2:-}" ]; then label="${label:+$label }(${2:0:7})"; fi
	echo "${label:-${3:-not recorded}}"
}

record_version() {
	local commit=""
	if is_git_copy; then commit=$(git rev-parse HEAD 2>/dev/null || true); fi
	printf 'version=%s\ncommit=%s\n' "$(folder_version)" "$commit" > "$VERSION_FILE"
}

# How many upgrade steps the database has taken. Empty when it cannot be read.
migration_count() { db_sql "SELECT COUNT(*) FROM _prisma_migrations;" 2>/dev/null | tr -d '[:space:]' || true; }

# A yes or no question. No question on an unattended run (the same test as offer_regions): the answer is yes.
# VIBEPLACE_ASK=1 asks even when the input is not a terminal (the tests use it).
confirmed() {
	local skip=$1 question=$2 answer=""
	{ [ -t 0 ] && [ -t 1 ]; } || [ -n "${VIBEPLACE_ASK:-}" ] || answer=y
	[ "$skip" = 1 ] && answer=y
	[ -n "${VIBEPLACE_ANSWERS:-}" ] && answer=y
	if [ -z "$answer" ]; then
		printf '%s (y/N) ' "$question"
		read -r answer || answer=""
	fi
	case "$answer" in y | Y | yes | Yes | YES) return 0 ;; *) return 1 ;; esac
}

UPDATE_PHASE=""
UPDATE_BACKUP=""
UPDATE_FROM_COMMIT=""
UPDATE_FROM_VERSION=""
MIGRATIONS_BEFORE=""
write_undo() {
	printf 'backup=%s\ncommit=%s\nversion=%s\nmigrated=%s\n' "$UPDATE_BACKUP" "$UPDATE_FROM_COMMIT" "$UPDATE_FROM_VERSION" "$1" > "$UNDO_FILE"
}

# The code and the images of the version in .vibeplace-undo come back. Data is not touched.
previous_code() {
	local commit name saved=1
	commit=$(state "$UNDO_FILE" commit)
	if is_git_copy && [ -n "$commit" ] && [ "$(git rev-parse HEAD)" != "$commit" ]; then
		# --keep moves the files the update changed and leaves your own edits alone.
		git reset --keep --quiet "$commit" || return 1
	fi
	for name in $SAVED_IMAGES; do
		if docker image inspect "$name:previous" >/dev/null 2>&1; then
			docker image tag "$name:previous" "$name:local" || return 1
		else
			saved=0
		fi
	done
	if [ "$saved" = 0 ]; then
		is_git_copy || return 1
		say "Building the previous version again"
		docker compose build app share || return 1
	fi
}

# Runs when an update stops for any reason after the backup.
update_stopped() {
	local status=$?
	trap - EXIT
	[ "$status" -ne 0 ] || return 0
	set +e
	local migrated=no after old
	old=$(version_label "$UPDATE_FROM_VERSION" "$UPDATE_FROM_COMMIT" "the previous version")
	case "$UPDATE_PHASE" in
		migrate | start)
			after=$(migration_count)
			{ [ -n "$after" ] && [ "$after" = "$MIGRATIONS_BEFORE" ]; } || migrated=yes ;;
	esac
	printf '\n'
	if [ "$migrated" = yes ]; then
		write_undo yes
		warn "The update did not work, and the database was already upgraded."
		printf 'The previous version was not put back: older code may not work with the upgraded database.\n'
		printf 'Backup made before the update: %s\n' "$UPDATE_BACKUP"
		printf 'To go back to %s with that backup (what was painted since is lost):\n\n    ' "$old"
		paint 33 './vibeplace.sh update --undo'
		printf '\n\nOr fix what the lines above name and run ./vibeplace.sh update again.\n'
		exit "$status"
	fi
	warn "The update did not work. Going back to $old."
	if ! previous_code; then
		warn "The files of $old could not be put back. Help: docs/updating.md, \"When an update fails\"."
	elif [ "$UPDATE_PHASE" != start ]; then
		ok "Your site was not touched: it still runs $old."
	elif docker compose up -d && site_ready; then
		ok "$old is running again."
	else
		warn "$old did not start either. Run ./vibeplace.sh logs to see why."
	fi
	rm -f "$UNDO_FILE"
	printf 'Backup made before the update: %s\n' "$UPDATE_BACKUP"
	exit "$status"
}

update_undo() {
	local skip=$1 backup commit version migrated old answer
	[ -f "$UNDO_FILE" ] || fail "There is no update to go back from. Nothing was changed."
	backup=$(state "$UNDO_FILE" backup)
	commit=$(state "$UNDO_FILE" commit)
	version=$(state "$UNDO_FILE" version)
	migrated=$(state "$UNDO_FILE" migrated)
	old=$(version_label "$version" "$commit" "the previous version")
	say "Going back to $old"
	if [ "$migrated" = no ]; then
		printf 'The last update did not change the database, so your data stays as it is.\n'
		confirmed "$skip" "Go back now?" || fail "Nothing was changed."
	else
		[ -f "$backup/database.sql.gz" ] || fail "The backup of the last update ($backup) is missing, and the database was upgraded since. Nothing was changed. Help: docs/updating.md."
		printf 'The last update upgraded the database, so the backup made before it is put back too:\n\n    %s\n\n' "$backup"
		printf 'This REPLACES the current database, archive and share codes. What was painted since is lost.\nType RESTORE to continue: '
		read -r answer || answer=""
		[ "$answer" = RESTORE ] || fail "Nothing was changed."
	fi
	previous_code || fail "The files of $old could not be put back. Nothing else was changed. Help: docs/updating.md."
	if [ "$migrated" != no ]; then restore_data "$backup"; fi
	docker compose up -d || fail "The site could not be started. Run ./vibeplace.sh logs to see why."
	wait_healthy
	printf 'version=%s\ncommit=%s\n' "$version" "$commit" > "$VERSION_FILE"
	rm -f "$UNDO_FILE"
	ok "$old is running again."
	is_git_copy || printf 'This folder still holds the files of the newer version.\n'
}

cmd_update() {
	need_settings
	local check=0 skip=0 undo=0 arg
	for arg in "$@"; do
		case "$arg" in
			--check) check=1 ;;
			--yes | -y | --defaults) skip=1 ;;
			--undo) undo=1 ;;
			*) fail "Usage: ./vibeplace.sh update [--check | --undo] [--yes]" ;;
		esac
	done
	if [ "$undo" = 1 ]; then update_undo "$skip"; return 0; fi

	say "Looking for a new version"
	local have_version have_commit head="" target="" new_log="" new_version news same=0 name
	have_version=$(state "$VERSION_FILE" version)
	have_commit=$(state "$VERSION_FILE" commit)
	if is_git_copy; then
		head=$(git rev-parse HEAD) || fail "Git could not read this folder. Nothing was changed."
		git fetch --quiet || fail "Could not look for a new version. Nothing was changed. Check the internet connection and try again."
		target=$(git rev-parse --verify --quiet '@{upstream}') || fail "This Git copy does not follow a branch, so there is nothing to compare it with. Nothing was changed. See docs/updating.md."
		if git merge-base --is-ancestor "$target" "$head"; then
			target=$head
		elif ! git merge-base --is-ancestor "$head" "$target"; then
			fail "This copy has changes of its own that the new version does not include. Nothing was changed. See docs/updating.md, \"You changed the code\"."
		fi
		new_log=$(git show "$target:CHANGELOG.md" 2>/dev/null || true)
		# No record yet (installed before updates kept one): what is checked out is what runs.
		if [ -z "$have_commit" ]; then
			have_commit=$head
			[ -n "$have_version" ] || have_version=$(folder_version)
		fi
		[ "$target" != "$have_commit" ] || same=1
	else
		if [ -f CHANGELOG.md ]; then new_log=$(cat CHANGELOG.md); fi
	fi
	new_version=$(changelog_top "$new_log")
	news=$(changelog_news "$new_log" "$have_version")
	if ! is_git_copy && [ -n "$have_version" ] && [ "$have_version" = "$new_version" ]; then same=1; fi

	printf 'Installed: %s\n' "$(version_label "$have_version" "$have_commit")"
	if [ "$same" = 1 ] && is_git_copy; then
		ok "You have the newest version. Nothing was changed."
		return 0
	fi
	if [ "$same" = 1 ]; then
		printf 'This folder holds the same version.\n\n%s\n' "$ZIP_HOWTO"
		[ "$check" = 0 ] || return 0
		printf '\n'
		confirmed "$skip" "Build and restart this version again?" || { echo "Nothing was changed."; return 0; }
	else
		if is_git_copy; then
			printf 'Newest:    %s\n' "$(version_label "$new_version" "$target")"
		else
			printf 'In folder: %s\n' "$(version_label "$new_version" "")"
		fi
		printf '\nWhat is new:\n\n%s\n\n' "${news:-(The changelog has no entry for it.)}"
		if [ "$check" = 1 ]; then
			printf 'Nothing was changed. To install it:  ./vibeplace.sh update\n'
			return 0
		fi
		printf 'The update makes a backup first. The site is down for a few seconds when it restarts.\n'
		confirmed "$skip" "Update now?" || { echo "Nothing was changed."; return 0; }
	fi

	# The backup comes before anything changes.
	cmd_backup
	UPDATE_BACKUP=$LAST_BACKUP
	UPDATE_FROM_COMMIT=$head
	UPDATE_FROM_VERSION=$have_version
	MIGRATIONS_BEFORE=$(migration_count)
	for name in $SAVED_IMAGES; do
		if docker image inspect "$name:local" >/dev/null 2>&1; then docker image tag "$name:local" "$name:previous" || true; fi
	done
	write_undo unknown
	UPDATE_PHASE=files
	trap update_stopped EXIT
	if is_git_copy && [ "$target" != "$head" ]; then
		say "Getting the new files"
		git merge --ff-only --quiet "$target" || fail "Git could not put the new files in place. If you edited files here, see docs/updating.md."
	fi
	need_files
	UPDATE_PHASE=build
	cmd_build
	UPDATE_PHASE=migrate
	cmd_migrate
	UPDATE_PHASE=start
	say "Starting the new version"
	docker compose up -d || fail "The new version could not be started."
	site_ready || exit 1
	trap - EXIT
	if [ -n "$MIGRATIONS_BEFORE" ] && [ "$(migration_count)" = "$MIGRATIONS_BEFORE" ]; then write_undo no; else write_undo yes; fi
	record_version
	say "Updated to $(version_label "$new_version" "$(state "$VERSION_FILE" commit)" "the new version")."
	printf 'To go back to the version before:  ./vibeplace.sh update --undo\n'
}

backup_failed() { fail "The backup did not finish (the lines above say why). Nothing else was done."; }

LAST_BACKUP=""
cmd_backup() {
	need_settings
	local stamp dir
	stamp=$(date -u +%Y-%m-%d_%H%M%S)
	dir="backups/$stamp"
	mkdir -p "$dir"
	chmod 700 backups "$dir"
	say "Backup to $dir"
	docker compose up -d db || backup_failed
	docker compose exec -T db sh -c 'MYSQL_PWD=$MARIADB_ROOT_PASSWORD exec mariadb-dump -uroot --single-transaction --quick --routines vibeplace' < /dev/null | gzip > "$dir/database.sql.gz" || backup_failed
	docker compose run --rm --no-deps -T tools tar -C /archive -cf - . < /dev/null > "$dir/archive.tar" || backup_failed
	docker compose run --rm --no-deps -T --user root tools tar -C /shares -cf - . < /dev/null > "$dir/shares.tar" || backup_failed
	cp .env app.env "$dir/"
	chmod 600 "$dir"/*
	LAST_BACKUP=$dir
	echo "Done: $(du -sh "$dir" | cut -f1). The folder holds your secret keys: keep it private."
}

cmd_restore() {
	need_settings
	local dir=${1:-}
	[ -n "$dir" ] && [ -f "$dir/database.sql.gz" ] || fail "Usage: ./vibeplace.sh restore backups/<folder>"
	printf 'This REPLACES the current database and archive with %s.\nType RESTORE to continue: ' "$dir"
	read -r answer
	[ "$answer" = RESTORE ] || fail "Nothing was changed."
	restore_data "$dir"
	echo "The settings files of the backup are in $dir (.env, app.env). Copy them back if the keys changed."
	cmd_start
}

# Puts the database, the archive and the share codes of a backup folder back. The site is stopped first.
restore_data() {
	local dir=$1
	docker compose stop app
	docker compose up -d db
	gunzip -c "$dir/database.sql.gz" | docker compose exec -T db sh -c 'MYSQL_PWD=$MARIADB_ROOT_PASSWORD exec mariadb -uroot vibeplace'
	if [ -f "$dir/archive.tar" ]; then
		docker compose run --rm --no-deps -T tools sh -c 'find /archive -mindepth 1 -delete; tar -C /archive -xf -' < "$dir/archive.tar"
	fi
	if [ -f "$dir/shares.tar" ]; then
		docker compose run --rm --no-deps -T --user root tools sh -c 'find /shares -mindepth 1 -delete; tar -C /shares -xf -; chown -R node:node /shares' < "$dir/shares.tar"
	fi
}

cmd_promote() {
	need_settings
	local name=${1:-} role=${2:-}
	case " $ROLES " in *" $role "*) ;; *) fail "Usage: ./vibeplace.sh promote <player name> <role>   Roles: $ROLES" ;; esac
	[ -n "$name" ] || fail "Usage: ./vibeplace.sh promote <player name> <role>"
	local encoded match found
	encoded=$(printf '%s' "$name" | base64 | tr -d '\n')
	match="id > 0 AND CAST(name AS BINARY) = FROM_BASE64('$encoded')"
	found=$(db_sql "SELECT COUNT(*) FROM User WHERE $match;")
	[ "$found" = 1 ] || fail "No player is named \"$name\". Names are case-sensitive; check the name on the site."
	# One owner at a time: the role is given here only, never on the site.
	if [ "$role" = owner ]; then
		local current
		current=$(db_sql "SELECT name FROM User WHERE role='owner' AND NOT ($match) LIMIT 1;")
		[ -z "$current" ] || fail "$current is the owner, and there is one owner at a time. First: ./vibeplace.sh promote $current admin"
	fi
	db_sql "UPDATE User SET role='$role' WHERE $match;"
	echo "$name is now: $role"
}

cmd_staff() { need_settings; db_sql "SELECT CONCAT(role, '  ', name) FROM User WHERE role IN ('moderator','global_moderator','admin','owner') ORDER BY FIELD(role,'owner','admin','global_moderator','moderator'), name;"; }

cmd_uninstall() {
	printf 'This DELETES the site: database, archive and settings. Backups in ./backups stay.\nType DELETE to continue: '
	read -r answer
	[ "$answer" = DELETE ] || fail "Nothing was changed."
	docker compose --profile http --profile https --profile tunnel --profile tools down --volumes --remove-orphans
	docker image rm vibeplace-app:local vibeplace-share:local >/dev/null 2>&1 || true
	rm -f .env app.env
	echo "Removed. Delete this folder to remove the files too."
}

# A numbered menu: ./vibeplace.sh with no command on a terminal.
cmd_menu() {
	local choice
	while true; do
		printf '\n'; paint '1;36' 'vibeplace'; printf '  '
		if [ -f app.env ]; then paint 36 "$(site_url)"; else printf 'not installed yet: run ./install.sh'; fi
		printf '\n\n'
		printf '  1. Start the site\n  2. Stop the site\n  3. Restart\n  4. What is running\n  5. Back up\n  6. Update to a new version\n  7. Watch the server log (Ctrl+C to leave)\n  8. All commands\n  0. Leave\n\n'
		printf 'Type a number: '
		read -r choice || return 0
		case "$choice" in
			1) (cmd_start) || true ;;
			2) (cmd_stop) || true ;;
			3) (cmd_restart) || true ;;
			4) docker compose ps || true ;;
			5) (cmd_backup) || true ;;
			6) (cmd_update) || true ;;
			7) (trap 'exit 0' INT; docker compose logs -f --tail 100 app) || true ;;
			8) usage ;;
			0 | q | "") return 0 ;;
			*) warn "Type a number from 0 to 8." ;;
		esac
	done
}

usage() {
	cat <<'EOF'
Usage: ./vibeplace.sh <command>      (no command: a menu)

  start | stop | restart     run or stop the site
  status                     what is running
  logs                       follow the server log (Ctrl+C to leave)
  setup                      ask the setup questions again, then: restart
  rebuild                    build again after a name or logo change, then restart
  update                     new version: shows what is new, asks, then backup, build, restart
  update --check             only show what is new
  update --undo              go back to the version before the last update
  backup                     save database, archive, share codes and settings to ./backups
  restore <folder>           put a backup back
  promote <name> <role>      roles: user, moderator, global_moderator, admin, owner
  staff                      list the owner, admins and moderators
  regions                    download city names for the regional leaderboards
  run <command...>           run a command in the server image (operator scripts)
  uninstall                  delete the site and its data
EOF
}

command=${1:-}
[ $# -gt 0 ] && shift
if [ -z "$command" ]; then
	if [ -t 0 ] && [ -t 1 ]; then command=menu; else command=help; fi
fi
case "$command" in help | -h | --help) usage; exit 0 ;; esac
need_docker
case "$command" in
	menu) cmd_menu ;;
	install) cmd_install "$@" ;;
	setup) wizard "$@"; echo "Run ./vibeplace.sh restart to use the new settings." ;;
	start) cmd_start ;;
	stop) cmd_stop ;;
	restart) cmd_restart ;;
	status) docker compose ps ;;
	logs) docker compose logs -f --tail 100 app ;;
	rebuild) need_settings; need_files; cmd_build; docker compose up -d; wait_healthy ;;
	update) cmd_update "$@" ;;
	backup) cmd_backup ;;
	restore) cmd_restore "$@" ;;
	promote) cmd_promote "$@" ;;
	staff) cmd_staff ;;
	regions) need_settings; docker compose up -d db; docker compose run --rm tools npx tsx scripts/setup.ts ;;
	run) need_settings; docker compose run --rm tools "$@" ;;
	uninstall) cmd_uninstall ;;
	help | -h | --help) usage ;;
	*) usage; exit 1 ;;
esac
