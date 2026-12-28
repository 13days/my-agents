#!/bin/bash
# Build for this Mac with the Command Line Tools. No package downloads.
set -euo pipefail
cd "$(dirname "$0")"
mode="${1:-release}"
case "$mode" in release|debug) ;; *) echo "usage: $0 [release|debug]" >&2; exit 2;; esac
swift build -c "$mode"
bin="$(swift build -c "$mode" --show-bin-path)"
mkdir -p dist
tmp="$(mktemp -d "$PWD/dist/.pack.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT
app="$tmp/My Agents.app"
icons="$tmp/MyAgents.iconset"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$icons"
cp Info.plist "$app/Contents/"
cp "$bin/MyAgents" "$app/Contents/MacOS/"
for size in 16 32 128 256 512; do
    sips -z "$size" "$size" ../assets/my-agents.png --out "$icons/icon_${size}x${size}.png" >/dev/null
    sips -z "$((size * 2))" "$((size * 2))" ../assets/my-agents.png --out "$icons/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$icons" -o "$app/Contents/Resources/MyAgents.icns"
codesign --force --sign - --timestamp=none "$app"
codesign --verify --strict "$app"
if [[ -e "dist/My Agents.app" ]]; then mv "dist/My Agents.app" "$tmp/old.app"; fi
mv "$app" dist/
ditto -c -k --keepParent "dist/My Agents.app" "$tmp/My-Agents-macOS.zip"
mv -f "$tmp/My-Agents-macOS.zip" dist/
printf 'Built %s/dist/My Agents.app\n' "$PWD"
