#!/usr/bin/env bash
# GXU Cyber Brawl // Neon Arena - one-click launcher (macOS / Linux).
# Double-click "PLAY GAME.command" on macOS, or run: bash play-game.sh
set -euo pipefail

cd "$(dirname "$0")"

RED=$'\033[31m'
GREEN=$'\033[32m'
YELLOW=$'\033[33m'
CYAN=$'\033[36m'
BOLD=$'\033[1m'
RESET=$'\033[0m'

echo
echo "=========================================="
echo "  GXU Cyber Brawl // Neon Arena"
echo "  One-click launcher"
echo "=========================================="
echo

if ! command -v node >/dev/null 2>&1; then
  echo -e "${YELLOW}[!!]${RESET}  Node.js was not found on this computer."
  echo
  echo "      GXU Cyber Brawl needs Node.js to run. Install the LTS version:"
  echo "        macOS:  brew install node   (or download from https://nodejs.org/en/download)"
  echo "        Linux:  sudo apt install nodejs npm"
  echo
  read -r -p "      Open https://nodejs.org/en/download now? [Y/n] " reply
  if [ "${reply:-y}" != "n" ] && [ "${reply:-y}" != "N" ]; then
    open "https://nodejs.org/en/download" 2>/dev/null || xdg-open "https://nodejs.org/en/download" 2>/dev/null || true
  fi
  echo
  exit 1
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo -e "${RED}[XX]${RESET}  Node.js $(node -v) is too old - this project needs Node 18 or newer."
  echo "      Install the LTS version from https://nodejs.org/en/download"
  echo
  exit 1
fi

exec node "./scripts/launch.mjs" "$@"
