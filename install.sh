#!/usr/bin/env bash
set -euo pipefail

DEFAULT_CWD=""
SKIP_NPM_INSTALL="0"
DRY_RUN="0"
UNINSTALL="0"
CLEAN_LEGACY="0"

usage() {
  cat <<'EOF'
Usage: ./install.sh [options]

Options:
  --default-cwd <path>    Set the default working directory for the MCP server
  --skip-npm-install      Skip installing server dependencies
  --dry-run               Print planned actions without modifying anything
  --uninstall             Remove the installed PiG-ravity plugin
  --clean-legacy          Remove legacy dsh-exec / dsh-workflow paths if present
  -h, --help              Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --default-cwd)
      DEFAULT_CWD="${2:?--default-cwd requires a value}"
      shift 2
      ;;
    --skip-npm-install)
      SKIP_NPM_INSTALL="1"
      shift
      ;;
    --dry-run)
      DRY_RUN="1"
      shift
      ;;
    --uninstall)
      UNINSTALL="1"
      shift
      ;;
    --clean-legacy)
      CLEAN_LEGACY="1"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# --- Validate Node.js >= 18 ------------------------------------------------
if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js (>= 18) is required. Please install Node.js and re-run install.sh." >&2
  exit 1
fi
NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if ! [[ "${NODE_MAJOR}" =~ ^[0-9]+$ ]] || (( NODE_MAJOR < 18 )); then
  echo "Error: Node.js >= 18 is required (found major version: ${NODE_MAJOR})." >&2
  exit 1
fi

# --- Resolve home directory through Node for 100% parity with hooks --------
HOME_DIR="$(node -e "console.log(require('node:os').homedir())")"
if [[ -z "${HOME_DIR}" ]]; then
  echo "Error: failed to resolve home directory via Node.js." >&2
  exit 1
fi

PLUGIN_TARGET="${HOME_DIR}/.gemini/config/plugins/pig-ravity"
LEGACY_DSH_PLUGIN="${HOME_DIR}/.gemini/config/plugins/dsh-exec"
LEGACY_SKILL_TARGET="${HOME_DIR}/.gemini/config/skills/dsh-workflow"

plan() {
  echo "[dry-run] $*"
}

# --- Uninstall mode ---------------------------------------------------------
if [[ "${UNINSTALL}" == "1" ]]; then
  if [[ ! -d "${PLUGIN_TARGET}" ]]; then
    echo "==> No installed PiG-ravity plugin found at: ${PLUGIN_TARGET}"
    exit 0
  fi
  if [[ "${DRY_RUN}" == "1" ]]; then
    plan "Would remove installed plugin directory: ${PLUGIN_TARGET}"
    plan "Dry run complete - no files were modified."
    exit 0
  fi
  echo "==> Uninstalling PiG-ravity plugin from: ${PLUGIN_TARGET}"
  rm -rf "${PLUGIN_TARGET}"
  echo "PiG-ravity uninstall complete."
  exit 0
fi

deploy_file() {
  local src="$1"
  local dst="$2"
  if [[ ! -f "${src}" ]]; then
    echo "Error: missing source file: ${src}" >&2
    exit 1
  fi
  if [[ "${DRY_RUN}" == "1" ]]; then
    plan "Copy ${src} -> ${dst}"
  else
    mkdir -p "$(dirname "${dst}")"
    cp -f "${src}" "${dst}"
  fi
}

# --- Legacy dsh-exec / dsh-workflow handling -------------------------------
for legacy_path in "${LEGACY_DSH_PLUGIN}" "${LEGACY_SKILL_TARGET}"; do
  if [[ -e "${legacy_path}" ]]; then
    if [[ "${CLEAN_LEGACY}" == "1" ]]; then
      if [[ "${DRY_RUN}" == "1" ]]; then
        plan "Would remove legacy path: ${legacy_path}"
      else
        echo "==> Removing legacy path: ${legacy_path}"
        rm -rf "${legacy_path}"
      fi
    else
      echo "==> Legacy path detected: ${legacy_path}"
      echo "    Left untouched (pass --clean-legacy to remove it)."
    fi
  fi
done

# --- Deploy files -----------------------------------------------------------
echo "==> Deploying auto-enabled PiG-ravity plugin to: ${PLUGIN_TARGET}"
if [[ "${DRY_RUN}" == "1" ]]; then
  plan "Ensure plugin directories exist under: ${PLUGIN_TARGET}"
else
  mkdir -p "${PLUGIN_TARGET}/assets" "${PLUGIN_TARGET}/server" "${PLUGIN_TARGET}/rules" "${PLUGIN_TARGET}/hooks"
fi

PLUGIN_SRC="${SCRIPT_DIR}/plugins/pig-ravity"

deploy_file "${PLUGIN_SRC}/assets/logo.png" "${PLUGIN_TARGET}/assets/logo.png"
deploy_file "${PLUGIN_SRC}/plugin.json" "${PLUGIN_TARGET}/plugin.json"
deploy_file "${PLUGIN_SRC}/README.md" "${PLUGIN_TARGET}/README.md"
deploy_file "${PLUGIN_SRC}/hooks.json" "${PLUGIN_TARGET}/hooks.json"
deploy_file "${PLUGIN_SRC}/hooks/block-code-writes.mjs" "${PLUGIN_TARGET}/hooks/block-code-writes.mjs"
deploy_file "${PLUGIN_SRC}/rules/AGENTS.md" "${PLUGIN_TARGET}/rules/AGENTS.md"

for srv_file in \
  package.json \
  package-lock.json \
  fs-utils.mjs \
  logger.mjs \
  credentials.mjs \
  config.mjs \
  scope-guard.mjs \
  projects.mjs \
  repo-map.mjs \
  update-check.mjs \
  worker.mjs \
  stats.mjs \
  server.mjs \
  dashboard-app.html; do
  deploy_file "${PLUGIN_SRC}/server/${srv_file}" "${PLUGIN_TARGET}/server/${srv_file}"
done

# --- Clean up obsolete server files left by older versions -----------------
for old_srv in usage.mjs usage-app.html; do
  old_path="${PLUGIN_TARGET}/server/${old_srv}"
  if [[ -e "${old_path}" ]]; then
    if [[ "${DRY_RUN}" == "1" ]]; then
      plan "Would remove obsolete server file: ${old_path}"
    else
      rm -f "${old_path}"
      echo "    Removed obsolete server file: ${old_path}"
    fi
  fi
done

# --- Deep-merge config.json via shared script ------------------------------
CONFIG_SRC="${PLUGIN_SRC}/config.json"
CONFIG_DST="${PLUGIN_TARGET}/config.json"
MERGE_SCRIPT="${SCRIPT_DIR}/scripts/merge-config.mjs"
if [[ "${DRY_RUN}" == "1" ]]; then
  if [[ -f "${CONFIG_DST}" ]]; then
    plan "Would deep-merge ${CONFIG_SRC} -> ${CONFIG_DST}"
  else
    plan "Would initialize ${CONFIG_DST} from ${CONFIG_SRC}"
  fi
else
  node "${MERGE_SCRIPT}" "${CONFIG_SRC}" "${CONFIG_DST}"
  if [[ ! -f "${CONFIG_DST}" ]]; then
    echo "Error: config merge did not produce ${CONFIG_DST}" >&2
    exit 1
  fi
  echo "    Merged config.json with any new default fields (user values preserved)"
fi

# --- Write install metadata (UTF-8 without BOM) -----------------------------
INSTALL_META_PATH="${PLUGIN_TARGET}/install-meta.json"
INSTALL_VERSION="$(node -e '
try {
  const fs = require("node:fs");
  const p = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  if (typeof p.version === "string") process.stdout.write(p.version);
} catch {}
' "${PLUGIN_SRC}/plugin.json")"
INSTALL_COMMIT="$(git -C "${SCRIPT_DIR}" rev-parse --short HEAD 2>/dev/null || true)"
if [[ "${DRY_RUN}" == "1" ]]; then
  plan "Would write install-meta.json (version=${INSTALL_VERSION}, commit=${INSTALL_COMMIT}) -> ${INSTALL_META_PATH}"
else
  INSTALL_META_PATH="${INSTALL_META_PATH}" \
  INSTALL_VERSION="${INSTALL_VERSION}" \
  INSTALL_COMMIT="${INSTALL_COMMIT}" \
  SOURCE_REPO_DIR="${SCRIPT_DIR}" \
  node -e '
const fs = require("node:fs");
const meta = {
  version: process.env.INSTALL_VERSION || "",
  commit: process.env.INSTALL_COMMIT || "",
  sourceRepoDir: process.env.SOURCE_REPO_DIR || "",
  installedAt: new Date().toISOString()
};
fs.writeFileSync(process.env.INSTALL_META_PATH, JSON.stringify(meta, null, 2) + "\n", "utf8");
'
  echo "    Wrote install-meta.json (version=${INSTALL_VERSION}, commit=${INSTALL_COMMIT})"
fi

# --- Build machine-specific foreground mcp_config.json (UTF-8 without BOM) -
SERVER_ENTRY="${PLUGIN_TARGET}/server/server.mjs"
MCP_CONFIG_PATH="${PLUGIN_TARGET}/mcp_config.json"
if [[ "${DRY_RUN}" == "1" ]]; then
  plan "Would write mcp_config.json -> ${SERVER_ENTRY}"
else
  SERVER_ENTRY="${SERVER_ENTRY}" DEFAULT_CWD="${DEFAULT_CWD}" MCP_CONFIG_PATH="${MCP_CONFIG_PATH}" \
  node -e '
const fs = require("node:fs");
const srv = {
  command: "node",
  args: [process.env.SERVER_ENTRY],
  enabledTools: [
    "pig_list_providers",
    "pig_repo_map",
    "pig_run",
    "pig_dashboard",
    "pig_ui_get_state",
    "pig_ui_save_config",
    "pig_ui_set_credential",
    "pig_ui_test_provider"
  ],
  timeoutSeconds: 3600
};
if (process.env.DEFAULT_CWD) srv.cwd = process.env.DEFAULT_CWD;
fs.writeFileSync(
  process.env.MCP_CONFIG_PATH,
  JSON.stringify({ mcpServers: { "pig-ravity": srv } }, null, 2) + "\n",
  "utf8"
);
'
  echo "    Wrote foreground mcp_config.json -> ${SERVER_ENTRY}"
fi

# --- Install server dependencies -------------------------------------------
if [[ "${DRY_RUN}" == "1" ]]; then
  plan "Would install server dependencies (npm ci --omit=dev --no-audit --no-fund, fallback npm install --omit=dev --no-audit --no-fund)"
elif [[ "${SKIP_NPM_INSTALL}" == "1" ]]; then
  echo "==> Skipping npm install (--skip-npm-install)"
else
  if ! command -v npm >/dev/null 2>&1; then
    echo "Error: npm is required to install server dependencies (use --skip-npm-install to bypass)." >&2
    exit 1
  fi
  echo "==> Installing Pi Core & MCP server dependencies in ${PLUGIN_TARGET}/server ..."
  (
    cd "${PLUGIN_TARGET}/server"
    if [[ -f "package-lock.json" ]]; then
      npm ci --omit=dev --no-audit --no-fund || npm install --omit=dev --no-audit --no-fund
    else
      npm install --omit=dev --no-audit --no-fund
    fi
  )
fi

if [[ "${DRY_RUN}" == "1" ]]; then
  echo ""
  echo "[dry-run] Dry run complete - no files were modified."
  exit 0
fi

cat <<EOF

==========================================
PiG-ravity deployment complete! (Auto-enabled, zero external CLI needed)
  Plugin  : ${PLUGIN_TARGET}
  Config  : ${CONFIG_DST}
  Rules   : ${PLUGIN_TARGET}/rules/AGENTS.md (always active)
  Hook    : ${PLUGIN_TARGET}/hooks.json (ask guard + Stop cancel sync)
  Tools   : pig_list_providers, pig_repo_map, pig_run, pig_dashboard, pig_ui_get_state, pig_ui_save_config, pig_ui_set_credential, pig_ui_test_provider
  Logs    : ${PLUGIN_TARGET}/state/mcp.log (<= 1 MB rolling)
  Next    : 打开 Antigravity 侧栏「PiG-ravity」面板 →「配置」页，选择 43+ 内置或自定义供应商并填入 API Key 即可使用（插件已默认自动启用）
==========================================
EOF
