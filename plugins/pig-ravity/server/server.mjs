import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  CONFIG_PATH,
  SERVER_DIR,
  STATE_ROOT,
  VALID_REASONING_EFFORTS,
  discoverProviders,
  exportShareableModelConfig,
  getFullProviderCatalog,
  getPiModels,
  getBuiltinProviderEnvMap,
  importShareableModelConfig,
  loadPluginConfig,
  resolvePiModel,
  resolveProviderApiKey,
  savePluginConfig,
} from "./config.mjs";
import { setStoredApiKey, deleteStoredApiKey } from "./credentials.mjs";
import { createLogger } from "./logger.mjs";
import { generateRepoMap } from "./repo-map.mjs";
import { aggregatePluginStats, VALID_RANGES } from "./stats.mjs";
import {
  abortAllActiveWorkers,
  getActiveWorkerRuns,
  runPiWorkerTask,
  waitForActiveWorkersShutdown,
} from "./worker.mjs";
import {
  applyPluginUpdate,
  checkForPluginUpdate,
  getCachedUpdateStatus,
} from "./update-check.mjs";

const __filename = fileURLToPath(import.meta.url);
const PLUGIN_INSTALL_ROOT = path.resolve(SERVER_DIR, "..");

export const DASHBOARD_APP_URI = "ui://pig-ravity/dashboard.html";

const DASHBOARD_MIME_TYPE = "text/html;profile=mcp-app";

const DASHBOARD_RESOURCE_META = {
  ui: { prefersBorder: false },
  "com.google.antigravity/ui": { scrollable: false },
};

export function getDashboardHtmlPath() {
  const envPath = process.env.PIG_DASHBOARD_HTML;
  if (typeof envPath === "string" && envPath.trim().length > 0) {
    return envPath.trim();
  }
  return path.join(SERVER_DIR, "dashboard-app.html");
}

const APP_ONLY_META = { ui: { visibility: ["app"] } };

const NUMERIC_TIER_MAP_SCHEMA = (description) => ({
  type: "object",
  description,
  properties: {
    low: { type: "number", description: "Low tier value." },
    high: { type: "number", description: "High tier value." },
    max: { type: "number", description: "Max tier value." },
  },
  additionalProperties: false,
});

const TOOL_DEFINITIONS = [
  {
    name: "pig_list_providers",
    description:
      "List available Pi model providers with compact summaries: masked API key availability (never exposing secrets), authentication source, recommended models, and the plugin's configured defaults (defaultProvider, defaultModel, reasoningEffort).",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "pig_repo_map",
    description:
      "Fast, zero-LLM incremental repository map (paths + exported classes/functions/interfaces/types, respecting .gitignore). Call before pig_run to locate exact files and symbols without wasting orchestrator tokens.",
    inputSchema: {
      type: "object",
      properties: {
        cwd: {
          type: "string",
          description: "Workspace repository root path.",
        },
        subdir: {
          type: "string",
          description: "Optional subdirectory relative to cwd to focus the map.",
        },
        max_lines: {
          type: "number",
          description: "Optional max file lines to return (default 250, max 800).",
        },
        refresh: {
          type: "boolean",
          description: "Set true to bypass incremental mtime cache and re-parse all files.",
        },
        generate: {
          type: "boolean",
          description:
            "Set true to generate and persist the index into <project>/.pig-ravity/ when cache is empty.",
        },
      },
      required: ["cwd"],
      additionalProperties: false,
    },
  },
  {
    name: "pig_run",
    description:
      "Dispatch a single tightly-scoped coding or read-only step to the in-process minimalist Pi worker (~300-token prompt, 4 core tools, tool-level + Git dual whitelist protection, step limits, multi-turn session_id, and synchronized cancellation). Works with any configured provider/model.",
    inputSchema: {
      type: "object",
      properties: {
        summary: {
          type: "string",
          description:
            "简短中文任务标题（6-16字，如「修复面板截断」），便于对话与面板人类阅读",
        },
        task: {
          type: "string",
          description:
            "Self-contained, tightly-scoped single-step instruction (exact files, symbols/locations, and verification command; no design freedom).",
        },
        allowed_files: {
          type: "array",
          items: { type: "string" },
          description:
            "Required for write tasks (unless allow_unrestricted: true): relative paths or directory prefixes ending with '/' that the worker may modify. Enforced proactively in write/edit tools and post-run via Git rollback.",
        },
        read_only: {
          type: "boolean",
          description:
            "Set true for code reviews or read-only audits; mounts only read + shell tools and rolls back any file modifications.",
        },
        allow_unrestricted: {
          type: "boolean",
          description:
            "Explicit opt-out to bypass the allowed_files requirement (default false). Requires allowUnrestricted: true to be enabled in the plugin config.json first; otherwise the request is rejected.",
        },
        provider: {
          type: "string",
          description: "Optional provider ID (defaults to config.json defaultProvider).",
        },
        model: {
          type: "string",
          description: "Optional model ID (defaults to config.json defaultModel).",
        },
        reasoning_effort: {
          type: "string",
          enum: [...VALID_REASONING_EFFORTS],
          description:
            "Provider-agnostic reasoning effort chosen by the orchestrator per task complexity: 'off'/'minimal'/'low' for simple/mechanical edits, 'medium'/'high' for standard features, bugfixes and reviews, 'xhigh'/'max' for complex algorithms or deep debugging. Adaptive step/time caps map to low/high/max tiers.",
        },
        plan: {
          type: "string",
          description: "Optional relative path to a plan file (e.g. docs/plans/001-step.md).",
        },
        cwd: {
          type: "string",
          description: "Working directory for the worker (pass workspace root explicitly).",
        },
        max_steps: {
          type: "number",
          description: "Optional max assistant turns (adaptive default by effort tier: low=12, high=20, max=30).",
        },
        timeout_sec: {
          type: "number",
          description: "Optional timeout in seconds (adaptive default by effort tier: low=300s, high=600s, max=900s).",
        },
        session_id: {
          type: "string",
          description: "Optional session_id from a previous pig_run to continue rework with preserved context.",
        },
      },
      required: ["task"],
      additionalProperties: false,
    },
  },
  {
    name: "pig_dashboard",
    title: "PiG-ravity",
    description:
      "Open the PiG-ravity dashboard MCP App: live plugin invocation statistics, provider credential and model routing configuration, and provider health testing.",
    inputSchema: {
      type: "object",
      properties: {
        tab: {
          type: "string",
          enum: ["stats", "config"],
          description: "Optional initial tab to display (default 'stats').",
        },
        range: {
          type: "string",
          enum: [...VALID_RANGES],
          description: "Optional statistics range (default '30d').",
        },
      },
      additionalProperties: false,
    },
    _meta: {
      ui: { resourceUri: DASHBOARD_APP_URI },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "PiG-ravity", hideFloatingComposer: true },
          { type: "global", title: "PiG-ravity" },
        ],
      },
    },
  },
  {
    name: "pig_ui_get_state",
    description:
      "UI-only: fetch live dashboard state (plugin invocation stats, plugin config, and optionally the full provider/model catalog with masked credential status).",
    inputSchema: {
      type: "object",
      properties: {
        range: {
          type: "string",
          enum: [...VALID_RANGES],
          description: "Optional statistics range (default '30d').",
        },
        includeCatalog: {
          type: "boolean",
          description: "Include the full provider/model catalog (default true).",
        },
        forceRefreshEnv: {
          type: "boolean",
          description: "Force re-reading environment credentials from the OS (default false).",
        },
        forceUpdateCheck: {
          type: "boolean",
          description: "Force a fresh remote plugin update check (default false).",
        },
        checkUpdate: {
          type: "boolean",
          description: "Run a plugin update check (uses cache unless forceUpdateCheck is true).",
        },
        applyUpdate: {
          type: "boolean",
          description:
            "Apply the latest plugin update from GitHub immediately (auto-skipped inside a source repository).",
        },
      },
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: "pig_ui_save_config",
    description:
      "UI-only: persist plugin configuration changes (default provider/model, reasoning effort, unrestricted flag, effort caps, Antigravity edit policy, custom providers).",
    inputSchema: {
      type: "object",
      properties: {
        defaultProvider: { type: "string", description: "Default provider ID (empty string to unset)." },
        defaultModel: { type: "string", description: "Default model ID (empty string to unset)." },
        reasoningEffort: {
          type: "string",
          enum: [...VALID_REASONING_EFFORTS],
          description: "Default reasoning effort.",
        },
        allowUnrestricted: {
          type: "boolean",
          description: "Allow pig_run with allow_unrestricted: true.",
        },
        autoUpdate: {
          type: "boolean",
          description: "Automatically download and apply updates from GitHub when available (default true).",
        },
        maxStepsByEffort: NUMERIC_TIER_MAP_SCHEMA("Max steps per effort tier."),
        timeoutSecByEffort: NUMERIC_TIER_MAP_SCHEMA("Timeout seconds per effort tier."),
        antigravityCodeEdit: {
          type: "object",
          description: "Antigravity code edit hook policy.",
          properties: {
            mode: { type: "string", enum: ["ask", "strict", "allow"] },
          },
          additionalProperties: false,
        },
        customProviders: {
          type: "object",
          description: "Custom OpenAI-compatible provider definitions keyed by provider id (null deletes).",
        },
        modelProfile: {
          type: "object",
          description:
            "Shareable model-only profile (see templates/model-config.json). API keys, headers, security and limit settings are ignored.",
        },
      },
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: "pig_ui_set_credential",
    description:
      "UI-only: store or delete a provider API key in the local credential store (empty apiKey deletes the stored key). Never returns the raw key.",
    inputSchema: {
      type: "object",
      properties: {
        provider: { type: "string", description: "Provider ID." },
        apiKey: {
          type: "string",
          description: "API key to store; pass an empty string to delete the stored key.",
        },
      },
      required: ["provider", "apiKey"],
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
  {
    name: "pig_ui_test_provider",
    description:
      "UI-only: run a 10-second minimal ping against a provider/model using resolved credentials to verify connectivity.",
    inputSchema: {
      type: "object",
      properties: {
        provider: { type: "string", description: "Provider ID." },
        model: { type: "string", description: "Optional model ID; defaults to the provider's default/first model." },
      },
      required: ["provider"],
      additionalProperties: false,
    },
    _meta: APP_ONLY_META,
  },
];

export function getToolDefinitions() {
  return TOOL_DEFINITIONS.slice();
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function errorResult(text) {
  return { isError: true, content: [{ type: "text", text }] };
}

function validateValueAgainstSchema(schema, value, label, errors) {
  if (!schema || typeof schema !== "object") return;

  if (schema.type === "string") {
    if (typeof value !== "string") {
      errors.push(`${label} must be a string (got ${value === null ? "null" : typeof value})`);
      return;
    }
    if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
      errors.push(`${label} must be one of: ${schema.enum.join(", ")}`);
    }
    return;
  }

  if (schema.type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      errors.push(`${label} must be a finite number (got ${value === null ? "null" : typeof value})`);
    }
    return;
  }

  if (schema.type === "boolean") {
    if (typeof value !== "boolean") {
      errors.push(`${label} must be a boolean (got ${value === null ? "null" : typeof value})`);
    }
    return;
  }

  if (schema.type === "array") {
    if (!Array.isArray(value)) {
      errors.push(`${label} must be an array (got ${value === null ? "null" : typeof value})`);
      return;
    }
    if (schema.items) {
      value.forEach((item, index) => {
        validateValueAgainstSchema(schema.items, item, `${label}[${index}]`, errors);
      });
    }
    return;
  }

  if (schema.type === "object") {
    if (!isPlainObject(value)) {
      errors.push(`${label} must be an object (got ${value === null ? "null" : Array.isArray(value) ? "array" : typeof value})`);
      return;
    }
    const props = isPlainObject(schema.properties) ? schema.properties : {};
    if (Array.isArray(schema.required)) {
      for (const req of schema.required) {
        if (!Object.prototype.hasOwnProperty.call(value, req) || value[req] === undefined) {
          errors.push(`${label}.${req} is required`);
        }
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!Object.prototype.hasOwnProperty.call(props, key)) {
          errors.push(`${label}.${key} is not allowed`);
        }
      }
    }
    for (const [key, subSchema] of Object.entries(props)) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
      validateValueAgainstSchema(subSchema, value[key], `${label}.${key}`, errors);
    }
    return;
  }

  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push(`${label} must be one of: ${schema.enum.join(", ")}`);
  }
}

export function validateToolArgs(name, args) {
  const tool = TOOL_DEFINITIONS.find((t) => t.name === name);
  if (!tool) {
    return errorResult(`unknown tool: ${name}`);
  }
  if (!isPlainObject(args)) {
    const got = args === null ? "null" : Array.isArray(args) ? "array" : typeof args;
    return errorResult(`invalid arguments (${name}): arguments must be a plain object (got ${got})`);
  }
  const errors = [];
  validateValueAgainstSchema(tool.inputSchema, args, "args", errors);
  if (errors.length > 0) {
    return errorResult(`invalid arguments (${name}): ${errors.join("; ")}`);
  }
  return null;
}

async function buildActiveProviderStatus(
  pluginCfg,
  { stateRoot, forceRefreshEnv = false, deps }
) {
  const resolveKeyFn = deps?.resolveProviderApiKey || resolveProviderApiKey;
  const getPiModelsFn = deps?.getPiModels || getPiModels;

  const status = {
    configured: false,
    provider: "",
    model: "",
    available: false,
    authSource: "none",
    maskedHint: "",
    envVars: [],
    reasoningEffort:
      typeof pluginCfg?.reasoningEffort === "string" ? pluginCfg.reasoningEffort : "low",
    totalProviders: 0,
  };

  let models = null;
  try {
    models = await getPiModelsFn(pluginCfg);
  } catch {
    models = null;
  }

  let providerIds = [];
  try {
    if (models && typeof models.getProviders === "function") {
      providerIds = models
        .getProviders()
        .map((p) => (p && typeof p.id === "string" ? p.id : null))
        .filter(Boolean);
    }
  } catch {
    providerIds = [];
  }
  status.totalProviders = providerIds.length;

  const providerId =
    typeof pluginCfg?.defaultProvider === "string" ? pluginCfg.defaultProvider.trim() : "";
  let modelId =
    typeof pluginCfg?.defaultModel === "string" ? pluginCfg.defaultModel.trim() : "";

  if (!providerId) return status;

  status.configured = true;
  status.provider = providerId;

  try {
    const keyRes = resolveKeyFn(providerId, pluginCfg, {
      forceRefresh: forceRefreshEnv,
      stateRoot,
    });
    status.available = Boolean(keyRes?.key);
    status.authSource = keyRes?.source || "none";
    status.maskedHint = keyRes?.maskedHint || "";
    status.envVars = Array.isArray(keyRes?.envCandidates) ? keyRes.envCandidates : [];
  } catch {
    // keep defaults
  }

  if (!modelId && models) {
    try {
      const providerEntry =
        typeof models.getProvider === "function" ? models.getProvider(providerId) : null;
      if (providerEntry && typeof providerEntry.getDefaultModelId === "function") {
        modelId = providerEntry.getDefaultModelId() || "";
      }
      if (!modelId && providerEntry && typeof providerEntry.getModels === "function") {
        const list = providerEntry.getModels() || [];
        if (Array.isArray(list) && list.length > 0 && typeof list[0]?.id === "string") {
          modelId = list[0].id;
        }
      }
    } catch {
      // ignore
    }
  }
  status.model = modelId;

  return status;
}

function buildDashboardSummaryText({ stats, config, activeProviderStatus }) {
  const s = stats?.summary || {};
  const range = stats?.range || "30d";
  const cfgLine = config?.defaultProvider
    ? `default provider=${config.defaultProvider}, default model=${config.defaultModel || "(unset)"}, reasoningEffort=${config.reasoningEffort}`
    : "no default provider configured yet (open the config tab to configure)";
  const activeLine = activeProviderStatus?.configured
    ? `active provider=${activeProviderStatus.provider}, model=${activeProviderStatus.model || "(unset)"}, auth=${activeProviderStatus.authSource}, available=${activeProviderStatus.available ? "yes" : "no"}`
    : "active provider=none";
  return [
    "PiG-ravity dashboard ready.",
    `Plugin invocations (${range}): runs=${s.runs ?? 0}, ok=${s.okRuns ?? 0}, warn=${s.warnRuns ?? 0}, error=${s.errorRuns ?? 0}, successRate=${s.successRate ?? 0}%, totalTokens=${s.totalTokens ?? 0}, costUsd=${Number(s.costUsd ?? 0).toFixed(6)}`,
    `Config: ${cfgLine}`,
    `Status: ${activeLine}`,
  ].join("\n");
}

function buildTestProviderPayloadError(provider, model, message) {
  return {
    ok: false,
    provider,
    model: model || "",
    latencyMs: 0,
    error: message,
  };
}

export async function executeToolCall(
  name,
  args,
  {
    extra = {},
    logger,
    stateRoot = STATE_ROOT,
    configPath = CONFIG_PATH,
    deps,
    server,
  } = {}
) {
  const activeLogger = logger || createLogger(stateRoot);

  const invalid = validateToolArgs(name, args);
  if (invalid) return invalid;

  const a = args;

  const loadConfigFn = deps?.loadPluginConfig || loadPluginConfig;
  const saveConfigFn = deps?.savePluginConfig || savePluginConfig;
  const discoverProvidersFn = deps?.discoverProviders || discoverProviders;
  const fullCatalogFn = deps?.getFullProviderCatalog || getFullProviderCatalog;
  const resolvePiModelFn = deps?.resolvePiModel || resolvePiModel;
  const resolveKeyFn = deps?.resolveProviderApiKey || resolveProviderApiKey;
  const getBuiltinEnvMapFn = deps?.getBuiltinProviderEnvMap || getBuiltinProviderEnvMap;
  const generateRepoMapFn = deps?.generateRepoMap || generateRepoMap;
  const runWorkerFn = deps?.runPiWorkerTask || runPiWorkerTask;
  const setKeyFn = deps?.setStoredApiKey || setStoredApiKey;
  const deleteKeyFn = deps?.deleteStoredApiKey || deleteStoredApiKey;
  const aggregateStatsFn =
    deps?.aggregatePluginStats || deps?.aggregateStats || aggregatePluginStats;
  const checkForUpdateFn = deps?.checkForPluginUpdate || checkForPluginUpdate;
  const applyUpdateFn = deps?.applyPluginUpdate || applyPluginUpdate;
  const getCachedUpdateFn = deps?.getCachedUpdateStatus || getCachedUpdateStatus;
  const getActiveRunsFn = deps?.getActiveWorkerRuns || getActiveWorkerRuns;

  try {
    if (name === "pig_list_providers") {
      const pluginCfg = loadConfigFn(configPath);
      const providers = await discoverProvidersFn(pluginCfg, { stateRoot });
      activeLogger.info("tool.pig_list_providers", { count: providers.length });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ defaults: pluginCfg, providers }, null, 2),
          },
        ],
        structuredContent: { defaults: pluginCfg, providers },
      };
    }

    if (name === "pig_repo_map") {
      const res = await generateRepoMapFn({
        cwd: a.cwd,
        subdir: typeof a.subdir === "string" ? a.subdir : "",
        maxLines: typeof a.max_lines === "number" ? a.max_lines : undefined,
        refresh: a.refresh === true,
        generate: a.generate === true,
        stateRoot,
      });
      activeLogger.info("tool.pig_repo_map", res?.stats);
      return { content: [{ type: "text", text: res.text }] };
    }

    if (name === "pig_run") {
      const progressToken = extra?._meta?.progressToken;
      const sendNotificationFn =
        typeof extra?.sendNotification === "function" ? extra.sendNotification : null;
      const onProgress = (p) => {
        const message =
          p && typeof p.message === "string" && p.message.trim()
            ? p.message.trim()
            : "任务执行中";
        const step = Number.isFinite(Number(p?.step)) ? Number(p.step) : 0;
        const total =
          Number.isFinite(Number(p?.total)) && Number(p.total) > 0
            ? Number(p.total)
            : undefined;
        if (sendNotificationFn && progressToken !== undefined && progressToken !== null) {
          try {
            const params = { progressToken, progress: step, message };
            if (total !== undefined) params.total = total;
            Promise.resolve(
              sendNotificationFn({ method: "notifications/progress", params })
            ).catch(() => {});
          } catch {
            // best-effort progress notification
          }
        }
        try {
          if (server && typeof server.sendLoggingMessage === "function") {
            Promise.resolve(
              server.sendLoggingMessage({
                level: "info",
                logger: "pig-ravity",
                data: message,
              })
            ).catch(() => {});
          }
        } catch {
          // best-effort logging message
        }
      };
      return await runWorkerFn(a, {
        extra,
        logger: activeLogger,
        stateRoot,
        deps,
        onProgress,
      });
    }

    if (name === "pig_dashboard") {
      const tab = a.tab === "config" ? "config" : "stats";
      const range = VALID_RANGES.includes(a.range) ? a.range : "30d";
      const pluginCfg = loadConfigFn(configPath);
      const stats = aggregateStatsFn(stateRoot, { range });
      const activeProviderStatus = await buildActiveProviderStatus(pluginCfg, {
        stateRoot,
        deps,
      });
      const structuredContent = {
        initialTab: tab,
        stats,
        config: pluginCfg,
        activeProviderStatus,
        updateStatus: getCachedUpdateFn({
          pluginRoot: PLUGIN_INSTALL_ROOT,
          stateRoot,
        }),
        activeRuns: getActiveRunsFn(),
      };
      activeLogger.info("tool.pig_dashboard", {
        tab,
        range,
        runs: stats?.summary?.runs ?? 0,
      });
      return {
        content: [
          {
            type: "text",
            text: buildDashboardSummaryText({
              stats,
              config: pluginCfg,
              activeProviderStatus,
            }),
          },
        ],
        structuredContent,
      };
    }

    if (name === "pig_ui_get_state") {
      const range = VALID_RANGES.includes(a.range) ? a.range : "30d";
      const includeCatalog = a.includeCatalog !== false;
      const forceRefreshEnv = a.forceRefreshEnv === true;
      const pluginCfg = loadConfigFn(configPath);
      const stats = aggregateStatsFn(stateRoot, { range });
      const payload = {
        stats,
        config: pluginCfg,
        shareableModelConfig: exportShareableModelConfig(pluginCfg),
        activeRuns: getActiveRunsFn(),
        updateStatus: null,
      };
      if (a.applyUpdate === true) {
        try {
          payload.updateApplyResult = await applyUpdateFn({
            pluginRoot: PLUGIN_INSTALL_ROOT,
            stateRoot,
            logger: activeLogger,
          });
        } catch (err) {
          payload.updateApplyResult = {
            ok: false,
            error: err?.message || String(err),
          };
        }
      }
      const wantUpdateCheck = a.checkUpdate === true || a.forceUpdateCheck === true;
      if (wantUpdateCheck) {
        try {
          payload.updateStatus = await checkForUpdateFn({
            pluginRoot: PLUGIN_INSTALL_ROOT,
            stateRoot,
            force: a.forceUpdateCheck === true,
            autoUpdate: Boolean(pluginCfg.autoUpdate),
            logger: activeLogger,
          });
        } catch {
          payload.updateStatus = getCachedUpdateFn({
            pluginRoot: PLUGIN_INSTALL_ROOT,
            stateRoot,
          });
        }
      } else {
        payload.updateStatus = getCachedUpdateFn({
          pluginRoot: PLUGIN_INSTALL_ROOT,
          stateRoot,
        });
        if (!payload.updateStatus && a.applyUpdate !== true) {
          // Trigger a silent, non-blocking background check to warm the cache
          try {
            Promise.resolve(
              checkForUpdateFn({
                pluginRoot: PLUGIN_INSTALL_ROOT,
                stateRoot,
                autoUpdate: Boolean(pluginCfg.autoUpdate),
                logger: activeLogger,
              })
            ).catch(() => {});
          } catch {
            // ignore
          }
        }
      }
      if (includeCatalog) {
        payload.providers = await fullCatalogFn(pluginCfg, {
          stateRoot,
          forceRefreshEnv,
        });
      }
      activeLogger.info("tool.pig_ui_get_state", {
        range,
        includeCatalog,
        providerCount: Array.isArray(payload.providers) ? payload.providers.length : 0,
      });
      const summary = [
        `PiG-ravity state (${range}): runs=${stats?.summary?.runs ?? 0}`,
        `tokens=${stats?.summary?.totalTokens ?? 0}`,
        ...(includeCatalog
          ? [`providers=${Array.isArray(payload.providers) ? payload.providers.length : 0}`]
          : []),
      ].join(", ");
      return {
        content: [{ type: "text", text: summary }],
        structuredContent: payload,
      };
    }

    if (name === "pig_ui_save_config") {
      const { modelProfile, ...rest } = a;
      const importProfileFn =
        deps?.importShareableModelConfig || importShareableModelConfig;
      let saved;
      if (modelProfile !== undefined) {
        saved = importProfileFn(modelProfile, configPath);
        if (Object.keys(rest).length > 0) {
          saved = saveConfigFn(rest, configPath);
        }
      } else {
        saved = saveConfigFn(rest, configPath);
      }
      const providers = await fullCatalogFn(saved, {
        stateRoot,
        forceRefreshEnv: true,
      });
      const shareableModelConfig = exportShareableModelConfig(saved);
      activeLogger.info("tool.pig_ui_save_config", {
        defaultProvider: saved.defaultProvider || "",
        defaultModel: saved.defaultModel || "",
        reasoningEffort: saved.reasoningEffort || "",
      });
      return {
        content: [
          {
            type: "text",
            text: `PiG-ravity config saved: defaultProvider=${saved.defaultProvider || "(unset)"}, defaultModel=${saved.defaultModel || "(unset)"}, reasoningEffort=${saved.reasoningEffort || "(unset)"}.`,
          },
        ],
        structuredContent: { saved: true, config: saved, providers, shareableModelConfig },
      };
    }

    if (name === "pig_ui_set_credential") {
      const provider = a.provider.trim();
      if (!provider) {
        return errorResult(
          'invalid arguments (pig_ui_set_credential): args.provider must be a non-empty string'
        );
      }
      const apiKey = a.apiKey;
      const status =
        apiKey.trim().length === 0
          ? deleteKeyFn(provider, stateRoot)
          : setKeyFn(provider, apiKey, stateRoot);
      const pluginCfg = loadConfigFn(configPath);
      const providers = await fullCatalogFn(pluginCfg, {
        stateRoot,
        forceRefreshEnv: true,
      });
      activeLogger.info("tool.pig_ui_set_credential", {
        provider,
        configured: Boolean(status?.configured),
        source: status?.source || "none",
      });
      return {
        content: [
          {
            type: "text",
            text: `Credential ${provider}: ${status?.configured ? "saved" : "removed"}${status?.maskedHint ? ` (${status.maskedHint})` : ""}.`,
          },
        ],
        structuredContent: { provider, status, providers },
      };
    }

    if (name === "pig_ui_test_provider") {
      const provider = a.provider.trim();
      if (!provider) {
        return errorResult(
          'invalid arguments (pig_ui_test_provider): args.provider must be a non-empty string'
        );
      }
      const pluginCfg = loadConfigFn(configPath);
      let modelId = typeof a.model === "string" ? a.model.trim() : "";
      if (!modelId) {
        const preferredProvider =
          typeof pluginCfg?.defaultProvider === "string"
            ? pluginCfg.defaultProvider.trim()
            : "";
        if (
          provider === preferredProvider &&
          typeof pluginCfg?.defaultModel === "string" &&
          pluginCfg.defaultModel.trim()
        ) {
          modelId = pluginCfg.defaultModel.trim();
        }
      }

      let resolved = await resolvePiModelFn(provider, modelId, pluginCfg);
      let models = resolved?.models || null;
      let resolvedModel = resolved?.model || null;

      if (!resolvedModel && !modelId && models) {
        try {
          const providerEntry =
            typeof models.getProvider === "function" ? models.getProvider(provider) : null;
          if (providerEntry && typeof providerEntry.getDefaultModelId === "function") {
            modelId = providerEntry.getDefaultModelId() || "";
          }
          if (!modelId && providerEntry && typeof providerEntry.getModels === "function") {
            const list = providerEntry.getModels() || [];
            if (Array.isArray(list) && list.length > 0 && typeof list[0]?.id === "string") {
              modelId = list[0].id;
            }
          }
          if (!modelId && typeof models.getModels === "function") {
            const list = models.getModels(provider) || [];
            if (Array.isArray(list) && list.length > 0 && typeof list[0]?.id === "string") {
              modelId = list[0].id;
            }
          }
        } catch {
          // ignore
        }
        if (modelId) {
          resolved = await resolvePiModelFn(provider, modelId, pluginCfg);
          models = resolved?.models || models;
          resolvedModel = resolved?.model || null;
        }
      }

      if (!resolvedModel || !models || typeof models.completeSimple !== "function") {
        const reason = !resolvedModel
          ? modelId
            ? `model "${modelId}" not found on provider "${provider}"`
            : `no model could be resolved for provider "${provider}"`
          : "provider models runtime does not support completeSimple";
        const payload = buildTestProviderPayloadError(provider, modelId, reason);
        activeLogger.warn("tool.pig_ui_test_provider", {
          provider,
          model: modelId,
          ok: false,
          error: reason,
        });
        return {
          content: [{ type: "text", text: payload.error }],
          structuredContent: payload,
        };
      }

      let builtinEnvMap = null;
      try {
        if (typeof getBuiltinEnvMapFn === "function") {
          builtinEnvMap = await getBuiltinEnvMapFn(models);
        }
      } catch {
        builtinEnvMap = null;
      }

      let apiKey = null;
      try {
        const keyRes = resolveKeyFn(provider, pluginCfg, {
          forceRefresh: true,
          stateRoot,
          builtinEnvMap,
        });
        apiKey = keyRes?.key || null;
      } catch {
        apiKey = null;
      }

      const modelUsed = resolvedModel?.id || modelId;
      const startedAt = Date.now();
      try {
        const res = await models.completeSimple(
          resolvedModel,
          { messages: [{ role: "user", content: "ping" }] },
          {
            ...(apiKey ? { apiKey } : {}),
            maxTokens: 1,
            signal: AbortSignal.timeout(10000),
          }
        );
        const latencyMs = Date.now() - startedAt;
        const errorMessage =
          typeof res?.errorMessage === "string" && res.errorMessage.trim().length > 0
            ? res.errorMessage.trim()
            : res?.stopReason === "error"
              ? "provider returned an error"
              : "";
        const ok = errorMessage.length === 0;
        const payload = {
          ok,
          provider,
          model: modelUsed,
          latencyMs,
          ...(ok ? {} : { error: errorMessage.slice(0, 300) }),
        };
        activeLogger.info("tool.pig_ui_test_provider", {
          provider,
          model: modelUsed,
          ok,
          latencyMs,
        });
        return {
          content: [
            {
              type: "text",
              text: ok
                ? `Provider "${provider}" (${modelUsed}) reachable in ${latencyMs} ms.`
                : `Provider "${provider}" (${modelUsed}) failed after ${latencyMs} ms: ${payload.error}`,
            },
          ],
          structuredContent: payload,
        };
      } catch (err) {
        const latencyMs = Date.now() - startedAt;
        const rawMsg = err?.message || String(err);
        const error =
          err?.name === "TimeoutError" || /time(d)?\s*out|abort/i.test(rawMsg)
            ? "request timed out after 10000ms"
            : rawMsg;
        const payload = {
          ok: false,
          provider,
          model: modelUsed,
          latencyMs,
          error: error.slice(0, 300),
        };
        activeLogger.warn("tool.pig_ui_test_provider", {
          provider,
          model: modelUsed,
          ok: false,
          latencyMs,
          error: payload.error,
        });
        return {
          content: [
            {
              type: "text",
              text: `Provider "${provider}" (${modelUsed}) failed after ${latencyMs} ms: ${payload.error}`,
            },
          ],
          structuredContent: payload,
        };
      }
    }

    return errorResult(`unknown tool: ${name}`);
  } catch (err) {
    activeLogger.error("tool.error", { tool: name, err: err?.message || String(err) });
    return errorResult(`error (${name}): ${err?.message || String(err)}`);
  }
}

export function createPigMcpServer(opts = {}) {
  const stateRoot = opts.stateRoot || STATE_ROOT;
  const configPath = opts.configPath || CONFIG_PATH;
  const logger = opts.logger || createLogger(stateRoot);
  const deps = opts.deps;

  const server = new Server(
    { name: "pig-ravity", version: "1.0.0" },
    { capabilities: { tools: {}, resources: {}, logging: {} } }
  );

  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [
      {
        uri: DASHBOARD_APP_URI,
        name: "PiG-ravity Dashboard",
        description:
          "Interactive dashboard for PiG-ravity invocation statistics, provider credentials, and model routing configuration.",
        mimeType: DASHBOARD_MIME_TYPE,
        _meta: DASHBOARD_RESOURCE_META,
      },
    ],
  }));

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    if (request.params.uri !== DASHBOARD_APP_URI) {
      throw new Error(`Unknown resource URI: ${request.params.uri}`);
    }
    const htmlPath = getDashboardHtmlPath();
    const html = fs.existsSync(htmlPath)
      ? fs.readFileSync(htmlPath, "utf8")
      : "<html><body>dashboard-app.html not found</body></html>";
    return {
      contents: [
        {
          uri: DASHBOARD_APP_URI,
          mimeType: DASHBOARD_MIME_TYPE,
          text: html,
          _meta: DASHBOARD_RESOURCE_META,
        },
      ],
    };
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: getToolDefinitions(),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const name = request.params?.name;
    const args = request.params?.arguments ?? {};
    const callExtra = { ...(extra || {}), _meta: request.params?._meta };
    return await executeToolCall(name, args, {
      extra: callExtra,
      logger,
      stateRoot,
      configPath,
      deps,
      server,
    });
  });

  return server;
}

const isMainEntry =
  typeof process.argv[1] === "string" &&
  process.argv[1].length > 0 &&
  path.resolve(process.argv[1]) === __filename;

if (isMainEntry) {
  const logger = createLogger(STATE_ROOT);
  logger.info("server.boot", {
    pid: process.pid,
    node: process.version,
    stateRoot: STATE_ROOT,
  });

  let shuttingDown = false;
  const gracefulShutdown = async (sig) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info("server.signal", { sig });
    try {
      abortAllActiveWorkers(sig);
      await waitForActiveWorkersShutdown(5000);
    } catch {
      // ignore shutdown errors
    }
    process.exit(0);
  };

  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
      void gracefulShutdown(sig);
    });
  }
  process.stdin.on("end", () => {
    logger.info("server.stdin_end");
    abortAllActiveWorkers("STDIN_CLOSED");
  });
  process.stdin.on("close", () => {
    abortAllActiveWorkers("STDIN_CLOSED");
  });

  const server = createPigMcpServer({
    stateRoot: STATE_ROOT,
    configPath: CONFIG_PATH,
    logger,
  });
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
