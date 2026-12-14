#!/bin/bash
# macOS installer used when the Web bundle was built without Apple tools.
set -euo pipefail
cd -- "$(dirname -- "$0")"
apps="$HOME/Applications"
target="$apps/OPS AI Relay.app"
identity='com.cluskit.ops-ai-relay'
mkdir -p "$apps"
if [[ -e "$target" && "$(plutil -extract CFBundleIdentifier raw "$target/Contents/Info.plist")" != "$identity" ]]; then
  echo '目标目录已被其他应用占用' >&2
  exit 1
fi
stage="$(mktemp -d "$apps/.ops-relay.XXXXXXXX")"
trap 'rm -rf -- "$stage"' EXIT
app="$stage/OPS AI Relay.app"
osacompile -o "$app" <<'APPLESCRIPT'
on open location relayURI
    if relayURI does not start with "opsrelay://" then return
    set relayPath to (POSIX path of (path to me)) & "Contents/MacOS/ops-ai-relay"
    do shell script (quoted form of relayPath) & " " & (quoted form of relayURI) & " </dev/null >/dev/null 2>&1 &"
end open location
APPLESCRIPT
if [[ "$(uname -m)" == arm64 ]]; then arch=arm64; else arch=amd64; fi
cp -p "relay-$arch" "$app/Contents/MacOS/ops-ai-relay"
info="$app/Contents/Info.plist"
plutil -replace CFBundleIdentifier -string "$identity" "$info"
plutil -replace LSUIElement -bool true "$info"
plutil -replace CFBundleURLTypes -json '[{"CFBundleTypeRole":"Viewer","CFBundleURLSchemes":["opsrelay"]}]' "$info"
codesign --force --sign - "$app"
codesign --verify --strict --deep "$app"
if [[ -e "$target" ]]; then mv "$target" "$stage/previous"; fi
if ! mv "$app" "$target"; then
  if [[ -e "$stage/previous" ]]; then mv "$stage/previous" "$target"; fi
  exit 1
fi
open "$target"
echo '已为当前用户安装 OPS AI Relay'
