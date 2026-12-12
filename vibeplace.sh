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

# ---- instances ---------------------------------------------------------
# One machine can hold several instances (docs/instances.md). The default one keeps
# its files in this folder (.env, app.env, backups/), as a single install always did.
# A named one keeps them in instances/<name>/ and has its own Compose project, so
# its containers, network, volumes and images carry its name.
INSTANCE=default
ENV_FILE=.env
APP_FILE=app.env
BACKUP_DIR=backups
NAME_ARG=""
DC=()
DC_TEXT="docker compose"
ALL=0
NAME_RULE="Use lowercase letters, digits and dashes, at most 32 characters, with a letter or digit first and last."

valid_name() {
	local pattern='^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$'
	[[ "$1" =~ $pattern ]] && [ "$1" != default ] && [ "$1" != all ]
}

# Every later command works on this instance.
select_instance() {
	INSTANCE=$1
	if [ "$INSTANCE" = default ]; then
		ENV_FILE=.env; APP_FILE=app.env; BACKUP_DIR=backups; NAME_ARG=""; DC=(); DC_TEXT="docker compose"
		unset BRAND_DIR SESSION_COOKIE_NAME
		STAMP_FILE=.prepared
		return 0
	fi
	valid_name "$INSTANCE" || fail "\"$INSTANCE\" is not a valid instance name. $NAME_RULE"
	ENV_FILE=instances/$INSTANCE/.env
	APP_FILE=instances/$INSTANCE/app.env
	BACKUP_DIR=instances/$INSTANCE/backups
	STAMP_FILE=instances/$INSTANCE/.prepared
	NAME_ARG=" --name $INSTANCE"
	DC=(-p "vibeplace-$INSTANCE" --env-file "$ENV_FILE")
	DC_TEXT="docker compose -p vibeplace-$INSTANCE --env-file $ENV_FILE"
	# Its own logo folder and login cookie, also for an instance made before these existed
	# (its .env gets the two lines at the next setup).
	export BRAND_DIR=instances/$INSTANCE/branding SESSION_COOKIE_NAME=j-$INSTANCE
	[ ! -d "instances/$INSTANCE" ] || mkdir -p "$BRAND_DIR"
}

# Docker Compose for the chosen instance.
dc() { docker compose ${DC[@]+"${DC[@]}"} "$@"; }

# A command to show, for the chosen instance:  cmdline start  ->  ./vibeplace.sh start --name creative
cmdline() { printf './vibeplace.sh %s%s' "$*" "$NAME_ARG"; }

# Every instance that has settings, the default one first.
instance_names() {
	local dir
	[ -f .env ] && echo default
	for dir in instances/*/; do
		[ -f "${dir}.env" ] || continue
		dir=${dir%/}
		dir=${dir##*/}
		if valid_name "$dir"; then echo "$dir"; fi
	done
	return 0
}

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
REQUIRED_FILES="compose.yml docker/Dockerfile docker/share.Dockerfile docker/Caddyfile installer/wizard.mjs installer/instances.mjs share/server.mjs server/package.json server/prisma/schema.prisma web/package.json web/index.html"
need_files() {
	local file missing=""
	for file in $REQUIRED_FILES; do [ -f "$file" ] || missing="$missing $file"; done
	[ -z "$missing" ] || die VP-FILES "This copy of vibeplace is incomplete." \
		"These files are missing:$missing. The download or the extraction did not finish." "Download vibeplace again and extract the whole archive."
}

project() {
	local name=""
	if [ "$INSTANCE" != default ]; then echo "vibeplace-$INSTANCE"; return 0; fi
	[ -f .env ] && name=$(setting COMPOSE_PROJECT_NAME)
	echo "${name:-vibeplace}"
}

# The running container of one part (app, front, ...) of the chosen instance.
running() {
	docker ps -q --filter "label=com.docker.compose.project=$(project)" --filter "label=com.docker.compose.service=$1"
}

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
	if [ ! -f "$ENV_FILE" ] && docker volume inspect "${name}_db-data" >/dev/null 2>&1; then
		die VP-SETTINGS-LOST "A database of an earlier install exists, but its settings are gone." \
			"The file $ENV_FILE held the database password. Without it the old database cannot be opened." \
			"Put $ENV_FILE and $APP_FILE back (every backup folder has them). To throw the old data away: $(cmdline uninstall), then install again."
	fi
	if [ -f "$ENV_FILE" ]; then ok "An install was found in this folder. Your earlier answers are the defaults, and your data is kept."; fi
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

# The ports an instance publishes on the machine, from its .env file.
ports_of() {
	case "$(setting_in "$1" COMPOSE_PROFILES)" in
		*https*) echo "80 443" ;;
		*) setting_in "$1" HTTP_PORT ;;
	esac
}

# The ports the site will listen on must be free, unless the site itself holds them.
check_ports() {
	local ports port other theirs
	ports=$(ports_of "$ENV_FILE")
	# No other instance, running or stopped, may have the same port.
	for other in $(instance_names); do
		[ "$other" != "$INSTANCE" ] || continue
		if [ "$other" = default ]; then theirs=$(ports_of .env); else theirs=$(ports_of "instances/$other/.env"); fi
		for port in $ports; do
			case " $theirs " in
				*" $port "*) die VP-PORT "Port $port belongs to the instance \"$other\"." \
					"Two instances cannot listen on one port." "Run $(cmdline setup) and pick another port." ;;
			esac
		done
	done
	[ -z "$(running front)$(running front-https)" ] || return 0
	for port in $ports; do
		if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
			die VP-PORT "Port $port is already in use." \
				"Another program on this machine listens on that port." "Stop that program, or run $(cmdline setup) and pick another port."
		fi
	done
}

# Ports from 8080 up that a program on this machine holds. The setup wizard runs in a
# container and cannot look itself, so it gets this list and offers the first free port.
busy_ports() {
	local port found=""
	for port in $(seq 8080 8129); do
		if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then found="$found $port"; fi
	done
	echo "${found# }"
}

need_settings() {
	if [ -f "$ENV_FILE" ] && [ -f "$APP_FILE" ]; then return 0; fi
	[ "$INSTANCE" = default ] || fail "There is no instance named \"$INSTANCE\". See them with ./vibeplace.sh list, or make it with ./vibeplace.sh new $INSTANCE"
	fail "Not set up yet. Run ./install.sh first."
}

setting_in() {
	[ -f "$1" ] || return 0
	sed -n "s/^$2=//p" "$1" | tail -n 1 | sed 's/^"//; s/"$//'
}
setting() { setting_in "$ENV_FILE" "$1"; }

wizard() {
	if ! docker image inspect "$NODE_IMAGE" >/dev/null 2>&1; then
		docker pull "$NODE_IMAGE" || die VP-NETWORK "Could not download from Docker Hub." \
			"The machine did not reach the internet, or Docker Hub limits downloads from your address for a while." "Check the connection and run this again. If it says \"too many requests\", wait an hour."
	fi
	local tty=(-i)
	[ -t 0 ] && tty=(-it)
	local force=0
	[ "$COLOR" = 1 ] && force=1
	local status=0 who=()
	[ "$INSTANCE" = default ] || who=(--name "$INSTANCE")
	VIBEPLACE_BUSY_PORTS=$(busy_ports)
	export VIBEPLACE_BUSY_PORTS
	docker run --rm "${tty[@]}" -u "$(id -u):$(id -g)" -e VIBEPLACE_ANSWERS -e VIBEPLACE_STEP -e VIBEPLACE_BUSY_PORTS -e NO_COLOR -e FORCE_COLOR="$force" \
		-v "$PWD":/work -w /work \
		"$NODE_IMAGE" node installer/wizard.mjs ${who[@]+"${who[@]}"} "$@" || status=$?
	case "$status" in
		0) ;;
		130) printf '\n'; warn "Setup was cancelled. Nothing was changed."; exit 130 ;;
		*) die VP-SETUP "The setup questions did not finish." "See the line above." "Run this again. If the folder is read-only, move vibeplace to a folder you may write to." ;;
	esac
}

db_sql() {
	dc exec -T db sh -c 'MYSQL_PWD=$MARIADB_ROOT_PASSWORD exec mariadb -uroot vibeplace -N -B' <<<"$1"
}

site_url() { setting_in "$APP_FILE" EXTERNAL_URL; }

site_healthy() {
	[ "$(docker inspect -f '{{.State.Health.Status}}' "$(dc ps -q app)" 2>/dev/null)" = healthy ]
}

wait_healthy() {
	local i
	if [ "$COLOR" = 1 ]; then
		# A spinner that walks through the logo colours; the site is checked every 3 seconds.
		local frames='|/-\' colors=(95 35 94 34 96 36)
		for i in $(seq 0 719); do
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
		for i in $(seq 1 60); do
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
	dc logs --tail 12 --no-log-prefix app >&2 2>&1 || true
	die VP-START "The site did not start within 3 minutes." \
		"The server did not report ready. The log lines above usually name the reason." "Run $(cmdline logs) for the full log, fix what it names, then $(cmdline start)."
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
	dc build app share || diagnose_build
}

# True when nobody has an account: the database holds nothing worth keeping.
database_unused() {
	local out
	if out=$(db_sql "SELECT COUNT(*) FROM User WHERE id > 0;" 2>&1); then [ "$out" = 0 ]; return; fi
	case "$out" in *"doesn't exist"*) return 0 ;; *) return 1 ;; esac
}

# One server image serves every instance. Building it for one instance (new, update --name)
# leaves the others with a server newer than their database, and that server fails on the
# columns it misses. The stamp names the image an instance's database was last prepared for.
image_id() {
	local image
	image=$(setting APP_IMAGE)
	docker image inspect --format '{{.Id}}' "${image:-vibeplace-app:local}" 2>/dev/null || true
}
mark_prepared() { image_id > "$STAMP_FILE" 2>/dev/null || true; }

# Before a start: upgrade the database when the image is newer than the one it was prepared for.
catch_up() {
	local image
	image=$(image_id)
	[ -n "$image" ] || return 0
	[ "$(cat "$STAMP_FILE" 2>/dev/null || true)" != "$image" ] || return 0
	dc up -d db >/dev/null 2>&1 || true
	if dc run --rm -T tools npx prisma migrate status < /dev/null >/dev/null 2>&1; then mark_prepared; return 0; fi
	say "The server is newer than this database: upgrading the database first"
	database_unused || cmd_backup
	cmd_migrate
}

run_migrations() { dc run --rm tools node dist/scripts/setup.js --yes 2>&1 | tee "$1"; }

cmd_migrate() {
	say "Preparing the database"
	local log
	log=$(mktemp)
	dc up -d db || die VP-DATABASE "The database did not start." "See the lines above." "Run:  $DC_TEXT logs db   and fix what it names."
	# The server writes the event media as a normal user. A volume first used by an older image belongs to root.
	dc run --rm --no-deps -T --user root tools chown node:node /event-media >/dev/null 2>&1 || true
	if run_migrations "$log"; then rm -f "$log"; mark_prepared; return 0; fi
	if grep -q 'P3009\|failed migrations' "$log" && database_unused; then
		warn "An earlier install stopped while the database was being created. Nobody has an account yet, so the database is created again from empty."
		dc rm -sf db >/dev/null 2>&1 || true
		docker volume rm "$(project)_db-data" >/dev/null
		dc up -d db
		if run_migrations "$log"; then rm -f "$log"; mark_prepared; return 0; fi
	fi
	local text
	text=$(cat "$log"); rm -f "$log"
	case "$text" in
		*P3009* | *"failed migrations"*) die VP-DATABASE-UPGRADE "The database upgrade stopped half-way." \
			"An earlier upgrade step failed, and the database takes no new steps until that is settled. The data of your players is still there." \
			"Put the last backup back ($(cmdline restore) $BACKUP_DIR/<folder>), then run the update again. Help: docs/troubleshooting.md." ;;
		*P1000* | *"Access denied for user"*) die VP-DATABASE-PASSWORD "The database refused the password." \
			"The passwords in $ENV_FILE are not the ones this database was created with: the file was replaced or edited." \
			"Put the original $ENV_FILE back (every backup folder has it). For a site without data: $(cmdline uninstall), then install again." ;;
		*P1001* | *"Can't reach database"*) die VP-DATABASE "The database did not answer." \
			"It is still starting, or it stopped." "Wait a minute and run this again. If it repeats: $DC_TEXT logs db" ;;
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
	[ ${#unused[@]} -eq 0 ] || dc "${ALL_WAYS[@]}" rm -sf "${unused[@]}" >/dev/null 2>&1 || true
}

# What a running site still needs from the person before others can open it.
access_notes() {
	case ",$(setting COMPOSE_PROFILES)," in
		*,tunnel,*)
			[ -n "$(setting TUNNEL_TOKEN)" ] || warn "No tunnel token yet: nobody can reach the site. Add TUNNEL_TOKEN to $ENV_FILE (docs/cloudflare-tunnel.md), then: $(cmdline restart)" ;;
		*,https,*)
			printf 'The first visit can take a minute while the certificate is made. A certificate error means the\n'
			printf 'domain does not point to this machine yet, or ports 80 and 443 are closed (docs/troubleshooting.md).\n' ;;
	esac
}

start_stack() {
	local log
	log=$(mktemp)
	if ! dc up -d 2>&1 | tee "$log"; then
		# A front container whose port was refused would start without its port next time.
		dc "${ALL_WAYS[@]}" rm -sf front front-https >/dev/null 2>&1 || true
		if grep -qi 'port is already allocated\|address already in use\|ports are not available' "$log"; then
			rm -f "$log"
			die VP-PORT "A port the site needs is already in use." "Another program on this machine listens on it (the line above names the port)." \
				"Stop that program, or run $(cmdline setup) and pick another port."
		fi
		rm -f "$log"
		die VP-START "The site could not be started." "The lines above show what Docker refused." "Fix what they name, then run $(cmdline start)."
	fi
	rm -f "$log"
	wait_healthy
	access_notes
}

cmd_start() { need_settings; one_copy; drop_unused; check_ports; catch_up; start_stack; printf 'Open '; paint 36 "$(site_url)"; printf '\n'; }
cmd_stop() { need_settings; dc "${ALL_WAYS[@]}" stop; ok "Stopped. Your data is kept. Start again with $(cmdline start)"; }
cmd_restart() { need_settings; one_copy; drop_unused; check_ports; catch_up; dc up -d --force-recreate; wait_healthy; access_notes; }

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
	paint 33 "./vibeplace.sh promote$NAME_ARG YOUR_NAME owner"
	printf '\n\nMore: README.md and the docs folder.\n'
	offer_regions "$@"
}

# Another instance next to the ones that exist: its own rules, data and port.
cmd_new() {
	local name=$INSTANCE
	if [ "$name" = default ]; then
		{ [ -t 0 ] && [ -t 1 ]; } || fail "Usage: ./vibeplace.sh new <name>   $NAME_RULE"
		printf 'Name of the new instance, for example creative: '
		read -r name || name=""
		valid_name "$name" || fail "\"$name\" is not a valid instance name. $NAME_RULE"
		select_instance "$name"
	fi
	[ ! -f "$ENV_FILE" ] || fail "An instance named \"$INSTANCE\" already exists. Pick another name. To finish an install that stopped: $(cmdline install)"
	cmd_install --new "$@"
}

# Name, status, port and address of every instance.
cmd_list() {
	local names name state ports
	names=$(instance_names)
	if [ -z "$names" ]; then echo "No instance yet. Run ./install.sh first."; return 0; fi
	printf '%-22s %-8s %-8s %s\n' NAME STATUS PORT ADDRESS
	for name in $names; do
		select_instance "$name"
		if [ -n "$(running app)" ]; then state=running; else state=stopped; fi
		ports=$(ports_of "$ENV_FILE")
		printf '%-22s %-8s %-8s %s\n' "$name" "$state" "${ports// /,}" "$(site_url)"
	done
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
			dc run --rm tools npx tsx scripts/setup.ts || warn "City names were not added. Try again with $(cmdline regions)"
			;;
		*)
			printf '\nCity names for the regional leaderboards are not installed. Add them any time:\n\n    '
			paint 33 "$(cmdline regions)"
			printf '\n'
			;;
	esac
}

# One instance: backup, build, database upgrade, restart. The build reuses every step
# that an earlier build made, so with several instances only the first one takes long.
update_one() {
	need_settings
	cmd_backup
	cmd_build
	cmd_migrate
	dc up -d
	wait_healthy
	if [ "$INSTANCE" = default ]; then say "Updated."; else say "Updated the instance \"$INSTANCE\"."; fi
}

cmd_update() {
	local names="" name status failed=""
	if [ "$ALL" = 1 ]; then
		names=$(instance_names)
		[ -n "$names" ] || fail "Not set up yet. Run ./install.sh first."
	else
		need_settings
	fi
	if [ -d .git ]; then
		say "Downloading the new version"
		git pull --ff-only || fail "Could not download the new version. Nothing was changed. If you edited files here, see docs/updating.md."
	fi
	need_files
	if [ "$ALL" != 1 ]; then update_one; return 0; fi
	for name in $names; do
		say "Instance \"$name\""
		# In its own shell: a problem with one instance does not stop the next one.
		set +e
		(set -e; select_instance "$name"; update_one)
		status=$?
		set -e
		[ "$status" != 130 ] || exit 130
		[ "$status" = 0 ] || failed="$failed $name"
	done
	[ -z "$failed" ] || fail "Not updated:$failed. The lines above say why. Try each one again: ./vibeplace.sh update <name>"
	say "Every instance is updated."
}

cmd_backup() {
	need_settings
	local stamp dir
	stamp=$(date -u +%Y-%m-%d_%H%M%S)
	dir="$BACKUP_DIR/$stamp"
	mkdir -p "$dir"
	chmod 700 "$BACKUP_DIR" "$dir"
	say "Backup to $dir"
	dc up -d db
	dc exec -T db sh -c 'MYSQL_PWD=$MARIADB_ROOT_PASSWORD exec mariadb-dump -uroot --single-transaction --quick --routines vibeplace' < /dev/null | gzip > "$dir/database.sql.gz"
	dc run --rm --no-deps -T tools tar -C /archive -cf - . < /dev/null > "$dir/archive.tar"
	dc run --rm --no-deps -T --user root tools tar -C /event-media -cf - . < /dev/null > "$dir/event-media.tar"
	dc run --rm --no-deps -T --user root tools tar -C /shares -cf - . < /dev/null > "$dir/shares.tar"
	cp "$ENV_FILE" "$APP_FILE" "$dir/"
	chmod 600 "$dir"/* "$dir"/.env
	echo "Done: $(du -sh "$dir" | cut -f1). The folder holds your secret keys: keep it private."
}

cmd_restore() {
	need_settings
	local dir=${1:-} owner=""
	[ -n "$dir" ] && [ -f "$dir/database.sql.gz" ] || fail "Usage: $(cmdline restore) $BACKUP_DIR/<folder>"
	# A backup from the folder of another instance is most likely a slip.
	case "${dir#./}" in
		instances/*/backups/*) owner=${dir#./}; owner=${owner#instances/}; owner=${owner%%/*} ;;
		backups/*) owner=default ;;
	esac
	if [ -n "$owner" ] && [ "$owner" != "$INSTANCE" ]; then
		fail "That backup belongs to the instance \"$owner\", and this command works on \"$INSTANCE\". Run: ./vibeplace.sh restore --name $owner $dir   To use it here anyway, copy the folder to $BACKUP_DIR first."
	fi
	if [ "$INSTANCE" = default ]; then
		printf 'This REPLACES the current database and archive with %s.\n' "$dir"
	else
		printf 'This REPLACES the database and archive of the instance "%s" with %s.\n' "$INSTANCE" "$dir"
	fi
	printf 'Type RESTORE to continue: '
	read -r answer
	[ "$answer" = RESTORE ] || fail "Nothing was changed."
	dc stop app
	dc up -d db
	gunzip -c "$dir/database.sql.gz" | dc exec -T db sh -c 'MYSQL_PWD=$MARIADB_ROOT_PASSWORD exec mariadb -uroot vibeplace'
	if [ -f "$dir/archive.tar" ]; then
		dc run --rm --no-deps -T tools sh -c 'find /archive -mindepth 1 -delete; tar -C /archive -xf -' < "$dir/archive.tar"
	fi
	if [ -f "$dir/event-media.tar" ]; then
		dc run --rm --no-deps -T --user root tools sh -c 'find /event-media -mindepth 1 -delete; tar -C /event-media -xf -; chown -R node:node /event-media' < "$dir/event-media.tar"
	fi
	if [ -f "$dir/shares.tar" ]; then
		dc run --rm --no-deps -T --user root tools sh -c 'find /shares -mindepth 1 -delete; tar -C /shares -xf -; chown -R node:node /shares' < "$dir/shares.tar"
	fi
	echo "The settings files of the backup are in $dir (.env, app.env). Copy them back if the keys changed."
	cmd_start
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

# Deletes the chosen instance and nothing else: every Docker call carries its project name.
cmd_uninstall() {
	local word=DELETE tag=local answer project ids
	project=$(project)
	if [ "$INSTANCE" = default ]; then
		printf 'This DELETES the site: database, archive and settings. Backups in ./backups stay.\n'
	else
		word=$INSTANCE
		tag=$INSTANCE
		[ -d "instances/$INSTANCE" ] || [ -n "$(docker ps -aq --filter "label=com.docker.compose.project=$project")" ] \
			|| fail "There is no instance named \"$INSTANCE\". See them with ./vibeplace.sh list"
		printf 'This DELETES the instance "%s": database, archive and settings. No other instance is touched.\nBackups in %s stay.\n' "$INSTANCE" "$BACKUP_DIR"
	fi
	# Asked on a terminal only, so a script that answers the next question still works.
	if [ -t 0 ] && [ -f "$ENV_FILE" ] && [ -f "$APP_FILE" ]; then
		printf 'Make a backup first? (Y/n) '
		read -r answer || answer=""
		case "$answer" in n | N | no | No | NO) ;; *) cmd_backup ;; esac
	fi
	printf 'Type %s to continue: ' "$word"
	read -r answer
	[ "$answer" = "$word" ] || fail "Nothing was changed."
	if [ "$INSTANCE" = default ] || { [ -f "$ENV_FILE" ] && [ -f "$APP_FILE" ]; }; then
		dc --profile http --profile https --profile tunnel --profile tools down --volumes --remove-orphans
	else
		# A settings file is gone, so Compose cannot read the stack: remove what carries the project label.
		ids=$(docker ps -aq --filter "label=com.docker.compose.project=$project")
		# shellcheck disable=SC2086
		[ -z "$ids" ] || docker rm -f $ids >/dev/null
		ids=$(docker volume ls -q --filter "label=com.docker.compose.project=$project")
		# shellcheck disable=SC2086
		[ -z "$ids" ] || docker volume rm $ids >/dev/null
		docker network rm "${project}_default" >/dev/null 2>&1 || true
	fi
	docker image rm "vibeplace-app:$tag" "vibeplace-share:$tag" >/dev/null 2>&1 || true
	rm -f "$ENV_FILE" "$APP_FILE" "$STAMP_FILE"
	if [ "$INSTANCE" = default ]; then
		echo "Removed. Delete this folder to remove the files too."
	else
		# A logo in the branding folder stays, like the backups.
		rmdir "instances/$INSTANCE/branding" 2>/dev/null || true
		rmdir "instances/$INSTANCE" 2>/dev/null || true
		echo "Removed the instance \"$INSTANCE\"."
	fi
}

# A numbered menu: ./vibeplace.sh with no command on a terminal.
cmd_menu() {
	local choice
	while true; do
		printf '\n'; paint '1;36' 'vibeplace'; printf '  '
		[ "$INSTANCE" = default ] || printf 'instance "%s"  ' "$INSTANCE"
		if [ -f "$APP_FILE" ]; then paint 36 "$(site_url)"; else printf 'not installed yet: run ./install.sh'; fi
		printf '\n\n'
		printf '  1. Start the site\n  2. Stop the site\n  3. Restart\n  4. What is running\n  5. Back up\n  6. Update to a new version\n  7. Watch the server log (Ctrl+C to leave)\n  8. All commands\n  9. List the instances\n  0. Leave\n\n'
		printf 'Type a number: '
		read -r choice || return 0
		case "$choice" in
			1) (cmd_start) || true ;;
			2) (cmd_stop) || true ;;
			3) (cmd_restart) || true ;;
			4) dc ps || true ;;
			5) (cmd_backup) || true ;;
			6) (cmd_update) || true ;;
			7) (trap 'exit 0' INT; dc logs -f --tail 100 app) || true ;;
			8) usage ;;
			9) (cmd_list) || true ;;
			0 | q | "") return 0 ;;
			*) warn "Type a number from 0 to 9." ;;
		esac
	done
}

usage() {
	cat <<'EOF'
Usage: ./vibeplace.sh <command> [instance]      (no command: a menu)

  start | stop | restart     run or stop the site
  status                     what is running
  logs                       follow the server log (Ctrl+C to leave)
  setup                      ask the setup questions again, then: restart
  rebuild                    build again after a name or logo change, then restart
  update                     new version: backup, build, database upgrade, restart
  backup                     save database, archive, event media, share codes and settings
  restore <folder>           put a backup back
  promote <name> <role>      roles: user, moderator, global_moderator, admin, owner
  staff                      list the owner, admins and moderators
  regions                    download city names for the regional leaderboards
  run <command...>           run a command in the server image (operator scripts)
  uninstall                  delete the site and its data

Several instances on one machine (docs/instances.md):

  new <name>                 make another instance: its own rules, data and port
  new <name> --from <other>  the same, starting from the settings of another instance
  list                       name, status, port and address of every instance
  update --all               update every instance, one after the other
  remove <name>              delete one instance and its data

Every command works on one instance. Name it after the command (start creative) or
with --name (promote --name creative Ann admin). Without a name: the first install.
EOF
}

command=${1:-}
[ $# -gt 0 ] && shift
if [ -z "$command" ]; then
	if [ -t 0 ] && [ -t 1 ]; then command=menu; else command=help; fi
fi
case "$command" in help | -h | --help) usage; exit 0 ;; esac

# The instance: --name <name> anywhere, or the first word after the commands listed below.
# After "run" only a leading --name counts: the rest belongs to the command that is run.
chosen=""
rest=()
if [ "$command" = run ]; then
	case "${1:-}" in
		--name) [ $# -ge 2 ] || fail "--name needs a name."; chosen=$2; shift 2 ;;
		--name=*) chosen=${1#--name=}; shift ;;
	esac
else
	while [ $# -gt 0 ]; do
		case "$1" in
			--name) [ $# -ge 2 ] || fail "--name needs a name."; chosen=$2; shift 2 ;;
			--name=*) chosen=${1#--name=}; shift ;;
			--all) ALL=1; shift ;;
			*) rest+=("$1"); shift ;;
		esac
	done
	set -- ${rest[@]+"${rest[@]}"}
	case "$command" in
		menu | install | new | setup | settings | start | stop | restart | status | logs | rebuild | update | backup | staff | regions | uninstall | remove)
			if [ -z "$chosen" ] && [ $# -gt 0 ] && [ "${1#-}" = "$1" ]; then chosen=$1; shift; fi ;;
	esac
fi
if [ "$ALL" = 1 ]; then
	{ [ "$command" = update ] && [ -z "$chosen" ]; } || fail "--all works with update only, and without an instance name:  ./vibeplace.sh update --all"
fi
[ "$command" != remove ] || [ -n "$chosen" ] || fail "Usage: ./vibeplace.sh remove <name>   See the names with ./vibeplace.sh list"
select_instance "${chosen:-default}"

need_docker
case "$command" in
	menu) cmd_menu ;;
	install) cmd_install "$@" ;;
	new) cmd_new "$@" ;;
	list) cmd_list ;;
	setup | settings)
		[ "$INSTANCE" = default ] || need_settings
		wizard "$@"
		echo "Run $(cmdline restart) to use the new settings." ;;
	start) cmd_start ;;
	stop) cmd_stop ;;
	restart) cmd_restart ;;
	status) dc ps ;;
	logs) dc logs -f --tail 100 app ;;
	rebuild) need_settings; need_files; cmd_build; catch_up; dc up -d; wait_healthy ;;
	update) cmd_update ;;
	backup) cmd_backup ;;
	restore) cmd_restore "$@" ;;
	promote) cmd_promote "$@" ;;
	staff) cmd_staff ;;
	regions) need_settings; dc up -d db; dc run --rm tools npx tsx scripts/setup.ts ;;
	run) need_settings; dc run --rm tools "$@" ;;
	uninstall | remove) cmd_uninstall ;;
	help | -h | --help) usage ;;
	*) usage; exit 1 ;;
esac
