#!/usr/bin/env bash
set -euo pipefail
[[ $EUID != 0 ]] || { echo '请以当前桌面用户运行' >&2; exit 1; }
command -v xdg-mime >/dev/null || { echo '需要安装 xdg-utils' >&2; exit 1; }
apps="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
bin="$HOME/.local/bin/ops-ai-relay"
entry='com.cluskit.ops-ai-relay.desktop'
handler="$(xdg-mime query default x-scheme-handler/opsrelay)"
if [[ -n "$handler" && "$handler" != "$entry" ]]; then
  echo 'opsrelay 协议已关联其他应用' >&2
  exit 1
fi
# Exec is parsed by the desktop, independently of shell quoting.
if [[ "$bin" == *['"\\$%`']* || "$bin" =~ [[:cntrl:]] ]]; then
  echo '主目录包含不支持的字符' >&2
  exit 1
fi
mkdir -p "$apps" "$(dirname "$bin")"
payload="$(LC_ALL=C awk '/^__OPS_RELAY_PAYLOAD__$/{print NR+1; exit}' "$0")"
stage="$(mktemp "$(dirname "$bin")/.ops-relay.XXXXXXXX")"
trap 'rm -- "$stage"' EXIT
tail -n +"$payload" "$0" | gzip -dc > "$stage"
chmod 755 "$stage"
mv -f "$stage" "$bin"
trap - EXIT
cat > "$apps/$entry" <<DESKTOP
[Desktop Entry]
Type=Application
Name=OPS AI Relay
Exec="$bin" %u
Terminal=false
NoDisplay=true
MimeType=x-scheme-handler/opsrelay;
DESKTOP
if command -v update-desktop-database >/dev/null; then
  update-desktop-database "$apps"
fi
xdg-mime default "$entry" x-scheme-handler/opsrelay
[[ "$(xdg-mime query default x-scheme-handler/opsrelay)" == "$entry" ]] || {
  echo '请在桌面设置中将 opsrelay 关联到 OPS AI Relay' >&2
  exit 1
}
echo '已为当前用户注册 OPS AI Relay'
exit 0
__OPS_RELAY_PAYLOAD__
