#!/bin/sh
# Starts the game server. First it brings the database up to this server's version, so a
# server that was built for another instance, or started without vibeplace.sh, never runs
# against a database that misses its newest tables and columns. vibeplace.sh does the same
# upgrade before a start and takes a backup first; this is the safety net behind it.
if ! HOME=/tmp npx prisma migrate status >/dev/null 2>&1; then
	echo "[vibeplace] The database is older than this server: upgrading it"
	if HOME=/tmp npx prisma migrate deploy; then
		echo "[vibeplace] The database is up to date"
	else
		echo "[vibeplace] The database upgrade failed. Parts of the site will not work until it is fixed: see docs/troubleshooting.md"
	fi
fi
exec node dist/src/index.js
