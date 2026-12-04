#!/usr/bin/env bash
# vibeplace installer for Linux and macOS.
#
#   ./install.sh              asks a few questions, then builds and starts the site
#   ./install.sh --defaults   no questions: a test site on http://localhost:8080
#
# It needs Docker. On Ubuntu and Debian it offers to install Docker for you.
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v docker >/dev/null 2>&1; then
	echo "Docker is not installed."
	if [ "$(uname -s)" = Linux ] && command -v apt-get >/dev/null 2>&1 && [ -t 0 ]; then
		printf 'Install Docker now with the official script from get.docker.com? (y/n) '
		read -r answer
		case "$answer" in
			y | Y | yes)
				curl -fsSL https://get.docker.com -o /tmp/get-docker.sh
				sudo sh /tmp/get-docker.sh
				sudo usermod -aG docker "$USER"
				echo
				echo "Docker is installed. Sign out and in again (or restart), then run ./install.sh again."
				exit 0
				;;
		esac
	fi
	echo "Install Docker first: https://docs.docker.com/get-docker/ (see docs/install-linux.md)."
	exit 1
fi

exec ./vibeplace.sh install "$@"
