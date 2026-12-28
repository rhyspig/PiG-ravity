import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  createProvider,
  envApiKeyAuth,
  getSupportedThinkingLevels,
} from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { googleGenerativeAIApi } from "@earendil-works/pi-ai/api/google-generative-ai.lazy";
import { getStoredApiKey, maskSecret } from "./credentials.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PLUGIN_ROOT = path.resolve(__dirname, "..");
export const SERVER_DIR = __dirname;
export const CONFIG_PATH =
  process.env.PIG_CONFIG_PATH || path.join(PLUGIN_ROOT, "config.json");
export const STATE_ROOT =
  process.env.PIG_STATE_DIR || path.join(PLUGIN_ROOT, "state");

export const DEFAULT_PROVIDER = "";
export const DEFAULT_MODEL = "";
export const DEFAULT_REASONING_EFFORT = "low";
export const VALID_REASONING_EFFORTS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];
export const EFFORT_TIERS = ["low", "high", "max"];

export const MIN_MAX_STEPS = 1;
export const MAX_MAX_STEPS = 100;
export const MIN_TIMEOUT_SEC = 10;
export const MAX_TIMEOUT_SEC = 3600;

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

export const SUPPORTED_CUSTOM_APIS = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai",
];

export const LEGACY_ENV_ALIASES = {
  "opencode-go": ["OPENCODE_GO_API_KEY"],
  google: ["GOOGLE_API_KEY"],
};

export const MODEL_PROFILE_SCHEMA = "pig-ravity.model-profile/v1";

const CUSTOM_API_FACTORIES = {
  "openai-completions": openAICompletionsApi,
  "openai-responses": openAIResponsesApi,
  "anthropic-messages": anthropicMessagesApi,
  "google-generative-ai": googleGenerativeAIApi,
};

const ANTIGRAVITY_CODE_EDIT_MODES = ["ask", "strict", "allow"];

// Known built-in provider IDs (used for conflict checks even before lazy init).
const FALLBACK_BUILTIN_PROVIDER_IDS = new Set([
  "amazon-bedrock",
  "ant-ling",
  "anthropic",
  "azure",
  "baseten",
  "cerebras",
  "cloudflare-ai-gateway",
  "cloudflare-workers-ai",
  "deepseek",
  "fireworks",
  "github-copilot",
  "google",
  "google-vertex",
  "groq",
  "huggingface",
  "kimi-coding",
  "meta",
  "minimax",
  "minimax-cn",
  "mistral",
  "moonshotai",
  "moonshotai-cn",
  "nvidia",
  "openai",
  "openai-codex",
  "opencode",
  "opencode-go",
  "openrouter",
  "qwen-token-plan",
  "qwen-token-plan-cn",
  "qwen-token-plan-individual",
  "qwen-token-plan-individual-cn",
  "radius",
  "together",
  "typesafe",
  "vercel-ai-gateway",
  "xai",
  "xiaomi",
  "xiaomi-token-plan-ams",
  "xiaomi-token-plan-cn",
  "xiaomi-token-plan-sgp",
  "zai",
  "zai-coding-cn",
]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function toFiniteNumber(val) {
  if (typeof val === "number") return Number.isFinite(val) ? val : null;
  if (typeof val === "string" && val.trim() !== "") {
    const n = Number(val);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function clampInt(val, min, max, fallback) {
  let n = toFiniteNumber(val);
  if (n === null) n = toFiniteNumber(fallback);
  if (n === null) n = min;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

export function clampSteps(val, fallback = 12) {
  return clampInt(val, MIN_MAX_STEPS, MAX_MAX_STEPS, fallback);
}

export function clampTimeoutSec(val, fallback = 300) {
  return clampInt(val, MIN_TIMEOUT_SEC, MAX_TIMEOUT_SEC, fallback);
}

export function normalizeReasoningEffort(value, fallback = DEFAULT_REASONING_EFFORT) {
  if (typeof value !== "string") return fallback;
  const v = value.trim().toLowerCase();
  if (v === "ultra") return "max";
  if (VALID_REASONING_EFFORTS.includes(v)) return v;
  return fallback;
}

export function effortToTier(effort) {
  const norm = normalizeReasoningEffort(effort, DEFAULT_REASONING_EFFORT);
  if (norm === "off" || norm === "minimal" || norm === "low") return "low";
  if (norm === "medium" || norm === "high") return "high";
  return "max";
}

export function getDefaultMaxStepsForEffort(effort, pluginCfg = loadPluginConfig()) {
  const tier = effortToTier(effort);
  const fallback = DEFAULT_MAX_STEPS_BY_EFFORT[tier] ?? 12;
  const fromCfg = isPlainObject(pluginCfg?.maxStepsByEffort)
    ? pluginCfg.maxStepsByEffort[tier]
    : undefined;
  return clampSteps(fromCfg, fallback);
}

export function getDefaultTimeoutForEffort(effort, pluginCfg = loadPluginConfig()) {
  const tier = effortToTier(effort);
  const fallback = DEFAULT_TIMEOUT_BY_EFFORT[tier] ?? 300;
  const fromCfg = isPlainObject(pluginCfg?.timeoutSecByEffort)
    ? pluginCfg.timeoutSecByEffort[tier]
    : undefined;
  return clampTimeoutSec(fromCfg, fallback);
}

function normalizeAntigravityMode(value, fallback = "ask") {
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    if (ANTIGRAVITY_CODE_EDIT_MODES.includes(v)) return v;
  }
  return fallback;
}

function normalizeStepsMap(userMap, fallbackMap = DEFAULT_MAX_STEPS_BY_EFFORT) {
  const out = {};
  for (const tier of EFFORT_TIERS) {
    const fallback = fallbackMap?.[tier] ?? DEFAULT_MAX_STEPS_BY_EFFORT[tier];
    const raw = isPlainObject(userMap) ? userMap[tier] : undefined;
    out[tier] = clampSteps(raw, fallback);
  }
  return out;
}

function normalizeTimeoutMap(userMap, fallbackMap = DEFAULT_TIMEOUT_BY_EFFORT) {
  const out = {};
  for (const tier of EFFORT_TIERS) {
    const fallback = fallbackMap?.[tier] ?? DEFAULT_TIMEOUT_BY_EFFORT[tier];
    const raw = isPlainObject(userMap) ? userMap[tier] : undefined;
    out[tier] = clampTimeoutSec(raw, fallback);
  }
  return out;
}

function createDefaultConfig() {
  return {
    defaultProvider: DEFAULT_PROVIDER,
    defaultModel: DEFAULT_MODEL,
    reasoningEffort: DEFAULT_REASONING_EFFORT,
    allowUnrestricted: false,
    autoUpdate: true,
    maxStepsByEffort: { ...DEFAULT_MAX_STEPS_BY_EFFORT },
    timeoutSecByEffort: { ...DEFAULT_TIMEOUT_BY_EFFORT },
    antigravityCodeEdit: { mode: "ask" },
    customProviders: {},
  };
}

function isBuiltinProviderId(id) {
  return builtinProviderIds.has(id) || FALLBACK_BUILTIN_PROVIDER_IDS.has(id);
}

function validateCustomProviderEntryDetailed(id, entry) {
  const errors = [];
  const providerId = typeof id === "string" ? id.trim() : "";
  if (!providerId) {
    errors.push("provider id is required");
  } else if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(providerId)) {
    errors.push("provider id must match /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/");
  } else if (isBuiltinProviderId(providerId)) {
    errors.push(`provider id "${providerId}" conflicts with a built-in provider`);
  }

  if (!isPlainObject(entry)) {
    errors.push("provider entry must be an object");
    return { valid: false, id: providerId, errors, provider: null };
  }

  const name =
    typeof entry.name === "string" && entry.name.trim() ? entry.name.trim() : providerId;

  const baseUrlRaw = typeof entry.baseUrl === "string" ? entry.baseUrl.trim() : "";
  let baseUrl = "";
  if (!baseUrlRaw) {
    errors.push("baseUrl is required");
  } else {
    try {
      const parsedUrl = new URL(baseUrlRaw);
      if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
        errors.push("baseUrl must use http:// or https://");
      } else {
        baseUrl = baseUrlRaw;
      }
    } catch {
      errors.push("baseUrl must be a valid URL");
    }
  }

  const api = typeof entry.api === "string" ? entry.api.trim() : "";
  if (!SUPPORTED_CUSTOM_APIS.includes(api)) {
    errors.push(`api must be one of: ${SUPPORTED_CUSTOM_APIS.join(", ")}`);
  }

  const models = [];
  const seenModelIds = new Set();
  if (!Array.isArray(entry.models) || entry.models.length === 0) {
    errors.push("models must be a non-empty array");
  } else {
    entry.models.forEach((rawModel, index) => {
      if (!isPlainObject(rawModel)) {
        errors.push(`models[${index}] must be an object`);
        return;
      }
      const modelId = typeof rawModel.id === "string" ? rawModel.id.trim() : "";
      if (!modelId) {
        errors.push(`models[${index}].id must be a non-empty string`);
        return;
      }
      if (seenModelIds.has(modelId)) {
        errors.push(`duplicate model id "${modelId}"`);
        return;
      }
      seenModelIds.add(modelId);

      const modelName =
        typeof rawModel.name === "string" && rawModel.name.trim()
          ? rawModel.name.trim()
          : modelId;
      const reasoning =
        typeof rawModel.reasoning === "boolean" ? rawModel.reasoning : true;
      const input =
        Array.isArray(rawModel.input) && rawModel.input.length > 0
          ? rawModel.input
              .filter((item) => typeof item === "string" && item.trim().length > 0)
              .map((item) => item.trim())
          : ["text"];
      const rawCost = isPlainObject(rawModel.cost) ? rawModel.cost : {};
      const cost = {
        input: Number.isFinite(Number(rawCost.input)) ? Number(rawCost.input) : 0,
        output: Number.isFinite(Number(rawCost.output)) ? Number(rawCost.output) : 0,
        cacheRead: Number.isFinite(Number(rawCost.cacheRead))
          ? Number(rawCost.cacheRead)
          : 0,
        cacheWrite: Number.isFinite(Number(rawCost.cacheWrite))
          ? Number(rawCost.cacheWrite)
          : 0,
      };
      const contextWindowRaw = toFiniteNumber(rawModel.contextWindow);
      const contextWindow =
        contextWindowRaw !== null && contextWindowRaw > 0
          ? Math.trunc(contextWindowRaw)
          : 128000;
      const maxTokensRaw = toFiniteNumber(rawModel.maxTokens);
      const maxTokens =
        maxTokensRaw !== null && maxTokensRaw > 0 ? Math.trunc(maxTokensRaw) : 16384;
      const compat = isPlainObject(rawModel.compat) ? { ...rawModel.compat } : {};

      const model = {
        id: modelId,
        name: modelName,
        reasoning,
        input: input.length > 0 ? input : ["text"],
        cost,
        contextWindow,
        maxTokens,
        compat,
      };
      if (isPlainObject(rawModel.thinkingLevelMap)) {
        model.thinkingLevelMap = { ...rawModel.thinkingLevelMap };
      }
      models.push(model);
    });
  }

  const provider = {
    name,
    baseUrl,
    api,
  };
  if (typeof entry.apiKeyEnv === "string" && entry.apiKeyEnv.trim()) {
    provider.apiKeyEnv = entry.apiKeyEnv.trim();
  }
  if (isPlainObject(entry.headers)) {
    provider.headers = { ...entry.headers };
  }
  if (isPlainObject(entry.compat)) {
    provider.compat = { ...entry.compat };
  }
  provider.models = models;

  if (errors.length > 0) {
    return { valid: false, id: providerId, errors, provider: null };
  }
  return { valid: true, id: providerId, errors: [], provider };
}

export function validateCustomProviderEntry(id, entry) {
  const result = validateCustomProviderEntryDetailed(id, entry);
  return result.valid ? result.provider : null;
}

function normalizeCustomProvidersForLoad(raw) {
  const out = {};
  if (!isPlainObject(raw)) return out;
  for (const [rawId, rawEntry] of Object.entries(raw)) {
    const detail = validateCustomProviderEntryDetailed(rawId, rawEntry);
    if (!detail.valid) continue;
    out[detail.id] = detail.provider;
  }
  return out;
}

export function loadPluginConfig(configPath = CONFIG_PATH) {
  const defaults = createDefaultConfig();
  try {
    if (!fs.existsSync(configPath)) return defaults;
    const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
    if (!isPlainObject(parsed)) return defaults;

    return {
      defaultProvider:
        typeof parsed.defaultProvider === "string"
          ? parsed.defaultProvider.trim()
          : defaults.defaultProvider,
      defaultModel:
        typeof parsed.defaultModel === "string"
          ? parsed.defaultModel.trim()
          : defaults.defaultModel,
      reasoningEffort: normalizeReasoningEffort(
        parsed.reasoningEffort,
        defaults.reasoningEffort
      ),
      allowUnrestricted: parsed.allowUnrestricted === true,
      autoUpdate:
        typeof parsed.autoUpdate === "boolean" ? parsed.autoUpdate : defaults.autoUpdate,
      maxStepsByEffort: normalizeStepsMap(parsed.maxStepsByEffort),
      timeoutSecByEffort: normalizeTimeoutMap(parsed.timeoutSecByEffort),
      antigravityCodeEdit: {
        mode: normalizeAntigravityMode(parsed.antigravityCodeEdit?.mode, "ask"),
      },
      customProviders: normalizeCustomProvidersForLoad(parsed.customProviders),
    };
  } catch (err) {
    console.error(
      "[pig-ravity] failed to load config.json, falling back to defaults:",
      err?.message || err
    );
    return defaults;
  }
}

export function savePluginConfig(patch = {}, configPath = CONFIG_PATH) {
  if (!isPlainObject(patch)) {
    throw new Error("config patch must be an object");
  }

  let raw = {};
  try {
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
      if (isPlainObject(parsed)) raw = parsed;
    }
  } catch {
    raw = {};
  }

  const current = loadPluginConfig(configPath);
  const merged = {
    ...raw,
    defaultProvider: current.defaultProvider,
    defaultModel: current.defaultModel,
    reasoningEffort: current.reasoningEffort,
    allowUnrestricted: current.allowUnrestricted,
    autoUpdate: current.autoUpdate,
    maxStepsByEffort: { ...current.maxStepsByEffort },
    timeoutSecByEffort: { ...current.timeoutSecByEffort },
    antigravityCodeEdit: { ...current.antigravityCodeEdit },
    customProviders: { ...current.customProviders },
  };

  if (Object.prototype.hasOwnProperty.call(patch, "defaultProvider")) {
    if (typeof patch.defaultProvider === "string") {
      merged.defaultProvider = patch.defaultProvider.trim();
    } else if (patch.defaultProvider === null) {
      merged.defaultProvider = "";
    }
  }
  if (Object.prototype.hasOwnProperty.call(patch, "defaultModel")) {
    if (typeof patch.defaultModel === "string") {
      merged.defaultModel = patch.defaultModel.trim();
    } else if (patch.defaultModel === null) {
      merged.defaultModel = "";
    }
  }
  if (Object.prototype.hasOwnProperty.call(patch, "reasoningEffort")) {
    merged.reasoningEffort = normalizeReasoningEffort(
      patch.reasoningEffort,
      merged.reasoningEffort
    );
  }
  if (Object.prototype.hasOwnProperty.call(patch, "allowUnrestricted")) {
    merged.allowUnrestricted = patch.allowUnrestricted === true;
  }
  if (Object.prototype.hasOwnProperty.call(patch, "autoUpdate")) {
    if (typeof patch.autoUpdate === "boolean") {
      merged.autoUpdate = patch.autoUpdate;
    }
  }
  if (Object.prototype.hasOwnProperty.call(patch, "maxStepsByEffort")) {
    merged.maxStepsByEffort = normalizeStepsMap(
      patch.maxStepsByEffort,
      merged.maxStepsByEffort
    );
  }
  if (Object.prototype.hasOwnProperty.call(patch, "timeoutSecByEffort")) {
    merged.timeoutSecByEffort = normalizeTimeoutMap(
      patch.timeoutSecByEffort,
      merged.timeoutSecByEffort
    );
  }
  if (Object.prototype.hasOwnProperty.call(patch, "antigravityCodeEdit")) {
    if (!isPlainObject(patch.antigravityCodeEdit)) {
      throw new Error("antigravityCodeEdit must be an object");
    }
    if (Object.prototype.hasOwnProperty.call(patch.antigravityCodeEdit, "mode")) {
      const modeRaw = patch.antigravityCodeEdit.mode;
      const mode = typeof modeRaw === "string" ? modeRaw.trim().toLowerCase() : "";
      if (!ANTIGRAVITY_CODE_EDIT_MODES.includes(mode)) {
        throw new Error(
          `antigravityCodeEdit.mode must be one of: ${ANTIGRAVITY_CODE_EDIT_MODES.join(", ")}`
        );
      }
      merged.antigravityCodeEdit.mode = mode;
    }
  }
  if (Object.prototype.hasOwnProperty.call(patch, "customProviders")) {
    if (!isPlainObject(patch.customProviders)) {
      throw new Error("customProviders must be an object");
    }
    for (const [rawId, rawEntry] of Object.entries(patch.customProviders)) {
      const id = typeof rawId === "string" ? rawId.trim() : "";
      if (rawEntry === null) {
        if (id) delete merged.customProviders[id];
        continue;
      }
      const detail = validateCustomProviderEntryDetailed(id, rawEntry);
      if (!detail.valid) {
        throw new Error(
          `Invalid custom provider "${rawId}": ${detail.errors.join("; ")}`
        );
      }
      merged.customProviders[detail.id] = detail.provider;
    }
  }

  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const tmpPath = `${configPath}.${process.pid}.${Date.now()}.${Math.random()
    .toString(16)
    .slice(2)}.tmp`;
  try {
    fs.writeFileSync(tmpPath, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
    fs.renameSync(tmpPath, configPath);
  } catch (error) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
    throw error;
  }

  return loadPluginConfig(configPath);
}

const MODEL_PROFILE_FIELDS = [
  "defaultProvider",
  "defaultModel",
  "reasoningEffort",
  "maxStepsByEffort",
  "timeoutSecByEffort",
  "antigravityCodeEdit",
  "allowUnrestricted",
  "autoUpdate",
  "customProviders",
];

const SHAREABLE_MODEL_FIELDS = [
  "id",
  "name",
  "reasoning",
  "input",
  "contextWindow",
  "maxTokens",
  "cost",
  "compat",
  "thinkingLevelMap",
];

const SENSITIVE_FIELD_RE =
  /^(?:api[-_]?key|apikey|key|token|access[-_]?token|refresh[-_]?token|secret|client[-_]?secret|authorization|headers|password|credentials?)$/i;

function stripSensitiveFields(value) {
  if (Array.isArray(value)) return value.map(stripSensitiveFields);
  if (!isPlainObject(value)) return value;
  const out = {};
  for (const [key, val] of Object.entries(value)) {
    if (SENSITIVE_FIELD_RE.test(key)) continue;
    out[key] = stripSensitiveFields(val);
  }
  return out;
}

function stripUrlCredentials(rawUrl) {
  const raw = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    if (!parsed.username && !parsed.password) return raw;
    parsed.username = "";
    parsed.password = "";
    return parsed.toString();
  } catch {
    return "";
  }
}

function sanitizeShareableModel(rawModel) {
  if (!isPlainObject(rawModel)) return null;
  const out = {};
  for (const field of SHAREABLE_MODEL_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(rawModel, field)) continue;
    const val = rawModel[field];
    if (val === undefined) continue;
    out[field] = stripSensitiveFields(val);
  }
  return out;
}

function sanitizeShareableProvider(rawEntry) {
  if (!isPlainObject(rawEntry)) return null;
  const out = {};
  if (typeof rawEntry.name === "string" && rawEntry.name.trim()) {
    out.name = rawEntry.name.trim();
  }
  if (typeof rawEntry.api === "string" && rawEntry.api.trim()) {
    out.api = rawEntry.api.trim();
  }
  const baseUrl = stripUrlCredentials(rawEntry.baseUrl);
  if (baseUrl) out.baseUrl = baseUrl;
  if (typeof rawEntry.apiKeyEnv === "string" && rawEntry.apiKeyEnv.trim()) {
    out.apiKeyEnv = rawEntry.apiKeyEnv.trim();
  }
  if (isPlainObject(rawEntry.compat)) {
    out.compat = stripSensitiveFields(rawEntry.compat);
  }
  if (Array.isArray(rawEntry.models)) {
    out.models = rawEntry.models
      .map(sanitizeShareableModel)
      .filter((m) => m && typeof m.id === "string" && m.id.trim());
  }
  return out;
}

function sanitizeShareableCustomProviders(rawProviders) {
  const out = {};
  if (!isPlainObject(rawProviders)) return out;
  for (const [rawId, rawEntry] of Object.entries(rawProviders)) {
    const id = typeof rawId === "string" ? rawId.trim() : "";
    if (!id) continue;
    const provider = sanitizeShareableProvider(rawEntry);
    if (!provider) continue;
    out[id] = provider;
  }
  return out;
}

function assertValidProfileSchema(rawProfile) {
  if (!Object.prototype.hasOwnProperty.call(rawProfile, "schema")) return;
  const schema = rawProfile.schema;
  if (typeof schema !== "string" || !/^pig-ravity\.model-profile\/v\d+$/.test(schema.trim())) {
    throw new Error(`unsupported model profile schema: ${String(schema)}`);
  }
}

export function exportShareableModelConfig(pluginCfg = loadPluginConfig()) {
  const cfg = isPlainObject(pluginCfg) ? pluginCfg : {};
  return {
    schema: MODEL_PROFILE_SCHEMA,
    defaultProvider:
      typeof cfg.defaultProvider === "string" ? cfg.defaultProvider.trim() : "",
    defaultModel:
      typeof cfg.defaultModel === "string" ? cfg.defaultModel.trim() : "",
    reasoningEffort: normalizeReasoningEffort(
      cfg.reasoningEffort,
      DEFAULT_REASONING_EFFORT
    ),
    maxStepsByEffort: normalizeStepsMap(cfg.maxStepsByEffort),
    timeoutSecByEffort: normalizeTimeoutMap(cfg.timeoutSecByEffort),
    antigravityCodeEdit: {
      mode: normalizeAntigravityMode(cfg.antigravityCodeEdit?.mode, "ask"),
    },
    allowUnrestricted: cfg.allowUnrestricted === true,
    autoUpdate: cfg.autoUpdate !== false,
    customProviders: sanitizeShareableCustomProviders(cfg.customProviders),
  };
}

export function importShareableModelConfig(
  rawProfile,
  configPath = CONFIG_PATH,
  { replaceCustomProviders = false } = {}
) {
  if (!isPlainObject(rawProfile)) {
    throw new Error("model profile must be an object");
  }
  assertValidProfileSchema(rawProfile);

  const hasField = MODEL_PROFILE_FIELDS.some(
    (key) =>
      Object.prototype.hasOwnProperty.call(rawProfile, key) &&
      rawProfile[key] !== undefined
  );
  if (!hasField) {
    throw new Error(
      `model profile must include at least one of: ${MODEL_PROFILE_FIELDS.join(", ")}`
    );
  }

  const patch = {};
  if (Object.prototype.hasOwnProperty.call(rawProfile, "defaultProvider")) {
    if (typeof rawProfile.defaultProvider === "string") {
      patch.defaultProvider = rawProfile.defaultProvider.trim();
    } else if (rawProfile.defaultProvider === null) {
      patch.defaultProvider = "";
    }
  }
  if (Object.prototype.hasOwnProperty.call(rawProfile, "defaultModel")) {
    if (typeof rawProfile.defaultModel === "string") {
      patch.defaultModel = rawProfile.defaultModel.trim();
    } else if (rawProfile.defaultModel === null) {
      patch.defaultModel = "";
    }
  }
  if (Object.prototype.hasOwnProperty.call(rawProfile, "reasoningEffort")) {
    if (typeof rawProfile.reasoningEffort === "string") {
      patch.reasoningEffort = rawProfile.reasoningEffort;
    }
  }
  if (Object.prototype.hasOwnProperty.call(rawProfile, "maxStepsByEffort")) {
    if (isPlainObject(rawProfile.maxStepsByEffort)) {
      const current = loadPluginConfig(configPath);
      patch.maxStepsByEffort = normalizeStepsMap(
        rawProfile.maxStepsByEffort,
        current.maxStepsByEffort
      );
    }
  }
  if (Object.prototype.hasOwnProperty.call(rawProfile, "timeoutSecByEffort")) {
    if (isPlainObject(rawProfile.timeoutSecByEffort)) {
      const current = loadPluginConfig(configPath);
      patch.timeoutSecByEffort = normalizeTimeoutMap(
        rawProfile.timeoutSecByEffort,
        current.timeoutSecByEffort
      );
    }
  }
  if (Object.prototype.hasOwnProperty.call(rawProfile, "antigravityCodeEdit")) {
    if (isPlainObject(rawProfile.antigravityCodeEdit)) {
      const modeRaw = rawProfile.antigravityCodeEdit.mode;
      const mode = typeof modeRaw === "string" ? modeRaw.trim().toLowerCase() : "";
      if (ANTIGRAVITY_CODE_EDIT_MODES.includes(mode)) {
        patch.antigravityCodeEdit = { mode };
      }
    }
  }
  if (Object.prototype.hasOwnProperty.call(rawProfile, "allowUnrestricted")) {
    if (typeof rawProfile.allowUnrestricted === "boolean") {
      patch.allowUnrestricted = rawProfile.allowUnrestricted;
    }
  }
  if (Object.prototype.hasOwnProperty.call(rawProfile, "autoUpdate")) {
    if (typeof rawProfile.autoUpdate === "boolean") {
      patch.autoUpdate = rawProfile.autoUpdate;
    }
  }
  if (Object.prototype.hasOwnProperty.call(rawProfile, "customProviders")) {
    if (!isPlainObject(rawProfile.customProviders)) {
      throw new Error("model profile customProviders must be an object");
    }
    const sanitized = sanitizeShareableCustomProviders(rawProfile.customProviders);
    if (replaceCustomProviders) {
      const current = loadPluginConfig(configPath);
      const replacement = {};
      for (const id of Object.keys(current.customProviders || {})) {
        replacement[id] = null;
      }
      for (const [id, entry] of Object.entries(sanitized)) {
        replacement[id] = entry;
      }
      patch.customProviders = replacement;
    } else {
      patch.customProviders = sanitized;
    }
  }

  return savePluginConfig(patch, configPath);
}

const WINDOWS_ENV_TTL_MS = 30000;
const windowsEnvCache = new Map();
const winPopulatedEnvVars = new Set();

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function clearWindowsEnvCache() {
  windowsEnvCache.clear();
}

export function readWindowsUserEnv(name, { forceRefresh = false } = {}) {
  if (process.platform !== "win32" || !name) return null;
  const key = String(name);
  const now = Date.now();
  if (!forceRefresh) {
    const cached = windowsEnvCache.get(key);
    if (cached && now - cached.ts < WINDOWS_ENV_TTL_MS) {
      return cached.value;
    }
  }

  let value = null;
  try {
    const out = execFileSync("reg", ["query", "HKCU\\Environment", "/v", key], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const re = new RegExp(
      `^\\s*${escapeRegExp(key)}\\s+REG_(?:EXPAND_)?SZ\\s+(.+)$`,
      "mi"
    );
    const m = out.match(re);
    if (m && m[1] && m[1].trim().length > 0) {
      value = m[1].trim();
    }
  } catch {
    // absent in HKCU\Environment
  }

  windowsEnvCache.set(key, { value, ts: now });
  return value;
}

export function refreshEnvVarFromOs(name, { forceRefresh = false } = {}) {
  if (!name) return null;
  if (process.platform !== "win32") {
    const val = process.env[name];
    return typeof val === "string" && val.trim().length > 0 ? val.trim() : null;
  }

  const fresh = readWindowsUserEnv(name, { forceRefresh });
  if (typeof fresh === "string" && fresh.trim().length > 0) {
    const value = fresh.trim();
    process.env[name] = value;
    winPopulatedEnvVars.add(name);
    return value;
  }

  if (winPopulatedEnvVars.has(name)) {
    delete process.env[name];
    winPopulatedEnvVars.delete(name);
  }
  const current = process.env[name];
  return typeof current === "string" && current.trim().length > 0
    ? current.trim()
    : null;
}

let builtinProviderEnvMapCache = null;
let builtinEnvMapPromise = null;

async function buildBuiltinProviderEnvMap(models) {
  if (builtinProviderEnvMapCache) return builtinProviderEnvMapCache;
  const target = models || (await getPiModels());

  const map = new Map();
  const signal = new AbortController().signal;
  const providers =
    typeof target?.getProviders === "function" ? target.getProviders() : [];

  for (const provider of providers) {
    if (!provider || typeof provider.id !== "string") continue;
    if (builtinProviderIds.size > 0 && !builtinProviderIds.has(provider.id)) {
      continue;
    }
    const seen = [];
    try {
      const resolver = provider.auth?.apiKey?.resolve;
      if (typeof resolver === "function") {
        await resolver.call(provider.auth.apiKey, {
          ctx: {
            env: async (n) => {
              if (typeof n === "string" && n.trim()) seen.push(n.trim());
              return undefined;
            },
            fileExists: async () => false,
          },
          credential: undefined,
          signal,
        });
      }
    } catch {
      // ignore provider resolution failures
    }

    const envVars = [];
    const add = (n) => {
      if (typeof n === "string" && n.trim() && !envVars.includes(n.trim())) {
        envVars.push(n.trim());
      }
    };
    for (const n of seen) add(n);
    for (const n of LEGACY_ENV_ALIASES[provider.id] || []) add(n);
    map.set(provider.id, envVars);
  }

  builtinProviderEnvMapCache = map;
  return map;
}

export async function getBuiltinProviderEnvMap(models) {
  if (builtinProviderEnvMapCache) return builtinProviderEnvMapCache;
  if (builtinEnvMapPromise) return builtinEnvMapPromise;
  builtinEnvMapPromise = buildBuiltinProviderEnvMap(models).finally(() => {
    builtinEnvMapPromise = null;
  });
  return builtinEnvMapPromise;
}

export function getEnvCandidatesForProvider(
  providerId,
  pluginCfg = loadPluginConfig(),
  builtinEnvMap = null
) {
  const custom = pluginCfg?.customProviders?.[providerId];
  const out = [];
  const add = (name) => {
    if (typeof name === "string" && name.trim() && !out.includes(name.trim())) {
      out.push(name.trim());
    }
  };

  add(custom?.apiKeyEnv);
  const map = builtinEnvMap || builtinProviderEnvMapCache;
  const fromMap = map?.get?.(providerId);
  if (Array.isArray(fromMap)) {
    for (const n of fromMap) add(n);
  }
  for (const n of LEGACY_ENV_ALIASES[providerId] || []) add(n);
  if (out.length > 0) return out;

  const upper = String(providerId || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_");
  return [`${upper}_API_KEY`];
}

export function resolveProviderApiKey(
  providerId,
  pluginCfg = loadPluginConfig(),
  { forceRefresh = false, stateRoot = STATE_ROOT, builtinEnvMap = null } = {}
) {
  const id = typeof providerId === "string" ? providerId.trim() : "";
  const envCandidates = getEnvCandidatesForProvider(
    id,
    pluginCfg,
    builtinEnvMap || builtinProviderEnvMapCache
  );
  if (!id) {
    return { key: null, source: "none", maskedHint: "", envCandidates };
  }

  const stored = getStoredApiKey(id, stateRoot);
  if (typeof stored === "string" && stored.trim().length > 0) {
    const key = stored.trim();
    return { key, source: "stored", maskedHint: maskSecret(key), envCandidates };
  }

  for (const envName of envCandidates) {
    if (process.platform === "win32" && (forceRefresh || !process.env[envName])) {
      refreshEnvVarFromOs(envName, { forceRefresh });
    }
    const val = process.env[envName];
    if (typeof val === "string" && val.trim().length > 0) {
      const key = val.trim();
      return {
        key,
        source: `env:${envName}`,
        maskedHint: maskSecret(key),
        envCandidates,
      };
    }
  }

  return { key: null, source: "none", maskedHint: "", envCandidates };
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
  for (const m of models || []) {
    if (!m || typeof m.id !== "string" || seen.has(m.id)) continue;
    seen.add(m.id);
    deduped.push({ id: m.id, name: m.name || m.id });
  }

  const picked = [];
  const pickedIds = new Set();
  const push = (m) => {
    if (!m || pickedIds.has(m.id) || picked.length >= maxCount) return;
    pickedIds.add(m.id);
    picked.push(m);
  };

  if (typeof preferredModelId === "string" && preferredModelId.trim().length > 0) {
    const exact = deduped.find((m) => m.id === preferredModelId.trim());
    if (exact) push(exact);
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
let builtinProviderIds = new Set();
let registeredCustomProviderIds = new Set();

export function syncCustomProvidersToModels(models, pluginCfg) {
  if (!models || typeof models.setProvider !== "function") return;
  const customProviders = isPlainObject(pluginCfg?.customProviders)
    ? pluginCfg.customProviders
    : {};

  for (const id of Array.from(registeredCustomProviderIds)) {
    if (!Object.prototype.hasOwnProperty.call(customProviders, id)) {
      try {
        models.deleteProvider?.(id);
      } catch {
        // ignore
      }
      registeredCustomProviderIds.delete(id);
    }
  }

  for (const [rawId, rawEntry] of Object.entries(customProviders)) {
    const detail = validateCustomProviderEntryDetailed(rawId, rawEntry);
    if (!detail.valid) {
      if (registeredCustomProviderIds.has(detail.id)) {
        try {
          models.deleteProvider?.(detail.id);
        } catch {
          // ignore
        }
        registeredCustomProviderIds.delete(detail.id);
      }
      continue;
    }
    const id = detail.id;
    if (builtinProviderIds.has(id) || FALLBACK_BUILTIN_PROVIDER_IDS.has(id)) {
      continue;
    }

    const provider = detail.provider;
    const apiFactory = CUSTOM_API_FACTORIES[provider.api];
    if (typeof apiFactory !== "function") continue;

    const envCandidates = getEnvCandidatesForProvider(
      id,
      pluginCfg,
      builtinProviderEnvMapCache
    );
    const providerModels = provider.models.map((m) => ({
      id: m.id,
      name: m.name,
      api: provider.api,
      provider: id,
      baseUrl: provider.baseUrl,
      reasoning: m.reasoning,
      input: m.input,
      cost: m.cost,
      contextWindow: m.contextWindow,
      maxTokens: m.maxTokens,
      compat: m.compat,
      ...(m.thinkingLevelMap ? { thinkingLevelMap: m.thinkingLevelMap } : {}),
    }));

    const created = createProvider({
      id,
      name: provider.name || id,
      baseUrl: provider.baseUrl,
      headers: provider.headers,
      auth: {
        apiKey: envApiKeyAuth(provider.name || id, envCandidates),
      },
      models: providerModels,
      api: apiFactory(),
    });

    models.setProvider(created);
    registeredCustomProviderIds.add(id);
  }
}

export async function getPiModels(pluginCfg = loadPluginConfig()) {
  if (!cachedModelsInstance) {
    const provAll = await import("@earendil-works/pi-ai/providers/all");
    cachedModelsInstance = provAll.builtinModels();
    builtinProviderIds = new Set(
      cachedModelsInstance.getProviders().map((p) => p.id)
    );
    void getBuiltinProviderEnvMap(cachedModelsInstance).catch(() => {});
  }
  syncCustomProvidersToModels(cachedModelsInstance, pluginCfg);
  return cachedModelsInstance;
}

export async function resolvePiModel(
  providerId,
  modelId,
  pluginCfg = loadPluginConfig()
) {
  const models = await getPiModels(pluginCfg);
  const pid = typeof providerId === "string" ? providerId.trim() : "";
  const mid = typeof modelId === "string" ? modelId.trim() : "";
  if (!pid || !mid) {
    return { models, model: null, supportedThinkingLevels: [] };
  }

  const found = models.getModel(pid, mid);
  if (!found) {
    return { models, model: null, supportedThinkingLevels: [] };
  }

  let supportedThinkingLevels = [];
  try {
    const levels = getSupportedThinkingLevels(found);
    if (Array.isArray(levels)) supportedThinkingLevels = levels;
  } catch {
    supportedThinkingLevels = [];
  }
  return { models, model: found, supportedThinkingLevels };
}

export async function getFullProviderCatalog(
  pluginCfg = loadPluginConfig(),
  { stateRoot = STATE_ROOT, forceRefreshEnv = false } = {}
) {
  const models = await getPiModels(pluginCfg);
  const builtinEnvMap = await getBuiltinProviderEnvMap(models);
  const preferredId =
    typeof pluginCfg?.defaultProvider === "string"
      ? pluginCfg.defaultProvider.trim()
      : "";

  const providers =
    typeof models?.getProviders === "function" ? models.getProviders() : [];
  const catalog = [];

  for (const provider of providers) {
    if (!provider || typeof provider.id !== "string") continue;
    const providerId = provider.id;
    const isCustom = !builtinProviderIds.has(providerId);
    const resolved = resolveProviderApiKey(providerId, pluginCfg, {
      forceRefresh: forceRefreshEnv,
      stateRoot,
      builtinEnvMap,
    });

    let rawModels = [];
    try {
      const list =
        typeof provider.getModels === "function" ? provider.getModels() : [];
      if (Array.isArray(list)) rawModels = list;
    } catch {
      rawModels = [];
    }

    const catalogModels = rawModels.map((m) => {
      let thinkingLevels = [];
      try {
        const levels = getSupportedThinkingLevels(m);
        if (Array.isArray(levels)) thinkingLevels = levels;
      } catch {
        thinkingLevels = [];
      }
      return {
        id: m.id,
        name: m.name || m.id,
        api: m.api,
        reasoning: Boolean(m.reasoning),
        thinkingLevels,
        contextWindow: Number.isFinite(Number(m.contextWindow))
          ? Number(m.contextWindow)
          : 0,
        maxTokens: Number.isFinite(Number(m.maxTokens)) ? Number(m.maxTokens) : 0,
        cost: isPlainObject(m.cost)
          ? { ...m.cost }
          : { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      };
    });

    const modelIds = new Set(catalogModels.map((m) => m.id));
    let defaultModel = null;
    try {
      if (typeof provider.getDefaultModelId === "function") {
        defaultModel = provider.getDefaultModelId() || null;
      }
    } catch {
      defaultModel = null;
    }
    if (!defaultModel || !modelIds.has(defaultModel)) {
      defaultModel = catalogModels[0]?.id ?? null;
    }
    if (
      providerId === preferredId &&
      typeof pluginCfg?.defaultModel === "string" &&
      pluginCfg.defaultModel.trim() &&
      modelIds.has(pluginCfg.defaultModel.trim())
    ) {
      defaultModel = pluginCfg.defaultModel.trim();
    }

    const enabledDefaultModel =
      providerId === preferredId && typeof pluginCfg?.defaultModel === "string"
        ? pluginCfg.defaultModel.trim()
        : "";
    catalogModels.sort((a, b) => {
      const aDefault =
        Boolean(enabledDefaultModel) && String(a.id) === enabledDefaultModel;
      const bDefault =
        Boolean(enabledDefaultModel) && String(b.id) === enabledDefaultModel;
      if (aDefault && !bDefault) return -1;
      if (bDefault && !aDefault) return 1;
      return String(a.id).localeCompare(String(b.id), undefined, {
        sensitivity: "base",
        numeric: true,
      });
    });

    const customEntry = pluginCfg?.customProviders?.[providerId];
    catalog.push({
      id: providerId,
      name:
        typeof provider.name === "string" && provider.name.trim()
          ? provider.name.trim()
          : providerId,
      kind: isCustom ? "custom-openai-compatible" : "pi-ai-builtin",
      baseUrl:
        typeof provider.baseUrl === "string"
          ? provider.baseUrl
          : customEntry?.baseUrl || "",
      available: Boolean(resolved.key),
      authSource: resolved.source,
      maskedHint: resolved.maskedHint,
      envVars: resolved.envCandidates,
      supportsOAuth: Boolean(provider.auth?.oauth),
      defaultModel,
      totalModels: catalogModels.length,
      models: catalogModels,
    });
  }

  catalog.sort((a, b) => {
    if (a.id === preferredId && b.id !== preferredId) return -1;
    if (b.id === preferredId && a.id !== preferredId) return 1;
    if (a.available !== b.available) return a.available ? -1 : 1;
    return a.id.localeCompare(b.id);
  });

  return catalog;
}

export async function discoverProviders(pluginCfg = loadPluginConfig(), opts = {}) {
  const catalog = await getFullProviderCatalog(pluginCfg, opts);
  const preferredId =
    typeof pluginCfg?.defaultProvider === "string"
      ? pluginCfg.defaultProvider.trim()
      : "";

  return catalog.map((entry) => {
    const { models: providerModels, ...summary } = entry;
    return {
      ...summary,
      recommendedModels: rankRecommendedModels(
        providerModels,
        6,
        entry.id === preferredId ? pluginCfg?.defaultModel : null
      ),
    };
  });
}
