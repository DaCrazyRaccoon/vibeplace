#!/usr/bin/env bash
# Maintainer tool: rebuilds server/ and web/ from the development repositories.
#
#   tools/sync-from-dev.sh <dev frontend repo> <upstream openplace clone>
#
# server/ = upstream openplace at UPSTREAM_COMMIT with openplace-backend-spa.patch applied.
# web/    = the app/ folder of the development repo.
# Both folders are replaced. Private hosts are swapped for placeholders (tools/private.local),
# and the run fails if a private word is still in the result.
set -euo pipefail

DEV=$(cd "${1:?path of the development frontend repo}" && pwd)
UPSTREAM=$(cd "${2:?path of a clone of github.com/openplaceteam/openplace}" && pwd)
UPSTREAM_COMMIT=8918adc
ROOT=$(cd "$(dirname "$0")/.." && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

[ -z "$(git -C "$DEV" status --porcelain)" ] || { echo "The development repo has uncommitted changes." >&2; exit 1; }

echo "server/: upstream $UPSTREAM_COMMIT + patch"
git clone -q --no-checkout -c core.autocrlf=false "$UPSTREAM" "$WORK/server"
git -C "$WORK/server" checkout -q "$UPSTREAM_COMMIT"
git -C "$WORK/server" apply --whitespace=nowarn "$DEV/openplace-backend-spa.patch"
rm -rf "$WORK/server/.git" "$WORK/server/frontend" "$WORK/server/frontend2" "$WORK/server/.husky" \
	"$WORK/server/docker-compose.yml" "$WORK/server/Caddyfile" "$WORK/server/ecosystem.config.cjs" \
	"$WORK/server/pnpm-lock.yaml" "$WORK/server/pnpm-workspace.yaml" "$WORK/server/banner.png" \
	"$WORK/server"/*NSSM*.cmd "$WORK/server/.github" "$WORK/server/.gitmodules" "$WORK/server/.lintstagedrc"

rm -rf "$WORK/server/translations"
cat > "$WORK/server/README.md" <<'README'
# vibeplace server

The game server and API: Node.js 22, TypeScript, tinyhttp, Prisma, MariaDB. It also serves the
built web app from `./frontend`.

It started from [openplace](https://github.com/openplaceteam/openplace) (Apache License 2.0).

- Install and run: the [README](../README.md) of the repository.
- Work on it: [docs/development.md](../docs/development.md).
- The API: [protocol.md](protocol.md) and [protocol-spa-patch.md](protocol-spa-patch.md).
- Every setting: [docs/configuration.md](../docs/configuration.md) and `.env.example`.
README

echo "web/: $DEV/app"
mkdir "$WORK/web"
git -C "$DEV" archive HEAD app | tar -x -C "$WORK/web" --strip-components=1

cat > "$WORK/web/README.md" <<'README'
# vibeplace web app

React 19, TypeScript, Vite, Tailwind CSS and MapLibre GL. It talks to the server through
`src/api`, or to an in-browser mock world in development.

- `npm run dev`: development server with the mock world (accounts `demo`, `moderator`, `admin`, `owner`, any password).
- `npm run build`: type check and production build into `dist/`.
- `npm run check`: lint, type checks and the tests.

More: [docs/development.md](../docs/development.md) and [docs/branding.md](../docs/branding.md).
README

# Private hosts and words stay out of this repository: tools/private.local (not in
# Git) sets SCRUB, a sed script that swaps the private share-service host for
# https://share.example.invalid (the Docker build replaces that placeholder), and
# PRIVATE_WORDS, an extended regular expression that must not match the result.
[ -f "$ROOT/tools/private.local" ] || { echo "tools/private.local is missing (see the comment above)." >&2; exit 1; }
. "$ROOT/tools/private.local"
find "$WORK/server" "$WORK/web" -type f -print0 | xargs -0 grep -lI . | while read -r file; do sed -i "$SCRUB" "$file"; done

# Nothing private may be left.
if grep -rnIiE "$PRIVATE_WORDS" "$WORK/server" "$WORK/web"; then
	echo "Private words found above. Add a SCRUB rule or fix the source." >&2
	exit 1
fi

# Fit the tests to this repository. $1 = folder that holds server/ and web/.
# - The overlay lock pins the bytes of the script: the scrub above changed them.
# - Two server tests check files that only the development repository has
#   (its docker-compose.yml, and the upstream Git history).
fit_tests() {
	local sum
	# Only while the web app still ships the overlay script (templates are built in since).
	if [ -f "$1/web/public/template-overlay.js" ]; then
		sum=$(sha256sum "$1/web/public/template-overlay.js" | cut -d' ' -f1)
		sed -i "s/\"sha256\": *\"[0-9a-f]*\"/\"sha256\": \"$sum\"/" "$1/web/template-overlay.lock.json"
	fi
	rm -f "$1/server/tests/data/return-to-upstream.test.ts"
	sed -i 's/^\tit("docker-compose runs only/\tit.skip("docker-compose runs only/' "$1/server/tests/data/migrations.test.ts"
	grep -q 'it.skip("docker-compose runs only' "$1/server/tests/data/migrations.test.ts" || { echo "fit_tests: the docker-compose test moved." >&2; exit 1; }
}
fit_tests "$WORK"

rm -rf "$ROOT/server" "$ROOT/web"
mv "$WORK/server" "$ROOT/server"
mv "$WORK/web" "$ROOT/web"
printf 'dev %s\nupstream %s\n' "$(git -C "$DEV" rev-parse HEAD)" "$UPSTREAM_COMMIT" > "$ROOT/tools/SOURCE"
echo "Done: $(cat "$ROOT/tools/SOURCE" | tr '\n' ' ')"
