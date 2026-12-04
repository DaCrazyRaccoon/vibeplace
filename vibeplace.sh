#!/usr/bin/env bash
# vibeplace: day-to-day commands for Linux and macOS. Run ./vibeplace.sh help.
set -euo pipefail
cd "$(dirname "$0")"

ROLES="user moderator global_moderator admin"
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
	command -v docker >/dev/null 2>&1 || fail "Docker is not installed. See docs/install-linux.md."
	docker info >/dev/null 2>&1 || fail "Docker is installed but not running, or this user may not use it. See docs/troubleshooting.md."
	docker compose version >/dev/null 2>&1 || fail "The Docker Compose plugin is missing. See docs/install-linux.md."
}

need_settings() {
	[ -f .env ] && [ -f app.env ] || fail "Not set up yet. Run ./install.sh first."
}

setting() { sed -n "s/^$1=//p" .env | tail -n 1 | sed 's/^"//; s/"$//'; }

wizard() {
	local tty=(-i)
	[ -t 0 ] && tty=(-it)
	local force=0
	[ "$COLOR" = 1 ] && force=1
	docker run --rm "${tty[@]}" -u "$(id -u):$(id -g)" -e VIBEPLACE_ANSWERS -e VIBEPLACE_STEP -e NO_COLOR -e FORCE_COLOR="$force" \
		-v "$PWD":/work -w /work \
		"$NODE_IMAGE" node installer/wizard.mjs "$@"
}

db_sql() {
	docker compose exec -T db sh -c 'MYSQL_PWD=$MARIADB_ROOT_PASSWORD exec mariadb -uroot vibeplace -N -B' <<<"$1"
}

site_url() { sed -n 's/^EXTERNAL_URL=//p' app.env | tail -n 1 | sed 's/^"//; s/"$//'; }

site_healthy() {
	[ "$(docker inspect -f '{{.State.Health.Status}}' "$(docker compose ps -q app)" 2>/dev/null)" = healthy ]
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
	fail "The site did not start. Run ./vibeplace.sh logs to see why."
}

cmd_build() { say "Building vibeplace (the first time takes 5 to 15 minutes)"; docker compose build app share; }

cmd_migrate() {
	say "Preparing the database"
	docker compose up -d db
	docker compose run --rm tools node dist/scripts/setup.js --yes
}

cmd_start() { need_settings; docker compose up -d; wait_healthy; printf 'Open '; paint 36 "$(site_url)"; printf '\n'; }

cmd_install() {
	VIBEPLACE_STEP=1/4 wizard "$@"
	STEPS=4
	STEP=1
	cmd_build
	cmd_migrate
	say "Starting the site"
	docker compose up -d
	wait_healthy
	STEPS=0
	box "vibeplace is running" "$(site_url)"
	printf '\nOpen the address and create your account. Then make yourself an admin:\n\n    '
	paint 33 './vibeplace.sh promote YOUR_NAME admin'
	printf '\n\nMore: README.md and the docs folder.\n'
}

cmd_update() {
	need_settings
	if [ -d .git ]; then say "Downloading the new version"; git pull --ff-only; fi
	cmd_backup
	cmd_build
	cmd_migrate
	docker compose up -d
	wait_healthy
	say "Updated."
}

cmd_backup() {
	need_settings
	local stamp dir
	stamp=$(date -u +%Y-%m-%d_%H%M%S)
	dir="backups/$stamp"
	mkdir -p "$dir"
	chmod 700 backups "$dir"
	say "Backup to $dir"
	docker compose up -d db
	docker compose exec -T db sh -c 'MYSQL_PWD=$MARIADB_ROOT_PASSWORD exec mariadb-dump -uroot --single-transaction --quick --routines vibeplace' < /dev/null | gzip > "$dir/database.sql.gz"
	docker compose run --rm --no-deps -T tools tar -C /archive -cf - . < /dev/null > "$dir/archive.tar"
	docker compose run --rm --no-deps -T --user root tools tar -C /shares -cf - . < /dev/null > "$dir/shares.tar"
	cp .env app.env "$dir/"
	chmod 600 "$dir"/*
	echo "Done: $(du -sh "$dir" | cut -f1). The folder holds your secret keys: keep it private."
}

cmd_restore() {
	need_settings
	local dir=${1:-}
	[ -n "$dir" ] && [ -f "$dir/database.sql.gz" ] || fail "Usage: ./vibeplace.sh restore backups/<folder>"
	printf 'This REPLACES the current database and archive with %s.\nType RESTORE to continue: ' "$dir"
	read -r answer
	[ "$answer" = RESTORE ] || fail "Nothing was changed."
	docker compose stop app
	docker compose up -d db
	gunzip -c "$dir/database.sql.gz" | docker compose exec -T db sh -c 'MYSQL_PWD=$MARIADB_ROOT_PASSWORD exec mariadb -uroot vibeplace'
	if [ -f "$dir/archive.tar" ]; then
		docker compose run --rm --no-deps -T tools sh -c 'find /archive -mindepth 1 -delete; tar -C /archive -xf -' < "$dir/archive.tar"
	fi
	if [ -f "$dir/shares.tar" ]; then
		docker compose run --rm --no-deps -T --user root tools sh -c 'find /shares -mindepth 1 -delete; tar -C /shares -xf -; chown -R node:node /shares' < "$dir/shares.tar"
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
	db_sql "UPDATE User SET role='$role' WHERE $match;"
	echo "$name is now: $role"
}

cmd_staff() { need_settings; db_sql "SELECT CONCAT(role, '  ', name) FROM User WHERE role IN ('moderator','global_moderator','admin') ORDER BY role, name;"; }

cmd_uninstall() {
	printf 'This DELETES the site: database, archive and settings. Backups in ./backups stay.\nType DELETE to continue: '
	read -r answer
	[ "$answer" = DELETE ] || fail "Nothing was changed."
	docker compose --profile http --profile https --profile tunnel --profile tools down --volumes --remove-orphans
	docker image rm vibeplace-app:local vibeplace-share:local >/dev/null 2>&1 || true
	rm -f .env app.env
	echo "Removed. Delete this folder to remove the files too."
}

usage() {
	cat <<'EOF'
Usage: ./vibeplace.sh <command>

  start | stop | restart     run or stop the site
  status                     what is running
  logs                       follow the server log (Ctrl+C to leave)
  setup                      ask the setup questions again, then: restart
  rebuild                    build again after a name or logo change, then restart
  update                     new version: backup, build, database upgrade, restart
  backup                     save database, archive, share codes and settings to ./backups
  restore <folder>           put a backup back
  promote <name> <role>      roles: user, moderator, global_moderator, admin
  staff                      list moderators and admins
  regions                    download city names for the regional leaderboards
  run <command...>           run a command in the server image (operator scripts)
  uninstall                  delete the site and its data
EOF
}

need_docker
command=${1:-help}
[ $# -gt 0 ] && shift
case "$command" in
	install) cmd_install "$@" ;;
	setup) wizard "$@"; echo "Run ./vibeplace.sh restart to use the new settings." ;;
	start) cmd_start ;;
	stop) need_settings; docker compose stop ;;
	restart) need_settings; docker compose up -d --force-recreate; wait_healthy ;;
	status) docker compose ps ;;
	logs) docker compose logs -f --tail 100 app ;;
	rebuild) need_settings; cmd_build; docker compose up -d; wait_healthy ;;
	update) cmd_update ;;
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
