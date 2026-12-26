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
const IS_CASE_INSENSITIVE = process.platform === "win32" || process.platform === "darwin";

export function canonicalRealpath(p) {
  if (typeof p !== "string" || !p.trim()) return "";
  const abs = path.resolve(p);
  try {
    return fs.realpathSync.native(abs);
  } catch {
    // path does not exist yet: resolve nearest existing ancestor and append remaining segments
  }
  const tail = [];
  let cur = abs;
  while (true) {
    const parent = path.dirname(cur);
    if (parent === cur) return abs;
    tail.unshift(path.basename(cur));
    cur = parent;
    try {
      const realParent = fs.realpathSync.native(cur);
      return path.join(realParent, ...tail);
    } catch {
      // keep walking up
    }
  }
}

export function loadEditGuardConfig(configPath = CONFIG_PATH) {
  const defaults = { mode: "ask" };
  try {
    if (!fs.existsSync(configPath)) return defaults;
    const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
    const cfg = parsed?.antigravityCodeEdit;
    if (!cfg || typeof cfg !== "object") return defaults;
    const mode = ["ask", "strict", "allow"].includes(cfg.mode) ? cfg.mode : defaults.mode;
    return { mode };
  } catch {
    return { mode: "ask", corrupt: true };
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
  const real = canonicalRealpath(p);
  if (!real) return "";
  const norm = real.replaceAll("\\", "/");
  return IS_CASE_INSENSITIVE ? norm.toLowerCase() : norm;
}

export function isPluginSelfPath(targetPath, pluginRoot = PLUGIN_ROOT) {
  if (!targetPath) return false;
  const normTarget = normalizePath(targetPath);
  if (!normTarget) return false;
  const selfRoots = [
    pluginRoot,
    path.join(os.homedir(), ".gemini", "config", "plugins", "pig-ravity"),
  ];
  for (const root of selfRoots) {
    const normRoot = normalizePath(root);
    if (!normRoot) continue;
    if (normTarget === normRoot || normTarget.startsWith(normRoot + "/")) {
      return true;
    }
  }
  return false;
}

export function extractTargetPaths(payload) {
  const args = payload?.toolCall?.args;
  if (!args || typeof args !== "object") return [];
  const paths = [];
  const seen = new Set();
  const push = (val) => {
    if (typeof val !== "string") return;
    const trimmed = val.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    paths.push(trimmed);
  };
  const singleKeys = ["Path", "TargetFile", "path", "file_path", "filePath", "TargetPath", "DestinationPath"];
  for (const key of singleKeys) push(args[key]);
  const arrayKeys = ["Paths", "files"];
  for (const key of arrayKeys) {
    const val = args[key];
    if (!Array.isArray(val)) continue;
    for (const item of val) {
      if (typeof item === "string") {
        push(item);
      } else if (item && typeof item === "object") {
        push(item.Path ?? item.path ?? item.file_path ?? item.filePath ?? item.TargetFile);
      }
    }
  }
  return paths;
}

export function isAllowedWriteTarget(targetPath, payload) {
  if (typeof targetPath !== "string" || !targetPath.trim()) return false;
  const normTarget = normalizePath(targetPath);
  if (!normTarget) return false;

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

function writeFileAtomicSync(filePath, content) {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    fs.writeFileSync(tmpPath, content, "utf8");
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore tmp cleanup failure
    }
    throw err;
  }
}

export function recordTurnApproval(payload, nowMs = Date.now()) {
  const statePath = getTurnApprovalStatePath(payload);
  const turnKey = computeTurnKey(payload);
  if (!statePath || !turnKey) return;
  try {
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    writeFileAtomicSync(
      statePath,
      JSON.stringify({ turnKey, approvedAtMs: nowMs, approvedAt: new Date(nowMs).toISOString() }) + "\n"
    );
  } catch {
    // best-effort
  }
}

export function writeCancelSignal(payload, stateRoot = STATE_ROOT, nowMs = Date.now()) {
  try {
    const cancelDir = path.join(stateRoot, "cancel");
    fs.mkdirSync(cancelDir, { recursive: true });
    const rawCwd = typeof payload?.cwd === "string" ? payload.cwd.trim() : "";
    const normalizedCwd = rawCwd ? canonicalRealpath(rawCwd) : "";
    writeFileAtomicSync(
      path.join(cancelDir, "last-cancel.json"),
      JSON.stringify({
        canceledAtMs: nowMs,
        canceledAt: new Date(nowMs).toISOString(),
        conversationId: payload?.conversationId || "",
        cwd: normalizedCwd,
        reason: payload?.terminationReason || "USER_CANCELED",
      }) + "\n"
    );
  } catch {
    // best-effort
  }
}

export function evaluateWriteDecision(payload, guardCfg = loadEditGuardConfig()) {
  const paths = extractTargetPaths(payload);

  for (const targetPath of paths) {
    if (isPluginSelfPath(targetPath)) {
      return {
        decision: "deny",
        reason: `PiG-ravity 防篡改拦截：禁止直接修改已安装的 pig-ravity 插件配置或 Hook (${targetPath})。`,
      };
    }
  }

  if (paths.length === 0) {
    if (guardCfg.mode === "strict") {
      return {
        decision: "deny",
        reason: "PiG-ravity 严格模式拦截：无法从工具参数中解析目标路径，已 fail-closed 拒绝。",
      };
    }
    return {
      decision: "ask",
      reason: "PiG-ravity 写代码确认：无法从工具参数中解析目标路径结构，已回退为人工确认。",
    };
  }

  if (paths.every((p) => isAllowedWriteTarget(p, payload))) {
    return { decision: "allow" };
  }

  if (guardCfg.mode === "allow") {
    return { decision: "allow" };
  }

  const targetLabel = paths.join(", ");

  if (guardCfg.mode === "strict") {
    return {
      decision: "deny",
      reason: `PiG-ravity 严格模式拦截：Antigravity 严禁直接修改代码文件 (${targetLabel})，请通过 pig_run 派发给 Pi 员工执行，并传入 allowed_files 白名单。`,
    };
  }

  if (hasTurnApproval(payload)) {
    return { decision: "allow" };
  }

  return {
    decision: "ask",
    reason: `PiG-ravity 写代码确认：Antigravity 正试图直接修改 ${targetLabel}（将消耗 Antigravity 额度）。选 1 放行当前回合（3 分钟同轮记忆），选 2 由宿主本对话免再确认，选 4 拒绝并改派 pig_run。`,
  };
}

function handlePostToolUse(payload) {
  if (payload?.error) return {};
  const paths = extractTargetPaths(payload);
  const hasWritableTarget = paths.some(
    (p) => !isPluginSelfPath(p) && !isAllowedWriteTarget(p, payload)
  );
  if (!hasWritableTarget) {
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
    process.stdout.write(
      JSON.stringify({ decision: "ask", reason: "PiG-ravity Hook 输入解析异常，已回退为人工确认。" })
    );
    return;
  }

  let payload = null;
  try {
    payload = JSON.parse(raw);
  } catch {
    process.stdout.write(
      JSON.stringify({ decision: "ask", reason: "PiG-ravity Hook 输入解析异常，已回退为人工确认。" })
    );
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
