#!/usr/bin/env bash
# GXU Cyber Brawl // Neon Arena - macOS double-click launcher.
# Finder runs this file in Terminal when the user double-clicks it.
cd "$(dirname "$0")"
bash "./play-game.sh" "$@"
echo
echo "Game stopped. You can close this window."
read -r -p "Press Enter to close…" _
