import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, "..");
const CONFIG_PATH = path.join(PLUGIN_ROOT, "config.json");
const STATE_ROOT = process.env.PIG_STATE_DIR || path.join(PLUGIN_ROOT, "state");
const TURN_APPROVAL_TTL_MS = 3 * 60 * 1000;

export function loadEditGuardConfig(configPath = CONFIG_PATH) {
  const defaults = { mode: "ask" };
  try {
    if (!fs.existsSync(configPath)) return defaults;
    const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
    const cfg = parsed?.antigravityCodeEdit;
    if (!cfg || typeof cfg !== "object") return defaults;
    const mode = ["ask", "strict"].includes(cfg.mode) ? cfg.mode : defaults.mode;
    return { mode };
  } catch {
    return defaults;
  }
}

function readStdin() {
  try {
    return fs.readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function normalizePath(p) {
  if (typeof p !== "string" || !p.trim()) return "";
  return path.resolve(p).replaceAll("\\", "/").toLowerCase();
}

export function isPluginSelfPath(targetPath) {
  if (!targetPath) return false;
  const normTarget = normalizePath(targetPath);
  const installedPluginDir = normalizePath(
    path.join(os.homedir(), ".gemini", "config", "plugins", "pig-ravity")
  );
  return (
    normTarget === installedPluginDir ||
    normTarget.startsWith(installedPluginDir + "/")
  );
}

export function isAllowedWriteTarget(targetPath, payload) {
  if (!targetPath) return true;
  const normTarget = normalizePath(targetPath);

  const artifactDir = normalizePath(payload?.artifactDirectoryPath || "");
  if (artifactDir && (normTarget === artifactDir || normTarget.startsWith(artifactDir + "/"))) {
    return true;
  }

  if (/(^|\/)docs\/plans\/[^/]+\.md$/i.test(normTarget)) {
    return true;
  }

  return false;
}

function getTurnApprovalStatePath(payload) {
  const artifactDir = payload?.artifactDirectoryPath;
  if (typeof artifactDir !== "string" || !artifactDir.trim()) return null;
  return path.join(artifactDir, "scratch", ".pig-ravity-turn-approval.json");
}

function computeTurnKey(payload) {
  const convId = typeof payload?.conversationId === "string" ? payload.conversationId.trim() : "";
  const userInput = typeof payload?.lastUserInput === "string" ? payload.lastUserInput : "";
  if (!convId || !userInput) return null;
  return crypto.createHash("sha256").update(`${convId}\0${userInput}`).digest("hex");
}

export function hasTurnApproval(payload, nowMs = Date.now()) {
  const statePath = getTurnApprovalStatePath(payload);
  const turnKey = computeTurnKey(payload);
  if (!statePath || !turnKey) return false;
  try {
    if (!fs.existsSync(statePath)) return false;
    const saved = JSON.parse(fs.readFileSync(statePath, "utf8"));
    if (saved?.turnKey !== turnKey) return false;
    const approvedAtMs = Number(saved?.approvedAtMs);
    if (!Number.isFinite(approvedAtMs)) return false;
    return nowMs - approvedAtMs >= 0 && nowMs - approvedAtMs <= TURN_APPROVAL_TTL_MS;
  } catch {
    return false;
  }
}

export function recordTurnApproval(payload, nowMs = Date.now()) {
  const statePath = getTurnApprovalStatePath(payload);
  const turnKey = computeTurnKey(payload);
  if (!statePath || !turnKey) return;
  try {
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(
      statePath,
      JSON.stringify({ turnKey, approvedAtMs: nowMs, approvedAt: new Date(nowMs).toISOString() }) + "\n",
      "utf8"
    );
  } catch {
    // best-effort
  }
}

export function writeCancelSignal(payload, stateRoot = STATE_ROOT, nowMs = Date.now()) {
  try {
    const cancelDir = path.join(stateRoot, "cancel");
    fs.mkdirSync(cancelDir, { recursive: true });
    fs.writeFileSync(
      path.join(cancelDir, "last-cancel.json"),
      JSON.stringify({
        canceledAtMs: nowMs,
        canceledAt: new Date(nowMs).toISOString(),
        conversationId: payload?.conversationId || "",
        cwd: payload?.cwd || "",
        reason: payload?.terminationReason || "USER_CANCELED",
      }) + "\n",
      "utf8"
    );
  } catch {
    // best-effort
  }
}

export function evaluateWriteDecision(payload, guardCfg = loadEditGuardConfig()) {
  const args = payload?.toolCall?.args || {};
  const targetPath =
    args.Path || args.TargetFile || args.path || args.file_path || args.filePath || "";

  if (isPluginSelfPath(targetPath)) {
    return {
      decision: "deny",
      reason: `PiG-ravity 防篡改拦截：禁止直接修改已安装的 pig-ravity 插件配置或 Hook (${targetPath})。`,
    };
  }

  if (isAllowedWriteTarget(targetPath, payload)) {
    return { decision: "allow" };
  }

  if (guardCfg.mode === "strict") {
    return {
      decision: "deny",
      reason: `PiG-ravity 严格模式拦截：Antigravity 严禁直接修改代码文件 (${targetPath})，请通过 pig_run 派发给 Pi 员工执行，并传入 allowed_files 白名单。`,
    };
  }

  if (hasTurnApproval(payload)) {
    return { decision: "allow" };
  }

  return {
    decision: "ask",
    reason: `PiG-ravity 写代码确认：Antigravity 正试图直接修改 ${targetPath}（将消耗 Antigravity 额度）。选 1 放行本轮，选 2 本对话免再确认，选 4 拒绝并改派 pig_run。`,
  };
}

function handlePostToolUse(payload) {
  if (payload?.error) return {};
  const args = payload?.toolCall?.args || {};
  const targetPath =
    args.Path || args.TargetFile || args.path || args.file_path || args.filePath || "";
  if (!targetPath || isPluginSelfPath(targetPath) || isAllowedWriteTarget(targetPath, payload)) {
    return {};
  }
  recordTurnApproval(payload);
  return {};
}

function handleStop(payload) {
  if (payload?.terminationReason === "USER_CANCELED") {
    writeCancelSignal(payload);
  }
  return {};
}

function main() {
  const raw = readStdin().trim();
  if (!raw) {
    process.stdout.write(JSON.stringify({}));
    return;
  }

  let payload = null;
  try {
    payload = JSON.parse(raw);
  } catch {
    process.stdout.write(JSON.stringify({}));
    return;
  }

  if (payload?.hookEventName === "PostToolUse") {
    process.stdout.write(JSON.stringify(handlePostToolUse(payload)));
    return;
  }
  if (payload?.hookEventName === "Stop") {
    process.stdout.write(JSON.stringify(handleStop(payload)));
    return;
  }

  const result = evaluateWriteDecision(payload);
  process.stdout.write(JSON.stringify(result));
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
