#!/usr/bin/env bash
# vibeplace installer for Linux and macOS.
#
#   ./install.sh              asks a few questions, then builds and starts the site
#   ./install.sh --defaults   no questions: a test site on http://localhost:8080
#
# It needs Docker. On Ubuntu and Debian it offers to install Docker for you.
set -euo pipefail
cd "$(dirname "$0")"

stop() { # code, what, why, fix
	printf '\nxx %s\n   Why:  %s\n   Fix:  %s\n   Code: %s  (docs/troubleshooting.md, "Error codes")\n' "$2" "$3" "$4" "$1" >&2
	exit 1
}

[ -f vibeplace.sh ] && [ -f installer/wizard.mjs ] || stop VP-FILES "This copy of vibeplace is incomplete." \
	"vibeplace.sh or the installer folder is missing: the download or the extraction did not finish." "Download vibeplace again and extract the whole archive."

if ! command -v docker >/dev/null 2>&1; then
	echo "Docker is not installed. vibeplace runs inside Docker."
	if [ "$(uname -s)" = Linux ] && command -v apt-get >/dev/null 2>&1 && [ -t 0 ]; then
		printf 'Install Docker now with the official script from get.docker.com? (y/n) '
		read -r answer
		case "$answer" in
			y | Y | yes)
				# A private file: a fixed name in /tmp could be swapped by another user before sudo runs it.
				script=$(mktemp)
				trap 'rm -f "$script"' EXIT
				if command -v curl >/dev/null 2>&1; then
					curl -fsSL https://get.docker.com -o "$script"
				elif command -v wget >/dev/null 2>&1; then
					wget -qO "$script" https://get.docker.com
				else
					stop VP-DOCKER-MISSING "Docker could not be downloaded." "Neither curl nor wget is installed." "Run:  sudo apt-get install curl   then run ./install.sh again."
				fi || stop VP-NETWORK "Docker could not be downloaded." "get.docker.com did not answer." "Check the internet connection and run ./install.sh again."
				sudo sh "$script" || stop VP-DOCKER-MISSING "The Docker install script stopped." "See the lines above." "Fix what they name, or install Docker by hand: https://docs.docker.com/engine/install/"
				sudo usermod -aG docker "${USER:-$(id -un)}"
				echo
				echo "Docker is installed. Sign out and in again (or restart), then run ./install.sh again."
				exit 0
				;;
		esac
	fi
	stop VP-DOCKER-MISSING "Docker is not installed." "vibeplace runs inside Docker." "Install Docker: https://docs.docker.com/get-docker/ (docs/install-linux.md has the three commands), then run ./install.sh again."
fi

exec ./vibeplace.sh install "$@"
