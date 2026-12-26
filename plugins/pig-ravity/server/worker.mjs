import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_REASONING_EFFORT,
  STATE_ROOT,
  getDefaultMaxStepsForEffort,
  getDefaultTimeoutForEffort,
  loadPluginConfig,
  normalizeReasoningEffort,
  resolvePiModel,
  resolveProviderApiKey,
} from "./config.mjs";
import { pruneOldFiles } from "./logger.mjs";
import {
  acquireLockWithStaleRecovery,
  captureRepoSnapshot,
  enforceScopeAndRollback,
  isForbiddenBashCommand,
  isToolWritePathAllowed,
} from "./scope-guard.mjs";
import { appendUsageLedger } from "./usage.mjs";

const MAX_REPORTS_PER_REPO = 20;
const MAX_SAVED_SESSIONS = 30;
const CANCEL_POLL_MS = 250;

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

export function abortAllActiveWorkers(reason = "PROCESS_EXIT") {
  for (const fn of activeAbortHandlers) {
    try {
      fn(reason);
    } catch {
      // ignore
    }
  }
}

function repoStateDirFor(targetCwd, stateRoot = STATE_ROOT) {
  const norm = path.resolve(targetCwd).replaceAll("\\", "/").toLowerCase();
  const hash = crypto.createHash("sha1").update(norm).digest("hex").slice(0, 12);
  const slug = path.basename(targetCwd).replace(/[^a-zA-Z0-9._-]/g, "_") || "repo";
  return path.join(stateRoot, "repos", `${slug}-${hash}`);
}

function formatLocalIsoForFilename(date = new Date()) {
  const pad = (n, len = 2) => String(n).padStart(len, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}-${pad(date.getMilliseconds(), 3)}`;
}

function getSessionFilePath(sessionId, stateRoot = STATE_ROOT) {
  const safeId = sessionId.replace(/[^a-zA-Z0-9._-]/g, "_");
  return path.join(stateRoot, "sessions", `${safeId}.json`);
}

function loadSessionMessages(sessionId, stateRoot = STATE_ROOT) {
  const filePath = getSessionFilePath(sessionId, stateRoot);
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return Array.isArray(parsed?.messages) ? parsed.messages : null;
  } catch {
    return null;
  }
}

function saveSessionMessages(sessionId, messages, meta, stateRoot = STATE_ROOT) {
  try {
    const sessionsDir = path.join(stateRoot, "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    // Keep only serializable non-empty messages, capped to prevent runaway file growth
    const trimmed = Array.isArray(messages) ? messages.slice(-80) : [];
    fs.writeFileSync(
      getSessionFilePath(sessionId, stateRoot),
      JSON.stringify({ sessionId, updatedAt: new Date().toISOString(), ...meta, messages: trimmed }),
      "utf8"
    );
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

export async function runPiWorkerTask(
  {
    task,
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
  { extra = {}, logger, stateRoot = STATE_ROOT } = {}
) {
  if (typeof task !== "string" || task.trim().length === 0) {
    return {
      isError: true,
      content: [{ type: "text", text: "error: task must be a non-empty string" }],
    };
  }

  const isReadOnly = Boolean(read_only);
  const allowUnrestricted = Boolean(allow_unrestricted);
  const allowedFilesList = Array.isArray(allowed_files)
    ? allowed_files.filter((x) => typeof x === "string" && x.trim().length > 0).map((x) => x.trim())
    : [];

  if (!isReadOnly && allowedFilesList.length === 0 && !allowUnrestricted) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: "error: allowed_files is required for write tasks to prevent scope drift (pass a non-empty allowed_files array, set read_only: true for read-only tasks, or pass allow_unrestricted: true explicitly).",
        },
      ],
    };
  }

  const pluginCfg = loadPluginConfig();
  const resolvedProviderId =
    typeof provider === "string" && provider.trim().length > 0
      ? provider.trim()
      : pluginCfg.defaultProvider;

  const resolvedModelId =
    typeof model === "string" && model.trim().length > 0
      ? model.trim()
      : resolvedProviderId === pluginCfg.defaultProvider
        ? pluginCfg.defaultModel
        : null;

  const { key: apiKey, source: keySource } = resolveProviderApiKey(resolvedProviderId, pluginCfg, {
    forceRefresh: true,
  });
  if (!apiKey) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: `error: provider "${resolvedProviderId}" has no API key configured (${keySource})`,
        },
      ],
    };
  }

  const { models, model: resolvedModelObj } = await resolvePiModel(
    resolvedProviderId,
    resolvedModelId || pluginCfg.defaultModel,
    pluginCfg
  );
  if (!resolvedModelObj) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: `error: model "${resolvedModelId}" not found on provider "${resolvedProviderId}". Call pig_list_providers to inspect available models.`,
        },
      ],
    };
  }

  const reasoningEffort = normalizeReasoningEffort(
    reasoning_effort,
    pluginCfg.reasoningEffort || DEFAULT_REASONING_EFFORT
  );

  const timeoutSec =
    typeof timeout_sec === "number" && Number.isFinite(timeout_sec) && timeout_sec > 0
      ? Math.floor(timeout_sec)
      : getDefaultTimeoutForEffort(reasoningEffort, pluginCfg);

  const maxSteps =
    typeof max_steps === "number" && Number.isFinite(max_steps) && max_steps > 0
      ? Math.floor(max_steps)
      : getDefaultMaxStepsForEffort(reasoningEffort, pluginCfg);

  const targetCwd =
    typeof cwd === "string" && cwd.trim().length > 0 ? path.resolve(cwd) : process.cwd();
  if (!fs.existsSync(targetCwd)) {
    return {
      isError: true,
      content: [{ type: "text", text: `error: cwd does not exist: ${targetCwd}` }],
    };
  }

  const repoSnapshot = captureRepoSnapshot(targetCwd);
  const notGitWarning = !repoSnapshot.isGitRepo && !isReadOnly;

  const repoStateDir = repoStateDirFor(targetCwd, stateRoot);
  const reportsDir = path.join(repoStateDir, "reports");
  const lockPath = path.join(repoStateDir, "lock");
  fs.mkdirSync(reportsDir, { recursive: true });

  const lockResult = acquireLockWithStaleRecovery(lockPath);
  if (!lockResult.acquired) {
    logger?.warn("pig_run.busy", { cwd: targetCwd, reason: lockResult.reason });
    return {
      isError: true,
      content: [{ type: "text", text: lockResult.reason }],
    };
  }

  const startedAtMs = Date.now();
  const sessionId =
    typeof session_id === "string" && session_id.trim().length > 0
      ? session_id.trim()
      : `ses_${crypto.randomUUID().replaceAll("-", "")}`;

  const resumedMessages =
    typeof session_id === "string" && session_id.trim().length > 0
      ? loadSessionMessages(sessionId, stateRoot)
      : null;

  const reportAbsPath = path.join(reportsDir, `${formatLocalIsoForFilename()}.md`);
  const reportLines = [
    "# PiG-ravity Worker Report",
    "",
    `- startedAt: ${new Date(startedAtMs).toISOString()}`,
    `- cwd: ${targetCwd}`,
    `- provider: ${resolvedProviderId}`,
    `- model: ${resolvedModelObj.id}`,
    `- reasoningEffort: ${reasoningEffort}`,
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
    readOnly: isReadOnly,
    maxSteps,
    timeoutSec,
    sessionId,
    resumed: Boolean(resumedMessages),
    cwd: targetCwd,
  });

  const { Agent } = await import("@earendil-works/pi-agent-core");
  const coding = await import("@earendil-works/pi-coding-agent");

  const shellTool =
    process.platform === "win32"
      ? coding.createPowerShellTool(targetCwd)
      : coding.createBashTool(targetCwd);

  const tools = isReadOnly
    ? [coding.createReadTool(targetCwd), shellTool]
    : [
        coding.createReadTool(targetCwd),
        coding.createEditTool(targetCwd),
        coding.createWriteTool(targetCwd),
        shellTool,
      ];

  let steps = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let hitMaxSteps = false;
  let abortReason = null;
  let blockedToolCalls = [];
  let lastAssistantError = null;
  let finalText = "";

  const agent = new Agent({
    initialState: {
      systemPrompt: STRICT_WORKER_SYSTEM_PROMPT,
      model: resolvedModelObj,
      thinkingLevel: reasoningEffort,
      tools,
      ...(resumedMessages ? { messages: resumedMessages } : {}),
    },
    streamFn: models.streamSimple.bind(models),
    getApiKey: (prov) => {
      const res = resolveProviderApiKey(prov || resolvedProviderId, pluginCfg, {
        forceRefresh: false,
      });
      return res.key || apiKey;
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
      const u = ctx.message?.usage;
      if (u) {
        const inTok = (Number(u.input) || 0) + (Number(u.cacheRead) || 0) + (Number(u.cacheWrite) || 0);
        const outTok = Number(u.output) || 0;
        totalInputTokens += inTok;
        totalOutputTokens += outTok;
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
  });

  agent.subscribe((ev) => {
    if (ev.type === "tool_execution_start") {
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

  const triggerAbort = (reason) => {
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
  const mcpSignal = extra?.signal;
  const onMcpAbort = () => triggerAbort("MCP_CANCELLED");
  if (mcpSignal) {
    if (mcpSignal.aborted) {
      triggerAbort("MCP_CANCELLED");
    } else {
      mcpSignal.addEventListener("abort", onMcpAbort, { once: true });
    }
  }

  // Layer 2: Stop Hook cancel signal file polling (USER_CANCELED fallback)
  const normTargetCwd = path.resolve(targetCwd).replaceAll("\\", "/").toLowerCase();
  const cancelPollTimer = setInterval(() => {
    const sig = readCancelSignal(stateRoot);
    if (!sig || typeof sig.canceledAtMs !== "number") return;
    if (sig.canceledAtMs < startedAtMs) return;
    const sigCwd =
      typeof sig.cwd === "string" && sig.cwd.trim()
        ? path.resolve(sig.cwd).replaceAll("\\", "/").toLowerCase()
        : "";
    if (!sigCwd || sigCwd === normTargetCwd) {
      triggerAbort("USER_CANCELED");
    }
  }, CANCEL_POLL_MS);
  if (typeof cancelPollTimer.unref === "function") cancelPollTimer.unref();

  // Layer 3: Adaptive timeout
  const timeoutTimer = setTimeout(() => {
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
  } finally {
    clearInterval(cancelPollTimer);
    clearTimeout(timeoutTimer);
    activeAbortHandlers.delete(triggerAbort);
    if (mcpSignal) {
      mcpSignal.removeEventListener("abort", onMcpAbort);
    }
    try {
      fs.unlinkSync(lockPath);
    } catch {
      // ignore
    }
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
    stateRoot
  );

  // Layer 2 post-run Git scope verification & auto-rollback
  const scopeCheck = enforceScopeAndRollback(repoSnapshot, allowedFilesList, isReadOnly);
  const hasOutOfScope =
    scopeCheck.rolledBack.length > 0 || scopeCheck.modifiedPreExisting.length > 0;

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
  } else if (hasOutOfScope) {
    statusLabel = "OUT_OF_SCOPE_ROLLED_BACK";
    isError = true;
  } else if (hitMaxSteps) {
    statusLabel = "MAX_STEPS_REACHED";
    isError = false; // partial progress preserved with sessionId
  }

  const elapsedSec = ((Date.now() - startedAtMs) / 1000).toFixed(1);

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
    `- tokens: in=${totalInputTokens}, out=${totalOutputTokens}`,
    ...(blockedToolCalls.length > 0 ? [`- blockedToolCalls: ${blockedToolCalls.join(" ; ")}`] : []),
    ...(scopeCheck.rolledBack.length > 0 ? [`- rolledBack: ${scopeCheck.rolledBack.join(", ")}`] : []),
    ...(scopeCheck.modifiedPreExisting.length > 0
      ? [`- modifiedPreExisting: ${scopeCheck.modifiedPreExisting.join(", ")}`]
      : []),
    ""
  );

  try {
    fs.writeFileSync(reportAbsPath, reportLines.join("\n"), "utf8");
    pruneOldFiles(reportsDir, MAX_REPORTS_PER_REPO, (n) => n.endsWith(".md"));
  } catch {
    // best-effort report write
  }

  appendUsageLedger(stateRoot, {
    ts: Date.now(),
    cwd: targetCwd,
    provider: resolvedProviderId,
    model: resolvedModelObj.id,
    inputTokens: totalInputTokens,
    outputTokens: totalOutputTokens,
    exitCode: statusLabel,
  });

  logger?.info("pig_run.done", {
    status: statusLabel,
    steps,
    elapsedSec,
    inTok: totalInputTokens,
    outTok: totalOutputTokens,
    sessionId,
    rolledBack: scopeCheck.rolledBack.length,
  });

  const summary = [
    `status: ${statusLabel}`,
    `provider: ${resolvedProviderId}`,
    `model: ${resolvedModelObj.id}`,
    `reasoningEffort: ${reasoningEffort}`,
    `steps: ${steps}/${maxSteps}`,
    `elapsedSec: ${elapsedSec}`,
    `tokens: in=${totalInputTokens}, out=${totalOutputTokens}`,
    `sessionId: ${sessionId}`,
    ...(isReadOnly ? [`readOnly: true`] : []),
    ...(blockedToolCalls.length > 0 ? [`TOOL_GUARD_BLOCKED: ${blockedToolCalls.slice(0, 5).join(" | ")}`] : []),
    ...(scopeCheck.rolledBack.length > 0
      ? [`OUT_OF_SCOPE_ROLLED_BACK: ${scopeCheck.rolledBack.join(", ")}`]
      : []),
    ...(scopeCheck.modifiedPreExisting.length > 0
      ? [`PRE_EXISTING_DIRTY_TAMPERED: ${scopeCheck.modifiedPreExisting.join(", ")}`]
      : []),
    ...(hasOutOfScope && scopeCheck.keptAllowed.length > 0
      ? [
          `WARNING_PARTIAL_WORKTREE: allowed edits kept in [${scopeCheck.keptAllowed.join(", ")}]; verify compatibility after rollback.`,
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
}
