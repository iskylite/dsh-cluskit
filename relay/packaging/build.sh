#!/usr/bin/env bash
# Invoked by the Web release builder with a temporary staging directory.
set -euo pipefail
[[ $# == 1 && "$1" == all && -n "${RELAY_OUT:-}" ]] || { echo '请通过 Web 整体打包流程构建' >&2; exit 2; }
mkdir -p "$RELAY_OUT"
out="$(cd "$RELAY_OUT" && pwd)"
cd -- "$(dirname -- "$0")/.."
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
export COPYFILE_DISABLE=1

build_relay() {
  local flags="-s -w"
  if [[ "$1" == windows ]]; then flags+=" -H=windowsgui"; fi
  CGO_ENABLED=0 GOOS="$1" GOARCH="$2" go build -mod=readonly -trimpath -buildvcs=false -ldflags "$flags" -o "$3" .
}

build_darwin() {
  local app="$work/OPS AI Relay.app" name='ops-ai-relay-darwin-universal.zip'
  local bin="$app/Contents/MacOS"
  for arch in amd64 arm64; do
    build_relay darwin "$arch" "$work/relay-$arch"
  done
  if [[ $(uname -s) != Darwin ]]; then
    # Apple tools are available at install time on the user's Mac.
    cp packaging/install.command "$work/"
    (cd "$work" && zip -q "$name" install.command relay-amd64 relay-arm64)
  else
    mkdir -p "$bin"
    cp packaging/Info.plist "$app/Contents/"
    plutil -lint "$app/Contents/Info.plist"
    xcrun lipo -create "$work/relay-amd64" "$work/relay-arm64" -output "$bin/ops-ai-relay"
    xcrun clang -mmacosx-version-min=12.0 -arch x86_64 -arch arm64 -fobjc-arc -framework AppKit -framework CoreServices packaging/Launcher.m -o "$bin/Launcher"
    codesign --force --sign - "$bin/ops-ai-relay"
    codesign --force --sign - "$app"
    codesign --verify --strict --deep "$app"
    ditto -c -k --norsrc --keepParent "$app" "$work/$name"
  fi
  mv "$work/$name" "$out/"
}

build_darwin
for arch in amd64 arm64; do
  build_relay windows "$arch" "$out/ops-ai-relay-windows-$arch.exe"
  build_relay linux "$arch" "$work/ops-ai-relay"
  installer="$out/ops-ai-relay-linux-$arch.run"
  cat packaging/install.sh > "$installer"
  gzip -nc "$work/ops-ai-relay" >> "$installer"
  chmod +x "$installer"
done
