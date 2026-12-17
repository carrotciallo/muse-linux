#!/usr/bin/env bash
# Extract official Muse Windows Embed assets from a user-supplied .msixbundle.
set -euo pipefail

if [ $# -lt 1 ]; then
  echo "Usage: $0 /path/to/Facebook.Muse_<version>.msixbundle" >&2
  exit 1
fi

BUNDLE="$1"
if [ ! -f "$BUNDLE" ]; then
  echo "Error: file not found: $BUNDLE" >&2
  exit 1
fi

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "[1/3] Extracting x64 MSIX from bundle..."
unzip -q -o "$BUNDLE" '*_x64.msix' -d "$TMP_DIR/bundle"
X64_MSIX="$(find "$TMP_DIR/bundle" -name '*_x64.msix' | head -n 1)"
if [ -z "$X64_MSIX" ]; then
  echo "Error: no *_x64.msix found inside bundle." >&2
  exit 1
fi

echo "[2/3] Extracting Embed/hatch assets..."
unzip -q -o "$X64_MSIX" 'Embed/hatch/*' 'Assets/*' -d "$TMP_DIR/x64" || true

mkdir -p "$ROOT_DIR/embed/hatch" "$ROOT_DIR/host/fonts"
rm -rf "$ROOT_DIR/embed/hatch"
cp -a "$TMP_DIR/x64/Embed/hatch" "$ROOT_DIR/embed/hatch"

echo "[3/3] Extracting optional font & fallback avatar..."
FONT_SRC="$(find "$TMP_DIR/x64" -iname 'OptimisticAIVF.woff2' | head -n 1 || true)"
if [ -n "$FONT_SRC" ]; then
  cp -f "$FONT_SRC" "$ROOT_DIR/host/fonts/OptimisticAIVF.woff2"
fi
AVATAR_SRC="$(find "$TMP_DIR/x64" -iname 'StoreLogo*.png' -o -iname 'Square150x150Logo*.png' | head -n 1 || true)"
if [ -n "$AVATAR_SRC" ] && [ ! -f "$ROOT_DIR/host/quickchat-avatar.png" ]; then
  cp -f "$AVATAR_SRC" "$ROOT_DIR/host/quickchat-avatar.png"
fi

echo "Done! Extracted Embed assets to $ROOT_DIR/embed/hatch"
