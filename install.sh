#!/usr/bin/env bash
set -euo pipefail

DEFAULT_CWD=""
SKIP_NPM_INSTALL="0"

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
    -h|--help)
      cat <<'EOF'
Usage: ./install.sh [--default-cwd <path>] [--skip-npm-install]
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_TARGET="${HOME}/.gemini/config/plugins/pig-ravity"
LEGACY_DSH_PLUGIN="${HOME}/.gemini/config/plugins/dsh-exec"
LEGACY_SKILL_TARGET="${HOME}/.gemini/config/skills/dsh-workflow"

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "Error: node (>= 18) and npm are required." >&2
  exit 1
fi

if [[ -d "${LEGACY_DSH_PLUGIN}" ]]; then
  echo "==> Removing legacy dsh-exec plugin at: ${LEGACY_DSH_PLUGIN}"
  rm -rf "${LEGACY_DSH_PLUGIN}"
fi
if [[ -d "${LEGACY_SKILL_TARGET}" ]]; then
  echo "==> Removing legacy dsh-workflow skill at: ${LEGACY_SKILL_TARGET}"
  rm -rf "${LEGACY_SKILL_TARGET}"
fi

echo "==> Deploying auto-enabled PiG-ravity plugin to: ${PLUGIN_TARGET}"
mkdir -p "${PLUGIN_TARGET}/server" "${PLUGIN_TARGET}/rules" "${PLUGIN_TARGET}/hooks"

cp -f "${SCRIPT_DIR}/plugins/pig-ravity/plugin.json" "${PLUGIN_TARGET}/plugin.json"
cp -f "${SCRIPT_DIR}/plugins/pig-ravity/README.md" "${PLUGIN_TARGET}/README.md"
cp -f "${SCRIPT_DIR}/plugins/pig-ravity/hooks.json" "${PLUGIN_TARGET}/hooks.json"
cp -f "${SCRIPT_DIR}/plugins/pig-ravity/hooks/block-code-writes.mjs" "${PLUGIN_TARGET}/hooks/block-code-writes.mjs"
cp -f "${SCRIPT_DIR}/plugins/pig-ravity/rules/AGENTS.md" "${PLUGIN_TARGET}/rules/AGENTS.md"

for srv_file in package.json logger.mjs config.mjs scope-guard.mjs repo-map.mjs worker.mjs usage.mjs server.mjs usage-app.html; do
  cp -f "${SCRIPT_DIR}/plugins/pig-ravity/server/${srv_file}" "${PLUGIN_TARGET}/server/${srv_file}"
done
if [[ -f "${SCRIPT_DIR}/plugins/pig-ravity/server/package-lock.json" ]]; then
  cp -f "${SCRIPT_DIR}/plugins/pig-ravity/server/package-lock.json" "${PLUGIN_TARGET}/server/package-lock.json"
fi

CONFIG_SRC="${SCRIPT_DIR}/plugins/pig-ravity/config.json"
CONFIG_DST="${PLUGIN_TARGET}/config.json"
if [[ ! -f "${CONFIG_DST}" ]]; then
  cp -f "${CONFIG_SRC}" "${CONFIG_DST}"
  echo "    Initialized default config.json (opencode-go / deepseek-v4.1-flash)"
else
  PIG_CFG_SRC="${CONFIG_SRC}" PIG_CFG_DST="${CONFIG_DST}" node -e '
    const fs = require("node:fs");
    function deepMergeDefaults(defaults, user) {
      if (!user || typeof user !== "object" || Array.isArray(user)) return user ?? defaults;
      const out = { ...defaults };
      for (const [k, v] of Object.entries(user)) {
        if (v && typeof v === "object" && !Array.isArray(v) && defaults[k] && typeof defaults[k] === "object" && !Array.isArray(defaults[k])) {
          out[k] = deepMergeDefaults(defaults[k], v);
        } else {
          out[k] = v;
        }
      }
      return out;
    }
    const defObj = JSON.parse(fs.readFileSync(process.env.PIG_CFG_SRC, "utf8"));
    let userObj = {};
    try { userObj = JSON.parse(fs.readFileSync(process.env.PIG_CFG_DST, "utf8")); } catch {}
    const merged = deepMergeDefaults(defObj, userObj);
    fs.writeFileSync(process.env.PIG_CFG_DST, JSON.stringify(merged, null, 2) + "\n", "utf8");
  '
  echo "    Merged existing user config.json with any new default fields"
fi

SERVER_ENTRY="${PLUGIN_TARGET}/server/server.mjs"
MCP_CONFIG_PATH="${PLUGIN_TARGET}/mcp_config.json"

SERVER_ENTRY="$SERVER_ENTRY" DEFAULT_CWD="$DEFAULT_CWD" MCP_CONFIG_PATH="$MCP_CONFIG_PATH" \
node -e '
const fs = require("node:fs");
const srv = {
  command: "node",
  args: [process.env.SERVER_ENTRY],
  enabledTools: ["pig_list_providers", "pig_repo_map", "pig_run", "opencode_usage"],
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

if [[ "${SKIP_NPM_INSTALL}" != "1" ]]; then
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

cat <<EOF

==========================================
PiG-ravity deployment complete! (Auto-enabled, zero external CLI needed)
  Plugin  : ${PLUGIN_TARGET}
  Config  : ${CONFIG_DST}
  Rules   : ${PLUGIN_TARGET}/rules/AGENTS.md (always active)
  Hook    : ${PLUGIN_TARGET}/hooks.json (ask guard + Stop cancel sync)
  Tools   : pig_list_providers, pig_repo_map, pig_run, opencode_usage [UI]
  Logs    : ${PLUGIN_TARGET}/state/mcp.log (<= 1 MB rolling)
EOF

if [[ -n "${OPENCODE_GO_API_KEY:-}" ]]; then
  echo "  OpenCode: OPENCODE_GO_API_KEY detected"
else
  echo "  Warning : OPENCODE_GO_API_KEY is not set in current shell."
  echo '            Export OPENCODE_GO_API_KEY="<YOUR_KEY>" in your shell profile and restart Antigravity.'
fi
echo "=========================================="
