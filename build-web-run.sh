#!/usr/bin/env bash
set -euo pipefail

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
out="$root/dist"
offline=()
prepare=""
while (($#)); do
  case "$1" in
    --prepare) prepare="${2:?需要指定新的构建目录}"; shift 2 ;;
    --out-dir) out="${2:?需要指定输出目录}"; shift 2 ;;
    --offline) offline=(--offline); shift ;;
    -h|--help)
      echo 'Linux 打包：./build-web-run.sh [--offline] [--out-dir DIR]'
      echo '跨机准备：./build-web-run.sh --prepare NEW_DIR，然后把 NEW_DIR 复制到 Linux 并在其中执行 ./build-web-run.sh'
      exit 0 ;;
    *) echo "未知参数 $1" >&2; exit 2 ;;
  esac
done

if [[ -z "$prepare" && "$(uname -s)" != Linux ]]; then
  echo 'Web .run 必须在 Linux 构建。可先用 --prepare 导出构建目录。' >&2
  exit 1
fi
if [[ -n "${CLUSKIT_NODE_BIN:-}" ]]; then
  export PATH="$(dirname "$CLUSKIT_NODE_BIN"):$PATH"
elif [[ "$(uname -s)" == Darwin ]]; then
  cached="$HOME/Library/Caches/DeepSeek-OPS-HARNESS-build-inputs/toolchains/node-v24.22.3-darwin-$(uname -m)/bin"
  [[ ! -x "$cached/node" ]] || export PATH="$cached:$PATH"
fi
[[ "$(node -v)" == v24.22.3 ]] || { echo '需要 Node 24.22.3' >&2; exit 1; }

if (( ${#offline[@]} )); then export GOPROXY=off; fi
if [[ -n "$prepare" ]]; then
  mkdir -- "$prepare"
  mkdir "$prepare/scripts"
  cp "$root"/{build-web-run.sh,package.json} "$prepare/"
  cp "$root"/scripts/{m12-linux-package,m12-desktop-version}.mjs "$prepare/scripts/"
  node "$root/scripts/stage-release.mjs" web-kit "$prepare/kit"
  exit 0
fi

[[ "$(pnpm -v)" == 11.28.5 ]] || { echo '需要 pnpm 11.28.5' >&2; exit 1; }
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
kit="$work/kit"
if [[ -f "$root/scripts/stage-release.mjs" ]]; then
  node "$root/scripts/stage-release.mjs" web-kit "$kit"
else
  cp -R "$root/kit" "$kit"
  # macOS archives can include AppleDouble metadata beside every input.
  find "$kit" -type f \( -name '._*' -o -name .DS_Store \) -delete
fi
node_bin="$(node -p 'process.execPath')"
prefix="$(dirname "$(dirname "$node_bin")")"
export npm_config_nodedir="${npm_config_nodedir:-$prefix}"
(
  cd "$kit"
  pnpm install --prod --frozen-lockfile "${offline[@]}"
  node scripts/stage-release.mjs seal
  mkdir bin
  install -m 755 "$node_bin" bin/node
  cp "${NODE_LICENSE:-$prefix/LICENSE}" bin/node-LICENSE
)
node "$root/scripts/m12-linux-package.mjs" "$kit" "$out"
