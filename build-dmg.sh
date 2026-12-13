#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

REQUIRED_NODE="24.22.3"
DEFAULT_OUT_DIR="$ROOT_DIR/dist"
OUT_DIR="$DEFAULT_OUT_DIR"
CUSTOM_RELEASE_OUTPUT=""
DRY_RUN=0
COMPARISON=0
LOCAL_CHECK=0
FORWARD_ARGS=()

usage() {
  cat <<'EOF'
Usage: ./build-dmg.sh [options]

构建 DeepSeek Harness Next 的 macOS 本机验收包或体积对照件。正式发布仍需原生接口验收。

常用选项:
  --local-check              构建含运维助手的本机 DMG 并隔离验收，不安装
  --comparison-only          必须显式指定，仅用于体积与签名比对，非交付件
  --offline                  离线模式（传给 release-desktop.mjs 的 pnpm --offline）
  --install / --repack / --check   暂停，--fast、--no-check 不解除限制
  --target <dmg|directory>   输出格式，默认 dmg
  --out-dir <dir>            最终产物复制目录，默认 ./dist
  --dry-run                  仅打印打包计划，不执行构建或校验工作区干净度
  -h, --help                 显示此帮助

其余 release-desktop.mjs 支持的参数（如 --upstream-built、--upstream-cache、
--approve-isolated-quit、--keep-temp、--check、--no-check、--output 等）会直接透传。

环境变量:
  CLUSKIT_NODE_BIN           显式指定 Node 24.22.3 可执行文件路径
  CLUSKIT_COMPARISON_TOOLS_SHA256  仅对照：允许经独立核验的构建脚本差异，不接受业务或依赖改动
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help)
      usage
      exit 0
      ;;
    --local-check)
      LOCAL_CHECK=1
      FORWARD_ARGS+=("$1")
      shift
      ;;
    --comparison-only)
      COMPARISON=1
      FORWARD_ARGS+=("$1")
      shift
      ;;
    --fast)
      FORWARD_ARGS+=("--no-check")
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      FORWARD_ARGS+=("--dry-run")
      shift
      ;;
    --out-dir)
      if [[ $# -lt 2 ]]; then
        echo "错误: --out-dir 需要指定目录参数" >&2
        exit 1
      fi
      OUT_DIR="$2"
      shift 2
      ;;
    --out-dir=*)
      OUT_DIR="${1#*=}"
      shift
      ;;
    --output)
      if [[ $# -lt 2 ]]; then
        echo "错误: --output 需要指定绝对路径参数" >&2
        exit 1
      fi
      CUSTOM_RELEASE_OUTPUT="$2"
      FORWARD_ARGS+=("--output" "$2")
      shift 2
      ;;
    --output=*)
      CUSTOM_RELEASE_OUTPUT="${1#*=}"
      FORWARD_ARGS+=("$1")
      shift
      ;;
    *)
      FORWARD_ARGS+=("$1")
      shift
      ;;
  esac
done

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "错误: 桌面打包脚本仅支持 macOS。" >&2
  exit 1
fi

case "$(uname -m)" in
  arm64) ARCH="arm64" ;;
  x86_64) ARCH="x64" ;;
  *)
    echo "错误: 不支持的 macOS 架构: $(uname -m)" >&2
    exit 1
    ;;
esac

resolve_node_24() {
  local candidates=()
  if [[ -n "${CLUSKIT_NODE_BIN:-}" ]]; then
    candidates+=("$CLUSKIT_NODE_BIN")
  fi
  if command -v node >/dev/null 2>&1; then
    candidates+=("$(command -v node)")
  fi
  candidates+=(
    "$HOME/Library/Caches/DeepSeek-OPS-HARNESS-build-inputs/toolchains/node-v${REQUIRED_NODE}-darwin-${ARCH}/bin/node"
    "$HOME/.nvm/versions/node/v${REQUIRED_NODE}/bin/node"
    "$HOME/.fnm/node-versions/v${REQUIRED_NODE}/installation/bin/node"
    "$HOME/.local/share/fnm/node-versions/v${REQUIRED_NODE}/installation/bin/node"
    "$HOME/.local/share/mise/installs/node/${REQUIRED_NODE}/bin/node"
    "$HOME/Library/pnpm/nodejs/${REQUIRED_NODE}/bin/node"
  )

  local candidate version
  for candidate in "${candidates[@]}"; do
    if [[ -x "$candidate" ]]; then
      version="$("$candidate" -v 2>/dev/null || true)"
      if [[ "$version" == "v${REQUIRED_NODE}" ]]; then
        printf '%s\n' "$candidate"
        return 0
      fi
    fi
  done
  return 1
}

if ! NODE_BIN="$(resolve_node_24)"; then
  echo "错误: 未找到 Node v${REQUIRED_NODE}（当前系统 node 为 $(node -v 2>/dev/null || echo '未安装')）。" >&2
  echo "请安装 Node ${REQUIRED_NODE}，或通过 CLUSKIT_NODE_BIN=/path/to/node 指定路径。" >&2
  exit 1
fi

if ! command -v pnpm >/dev/null 2>&1; then
  echo "错误: 未找到 pnpm。" >&2
  exit 1
fi

export PATH="$(dirname "$NODE_BIN"):$PATH"

# Comparison tools can be independently fingerprinted. release-desktop still
# rejects any worktree delta outside that exact allowlist before staging HEAD.
if [[ "$DRY_RUN" -eq 0 && ( "$COMPARISON" -eq 0 || -z "${CLUSKIT_COMPARISON_TOOLS_SHA256:-}" ) ]]; then
  DIRTY="$(git status --porcelain --untracked-files=normal)"
  if [[ -n "$DIRTY" ]]; then
    echo "错误: 正式打包要求 Git 工作区干净（scripts/release-desktop.mjs 会校验源码提交）。" >&2
    echo "当前未提交变更:" >&2
    printf '%s\n' "$DIRTY" >&2
    echo "请先提交变更（例如 git add -A && git commit ...），或先运行 ./build-dmg.sh --dry-run 预览计划。" >&2
    exit 1
  fi
fi

TMP_BASE=""
cleanup() {
  if [[ -n "$TMP_BASE" && -d "$TMP_BASE" ]]; then
    rm -rf "$TMP_BASE"
  fi
}
trap cleanup EXIT

RELEASE_OUTPUT="$CUSTOM_RELEASE_OUTPUT"
if [[ -z "$RELEASE_OUTPUT" ]]; then
  TMP_PARENT="${TMPDIR:-/tmp}"
  TMP_PARENT="${TMP_PARENT%/}"
  TMP_BASE="$(mktemp -d "${TMP_PARENT}/cluskit-build-XXXXXX")"
  RELEASE_OUTPUT="$TMP_BASE/release-out"
  if [[ ${#FORWARD_ARGS[@]} -gt 0 ]]; then
    FORWARD_ARGS=("--output" "$RELEASE_OUTPUT" "${FORWARD_ARGS[@]}")
  else
    FORWARD_ARGS=("--output" "$RELEASE_OUTPUT")
  fi
fi

echo "==> 使用 Node: $("$NODE_BIN" -v) ($NODE_BIN)"
echo "==> 架构: darwin/$ARCH"
echo "==> 临时构建输出: $RELEASE_OUTPUT"

START_TS="$(date +%s)"
"$NODE_BIN" "$ROOT_DIR/scripts/release-desktop.mjs" "${FORWARD_ARGS[@]+"${FORWARD_ARGS[@]}"}"
END_TS="$(date +%s)"
ELAPSED="$((END_TS - START_TS))"

if [[ "$DRY_RUN" -eq 1 ]]; then
  exit 0
fi

if [[ -z "$CUSTOM_RELEASE_OUTPUT" ]]; then
  mkdir -p "$OUT_DIR"
  echo "==> 同步产物到: $OUT_DIR"
  shopt -s nullglob
  for item in "$RELEASE_OUTPUT"/*; do
    name="$(basename "$item")"
    dest="$OUT_DIR/$name"
    if [[ -e "$dest" || -L "$dest" ]]; then
      echo "已有产物，拒绝覆盖：$dest" >&2; exit 1
    fi
    if [[ -d "$item" ]]; then
      /usr/bin/ditto "$item" "$dest"
    else
      mv -n "$item" "$dest"
    fi
    echo "    -> $dest"
  done
  shopt -u nullglob
fi

if [[ "$LOCAL_CHECK" -eq 1 ]]; then
  echo "==> 本机 DMG 隔离验收通过，未安装，耗时 ${ELAPSED}s"
else
  echo "==> 对照构建完成（非交付件，禁止安装或运行），耗时 ${ELAPSED}s"
fi
