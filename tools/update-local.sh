#!/usr/bin/env bash
# Update a locally loaded (unpacked) Up Speed Dial extension.
#
# Usage:
#   bash tools/update-local.sh /path/to/extension-folder
#
# - If the folder (or one of its parents) is a git clone: fast-forward git pull.
# - Otherwise: download the latest up-speed-dial.zip from GitHub and replace the
#   extension folder (keeping a timestamped backup next to it).
#
# After running, open chrome://extensions and click the reload button (↻) for
# "Up Speed Dial" once; Chrome does not auto-reload unpacked extensions.
set -euo pipefail

ZIP_URL="https://github.com/SunvidWong/up-speed-dial/raw/master/up-speed-dial.zip"

if [ "${1:-}" = "" ] || [ "${1:-}" = "-h" ] || [ "${1:-}" = "--help" ]; then
  echo "Usage: bash tools/update-local.sh /path/to/extension-folder"
  echo "The folder is the one containing manifest.json (loaded via Load unpacked)."
  exit 0
fi

TARGET="$1"
if [ ! -f "$TARGET/manifest.json" ]; then
  echo "error: $TARGET is not an unpacked extension folder (manifest.json not found)" >&2
  exit 1
fi

if git -C "$TARGET" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "git repository detected; pulling latest changes..."
  git -C "$TARGET" pull --ff-only
  echo "Updated source tree. Please click the reload button (↻) for Up Speed Dial in chrome://extensions."
  exit 0
fi

echo "Downloading latest package..."
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
curl -fL --retry 3 "$ZIP_URL" -o "$WORK/up-speed-dial.zip"
unzip -q "$WORK/up-speed-dial.zip" -d "$WORK/new"
if [ ! -f "$WORK/new/manifest.json" ]; then
  echo "error: downloaded package does not contain manifest.json at its root" >&2
  exit 1
fi

BACKUP="${TARGET%/}.backup-$(date +%Y%m%d-%H%M%S)"
mv "$TARGET" "$BACKUP"
mkdir -p "$(dirname "$TARGET")"
mv "$WORK/new" "$TARGET"
echo "Updated $TARGET (previous version kept at $BACKUP)."
echo "Now open chrome://extensions and click the reload button (↻) for Up Speed Dial."
