import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PLUGIN_ROOT = path.resolve(__dirname, "..");
export const SERVER_DIR = __dirname;
export const CONFIG_PATH =
  process.env.PIG_CONFIG_PATH || path.join(PLUGIN_ROOT, "config.json");
export const STATE_ROOT =
  process.env.PIG_STATE_DIR || path.join(PLUGIN_ROOT, "state");

export const DEFAULT_PROVIDER = "opencode-go";
export const DEFAULT_MODEL = "deepseek-v4.1-flash";
export const DEFAULT_REASONING_EFFORT = "low";
export const VALID_REASONING_EFFORTS = ["low", "high", "max"];

export const DEFAULT_MAX_STEPS_BY_EFFORT = {
  low: 12,
  high: 20,
  max: 30,
};

export const DEFAULT_TIMEOUT_BY_EFFORT = {
  low: 300,
  high: 600,
  max: 900,
};

export const PROVIDER_ENV_CANDIDATES = {
  "opencode-go": ["OPENCODE_GO_API_KEY", "OPENCODE_API_KEY"],
  opencode: ["OPENCODE_API_KEY", "OPENCODE_GO_API_KEY"],
  deepseek: ["DEEPSEEK_API_KEY"],
  openai: ["OPENAI_API_KEY"],
  anthropic: ["ANTHROPIC_API_KEY"],
  google: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  xai: ["XAI_API_KEY"],
  groq: ["GROQ_API_KEY"],
  mistral: ["MISTRAL_API_KEY"],
};

export function normalizeReasoningEffort(value, fallback = DEFAULT_REASONING_EFFORT) {
  if (typeof value !== "string") return fallback;
  const v = value.trim().toLowerCase();
  if (v === "low" || v === "minimal") return "low";
  if (v === "high" || v === "medium" || v === "xhigh") return "high";
  if (v === "max" || v === "ultra") return "max";
  return fallback;
}

export function loadPluginConfig(configPath = CONFIG_PATH) {
  const defaults = {
    defaultProvider: DEFAULT_PROVIDER,
    defaultModel: DEFAULT_MODEL,
    reasoningEffort: DEFAULT_REASONING_EFFORT,
    maxStepsByEffort: { ...DEFAULT_MAX_STEPS_BY_EFFORT },
    timeoutSecByEffort: { ...DEFAULT_TIMEOUT_BY_EFFORT },
    customProviders: {},
  };
  try {
    if (!fs.existsSync(configPath)) return defaults;
    const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
    if (!parsed || typeof parsed !== "object") return defaults;

    const mergeEffortNums = (defMap, userMap) => {
      const out = { ...defMap };
      if (userMap && typeof userMap === "object") {
        for (const k of VALID_REASONING_EFFORTS) {
          const n = Number(userMap[k]);
          if (Number.isFinite(n) && n > 0) out[k] = Math.floor(n);
        }
      }
      return out;
    };

    return {
      defaultProvider:
        typeof parsed.defaultProvider === "string" && parsed.defaultProvider.trim()
          ? parsed.defaultProvider.trim()
          : defaults.defaultProvider,
      defaultModel:
        typeof parsed.defaultModel === "string" && parsed.defaultModel.trim()
          ? parsed.defaultModel.trim()
          : defaults.defaultModel,
      reasoningEffort: normalizeReasoningEffort(parsed.reasoningEffort, defaults.reasoningEffort),
      maxStepsByEffort: mergeEffortNums(defaults.maxStepsByEffort, parsed.maxStepsByEffort),
      timeoutSecByEffort: mergeEffortNums(defaults.timeoutSecByEffort, parsed.timeoutSecByEffort),
      customProviders:
        parsed.customProviders && typeof parsed.customProviders === "object"
          ? parsed.customProviders
          : {},
    };
  } catch {
    return defaults;
  }
}

export function getDefaultMaxStepsForEffort(effort, pluginCfg = loadPluginConfig()) {
  const norm = normalizeReasoningEffort(effort, DEFAULT_REASONING_EFFORT);
  return pluginCfg.maxStepsByEffort?.[norm] ?? DEFAULT_MAX_STEPS_BY_EFFORT[norm] ?? 12;
}

export function getDefaultTimeoutForEffort(effort, pluginCfg = loadPluginConfig()) {
  const norm = normalizeReasoningEffort(effort, DEFAULT_REASONING_EFFORT);
  return pluginCfg.timeoutSecByEffort?.[norm] ?? DEFAULT_TIMEOUT_BY_EFFORT[norm] ?? 300;
}

export function readWindowsUserEnv(name) {
  if (process.platform !== "win32" || !name) return null;
  try {
    const out = execFileSync("reg", ["query", "HKCU\\Environment", "/v", name], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const re = new RegExp(`^\\s*${name}\\s+REG_(?:EXPAND_)?SZ\\s+(.+)$`, "mi");
    const m = out.match(re);
    if (m && m[1] && m[1].trim().length > 0) {
      return m[1].trim();
    }
  } catch {
    // absent in HKCU\Environment
  }
  return null;
}

export function refreshEnvVarFromOs(name) {
  if (process.platform !== "win32") return process.env[name] || null;
  const fresh = readWindowsUserEnv(name);
  if (typeof fresh === "string" && fresh.trim().length > 0) {
    process.env[name] = fresh.trim();
    return fresh.trim();
  }
  return process.env[name] || null;
}

export function getEnvCandidatesForProvider(providerId, pluginCfg = loadPluginConfig()) {
  const custom = pluginCfg.customProviders?.[providerId];
  if (custom && typeof custom.apiKeyEnv === "string" && custom.apiKeyEnv.trim()) {
    return [custom.apiKeyEnv.trim()];
  }
  if (PROVIDER_ENV_CANDIDATES[providerId]) {
    return PROVIDER_ENV_CANDIDATES[providerId];
  }
  const upper = providerId.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  return [`${upper}_API_KEY`];
}

export function resolveProviderApiKey(
  providerId,
  pluginCfg = loadPluginConfig(),
  { forceRefresh = false } = {}
) {
  const candidates = getEnvCandidatesForProvider(providerId, pluginCfg);
  for (const envName of candidates) {
    if (process.platform === "win32" && (forceRefresh || !process.env[envName])) {
      refreshEnvVarFromOs(envName);
    }
    const val = process.env[envName];
    if (typeof val === "string" && val.trim().length > 0) {
      return { key: val.trim(), source: `env:${envName}` };
    }
  }
  return { key: null, source: `env:${candidates[0]}` };
}

export function resolveOpenCodeApiKey({ forceRefresh = false } = {}) {
  return resolveProviderApiKey("opencode-go", loadPluginConfig(), { forceRefresh });
}

function compareDescNatural(a, b) {
  return b.localeCompare(a, undefined, { numeric: true, sensitivity: "base" });
}

const FLAGSHIP_PATTERNS = [
  /^deepseek-v[\d.]+-pro/i,
  /^deepseek-r\d/i,
  /^kimi-k[\d.]+$/i,
  /^glm-[\d.]+$/i,
  /^qwen[\d.]+-max/i,
  /^minimax-m[\d.]+$/i,
  /^gpt-[\d.]+/i,
  /^claude-/i,
];

export function rankRecommendedModels(models, maxCount = 6, preferredModelId = null) {
  const seen = new Set();
  const deduped = [];
  for (const m of models) {
    if (!m || typeof m.id !== "string" || seen.has(m.id)) continue;
    seen.add(m.id);
    deduped.push({ id: m.id, name: m.name || m.id });
  }

  const picked = [];
  const pickedIds = new Set();
  const push = (m) => {
    if (!m || pickedIds.has(m.id)) return;
    pickedIds.add(m.id);
    picked.push(m);
  };

  if (typeof preferredModelId === "string" && preferredModelId.trim().length > 0) {
    const exact = deduped.find((m) => m.id === preferredModelId.trim());
    push(exact || { id: preferredModelId.trim(), name: preferredModelId.trim() });
  }

  const flashModels = deduped
    .filter((m) => !pickedIds.has(m.id) && /^deepseek.*flash/i.test(m.id))
    .sort((a, b) => compareDescNatural(a.id, b.id));
  if (flashModels.length > 0) push(flashModels[0]);

  for (const pattern of FLAGSHIP_PATTERNS) {
    if (picked.length >= maxCount) break;
    const matches = deduped
      .filter((m) => !pickedIds.has(m.id) && pattern.test(m.id))
      .sort((a, b) => compareDescNatural(a.id, b.id));
    if (matches.length > 0) push(matches[0]);
  }

  for (const m of deduped) {
    if (picked.length >= maxCount) break;
    push(m);
  }

  return picked;
}

let cachedModelsInstance = null;

export async function getPiModels() {
  if (cachedModelsInstance) return cachedModelsInstance;
  const provAll = await import("@earendil-works/pi-ai/providers/all");
  cachedModelsInstance = provAll.builtinModels();
  return cachedModelsInstance;
}

export async function resolvePiModel(providerId, modelId, pluginCfg = loadPluginConfig()) {
  const models = await getPiModels();
  const custom = pluginCfg.customProviders?.[providerId];

  if (custom && typeof custom === "object" && typeof custom.baseUrl === "string") {
    const customModelDef = Array.isArray(custom.models)
      ? custom.models.find((m) => m && m.id === modelId)
      : null;
    return {
      models,
      model: {
        id: modelId,
        name: customModelDef?.name || modelId,
        api: custom.api || "openai-completions",
        provider: providerId,
        baseUrl: custom.baseUrl,
        reasoning: customModelDef?.reasoning ?? true,
        input: customModelDef?.input || ["text"],
        cost: customModelDef?.cost || { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: customModelDef?.contextWindow || 128000,
        maxTokens: customModelDef?.maxTokens || 16384,
        compat: customModelDef?.compat || custom.compat || {},
      },
    };
  }

  const found = models.getModel(providerId, modelId);
  return { models, model: found || null };
}

export async function discoverProviders(pluginCfg = loadPluginConfig()) {
  const models = await getPiModels();
  const preferredId = pluginCfg.defaultProvider;
  const result = [];
  const seenIds = new Set();

  // Always include default provider + major built-in providers with env keys or opencode/deepseek
  const priorityBuiltin = [
    preferredId,
    "opencode-go",
    "opencode",
    "deepseek",
    "openai",
    "anthropic",
    "google",
    "openrouter",
  ];

  const allBuiltin = models.getProviders().map((p) => p.id);
  const candidateIds = [
    ...Object.keys(pluginCfg.customProviders || {}),
    ...priorityBuiltin,
    ...allBuiltin,
  ];

  for (const provId of candidateIds) {
    if (!provId || seenIds.has(provId)) continue;
    seenIds.add(provId);

    const custom = pluginCfg.customProviders?.[provId];
    const { key, source } = resolveProviderApiKey(provId, pluginCfg, { forceRefresh: false });
    const isPriority = priorityBuiltin.includes(provId) || Boolean(custom);
    if (!isPriority && !key) continue;

    let rawModels = [];
    if (custom && Array.isArray(custom.models)) {
      rawModels = custom.models.map((m) => ({ id: m.id, name: m.name || m.id }));
    } else {
      try {
        rawModels = models.getModels(provId).map((m) => ({ id: m.id, name: m.name || m.id }));
      } catch {
        rawModels = [];
      }
    }

    if (rawModels.length === 0 && !custom) continue;

    const preferredModel = provId === preferredId ? pluginCfg.defaultModel : null;
    const recommendedModels = rankRecommendedModels(rawModels, 6, preferredModel);
    result.push({
      id: provId,
      kind: custom ? "custom-openai-compatible" : "pi-ai-builtin",
      available: Boolean(key),
      authSource: source,
      defaultModel: preferredModel || recommendedModels[0]?.id || null,
      recommendedModels,
      totalModels: rawModels.length,
    });
  }

  result.sort((a, b) => {
    if (a.id === preferredId && b.id !== preferredId) return -1;
    if (b.id === preferredId && a.id !== preferredId) return 1;
    if (a.available !== b.available) return a.available ? -1 : 1;
    return a.id.localeCompare(b.id);
  });

  return result;
}
