import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { calculateCost, clampThinkingLevel } from "@earendil-works/pi-ai";
import {
  DEFAULT_REASONING_EFFORT,
  STATE_ROOT,
  clampSteps,
  clampTimeoutSec,
  getBuiltinProviderEnvMap,
  getDefaultMaxStepsForEffort,
  getDefaultTimeoutForEffort,
  getPiModels,
  loadPluginConfig,
  normalizeReasoningEffort,
  resolvePiModel,
  resolveProviderApiKey,
} from "./config.mjs";
import { pruneOldFiles } from "./logger.mjs";
import {
  acquireLockWithStaleRecovery,
  canonicalRealpath,
  captureRepoSnapshot,
  enforceScopeAndRollback,
  isForbiddenBashCommand,
  isToolWritePathAllowed,
} from "./scope-guard.mjs";
import { appendInvocationLedger } from "./stats.mjs";
import { ensureProjectDataDir, resolveProjectDataRoot } from "./projects.mjs";

const MAX_REPORTS_PER_REPO = 20;
const MAX_SAVED_SESSIONS = 30;
const MAX_SESSION_BYTES = 512 * 1024;
const CANCEL_POLL_MS = 250;
const IS_CASE_INSENSITIVE_FS =
  process.platform === "win32" || process.platform === "darwin";

export const STRICT_WORKER_SYSTEM_PROMPT = [
  "You are a focused single-step coding engineer commanded by Antigravity.",
  "Rules:",
  "1. Execute ONLY the requested step literally and minimally. Read target lines before editing; prefer targeted `edit` over full-file `write`.",
  "2. Never refactor, format, or modify unrelated code. Never expand scope. Never run `git commit` or `git push`.",
  "3. Stay strictly inside `allowed_files` (enforced by tool guards and post-run rollback). In read-only mode, never modify any file.",
  "4. If the instruction conflicts with the codebase, lacks critical info, or requires modifying files outside `allowed_files`, stop immediately and explain the blocker instead of improvising.",
  "5. End with a concise 3-line summary: (1) Changed files & behavior, (2) Verification command & output, (3) Blockers or deviations (or 'None').",
].join("\n");

const activeAbortHandlers = new Set();
const activeWorkerCleanups = new Set();
const activeWorkerRuns = new Map();

export function getActiveWorkerRuns() {
  return Array.from(activeWorkerRuns.values()).map((run) => ({ ...run }));
}

export function abortAllActiveWorkers(reason = "PROCESS_EXIT") {
  for (const fn of activeAbortHandlers) {
    try {
      fn(reason);
    } catch {
      // ignore
    }
  }
}

export async function waitForActiveWorkersShutdown(timeoutMs = 5000) {
  if (activeWorkerCleanups.size === 0) return true;
  const pending = Array.from(activeWorkerCleanups);
  const allDone = Promise.allSettled(pending).then(() => true);
  const waitMs = Number.isFinite(Number(timeoutMs)) ? Math.max(0, Number(timeoutMs)) : 5000;
  const timeout = new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), waitMs);
    if (typeof timer.unref === "function") timer.unref();
  });
  return Promise.race([allDone, timeout]);
}

function normComparePath(targetPath) {
  const resolved = path.resolve(targetPath).replaceAll("\\", "/").replace(/\/+$/, "");
  return IS_CASE_INSENSITIVE_FS ? resolved.toLowerCase() : resolved;
}

function formatLocalIsoForFilename(date = new Date()) {
  const pad = (n, len = 2) => String(n).padStart(len, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}-${pad(date.getMilliseconds(), 3)}`;
}

function getSessionFilePath(sessionId, projectDataDir) {
  const safeId = sessionId.replace(/[^a-zA-Z0-9._-]/g, "_");
  return path.join(projectDataDir, "sessions", `${safeId}.json`);
}

function loadSessionMessages(sessionId, projectDataDir) {
  const filePath = getSessionFilePath(sessionId, projectDataDir);
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return Array.isArray(parsed?.messages) ? parsed.messages : null;
  } catch {
    return null;
  }
}

function saveSessionMessages(sessionId, messages, meta, projectDataDir) {
  try {
    const sessionsDir = path.join(projectDataDir, "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    // Keep only serializable non-empty messages, capped by count and total <= 512KB
    let trimmed = Array.isArray(messages) ? messages.slice(-80) : [];
    const metaHead = { sessionId, updatedAt: new Date().toISOString(), ...meta };
    const serialize = (msgs) => JSON.stringify({ ...metaHead, messages: msgs });
    let payload = serialize(trimmed);
    while (trimmed.length > 0 && Buffer.byteLength(payload, "utf8") > MAX_SESSION_BYTES) {
      trimmed = trimmed.slice(1);
      payload = serialize(trimmed);
    }
    fs.writeFileSync(getSessionFilePath(sessionId, projectDataDir), payload, "utf8");
    pruneOldFiles(sessionsDir, MAX_SAVED_SESSIONS, (n) => n.endsWith(".json"));
  } catch {
    // best-effort
  }
}

function extractTextFromMessage(msg) {
  if (!msg || !Array.isArray(msg.content)) return "";
  return msg.content
    .filter((b) => b && b.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n")
    .trim();
}

function deriveWorkerSummary(explicitSummary, task) {
  if (typeof explicitSummary === "string" && explicitSummary.trim().length > 0) {
    const cleaned = explicitSummary.replace(/\s+/g, " ").trim();
    return cleaned.length > 24 ? cleaned.slice(0, 24) : cleaned;
  }
  const firstLine =
    typeof task === "string"
      ? (task.split(/\r?\n/).find((line) => line.trim().length > 0) || "")
          .replace(/[`*_#>\-]+/g, " ")
          .replace(/\s+/g, " ")
          .trim()
      : "";
  if (!firstLine) return "执行任务";
  return firstLine.length > 24 ? `${firstLine.slice(0, 24)}` : firstLine;
}

function describeToolAction(toolName, args) {
  const rawPath =
    args && typeof args === "object"
      ? typeof args.path === "string"
        ? args.path
        : typeof args.file_path === "string"
          ? args.file_path
          : ""
      : "";
  const fileName = rawPath ? path.basename(rawPath.replaceAll("\\", "/")) : "";
  switch (toolName) {
    case "read":
      return fileName ? `读取 ${fileName}` : "读取文件";
    case "edit":
      return fileName ? `编辑 ${fileName}` : "编辑文件";
    case "write":
      return fileName ? `写入 ${fileName}` : "写入文件";
    case "grep":
    case "find":
    case "ls":
      return "检索代码";
    case "bash":
    case "powershell":
      return "执行命令";
    default:
      return typeof toolName === "string" && toolName ? `调用 ${toolName}` : "执行步骤";
  }
}

function summarizeToolArgs(args) {
  if (!args || typeof args !== "object") return "";
  for (const key of ["path", "command", "file_path"]) {
    if (typeof args[key] === "string" && args[key].trim()) {
      const v = args[key].replace(/\s+/g, " ").trim();
      return `${key}=${v.length > 120 ? v.slice(0, 120) + "..." : v}`;
    }
  }
  return "";
}

function readCancelSignal(stateRoot = STATE_ROOT) {
  const signalPath = path.join(stateRoot, "cancel", "last-cancel.json");
  try {
    if (!fs.existsSync(signalPath)) return null;
    return JSON.parse(fs.readFileSync(signalPath, "utf8"));
  } catch {
    return null;
  }
}

function buildUserTaskPrompt({ task, plan, allowedFiles, readOnly }) {
  const parts = [];
  if (typeof plan === "string" && plan.trim().length > 0) {
    parts.push(`Plan file: ${plan.trim()} (read only the assigned step; do NOT modify the plan file).`);
  }
  if (readOnly) {
    parts.push("Mode: READ-ONLY (do not create, modify, or delete any files).");
  } else if (Array.isArray(allowedFiles) && allowedFiles.length > 0) {
    parts.push(`Allowed files whitelist: ${allowedFiles.join(", ")}`);
  }
  parts.push("", "Task:", task);
  return parts.join("\n");
}

function isLocalCustomProvider(providerId, pluginCfg) {
  const entry = pluginCfg?.customProviders?.[providerId];
  if (!entry || typeof entry.baseUrl !== "string") return false;
  try {
    const parsed = new URL(entry.baseUrl);
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch {
    return false;
  }
}

function errorResult(text) {
  return { isError: true, content: [{ type: "text", text }] };
}

export async function runPiWorkerTask(
  {
    task,
    summary,
    provider,
    model,
    reasoning_effort,
    plan,
    cwd,
    timeout_sec,
    max_steps,
    session_id,
    allowed_files,
    read_only,
    allow_unrestricted,
  },
  { extra = {}, logger, stateRoot = STATE_ROOT, deps, onProgress } = {}
) {
  const displaySummary = deriveWorkerSummary(summary, task);
  const emitProgress = (message) => {
    if (typeof onProgress !== "function") return;
    try {
      onProgress({ step: progressStep, total: progressTotal, message });
    } catch {
      // progress reporting must never break the worker
    }
  };
  let progressStep = 0;
  let progressTotal = 0;
  if (typeof task !== "string" || task.trim().length === 0) {
    return errorResult("error: task must be a non-empty string");
  }

  if (read_only !== undefined && typeof read_only !== "boolean") {
    return errorResult(
      `error: read_only must be a boolean (got ${read_only === null ? "null" : typeof read_only})`
    );
  }
  if (allow_unrestricted !== undefined && typeof allow_unrestricted !== "boolean") {
    return errorResult(
      `error: allow_unrestricted must be a boolean (got ${allow_unrestricted === null ? "null" : typeof allow_unrestricted})`
    );
  }

  const isReadOnly = read_only === true;
  const requestedUnrestricted = allow_unrestricted === true;
  const allowedFilesList = Array.isArray(allowed_files)
    ? allowed_files.filter((x) => typeof x === "string" && x.trim().length > 0).map((x) => x.trim())
    : [];

  const pluginCfg = loadPluginConfig();

  if (requestedUnrestricted && pluginCfg.allowUnrestricted !== true) {
    return errorResult(
      'error: ALLOW_UNRESTRICTED_DISABLED: allow_unrestricted is rejected unless config.json has allowUnrestricted: true (set it via pig_dashboard config panel).'
    );
  }
  const allowUnrestricted = requestedUnrestricted;

  if (!isReadOnly && allowedFilesList.length === 0 && !allowUnrestricted) {
    return errorResult(
      "error: allowed_files is required for write tasks to prevent scope drift (pass a non-empty allowed_files array, set read_only: true for read-only tasks, or pass allow_unrestricted: true explicitly)."
    );
  }

  const defaultProviderId =
    typeof pluginCfg.defaultProvider === "string" ? pluginCfg.defaultProvider.trim() : "";
  const requestedProviderId = typeof provider === "string" ? provider.trim() : "";
  const resolvedProviderId = requestedProviderId || defaultProviderId;
  if (!resolvedProviderId) {
    return errorResult(
      "error: NO_PROVIDER_CONFIGURED: no provider was specified and no defaultProvider is configured. Open the pig_dashboard graphical config panel to configure a provider/model (or set defaultProvider in config.json)."
    );
  }

  const requestedModelId = typeof model === "string" ? model.trim() : "";
  const isDefaultProvider = resolvedProviderId === defaultProviderId;
  let resolvedModelId = requestedModelId;
  if (
    !resolvedModelId &&
    isDefaultProvider &&
    typeof pluginCfg.defaultModel === "string" &&
    pluginCfg.defaultModel.trim()
  ) {
    resolvedModelId = pluginCfg.defaultModel.trim();
  }

  const getPiModelsFn = deps?.getPiModels || getPiModels;
  const getBuiltinEnvMapFn = deps?.getBuiltinProviderEnvMap || getBuiltinProviderEnvMap;
  const resolveProviderApiKeyFn = deps?.resolveProviderApiKey || resolveProviderApiKey;
  const resolvePiModelFn = deps?.resolvePiModel || resolvePiModel;

  let modelsInstance = null;
  try {
    if (typeof getPiModelsFn === "function") {
      modelsInstance = await getPiModelsFn(pluginCfg);
    }
  } catch {
    modelsInstance = null;
  }

  if (!resolvedModelId) {
    // Non-default provider without an explicit model: pick its first available model
    let firstModelId = null;
    try {
      let list = [];
      const providerEntry =
        typeof modelsInstance?.getProvider === "function"
          ? modelsInstance.getProvider(resolvedProviderId)
          : null;
      if (providerEntry && typeof providerEntry.getModels === "function") {
        list = providerEntry.getModels() || [];
      } else if (typeof modelsInstance?.getModels === "function") {
        list = modelsInstance.getModels(resolvedProviderId) || [];
      }
      if (Array.isArray(list) && list.length > 0 && typeof list[0]?.id === "string") {
        firstModelId = list[0].id;
      }
    } catch {
      firstModelId = null;
    }
    if (firstModelId) resolvedModelId = firstModelId;
  }

  if (!resolvedModelId) {
    return errorResult(
      `error: NO_MODEL_CONFIGURED: no model was specified for provider "${resolvedProviderId}" and no default model is configured. Open the pig_dashboard graphical config panel to configure a model (or pass model explicitly).`
    );
  }

  let builtinEnvMap = null;
  try {
    if (typeof getBuiltinEnvMapFn === "function") {
      builtinEnvMap = await getBuiltinEnvMapFn(modelsInstance);
    }
  } catch {
    builtinEnvMap = null;
  }

  const { key: apiKey, source: keySource } = resolveProviderApiKeyFn(
    resolvedProviderId,
    pluginCfg,
    { forceRefresh: true, builtinEnvMap, stateRoot }
  );

  let keylessFallbackKey = null;
  let authResolved = Boolean(apiKey);
  if (!apiKey) {
    if (isLocalCustomProvider(resolvedProviderId, pluginCfg)) {
      // Local OpenAI-compatible servers (localhost / 127.0.0.1) may run without a key
      authResolved = true;
      keylessFallbackKey = "local-no-key";
    } else {
      let altAuth = false;
      try {
        if (
          modelsInstance &&
          typeof modelsInstance.checkProviderAuth === "function" &&
          typeof modelsInstance.getProvider === "function"
        ) {
          const providerEntry = modelsInstance.getProvider(resolvedProviderId);
          if (providerEntry) {
            altAuth = Boolean(await modelsInstance.checkProviderAuth(providerEntry, undefined));
          }
        }
      } catch {
        altAuth = false;
      }
      if (!altAuth) {
        try {
          if (modelsInstance && typeof modelsInstance.checkAuth === "function") {
            altAuth = Boolean(await modelsInstance.checkAuth(resolvedProviderId));
          }
        } catch {
          altAuth = false;
        }
      }
      if (altAuth) authResolved = true;
    }
  }
  if (!authResolved) {
    const sourceHint = keySource && keySource !== "none" ? ` (${keySource})` : "";
    return errorResult(
      `error: NO_API_KEY: provider "${resolvedProviderId}" has no API key configured${sourceHint}. Open the pig_dashboard graphical config panel to add an API key, or export the provider's environment variable.`
    );
  }

  const resolvedResult = await resolvePiModelFn(
    resolvedProviderId,
    resolvedModelId,
    pluginCfg
  );
  const models = resolvedResult?.models || modelsInstance;
  const resolvedModelObj = resolvedResult?.model || null;
  if (!resolvedModelObj) {
    return errorResult(
      `error: NO_MODEL_CONFIGURED: model "${resolvedModelId}" not found on provider "${resolvedProviderId}". Open pig_dashboard to configure a valid model, or call pig_list_providers to inspect available models.`
    );
  }

  const reasoningEffort = normalizeReasoningEffort(
    reasoning_effort,
    pluginCfg.reasoningEffort || DEFAULT_REASONING_EFFORT
  );

  let effectiveThinkingLevel = reasoningEffort;
  try {
    effectiveThinkingLevel = clampThinkingLevel(resolvedModelObj, reasoningEffort);
  } catch {
    effectiveThinkingLevel = reasoningEffort;
  }

  const timeoutSec = clampTimeoutSec(
    typeof timeout_sec === "number" && Number.isFinite(timeout_sec) ? timeout_sec : undefined,
    getDefaultTimeoutForEffort(reasoningEffort, pluginCfg)
  );

  const maxSteps = clampSteps(
    typeof max_steps === "number" && Number.isFinite(max_steps) ? max_steps : undefined,
    getDefaultMaxStepsForEffort(reasoningEffort, pluginCfg)
  );

  const targetCwd =
    typeof cwd === "string" && cwd.trim().length > 0 ? path.resolve(cwd) : process.cwd();
  if (!fs.existsSync(targetCwd)) {
    return errorResult(`error: cwd does not exist: ${targetCwd}`);
  }

  const captureSnapshotFn = deps?.captureRepoSnapshot || captureRepoSnapshot;
  const enforceRollbackFn = deps?.enforceScopeAndRollback || enforceScopeAndRollback;

  const repoSnapshot = captureSnapshotFn(targetCwd);
  const notGitWarning = !repoSnapshot.isGitRepo && !isReadOnly;

  const lockRoot =
    repoSnapshot.isGitRepo && repoSnapshot.repoRoot
      ? repoSnapshot.repoRoot
      : canonicalRealpath(targetCwd);
  const { projectRoot } = resolveProjectDataRoot(targetCwd, {
    repoRoot: repoSnapshot.isGitRepo ? repoSnapshot.repoRoot : null,
  });
  const projectDataDir = ensureProjectDataDir(projectRoot);
  const reportsDir = path.join(projectDataDir, "reports");
  const lockPath = path.join(projectDataDir, "lock");
  fs.mkdirSync(reportsDir, { recursive: true });

  const lockResult = acquireLockWithStaleRecovery(lockPath);
  if (!lockResult.acquired) {
    logger?.warn("pig_run.busy", { cwd: targetCwd, reason: lockResult.reason });
    return errorResult(lockResult.reason);
  }

  // From here on, EVERYTHING (imports, tools, agent run, session save, rollback,
  // report, ledger) is inside the single outer try/finally so that lock removal
  // always happens after rollback and persistence have fully completed.
  let resolveWorkerCleanup;
  const cleanupPromise = new Promise((resolve) => {
    resolveWorkerCleanup = resolve;
  });
  activeWorkerCleanups.add(cleanupPromise);

  let cancelPollTimer = null;
  let timeoutTimer = null;
  let triggerAbort = null;
  let activeRunKey = null;
  let mcpSignal = null;
  let onMcpAbort = null;

  try {
    const startedAtMs = Date.now();
    const sessionId =
      typeof session_id === "string" && session_id.trim().length > 0
        ? session_id.trim()
        : `ses_${crypto.randomUUID().replaceAll("-", "")}`;

    const resumedMessages =
      typeof session_id === "string" && session_id.trim().length > 0
        ? loadSessionMessages(sessionId, projectDataDir)
        : null;

    const reportAbsPath = path.join(reportsDir, `${formatLocalIsoForFilename()}.md`);
    const reportLines = [
      "# PiG-ravity Worker Report",
      "",
      `- summary: ${displaySummary}`,
      `- startedAt: ${new Date(startedAtMs).toISOString()}`,
      `- cwd: ${targetCwd}`,
      `- lockRoot: ${lockRoot}`,
      `- provider: ${resolvedProviderId}`,
      `- model: ${resolvedModelObj.id}`,
      `- reasoningEffort: ${reasoningEffort}`,
      `- thinkingLevel: ${effectiveThinkingLevel}`,
      `- maxSteps: ${maxSteps}`,
      `- timeoutSec: ${timeoutSec}`,
      `- readOnly: ${isReadOnly}`,
      `- allowedFiles: ${allowedFilesList.length > 0 ? allowedFilesList.join(", ") : isReadOnly ? "(read-only)" : "(unrestricted)"}`,
      `- sessionId: ${sessionId}${resumedMessages ? " (resumed)" : ""}`,
      "",
      "## Task",
      "",
      task,
      "",
      "## Execution",
      "",
    ];
    const conciseLog = [];

    logger?.info("pig_run.start", {
      provider: resolvedProviderId,
      model: resolvedModelObj.id,
      effort: reasoningEffort,
      thinkingLevel: effectiveThinkingLevel,
      readOnly: isReadOnly,
      maxSteps,
      timeoutSec,
      sessionId,
      resumed: Boolean(resumedMessages),
      cwd: targetCwd,
      lockRoot,
    });

    const Agent =
      deps?.Agent || (await import("@earendil-works/pi-agent-core")).Agent;
    const coding = deps?.coding || (await import("@earendil-works/pi-coding-agent"));

    let tools;
    if (isReadOnly) {
      // Truly read-only: read/grep/find/ls only, ZERO shell tools.
      tools =
        typeof coding.createReadOnlyTools === "function"
          ? coding.createReadOnlyTools(targetCwd)
          : [
              coding.createReadTool?.(targetCwd),
              coding.createGrepTool?.(targetCwd),
              coding.createFindTool?.(targetCwd),
              coding.createLsTool?.(targetCwd),
            ].filter(Boolean);
    } else {
      const shellFactory =
        process.platform === "win32" && typeof coding.createPowerShellTool === "function"
          ? coding.createPowerShellTool
          : coding.createBashTool;
      const shellTool = shellFactory(targetCwd);
      tools = [
        coding.createReadTool(targetCwd),
        coding.createEditTool(targetCwd),
        coding.createWriteTool(targetCwd),
        shellTool,
      ];
    }

    let steps = 0;
    progressTotal = maxSteps;
    const activeRun = {
      sessionId,
      summary: displaySummary,
      project: path.basename(lockRoot),
      provider: resolvedProviderId,
      model: resolvedModelObj.id,
      startedAtMs,
      steps: 0,
      maxSteps,
      currentAction: "准备中",
    };
    activeWorkerRuns.set(sessionId, activeRun);
    activeRunKey = sessionId;
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalCacheReadTokens = 0;
    let totalCacheWriteTokens = 0;
    let totalCostUsd = 0;
    let hitMaxSteps = false;
    let abortReason = null;
    let blockedToolCalls = [];
    let lastAssistantError = null;
    let finalText = "";

    const agentOptions = {
      initialState: {
        systemPrompt: STRICT_WORKER_SYSTEM_PROMPT,
        model: resolvedModelObj,
        thinkingLevel: effectiveThinkingLevel,
        tools,
        ...(resumedMessages ? { messages: resumedMessages } : {}),
      },
      getApiKey: (prov) => {
        const res = resolveProviderApiKeyFn(prov || resolvedProviderId, pluginCfg, {
          forceRefresh: false,
          builtinEnvMap,
          stateRoot,
        });
        return res?.key || apiKey || keylessFallbackKey || undefined;
      },
      sessionId,
      toolExecution: "sequential",
      beforeToolCall: async (ctx) => {
        if (abortReason) {
          return { block: true, reason: `aborted (${abortReason})`, terminate: true };
        }
        if (steps >= maxSteps) {
          hitMaxSteps = true;
          return {
            block: true,
            reason: `MAX_STEPS_REACHED (${maxSteps} steps). Stop and summarize current progress.`,
            terminate: true,
          };
        }

        const name = ctx.toolCall?.name;
        const args = ctx.args || {};

        if (name === "write" || name === "edit") {
          if (isReadOnly) {
            const reason = `READ_ONLY_BLOCKED: tool "${name}" is disabled in read-only mode.`;
            blockedToolCalls.push(reason);
            return { block: true, reason };
          }
          const check = isToolWritePathAllowed(
            args.path,
            targetCwd,
            repoSnapshot,
            allowedFilesList,
            allowUnrestricted
          );
          if (!check.allowed) {
            blockedToolCalls.push(check.reason);
            reportLines.push(`[guard-blocked] ${name} ${check.reason}`);
            conciseLog.push(`[guard-blocked] ${name}: ${check.reason}`);
            return { block: true, reason: check.reason };
          }
        }

        if (name === "bash" || name === "powershell") {
          const cmdCheck = isForbiddenBashCommand(args.command);
          if (cmdCheck.forbidden) {
            blockedToolCalls.push(cmdCheck.reason);
            reportLines.push(`[guard-blocked] ${name} ${cmdCheck.reason}`);
            conciseLog.push(`[guard-blocked] ${name}: ${cmdCheck.reason}`);
            return { block: true, reason: cmdCheck.reason };
          }
        }

        return undefined;
      },
      finishTurn: async (ctx) => {
        steps += 1;
        progressStep = steps;
        activeRun.steps = steps;
        activeRun.currentAction = "整理结果";
        emitProgress(`第 ${steps}/${maxSteps} 步完成`);
        const u = ctx.message?.usage;
        if (u) {
          const cacheReadTok = Number(u.cacheRead) || 0;
          const cacheWriteTok = Number(u.cacheWrite) || 0;
          const inTok = (Number(u.input) || 0) + cacheReadTok + cacheWriteTok;
          const outTok = Number(u.output) || 0;
          totalInputTokens += inTok;
          totalOutputTokens += outTok;
          totalCacheReadTokens += cacheReadTok;
          totalCacheWriteTokens += cacheWriteTok;
          try {
            const usageForCost = {
              input: Number(u.input) || 0,
              output: outTok,
              cacheRead: cacheReadTok,
              cacheWrite: cacheWriteTok,
              cost: { ...(u.cost && typeof u.cost === "object" ? u.cost : {}) },
            };
            const costObj = calculateCost(resolvedModelObj, usageForCost);
            const stepCost = Number(costObj?.total);
            if (Number.isFinite(stepCost)) totalCostUsd += stepCost;
          } catch {
            // ignore cost computation failures
          }
          const stepLine = `[step ${steps}] done (in:${inTok}, out:${outTok})`;
          reportLines.push(stepLine);
          conciseLog.push(stepLine);
        }
        if (ctx.message?.stopReason === "error" || ctx.message?.errorMessage) {
          lastAssistantError = ctx.message.errorMessage || "assistant error";
        }
        const txt = extractTextFromMessage(ctx.message);
        if (txt) finalText = txt;

        if (steps >= maxSteps && Array.isArray(ctx.toolResults) && ctx.toolResults.length > 0) {
          hitMaxSteps = true;
          return { action: "end" };
        }
        return undefined;
      },
    };
    if (typeof models?.streamSimple === "function") {
      agentOptions.streamFn = models.streamSimple.bind(models);
    }

    const agent = new Agent(agentOptions);

    if (typeof agent.subscribe === "function") {
      agent.subscribe((ev) => {
        if (ev.type === "tool_execution_start") {
          const action = describeToolAction(ev.toolName, ev.args);
          activeRun.currentAction = action;
          emitProgress(action);
          const line = `[tool -> ${ev.toolName}] ${summarizeToolArgs(ev.args)}`.trim();
          reportLines.push(line);
          conciseLog.push(line);
        } else if (ev.type === "tool_execution_end") {
          const status = ev.isError ? "error" : "ok";
          const line = `[tool <- ${ev.toolName} ${status}]`;
          reportLines.push(line);
          if (ev.isError) conciseLog.push(line);
        }
      });
    }

    triggerAbort = (reason) => {
      if (abortReason) return;
      abortReason = reason;
      logger?.warn("pig_run.abort", { reason, sessionId, steps });
      try {
        agent.abort();
      } catch {
        // ignore
      }
    };

    activeAbortHandlers.add(triggerAbort);

    // Layer 1: MCP native AbortSignal (notifications/cancelled)
    mcpSignal = extra?.signal;
    onMcpAbort = () => triggerAbort("MCP_CANCELLED");
    if (mcpSignal) {
      if (mcpSignal.aborted) {
        triggerAbort("MCP_CANCELLED");
      } else {
        mcpSignal.addEventListener("abort", onMcpAbort, { once: true });
      }
    }

    const conversationIdRaw =
      typeof extra?._meta?.conversationId === "string" && extra._meta.conversationId.trim()
        ? extra._meta.conversationId.trim()
        : typeof extra?.conversationId === "string" && extra.conversationId.trim()
          ? extra.conversationId.trim()
          : "";
    const conversationId = conversationIdRaw;

    // Layer 2: Stop Hook cancel signal file polling (USER_CANCELED fallback)
    const normTargetCwd = normComparePath(targetCwd);
    const normLockRoot = normComparePath(lockRoot);
    cancelPollTimer = setInterval(() => {
      const sig = readCancelSignal(stateRoot);
      if (!sig || typeof sig.canceledAtMs !== "number") return;
      if (sig.canceledAtMs < startedAtMs) return;
      const sigConversationId =
        typeof sig.conversationId === "string" ? sig.conversationId.trim() : "";
      if (conversationId && sigConversationId && sigConversationId === conversationId) {
        triggerAbort("USER_CANCELED");
        return;
      }
      const sigCwd =
        typeof sig.cwd === "string" && sig.cwd.trim() ? normComparePath(sig.cwd) : "";
      if (!sigCwd || sigCwd === normTargetCwd || sigCwd === normLockRoot) {
        triggerAbort("USER_CANCELED");
      }
    }, CANCEL_POLL_MS);
    if (typeof cancelPollTimer.unref === "function") cancelPollTimer.unref();

    // Layer 3: Adaptive timeout
    timeoutTimer = setTimeout(() => {
      triggerAbort("TIMEOUT");
    }, timeoutSec * 1000);
    if (typeof timeoutTimer.unref === "function") timeoutTimer.unref();

    let runThrownError = null;
    try {
      if (!abortReason) {
        const promptText = buildUserTaskPrompt({
          task,
          plan,
          allowedFiles: allowedFilesList,
          readOnly: isReadOnly,
        });
        await agent.prompt(promptText);
      }
    } catch (err) {
      runThrownError = err?.message || String(err);
    }

    // Extract latest assistant text / error from final transcript
    const msgs = agent.state?.messages || [];
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m?.role === "assistant") {
        const txt = extractTextFromMessage(m);
        if (txt && !finalText) finalText = txt;
        if (m.errorMessage && !lastAssistantError) lastAssistantError = m.errorMessage;
        break;
      }
    }

    // Persist session for multi-turn rework
    saveSessionMessages(
      sessionId,
      msgs,
      { cwd: targetCwd, provider: resolvedProviderId, model: resolvedModelObj.id },
      projectDataDir
    );

    // Layer 2 post-run Git scope verification & auto-rollback
    const scopeCheck = enforceRollbackFn(repoSnapshot, allowedFilesList, isReadOnly) || {};
    const rolledBack = Array.isArray(scopeCheck.rolledBack) ? scopeCheck.rolledBack : [];
    const modifiedPreExisting = Array.isArray(scopeCheck.modifiedPreExisting)
      ? scopeCheck.modifiedPreExisting
      : [];
    const restoreFailed = Array.isArray(scopeCheck.restoreFailed) ? scopeCheck.restoreFailed : [];
    const keptAllowed = Array.isArray(scopeCheck.keptAllowed) ? scopeCheck.keptAllowed : [];
    const hasOutOfScope = rolledBack.length > 0 || modifiedPreExisting.length > 0;
    const gitStatusCheckFailed =
      !isReadOnly &&
      repoSnapshot.isGitRepo &&
      !scopeCheck.checked &&
      scopeCheck.reason === "git_status_failed";

    let statusLabel = "0";
    let isError = false;
    if (abortReason === "TIMEOUT") {
      statusLabel = "TIMEOUT";
      isError = true;
    } else if (abortReason) {
      statusLabel = `ABORTED (${abortReason})`;
      isError = true;
    } else if (runThrownError) {
      statusLabel = `ERROR (${runThrownError})`;
      isError = true;
    } else if (lastAssistantError) {
      statusLabel = `API_ERROR (${lastAssistantError})`;
      isError = true;
    } else if (restoreFailed.length > 0) {
      statusLabel = "ROLLBACK_FAILED";
      isError = true;
    } else if (gitStatusCheckFailed) {
      statusLabel = "SCOPE_CHECK_FAILED";
      isError = true;
    } else if (hasOutOfScope) {
      statusLabel = "OUT_OF_SCOPE_ROLLED_BACK";
      isError = true;
    } else if (hitMaxSteps) {
      statusLabel = "MAX_STEPS_REACHED";
      isError = false; // partial progress preserved with sessionId
    }

    const elapsedMs = Date.now() - startedAtMs;
    const elapsedSec = (elapsedMs / 1000).toFixed(1);

    reportLines.push(
      "",
      "## Final Answer",
      "",
      finalText || "(empty)",
      "",
      "## Result",
      "",
      `- status: ${statusLabel}`,
      `- steps: ${steps}/${maxSteps}`,
      `- elapsedSec: ${elapsedSec}`,
      `- tokens: in=${totalInputTokens}, out=${totalOutputTokens}, cacheRead=${totalCacheReadTokens}, cacheWrite=${totalCacheWriteTokens}`,
      `- costUsd: ${totalCostUsd.toFixed(6)}`,
      ...(blockedToolCalls.length > 0 ? [`- blockedToolCalls: ${blockedToolCalls.join(" ; ")}`] : []),
      ...(rolledBack.length > 0 ? [`- rolledBack: ${rolledBack.join(", ")}`] : []),
      ...(modifiedPreExisting.length > 0
        ? [`- modifiedPreExisting: ${modifiedPreExisting.join(", ")}`]
        : []),
      ...(restoreFailed.length > 0 ? [`- restoreFailed: ${restoreFailed.join(", ")}`] : []),
      ...(gitStatusCheckFailed ? [`- scopeCheck: git_status_failed`] : []),
      ""
    );

    try {
      fs.writeFileSync(reportAbsPath, reportLines.join("\n"), "utf8");
      pruneOldFiles(reportsDir, MAX_REPORTS_PER_REPO, (n) => n.endsWith(".md"));
    } catch {
      // best-effort report write
    }

    appendInvocationLedger(
      stateRoot,
      {
        ts: Date.now(),
        cwd: targetCwd,
        project: path.basename(lockRoot),
        projectId: process.env.ANTIGRAVITY_PROJECT_ID || "",
        provider: resolvedProviderId,
        model: resolvedModelObj.id,
        reasoningEffort: effectiveThinkingLevel,
        readOnly: isReadOnly,
        steps,
        elapsedMs,
        inputTokens: totalInputTokens,
        outputTokens: totalOutputTokens,
        cacheReadTokens: totalCacheReadTokens,
        cacheWriteTokens: totalCacheWriteTokens,
        costUsd: totalCostUsd,
        status: statusLabel,
      },
      { projectRoot }
    );

    logger?.info("pig_run.done", {
      status: statusLabel,
      steps,
      elapsedSec,
      inTok: totalInputTokens,
      outTok: totalOutputTokens,
      costUsd: totalCostUsd,
      sessionId,
      rolledBack: rolledBack.length,
      restoreFailed: restoreFailed.length,
    });

    const summary = [
      `status: ${statusLabel}`,
      ...(displaySummary ? [`summary: ${displaySummary}`] : []),
      `provider: ${resolvedProviderId}`,
      `model: ${resolvedModelObj.id}`,
      `reasoningEffort: ${reasoningEffort}`,
      `steps: ${steps}/${maxSteps}`,
      `elapsedSec: ${elapsedSec}`,
      `tokens: in=${totalInputTokens}, out=${totalOutputTokens}, cacheRead=${totalCacheReadTokens}, cacheWrite=${totalCacheWriteTokens}`,
      `costUsd: ${totalCostUsd.toFixed(6)}`,
      `sessionId: ${sessionId}`,
      ...(isReadOnly ? [`readOnly: true`] : []),
      ...(blockedToolCalls.length > 0
        ? [`TOOL_GUARD_BLOCKED: ${blockedToolCalls.slice(0, 5).join(" | ")}`]
        : []),
      ...(rolledBack.length > 0
        ? [`OUT_OF_SCOPE_ROLLED_BACK: ${rolledBack.join(", ")}`]
        : []),
      ...(modifiedPreExisting.length > 0
        ? [`PRE_EXISTING_DIRTY_TAMPERED: ${modifiedPreExisting.join(", ")}`]
        : []),
      ...(restoreFailed.length > 0
        ? [`ROLLBACK_FAILED: ${restoreFailed.join(", ")}`]
        : []),
      ...(gitStatusCheckFailed
        ? [
            `SCOPE_CHECK_FAILED: git status failed after worker run; rollback could not be verified.`,
          ]
        : []),
      ...(hasOutOfScope && keptAllowed.length > 0
        ? [
            `WARNING_PARTIAL_WORKTREE: allowed edits kept in [${keptAllowed.join(", ")}]; verify compatibility after rollback.`,
          ]
        : []),
      ...(notGitWarning
        ? [
            `WARNING_NOT_GIT_REPO: cwd is not a Git repository; post-run Git rollback skipped (tool-level whitelist guard was still active).`,
          ]
        : []),
      `report: ${reportAbsPath.replaceAll("\\", "/")}`,
      "---- summary ----",
      ...conciseLog.slice(-20),
      ...(finalText ? ["", finalText] : []),
    ].join("\n");

    return {
      isError,
      content: [{ type: "text", text: summary }],
    };
  } finally {
    if (activeRunKey) activeWorkerRuns.delete(activeRunKey);
    if (cancelPollTimer) clearInterval(cancelPollTimer);
    if (timeoutTimer) clearTimeout(timeoutTimer);
    if (triggerAbort) activeAbortHandlers.delete(triggerAbort);
    if (mcpSignal && onMcpAbort) {
      try {
        mcpSignal.removeEventListener("abort", onMcpAbort);
      } catch {
        // ignore
      }
    }
    try {
      fs.unlinkSync(lockPath);
    } catch {
      // ignore
    }
    activeWorkerCleanups.delete(cleanupPromise);
    resolveWorkerCleanup();
  }
}
