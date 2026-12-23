#!/usr/bin/env bash
# Copies chatter to a frozen live folder, so changing branch in this clone cannot break
# the running terminal, and puts `chatter` on PATH via ~/.local/bin.
#   agents/install.sh [LIVE_DIR]     (default ~/data/wezterm-agents)
set -euo pipefail
umask 077
repo=$(cd "$(dirname "$0")/.." && pwd -P)
live=${1:-$HOME/data/wezterm-agents}
bun=$(command -v bun) || { echo "install: bun not on PATH" >&2; exit 1; }
mkdir -p "$live/agents/wezterm" "$live/phone/bridge" "$live/bin"
install -m 600 "$repo/agents/chatter.ts" "$live/agents/chatter.ts"
install -m 600 "$repo/agents/wezterm/chatter.lua" "$live/agents/wezterm/chatter.lua"
# chatter.ts borrows the stack parser; it imports only a type from tabs.ts.
install -m 600 "$repo/phone/bridge/context.ts" "$repo/phone/bridge/tabs.ts" "$live/phone/bridge/"
printf '#!/bin/sh\nexec %s %s "$@"\n' "$bun" "$live/agents/chatter.ts" > "$live/bin/chatter"
chmod 700 "$live/bin/chatter"
mkdir -p "$HOME/.local/bin"
ln -sfn "$live/bin/chatter" "$HOME/.local/bin/chatter"
git -C "$repo" rev-parse --short HEAD > "$live/VERSION"
echo "install: chatter $(cat "$live/VERSION") in $live; ~/.local/bin/chatter links to it"
