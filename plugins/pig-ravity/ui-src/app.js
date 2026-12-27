import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

const app = new App({ name: "PiG-ravity", version: "1.0.0" }, {});

const RANGES = [
  { id: "24h", label: "24h" },
  { id: "7d", label: "7d" },
  { id: "30d", label: "30d" },
  { id: "all", label: "全部" },
];
const CUSTOM_APIS = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai",
];
const TIERS = [
  { key: "low", label: "低" },
  { key: "high", label: "高" },
  { key: "max", label: "极高" },
];
const DEFAULT_STEPS = { low: 12, high: 20, max: 30 };
const DEFAULT_TIMEOUT = { low: 300, high: 600, max: 900 };
const FALLBACK_THINKING = ["off", "low", "medium", "high", "max"];
const EDIT_MODES = [
  { id: "ask", label: "询问" },
  { id: "strict", label: "严格" },
  { id: "allow", label: "放行" },
];
const PROVIDER_FILTERS = [
  { id: "all", label: "全部" },
  { id: "ready", label: "已就绪" },
  { id: "custom", label: "自定义" },
];

const ICON = {
  eye:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="2.6"/></svg>',
  eyeOff:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3l18 18"/><path d="M10.6 5.7A10.8 10.8 0 0 1 12 5.5c6.4 0 10 6.5 10 6.5a17.3 17.3 0 0 1-2.8 3.6"/><path d="M6.3 7.7A17 17 0 0 0 2 12s3.6 6.5 10 6.5c1.2 0 2.3-.2 3.3-.6"/></svg>',
  plus:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14"/></svg>',
  zap:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z"/></svg>',
  check:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.2 4.2L19 7"/></svg>',
};

const state = {
  tab: "stats",
  range: "30d",
  stats: null,
  config: null,
  activeStatus: null,
  updateStatus: null,
  updateBarOpen: false,
  checkingUpdate: false,
  activeRuns: [],
  providers: null,
  selectedProviderId: null,
  providerFilter: "all",
  providerSearch: "",
  modelSearch: "",
  customForm: null,
  shareableModelConfig: null,
  profilePanel: null,
  profilePanelHost: "provider",
  profileImportText: "",
  secretDraft: "",
  secretVisible: false,
  testStates: {},
  toast: null,
  busyRefresh: false,
  applyingUpdate: false,
  chartHover: null,
};

let toastTimer = null;
let statsSeq = 0;
let statsLoading = false;
let autoTimer = null;
let runsTimer = null;
let runsPollAt = 0;
let catalogLoading = false;
let chartObserver = null;
let chartGeom = null;
let chartWidth = 0;

const $ = (id) => document.getElementById(id);

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function trimFixed(value, digits) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "0";
  return n.toFixed(digits).replace(/\.0+$/, "").replace(/(\.\d*?)0+$/, "$1");
}

function fmtNum(v) {
  const n = Math.abs(num(v));
  if (n >= 1e9) return trimFixed(num(v) / 1e9, 2) + "B";
  if (n >= 1e6) return trimFixed(num(v) / 1e6, 2) + "M";
  if (n >= 1e3) return trimFixed(num(v) / 1e3, 1) + "K";
  return String(Math.round(num(v)));
}

function fmtUsd(v) {
  const n = num(v);
  if (n <= 0) return "$0.00";
  if (n < 0.01) return "$" + n.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  return "$" + n.toFixed(2);
}

function fmtAvgSec(ms) {
  const n = num(ms);
  if (n <= 0) return "—";
  return (n / 1000).toFixed(1) + "s";
}

function fmtDur(ms) {
  const n = num(ms);
  if (n <= 0) return "—";
  const s = n / 1000;
  if (s < 60) return (s < 10 ? s.toFixed(1) : String(Math.round(s))) + "s";
  return (s / 60).toFixed(1) + "m";
}

function fmtTime(ts) {
  const d = new Date(num(ts));
  if (Number.isNaN(d.getTime())) return "—";
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function fmtCtx(n) {
  const v = num(n);
  if (v <= 0) return "";
  if (v >= 1e6) return trimFixed(v / 1e6, 1) + "M";
  if (v >= 1000) return trimFixed(v / 1000, 0) + "K";
  return String(Math.round(v));
}

function fmtPrice(cost) {
  if (!cost || typeof cost !== "object") return "";
  const inp = num(cost.input);
  const out = num(cost.output);
  if (inp <= 0 && out <= 0) return "";
  return `$${trimFixed(inp, 2)}/${trimFixed(out, 2)}`;
}

function fmtRate(v) {
  const n = num(v);
  return trimFixed(n, 1);
}

function shortProvider(provider) {
  const raw = String(provider || "").trim();
  if (!raw) return "—";
  const seg = raw.split(/[-_.]/)[0] || raw;
  return seg.length > 10 ? seg.slice(0, 10) : seg;
}

function stripV(v) {
  return String(v ?? "").trim().replace(/^v/i, "");
}

function hashHue(text) {
  const raw = String(text || "");
  let h = 0;
  for (let i = 0; i < raw.length; i += 1) h = (h * 31 + raw.charCodeAt(i)) >>> 0;
  return h % 360;
}

function initialsOf(label) {
  const raw = String(label || "").trim();
  if (!raw) return "—";
  const parts = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9\u4e00-\u9fa5]+/)
    .filter(Boolean);
  if (parts.length >= 2) {
    const a = Array.from(parts[0])[0] || "";
    const b = Array.from(parts[1])[0] || "";
    return (a + b).toUpperCase();
  }
  const chars = Array.from(parts[0] || raw);
  if (chars.length >= 2) return (chars[0] + chars[1]).toUpperCase();
  return String(chars[0] || "—").toUpperCase();
}

function avatarHtml(label, className) {
  const hue = hashHue(label);
  return `<span class="avatar${className ? ` ${className}` : ""}" style="--bh:${hue}" title="${esc(label)}">${esc(initialsOf(label))}</span>`;
}

function updateBadgeLabel(u) {
  const cur = stripV(u?.currentVersion);
  const lat = stripV(u?.latestVersion);
  if (lat && lat !== cur) return `v${lat} ↑`;
  return "新提交 ↑";
}

function shortErr(msg) {
  const s = String(msg || "").replace(/\s+/g, " ").trim();
  if (!s) return "失败";
  return s.length > 18 ? `${s.slice(0, 18)}…` : s;
}

function updateBarHtml(u) {
  const curV = stripV(u?.currentVersion);
  const latV = stripV(u?.latestVersion);
  const curC = String(u?.currentCommit || "").slice(0, 7);
  const latC = String(u?.latestCommit || "").slice(0, 7);
  const cur = curV ? `v${curV}` : curC || "—";
  const lat = latV ? `v${latV}` : latC || "—";
  let range = `${cur} -> ${lat}`;
  if (curV && latV && curV === latV && (curC || latC)) {
    range = `${cur} (${curC || "—"}) -> ${lat} (${latC || "—"})`;
  }
  const applying = state.applyingUpdate;
  return `<div class="update-bar-inner">
    <span class="update-range">${esc(range)}</span>
    <div class="update-actions">
      <button type="button" class="btn btn-primary sm" data-action="apply-update"${applying ? " disabled" : ""}>${applying ? "更新中…" : "立即更新"}</button>
      <button type="button" class="btn btn-ghost sm" data-action="update-open-repo"${u?.releaseUrl ? "" : " disabled"}>打开仓库</button>
      <button type="button" class="btn btn-ghost sm" data-action="update-copy-cmd">复制命令</button>
      <button type="button" class="btn btn-ghost sm" data-action="update-close-bar">关闭</button>
    </div>
  </div>`;
}

async function applyUpdateNow() {
  if (state.applyingUpdate) return;
  state.applyingUpdate = true;
  renderChrome();
  try {
    const data = await callTool("pig_ui_get_state", {
      range: state.range,
      includeCatalog: false,
      applyUpdate: true,
    });
    const result = data?.updateApplyResult || {};
    applyStatePayload(data);
    if (result.ok) {
      state.updateBarOpen = false;
      renderChrome();
      setToast("已更新", "ok");
      await refreshStats(state.range, { silent: true });
    } else if (result.skipped === "dev_repo") {
      setToast("源码仓库跳过", "warn");
    } else if (result.skipped === "locked") {
      setToast("更新进行中", "warn");
    } else {
      setToast(shortErr(result.error), "err");
    }
  } catch (err) {
    setToast(shortErr(err?.message), "err");
  } finally {
    state.applyingUpdate = false;
    renderChrome();
  }
}

function runElapsedSec(startedAtMs) {
  const start = num(startedAtMs);
  if (start <= 0) return 0;
  return Math.max(0, Math.floor((Date.now() - start) / 1000));
}

function fmtElapsedSec(sec) {
  const s = Math.max(0, Math.floor(num(sec)));
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m${pad2(s % 60)}s`;
}

function hasOwn(obj, key) {
  return Boolean(obj) && Object.prototype.hasOwnProperty.call(obj, key);
}

function currentConfigEntry(id) {
  return state.config?.customProviders && hasOwn(state.config.customProviders, id)
    ? state.config.customProviders[id]
    : null;
}

function isCustomProvider(entry) {
  if (!entry) return false;
  return entry.kind === "custom-openai-compatible" || Boolean(currentConfigEntry(entry.id));
}

function setToast(text, kind) {
  state.toast = { text, kind: kind || "ok" };
  renderChrome();
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    state.toast = null;
    renderChrome();
  }, 2200);
}

async function callTool(name, args) {
  const res = await app.callServerTool({ name, arguments: args });
  if (res?.isError) {
    const msg = res?.content?.[0]?.text || "error";
    throw new Error(msg);
  }
  return res?.structuredContent ?? {};
}

function syncSelection() {
  const list = Array.isArray(state.providers) ? state.providers : null;
  if (!list) return;
  if (state.selectedProviderId && list.some((p) => p.id === state.selectedProviderId)) return;
  const pref = state.config?.defaultProvider || state.activeStatus?.provider || "";
  if (pref && list.some((p) => p.id === pref)) {
    state.selectedProviderId = pref;
    return;
  }
  const firstReady = list.find((p) => p.available);
  state.selectedProviderId = firstReady ? firstReady.id : list[0]?.id || null;
}

function deriveActiveStatus() {
  const cfg = state.config;
  if (!cfg) return;
  const prev = state.activeStatus || {};
  const pid = String(cfg.defaultProvider || "").trim();
  const list = Array.isArray(state.providers) ? state.providers : null;
  const entry = list && pid ? list.find((p) => p.id === pid) : null;
  let available = false;
  let authSource = "none";
  let maskedHint = "";
  let envVars = [];
  let model = String(cfg.defaultModel || "").trim();
  if (entry) {
    available = Boolean(entry.available);
    authSource = entry.authSource || "none";
    maskedHint = entry.maskedHint || "";
    envVars = Array.isArray(entry.envVars) ? entry.envVars : [];
    if (!model) model = entry.defaultModel || "";
  } else if (!list && pid && prev.provider === pid) {
    available = Boolean(prev.available);
    authSource = prev.authSource || "none";
    maskedHint = prev.maskedHint || "";
    envVars = Array.isArray(prev.envVars) ? prev.envVars : [];
    if (!model) model = prev.model || "";
  }
  state.activeStatus = {
    ...prev,
    configured: Boolean(pid),
    provider: pid,
    model,
    available,
    authSource,
    maskedHint,
    envVars,
    reasoningEffort: cfg.reasoningEffort || prev.reasoningEffort || "low",
    totalProviders: list ? list.length : num(prev.totalProviders),
  };
}

function applyStatePayload(payload) {
  if (!payload || typeof payload !== "object") return;
  if (payload.stats) {
    state.stats = payload.stats;
    if (payload.stats.range) state.range = payload.stats.range;
  }
  if (payload.config) state.config = payload.config;
  if (payload.shareableModelConfig) {
    state.shareableModelConfig = payload.shareableModelConfig;
  }
  if (Array.isArray(payload.providers)) state.providers = payload.providers;
  if (hasOwn(payload, "updateStatus") && payload.updateStatus !== undefined) {
    state.updateStatus = payload.updateStatus || null;
  }
  if (Array.isArray(payload.activeRuns)) state.activeRuns = payload.activeRuns;
  syncSelection();
  deriveActiveStatus();
}

function applyConfigData(data) {
  if (data?.config) state.config = data.config;
  if (data?.shareableModelConfig) {
    state.shareableModelConfig = data.shareableModelConfig;
  }
  if (Array.isArray(data?.providers)) state.providers = data.providers;
  syncSelection();
  deriveActiveStatus();
}

function applyCredentialData(data) {
  if (Array.isArray(data?.providers)) state.providers = data.providers;
  syncSelection();
  deriveActiveStatus();
}

function applyDashboard(payload) {
  if (!payload || typeof payload !== "object") return;
  if (payload.initialTab === "stats" || payload.initialTab === "config") state.tab = payload.initialTab;
  if (payload.stats) {
    state.stats = payload.stats;
    if (payload.stats.range) state.range = payload.stats.range;
  }
  if (payload.config) state.config = payload.config;
  if (payload.activeProviderStatus) state.activeStatus = payload.activeProviderStatus;
  if (hasOwn(payload, "updateStatus") && payload.updateStatus !== undefined) {
    state.updateStatus = payload.updateStatus || null;
  }
  if (Array.isArray(payload.activeRuns)) state.activeRuns = payload.activeRuns;
  syncSelection();
  deriveActiveStatus();
  renderAll();
  preloadCatalog();
}

async function preloadCatalog() {
  if (catalogLoading) return;
  catalogLoading = true;
  try {
    const data = await callTool("pig_ui_get_state", {
      range: state.range,
      includeCatalog: true,
    });
    applyStatePayload(data);
    if (state.tab === "config") renderMain();
    renderChrome();
  } catch {
    // silent background preload
  } finally {
    catalogLoading = false;
  }
}

async function refreshStats(range, { silent = false } = {}) {
  const seq = ++statsSeq;
  statsLoading = true;
  try {
    const data = await callTool("pig_ui_get_state", {
      range,
      includeCatalog: false,
      forceRefreshEnv: false,
    });
    if (seq !== statsSeq) return;
    applyStatePayload(data);
    if (state.tab === "stats") renderMain();
    renderChrome();
  } catch {
    if (!silent) setToast("失败", "err");
  } finally {
    if (seq === statsSeq) statsLoading = false;
  }
}

async function refreshAll() {
  if (state.busyRefresh) return;
  state.busyRefresh = true;
  renderChrome();
  try {
    const data = await callTool("pig_ui_get_state", {
      range: state.range,
      includeCatalog: state.tab === "config" || !Array.isArray(state.providers),
      forceRefreshEnv: true,
    });
    applyStatePayload(data);
    renderAll();
  } catch {
    setToast("失败", "err");
  } finally {
    state.busyRefresh = false;
    renderChrome();
  }
}

async function checkUpdateManual() {
  if (state.checkingUpdate) return;
  state.checkingUpdate = true;
  renderChrome();
  try {
    const data = await callTool("pig_ui_get_state", {
      range: state.range,
      includeCatalog: false,
      forceUpdateCheck: true,
    });
    applyStatePayload(data);
    if (state.updateStatus?.hasUpdate) {
      state.updateBarOpen = true;
      renderChrome();
    } else {
      setToast("已是最新", "ok");
    }
  } catch {
    setToast("失败", "err");
  } finally {
    state.checkingUpdate = false;
    renderChrome();
  }
}

async function openUpdateRepo() {
  const url = state.updateStatus?.releaseUrl;
  if (!url) return;
  try {
    const res = await app.openLink({ url });
    if (res?.isError) throw new Error("openLink failed");
  } catch {
    try {
      window.open(url, "_blank", "noopener,noreferrer");
    } catch {
      setToast("失败", "err");
    }
  }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

async function copyUpdateCommand() {
  const cmd = String(state.updateStatus?.updateCommand || "").trim();
  if (!cmd) return;
  const ok = await copyText(cmd);
  setToast(ok ? "已复制" : "失败", ok ? "ok" : "err");
}

async function saveConfigPatch(patch) {
  try {
    const data = await callTool("pig_ui_save_config", patch);
    applyConfigData(data);
    renderAll();
    setToast("已保存", "ok");
    return true;
  } catch {
    setToast("失败", "err");
    return false;
  }
}

async function setCredential(provider, apiKey) {
  try {
    const data = await callTool("pig_ui_set_credential", { provider, apiKey });
    applyCredentialData(data);
    delete state.testStates[provider];
    state.secretDraft = "";
    state.secretVisible = false;
    renderAll();
    setToast(apiKey ? "已保存" : "已清除", "ok");
    return true;
  } catch {
    setToast("失败", "err");
    return false;
  }
}

function pickModelForProvider(entry) {
  if (!entry) return "";
  const cfg = state.config || {};
  if (cfg.defaultProvider === entry.id && cfg.defaultModel) return cfg.defaultModel;
  if (entry.defaultModel) return entry.defaultModel;
  const list = Array.isArray(entry.models) ? entry.models : [];
  return list[0]?.id || "";
}

async function testProvider(entry) {
  if (!entry || state.testStates[entry.id]?.pending) return;
  state.testStates[entry.id] = { pending: true };
  if (state.tab === "config") rerenderConfig();
  try {
    const args = { provider: entry.id };
    const model = pickModelForProvider(entry);
    if (model) args.model = model;
    const data = await callTool("pig_ui_test_provider", args);
    state.testStates[entry.id] = {
      pending: false,
      ok: Boolean(data.ok),
      latencyMs: num(data.latencyMs),
      error: data.error || "",
    };
  } catch (err) {
    state.testStates[entry.id] = {
      pending: false,
      ok: false,
      latencyMs: 0,
      error: err?.message || "error",
    };
  }
  if (state.tab === "config") rerenderConfig();
}

function openCustomForm(mode, id) {
  if (mode === "edit") {
    const entry = state.providers?.find((p) => p.id === id);
    const cfgEntry = currentConfigEntry(id) || {};
    const models = Array.isArray(cfgEntry.models)
      ? cfgEntry.models.map((m) => m.id).filter(Boolean).join(", ")
      : (entry?.models || []).map((m) => m.id).join(", ");
    state.customForm = {
      mode: "edit",
      id,
      name: cfgEntry.name || entry?.name || id,
      api: cfgEntry.api || CUSTOM_APIS[0],
      baseUrl: cfgEntry.baseUrl || entry?.baseUrl || "",
      apiKey: "",
      models,
    };
  } else {
    state.customForm = {
      mode: "create",
      id: "",
      name: "",
      api: CUSTOM_APIS[0],
      baseUrl: "",
      apiKey: "",
      models: "",
    };
  }
  rerenderConfig();
}

async function saveCustomProvider() {
  const f = state.customForm;
  if (!f) return;
  const id = String(f.id || "").trim();
  const baseUrl = String(f.baseUrl || "").trim();
  const modelIds = String(f.models || "")
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((v, i, arr) => arr.indexOf(v) === i);
  if (!id || !baseUrl || modelIds.length === 0) {
    setToast("不完整", "warn");
    return;
  }
  const existing = currentConfigEntry(id);
  const existingModels = Array.isArray(existing?.models) ? existing.models : [];
  const models = modelIds.map((mid) => {
    const found = existingModels.find((m) => m && m.id === mid);
    return found ? { ...found } : { id: mid };
  });
  const entry = {
    name: String(f.name || "").trim() || id,
    baseUrl,
    api: CUSTOM_APIS.includes(f.api) ? f.api : CUSTOM_APIS[0],
    models,
  };
  try {
    const data = await callTool("pig_ui_save_config", {
      customProviders: { [id]: entry },
    });
    applyConfigData(data);
    const key = String(f.apiKey || "").trim();
    if (key) {
      const credData = await callTool("pig_ui_set_credential", { provider: id, apiKey: key });
      applyCredentialData(credData);
      delete state.testStates[id];
    }
    state.customForm = null;
    state.selectedProviderId = id;
    state.providerSearch = "";
    state.providerFilter = "all";
    state.modelSearch = "";
    renderAll();
    setToast("已保存", "ok");
  } catch {
    setToast("失败", "err");
  }
}

async function deleteCustomProvider(id) {
  if (!id) return;
  const patch = { customProviders: { [id]: null } };
  if (state.config?.defaultProvider === id) {
    patch.defaultProvider = "";
    patch.defaultModel = "";
  }
  try {
    const data = await callTool("pig_ui_save_config", patch);
    if (state.customForm && state.customForm.id === id) state.customForm = null;
    if (state.selectedProviderId === id) state.selectedProviderId = null;
    applyConfigData(data);
    renderAll();
    setToast("已删除", "ok");
  } catch {
    setToast("失败", "err");
  }
}

async function pickModel(provider, model) {
  if (!provider || !model) return;
  try {
    const data = await callTool("pig_ui_save_config", {
      defaultProvider: provider,
      defaultModel: model,
    });
    applyConfigData(data);
    rerenderConfig();
    renderChrome();
    setToast("已保存", "ok");
  } catch {
    setToast("失败", "err");
  }
}

async function saveLimitInput(el) {
  if (!el) return;
  const tierSteps = el.dataset.limitSteps;
  const tierTime = el.dataset.limitTime;
  if (tierSteps) {
    const steps = state.config?.maxStepsByEffort || {};
    const cur = Math.round(num(steps[tierSteps] ?? DEFAULT_STEPS[tierSteps]));
    const parsed = parseInt(el.value, 10);
    const val = Number.isFinite(parsed) ? Math.min(100, Math.max(1, parsed)) : cur;
    el.value = String(val);
    if (val === cur) return;
    await saveConfigPatch({ maxStepsByEffort: { ...steps, [tierSteps]: val } });
    return;
  }
  if (tierTime) {
    const timeouts = state.config?.timeoutSecByEffort || {};
    const cur = Math.round(num(timeouts[tierTime] ?? DEFAULT_TIMEOUT[tierTime]));
    const parsed = parseInt(el.value, 10);
    const val = Number.isFinite(parsed) ? Math.min(3600, Math.max(10, parsed)) : cur;
    el.value = String(val);
    if (val === cur) return;
    await saveConfigPatch({ timeoutSecByEffort: { ...timeouts, [tierTime]: val } });
  }
}

function renderRunsBar() {
  const bar = $("runs-bar");
  if (!bar) return;
  const runs = Array.isArray(state.activeRuns) ? state.activeRuns : [];
  if (!runs.length) {
    bar.classList.remove("has-runs");
    bar.innerHTML = "";
    return;
  }
  const rows = runs
    .map((run) => {
      const steps = Math.round(num(run?.steps));
      const maxSteps = Math.round(num(run?.maxSteps));
      const stepText = maxSteps > 0 ? `第 ${steps}/${maxSteps} 步` : `第 ${steps} 步`;
      const summary = String(run?.summary || "").trim();
      const project = String(run?.project || "").trim();
      const action = String(run?.currentAction || "").trim();
      const start = num(run?.startedAtMs);
      return `<div class="run-pill">
        <i class="dot dot-live"></i>
        <span class="run-state">执行中</span>
        ${summary ? `<span class="run-summary" title="${esc(summary)}">${esc(summary)}</span>` : ""}
        ${project ? `<span class="run-project">${esc(project)}</span>` : ""}
        <span class="run-steps">${esc(stepText)}</span>
        ${action ? `<span class="run-action" title="${esc(action)}">${esc(action)}</span>` : ""}
        <span class="run-elapsed" data-run-start="${esc(String(start))}">${esc(fmtElapsedSec(runElapsedSec(start)))}</span>
      </div>`;
    })
    .join("");
  bar.innerHTML = `<div class="runs-inner">${rows}</div>`;
  bar.classList.add("has-runs");
}

function tickRuns() {
  document.querySelectorAll(".run-elapsed").forEach((el) => {
    const start = num(el.dataset.runStart);
    if (start > 0) el.textContent = fmtElapsedSec(runElapsedSec(start));
  });
  if (
    state.activeRuns.length > 0 &&
    document.visibilityState === "visible" &&
    !statsLoading &&
    Date.now() - runsPollAt >= 2500
  ) {
    runsPollAt = Date.now();
    refreshStats(state.range, { silent: true });
  }
}

function renderChrome() {
  const active = state.activeStatus || {};
  const modelEl = $("active-model");
  if (modelEl) {
    const label = active.configured
      ? `${active.provider}/${active.model || "—"}`
      : "—";
    const modelText = modelEl.querySelector(".model-chip-text");
    if (modelText) modelText.textContent = label;
    else modelEl.textContent = label;
    modelEl.title = label;
  }
  const modelDot = $("active-model-dot");
  if (modelDot) {
    modelDot.className = `dot ${active.configured && active.available ? "dot-ok" : "dot-off"}`;
  }
  const statusEl = $("status-pill");
  if (statusEl) {
    let dot = "off";
    let text = "";
    if (state.toast) {
      text = state.toast.text;
      dot =
        state.toast.kind === "err"
          ? "err"
          : state.toast.kind === "warn"
            ? "warn"
            : state.toast.kind === "ok"
              ? "ok"
              : "off";
    } else if (state.updateStatus?.autoUpdated === true) {
      dot = "ok";
      text = "已自动更新";
    } else if (!active.configured) {
      dot = "off";
      text = "未选";
    } else if (active.available) {
      dot = "ok";
      text = "就绪";
    } else {
      dot = "warn";
      text = "缺密钥";
    }
    statusEl.innerHTML = text
      ? `<i class="dot dot-${dot}"></i><span>${esc(text)}</span>`
      : "";
  }
  document.querySelectorAll('[data-action="tab"]').forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === state.tab);
  });
  const refreshBtn = $("btn-refresh");
  if (refreshBtn) {
    refreshBtn.disabled = state.busyRefresh;
    refreshBtn.classList.toggle("is-spinning", state.busyRefresh);
  }
  const checkBtn = $("btn-check-update");
  if (checkBtn) {
    checkBtn.disabled = state.checkingUpdate;
    checkBtn.classList.toggle("is-spinning", state.checkingUpdate);
  }
  const update = state.updateStatus;
  const badge = $("update-badge");
  if (badge) {
    if (update && update.hasUpdate) {
      badge.hidden = false;
      badge.textContent = updateBadgeLabel(update);
      badge.classList.toggle("open", Boolean(state.updateBarOpen));
    } else {
      badge.hidden = true;
      badge.textContent = "";
      badge.classList.remove("open");
    }
  }
  const updateBar = $("update-bar");
  if (updateBar) {
    const show = Boolean(update && update.hasUpdate && state.updateBarOpen);
    updateBar.classList.toggle("open", show);
    updateBar.innerHTML = show ? updateBarHtml(update) : "";
  }
  renderRunsBar();
}

function renderMain() {
  const main = $("app-main");
  if (!main) return;
  disposeChart();
  state.chartHover = null;
  main.innerHTML = state.tab === "config" ? configHtml() : statsHtml();
  if (state.tab === "stats") mountChart();
}

function rerenderConfig() {
  const provEl = $("prov-list");
  const modelEl = $("model-list");
  const provTop = provEl ? provEl.scrollTop : 0;
  const modelTop = modelEl ? modelEl.scrollTop : 0;
  renderMain();
  const nextProv = $("prov-list");
  const nextModel = $("model-list");
  if (nextProv) nextProv.scrollTop = provTop;
  if (nextModel) nextModel.scrollTop = modelTop;
}

function renderAll() {
  renderChrome();
  renderMain();
}

function statsHtml() {
  const stats = state.stats || {};
  const summary = stats.summary || {};
  const windows = stats.windows || {};
  const h5 = windows.h5 || {};
  const series = Array.isArray(stats.series) ? stats.series : [];
  const byModel = Array.isArray(stats.byModel) ? stats.byModel : [];
  const byProject = Array.isArray(stats.byProject) ? stats.byProject : [];
  const recent = Array.isArray(stats.recent) ? stats.recent : [];
  const runs = num(summary.runs);
  const successRate = num(summary.successRate);
  const rateCls = successRate >= 95 ? "ok" : successRate >= 85 ? "warn" : runs > 0 ? "err" : "";
  const avgSteps = num(summary.avgSteps);
  const avgCost = runs > 0 ? num(summary.costUsd) / runs : 0;

  const rangeSeg = `<div class="seg">${RANGES.map(
    (r) =>
      `<button type="button" class="seg-btn${r.id === state.range ? " active" : ""}" data-action="range" data-range="${r.id}">${r.label}</button>`
  ).join("")}</div>`;

  const kpis = `
    <div class="kpi-grid">
      <div class="kpi kpi-token">
        <div class="kpi-top"><span class="kpi-label">Token</span><span class="kpi-badge">IN/OUT</span></div>
        <div class="kpi-val">${esc(fmtNum(summary.totalTokens))}</div>
        <div class="kpi-foot">IN ${esc(fmtNum(summary.inputTokens))} · OUT ${esc(fmtNum(summary.outputTokens))}</div>
      </div>
      <div class="kpi kpi-runs">
        <div class="kpi-top"><span class="kpi-label">调用</span><span class="kpi-badge${rateCls ? ` ${rateCls}` : ""}">${esc(fmtRate(successRate))}%</span></div>
        <div class="kpi-val">${esc(fmtNum(summary.runs))}</div>
        <div class="kpi-foot">成功率 ${esc(fmtRate(successRate))}%</div>
      </div>
      <div class="kpi kpi-cost">
        <div class="kpi-top"><span class="kpi-label">费用</span><span class="kpi-badge">USD</span></div>
        <div class="kpi-val">${esc(fmtUsd(summary.costUsd))}</div>
        <div class="kpi-foot">${runs > 0 ? `次均 ${esc(fmtUsd(avgCost))}` : "—"}</div>
      </div>
      <div class="kpi kpi-dur">
        <div class="kpi-top"><span class="kpi-label">耗时</span><span class="kpi-badge">AVG</span></div>
        <div class="kpi-val">${esc(fmtAvgSec(summary.avgElapsedMs))}</div>
        <div class="kpi-foot">步均 ${esc(avgSteps > 0 ? trimFixed(avgSteps, 1) : "—")}</div>
      </div>
    </div>`;

  const modelRows = byModel.slice(0, 8);
  const maxModel = Math.max(1, ...modelRows.map((m) => num(m.totalTokens)));
  const modelHtml = modelRows.length
    ? `<div class="dist-list">${modelRows
        .map((m) => {
          const total = num(m.totalTokens);
          const pct = total > 0 ? Math.max(2, Math.min(100, Math.round((total / maxModel) * 100))) : 0;
          const prov = String(m.provider || "—");
          return `<div class="dist-row" style="--bh:${hashHue(prov)}">
            <div class="dist-top">
              <div class="dist-name">
                ${avatarHtml(prov)}
                <span class="name-ellipsis" title="${esc(m.model || "")}">${esc(m.model || "—")}</span>
              </div>
              <div class="dist-val">
                <span class="dist-tokens">${esc(fmtNum(total))}</span>
                <span class="dist-cost">${esc(fmtUsd(m.costUsd))}</span>
              </div>
            </div>
            <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
          </div>`;
        })
        .join("")}</div>`
    : `<div class="dash">—</div>`;

  const projectRows = byProject.slice(0, 8);
  const maxProject = Math.max(1, ...projectRows.map((p) => num(p.totalTokens)));
  const projectHtml = projectRows.length
    ? `<div class="dist-list">${projectRows
        .map((p) => {
          const total = num(p.totalTokens);
          const pct = total > 0 ? Math.max(2, Math.min(100, Math.round((total / maxProject) * 100))) : 0;
          const label = p.project || (p.cwd ? String(p.cwd).split(/[\\/]/).filter(Boolean).pop() : "") || "—";
          return `<div class="dist-row" style="--bh:${hashHue(label)}">
            <div class="dist-top">
              <div class="dist-name">
                ${avatarHtml(label)}
                <span class="name-ellipsis" title="${esc(label)}">${esc(label)}</span>
              </div>
              <div class="dist-val">
                <span class="dist-tokens">${esc(fmtNum(total))}</span>
                <span class="dist-cost">${esc(fmtUsd(p.costUsd))}</span>
              </div>
            </div>
            <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
          </div>`;
        })
        .join("")}</div>`
    : `<div class="dash">—</div>`;

  const recentRows = recent.slice(0, 15);
  const recentHtml = recentRows.length
    ? recentRows
        .map((rec) => {
          const status = String(rec.status);
          const stCls = status === "0" ? "ok" : status === "MAX_STEPS_REACHED" ? "warn" : "err";
          const stLabel = stCls === "ok" ? "成功" : stCls === "warn" ? "超步" : "异常";
          const steps = num(rec.steps) > 0 ? String(Math.round(num(rec.steps))) : "—";
          const projectLabel = rec.project || "—";
          const modelLabel = rec.model || "—";
          return `<tr>
            <td class="col-status"><span class="st-pill ${stCls}">${stLabel}</span></td>
            <td class="col-time">${esc(fmtTime(rec.ts))}</td>
            <td class="col-proj cell-strong" title="${esc(projectLabel)}">${esc(projectLabel)}</td>
            <td class="col-model cell-model" title="${esc(modelLabel)}">${esc(modelLabel)}</td>
            <td class="col-steps num">${esc(steps)}</td>
            <td class="col-dur num">${esc(fmtDur(rec.elapsedMs))}</td>
            <td class="col-tok num">${esc(fmtNum(rec.totalTokens))}</td>
            <td class="col-cost num">${esc(fmtUsd(rec.costUsd))}</td>
          </tr>`;
        })
        .join("")
    : `<tr><td colspan="8" class="empty-dash">—</td></tr>`;

  const xLabels = series.length
    ? `<div class="chart-x"><span>${esc(series[0].label)}</span><span>${esc(series[Math.floor((series.length - 1) / 2)]?.label ?? "")}</span><span>${esc(series[series.length - 1].label)}</span></div>`
    : "";

  return `<div class="view">
    <div class="stats-bar">
      <span class="live-pill"><i class="dot dot-live"></i>5h · ${esc(fmtNum(h5.totalTokens))}</span>
      ${rangeSeg}
    </div>
    ${kpis}
    <section class="card">
      <div class="card-head">
        <span class="card-title">趋势</span>
        <div class="chart-legend">
          <span class="lg"><i class="lg-dot lg-in"></i>输入</span>
          <span class="lg"><i class="lg-dot lg-out"></i>输出</span>
        </div>
      </div>
      <div class="chart-wrap">
        <div id="chart-host" class="chart-host"></div>
        <div id="chart-tip" class="chart-tip"></div>
        ${xLabels}
      </div>
    </section>
    <div class="dist-grid">
      <section class="card">
        <div class="card-head"><span class="card-title">模型</span></div>
        ${modelHtml}
      </section>
      <section class="card">
        <div class="card-head"><span class="card-title">项目</span></div>
        ${projectHtml}
      </section>
    </div>
    <section class="card">
      <div class="card-head"><span class="card-title">最近</span></div>
      <div class="table-wrap">
        <table class="tbl">
          <thead>
            <tr>
              <th class="col-status">状态</th>
              <th class="col-time">时间</th>
              <th class="col-proj">项目</th>
              <th class="col-model">模型</th>
              <th class="col-steps num">步数</th>
              <th class="col-dur num">耗时</th>
              <th class="col-tok num">Token</th>
              <th class="col-cost num">费用</th>
            </tr>
          </thead>
          <tbody>${recentHtml}</tbody>
        </table>
      </div>
    </section>
  </div>`;
}

function disposeChart() {
  if (chartObserver) {
    chartObserver.disconnect();
    chartObserver = null;
  }
  chartGeom = null;
  chartWidth = 0;
}

function fmtAxis(v) {
  const n = num(v);
  if (n === 0) return "0";
  return Math.abs(n) < 10 ? trimFixed(n, 1) : fmtNum(n);
}

function roundedTopPath(x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h));
  const right = x + w;
  const bottom = y + h;
  return `M${x.toFixed(2)} ${bottom.toFixed(2)} L${x.toFixed(2)} ${(y + rr).toFixed(2)} Q${x.toFixed(2)} ${y.toFixed(2)} ${(x + rr).toFixed(2)} ${y.toFixed(2)} L${(right - rr).toFixed(2)} ${y.toFixed(2)} Q${right.toFixed(2)} ${y.toFixed(2)} ${right.toFixed(2)} ${(y + rr).toFixed(2)} L${right.toFixed(2)} ${bottom.toFixed(2)} Z`;
}

function buildChartSvg(list, width) {
  const W = Math.max(240, Math.round(width || 800));
  const H = 180;
  const M = { left: 46, right: 10, top: 16, bottom: 12 };
  const plotW = Math.max(20, W - M.left - M.right);
  const plotH = H - M.top - M.bottom;
  const base = M.top + plotH;
  const max = Math.max(
    1,
    ...list.map((s) => Math.max(num(s.totalTokens), num(s.inputTokens) + num(s.outputTokens)))
  );
  const n = Math.max(1, list.length);
  const slot = plotW / n;
  const barW = Math.max(3, Math.min(26, slot * 0.6));
  const ticks = [
    { y: M.top, label: fmtAxis(max) },
    { y: M.top + plotH / 2, label: fmtAxis(max / 2) },
    { y: base, label: "0" },
  ];
  const gridSvg = ticks
    .map(
      (t) =>
        `<line class="grid-line" x1="${M.left}" y1="${t.y.toFixed(2)}" x2="${(W - M.right).toFixed(2)}" y2="${t.y.toFixed(2)}"/><text x="${M.left - 8}" y="${t.y.toFixed(2)}" text-anchor="end" dominant-baseline="middle">${esc(t.label)}</text>`
    )
    .join("");
  const buckets = [];
  const bars = list
    .map((s, i) => {
      const inT = num(s.inputTokens);
      const outT = num(s.outputTokens);
      const total = num(s.totalTokens) || inT + outT;
      const cx = M.left + slot * (i + 0.5);
      const x = cx - barW / 2;
      let top = base;
      let marks = "";
      if (total > 0) {
        const h = Math.max(2, (total / max) * plotH);
        top = base - h;
        const denom = inT + outT || 1;
        const outH = h * (outT / denom);
        const inH = h - outH;
        const r = Math.min(4, barW / 2, h);
        if (outH > 0.005) {
          marks += `<path class="bar-out" d="${roundedTopPath(x, top, barW, outH, r)}"/>`;
        }
        if (inH > 0.005) {
          if (outH > 0.005) {
            marks += `<rect class="bar-in" x="${x.toFixed(2)}" y="${(top + outH).toFixed(2)}" width="${barW.toFixed(2)}" height="${inH.toFixed(2)}"/>`;
          } else {
            marks += `<path class="bar-in" d="${roundedTopPath(x, top, barW, inH, r)}"/>`;
          }
        }
      }
      buckets.push({ cx, top, total });
      return `<g class="bar-g" data-bucket="${i}"><rect class="bar-hit" x="${(M.left + slot * i).toFixed(2)}" y="${M.top}" width="${slot.toFixed(2)}" height="${plotH}" fill="transparent"/>${marks}</g>`;
    })
    .join("");
  const guide = `<line id="chart-guide" class="chart-guide" x1="${M.left}" y1="${M.top}" x2="${M.left}" y2="${base}"/>`;
  const svg = `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="趋势">${gridSvg}${guide}${bars}</svg>`;
  return { svg, geom: { width: W, height: H, left: M.left, slot, plotW, buckets } };
}

function mountChart() {
  disposeChart();
  const host = $("chart-host");
  if (!host) return;
  const wrap = host.closest(".chart-wrap") || host.parentElement;
  const paint = (width) => {
    const W = Math.max(240, Math.round(width || 0));
    if (W === chartWidth && host.firstChild) return;
    chartWidth = W;
    const series = Array.isArray(state.stats?.series) ? state.stats.series : [];
    const layout = buildChartSvg(series, W);
    host.innerHTML = layout.svg;
    chartGeom = layout.geom;
    if (state.chartHover && Number.isFinite(state.chartHover.idx)) {
      setChartHover(state.chartHover.idx, state.chartHover.clientX, state.chartHover.clientY);
    }
  };
  const measure = () => (wrap ? wrap.clientWidth : host.clientWidth) || 0;
  paint(measure() || 800);
  if (typeof ResizeObserver === "function") {
    chartObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = entry.contentRect?.width || 0;
        if (w > 0) paint(w);
      }
    });
    chartObserver.observe(wrap || host);
  }
  host.addEventListener("mousemove", (ev) => {
    if (!chartGeom) return;
    const svg = host.querySelector("svg");
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return;
    const svgX = ((ev.clientX - rect.left) / rect.width) * chartGeom.width;
    const idx = Math.floor((svgX - chartGeom.left) / chartGeom.slot);
    if (idx < 0 || idx >= chartGeom.buckets.length) {
      setChartHover(null);
      return;
    }
    setChartHover(idx, ev.clientX, ev.clientY);
  });
  host.addEventListener("mouseleave", () => setChartHover(null));
}

function provItemHtml(p, defProv) {
  const count = p.totalModels ?? (Array.isArray(p.models) ? p.models.length : 0);
  const label = p.name || p.id;
  return `<button type="button" class="prov-item${state.selectedProviderId === p.id ? " sel" : ""}" data-action="select-provider" data-id="${esc(p.id)}">
    ${avatarHtml(label)}
    <span class="prov-name">${esc(label)}</span>
    <i class="dot ${p.available ? "dot-ok" : "dot-off"}"></i>
    ${p.id === defProv ? `<span class="mini-badge">默认</span>` : ""}
    <span class="prov-count">${esc(String(num(count)))}</span>
  </button>`;
}

function providerListHtml() {
  if (!Array.isArray(state.providers)) return `<div class="dash">—</div>`;
  const q = state.providerSearch.trim().toLowerCase();
  const filtered = state.providers.filter((p) => {
    const custom = isCustomProvider(p);
    if (state.providerFilter === "ready" && !p.available) return false;
    if (state.providerFilter === "custom" && !custom) return false;
    if (q) {
      const hay = `${p.id} ${p.name || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  if (!filtered.length) return `<div class="dash">—</div>`;
  const defProv = state.config?.defaultProvider || "";
  if (state.providerFilter === "all" && !q) {
    const groups = [
      { label: "已就绪", list: filtered.filter((p) => p.available) },
      { label: "自定义", list: filtered.filter((p) => !p.available && isCustomProvider(p)) },
      { label: "全部内置", list: filtered.filter((p) => !p.available && !isCustomProvider(p)) },
    ].filter((g) => g.list.length > 0);
    return groups
      .map(
        (g) =>
          `<div class="prov-group"><span class="group-label">${g.label}</span>${g.list
            .map((p) => provItemHtml(p, defProv))
            .join("")}</div>`
      )
      .join("");
  }
  return filtered.map((p) => provItemHtml(p, defProv)).join("");
}

function modelListHtml(entry) {
  if (!entry) return `<div class="dash">—</div>`;
  const q = state.modelSearch.trim().toLowerCase();
  const models = Array.isArray(entry.models) ? entry.models : [];
  const filtered = q
    ? models.filter((m) => `${m.id} ${m.name || ""}`.toLowerCase().includes(q))
    : models;
  if (!filtered.length) return `<div class="dash">—</div>`;
  const cfg = state.config || {};
  const isDefProv = cfg.defaultProvider === entry.id;
  const effDefault = cfg.defaultModel || entry.defaultModel || "";
  const ordered = [...filtered].sort((a, b) => {
    const aDefault = isDefProv && a.id === effDefault;
    const bDefault = isDefProv && b.id === effDefault;
    if (aDefault && !bDefault) return -1;
    if (bDefault && !aDefault) return 1;
    return String(a.id || "").localeCompare(String(b.id || ""), undefined, {
      sensitivity: "base",
      numeric: true,
    });
  });
  return ordered
    .map((m) => {
      const active = isDefProv && m.id === effDefault;
      const tags = [];
      if (m.reasoning) tags.push(`<span class="tag tag-zap" aria-hidden="true">${ICON.zap}</span>`);
      const ctx = fmtCtx(m.contextWindow);
      if (ctx) tags.push(`<span class="tag">${esc(ctx)}</span>`);
      const price = fmtPrice(m.cost);
      if (price) tags.push(`<span class="tag tag-price">${esc(price)}</span>`);
      return `<button type="button" class="model-row${active ? " active" : ""}" title="${esc(m.id)}" data-action="pick-model" data-provider="${esc(entry.id)}" data-model="${esc(m.id)}">
        <span class="model-check">${active ? ICON.check : ""}</span>
        <span class="model-id">${esc(m.id)}</span>
        <span class="model-tags">${tags.join("")}</span>
      </button>`;
    })
    .join("");
}

function credentialBadge(entry) {
  const src = String(entry?.authSource || "none");
  if (src === "stored") return `<span class="badge ok"><i class="dot dot-ok"></i>已保存</span>`;
  if (src.startsWith("env")) return `<span class="badge ok"><i class="dot dot-ok"></i>ENV</span>`;
  return `<span class="badge off"><i class="dot dot-off"></i>未配置</span>`;
}

function testBadgeHtml(entry) {
  const t = state.testStates[entry.id];
  if (!t) return "";
  if (t.pending) return `<span class="test-pending">…</span>`;
  if (t.ok) {
    return `<span class="test-badge ok">${esc(String(Math.round(num(t.latencyMs))))}ms ✓</span>`;
  }
  const msg = t.error || "error";
  return `<span class="test-badge err" title="${esc(msg)}">${esc(msg)}</span>`;
}

function providerDetailHtml(entry) {
  if (!entry) return `<div class="dash">—</div>`;
  const custom = isCustomProvider(entry);
  const placeholder = entry.maskedHint || entry.envVars?.[0] || "API_KEY";
  const test = state.testStates[entry.id];
  const pending = Boolean(test?.pending);
  return `<div class="prov-head">
      <div class="prov-title-wrap">
        ${avatarHtml(entry.name || entry.id, "lg")}
        <span class="prov-title">${esc(entry.name || entry.id)}</span>
        <span class="pill pill-id">${esc(entry.id)}</span>
        ${credentialBadge(entry)}
      </div>
      ${
        custom
          ? `<div class="head-actions">
              <button type="button" class="btn btn-ghost sm" data-action="edit-custom" data-id="${esc(entry.id)}">编辑</button>
              <button type="button" class="btn btn-ghost sm danger" data-action="delete-custom" data-id="${esc(entry.id)}">删除</button>
            </div>`
          : ""
      }
    </div>
    <div class="key-row">
      <div class="key-input-wrap">
        <input id="secret-input" class="input mono" type="${state.secretVisible ? "text" : "password"}" value="${esc(state.secretDraft)}" placeholder="${esc(placeholder)}" autocomplete="off" spellcheck="false" />
        <button type="button" class="icon-inline" data-action="toggle-secret" aria-label="显示">${state.secretVisible ? ICON.eyeOff : ICON.eye}</button>
      </div>
      <button type="button" class="btn" data-action="save-key" data-id="${esc(entry.id)}">保存</button>
      <button type="button" class="btn btn-ghost" data-action="clear-key" data-id="${esc(entry.id)}">清除</button>
      <button type="button" class="btn btn-ghost" data-action="test-provider" data-id="${esc(entry.id)}"${pending ? " disabled" : ""}>测试</button>
      ${testBadgeHtml(entry)}
    </div>
    <div class="models-wrap">
      <div class="models-head">
        <span class="models-label">模型</span>
        <input id="model-search" class="input search-input model-search" placeholder="筛选模型" value="${esc(state.modelSearch)}" autocomplete="off" spellcheck="false" />
      </div>
      <div id="model-list" class="model-list">${modelListHtml(entry)}</div>
    </div>`;
}

function customFormHtml() {
  const f = state.customForm;
  if (!f) return "";
  const isEdit = f.mode === "edit";
  return `<div class="subcard">
    <div class="subcard-head"><span class="card-title">${isEdit ? "编辑供应商" : "新增供应商"}</span></div>
    <div class="form-grid">
      <label class="field"><span class="field-label">ID</span><input class="input mono" data-cf="id" value="${esc(f.id)}"${isEdit ? " disabled" : ""} autocomplete="off" spellcheck="false" /></label>
      <label class="field"><span class="field-label">名称</span><input class="input" data-cf="name" value="${esc(f.name)}" autocomplete="off" /></label>
      <label class="field"><span class="field-label">协议</span><select class="input" data-cf="api">${CUSTOM_APIS.map(
        (a) => `<option value="${a}"${f.api === a ? " selected" : ""}>${a}</option>`
      ).join("")}</select></label>
      <label class="field"><span class="field-label">Base URL</span><input class="input" data-cf="baseUrl" value="${esc(f.baseUrl)}" autocomplete="off" spellcheck="false" /></label>
      <label class="field"><span class="field-label">API Key</span><input class="input" type="password" data-cf="apiKey" value="${esc(f.apiKey)}" autocomplete="off" spellcheck="false" /></label>
      <label class="field"><span class="field-label">模型 ID</span><input class="input mono" data-cf="models" value="${esc(f.models)}" autocomplete="off" spellcheck="false" /></label>
    </div>
    <div class="form-actions">
      <button type="button" class="btn btn-primary sm" data-action="save-custom">保存</button>
      <button type="button" class="btn btn-ghost sm" data-action="cancel-custom">取消</button>
    </div>
  </div>`;
}

function currentDefaultModel() {
  const cfg = state.config || {};
  const pid = cfg.defaultProvider;
  if (!pid || !Array.isArray(state.providers)) return null;
  const prov = state.providers.find((p) => p.id === pid);
  if (!prov) return null;
  const models = Array.isArray(prov.models) ? prov.models : [];
  const mid = cfg.defaultModel || prov.defaultModel || "";
  return models.find((m) => m.id === mid) || models[0] || null;
}

function thinkingLevels() {
  const model = currentDefaultModel();
  const levels =
    model && Array.isArray(model.thinkingLevels) && model.thinkingLevels.length
      ? model.thinkingLevels.slice()
      : FALLBACK_THINKING.slice();
  const cur = state.config?.reasoningEffort;
  if (cur && !levels.includes(cur)) levels.push(cur);
  return levels;
}

function shareableProfile() {
  if (state.shareableModelConfig) return state.shareableModelConfig;
  const cfg = state.config || {};
  return {
    schema: "pig-ravity.model-profile/v1",
    defaultProvider: cfg.defaultProvider || "",
    defaultModel: cfg.defaultModel || "",
    reasoningEffort: cfg.reasoningEffort || "low",
    maxStepsByEffort: cfg.maxStepsByEffort || { ...DEFAULT_STEPS },
    timeoutSecByEffort: cfg.timeoutSecByEffort || { ...DEFAULT_TIMEOUT },
    antigravityCodeEdit: cfg.antigravityCodeEdit || { mode: "ask" },
    allowUnrestricted: Boolean(cfg.allowUnrestricted),
    autoUpdate: cfg.autoUpdate !== false,
    customProviders: cfg.customProviders || {},
  };
}

function profilePanelHtml(host = "provider") {
  if (state.profilePanelHost !== host) return "";
  if (state.profilePanel === "export") {
    const json = JSON.stringify(shareableProfile(), null, 2);
    return `<div class="subcard">
      <div class="subcard-head"><span class="card-title">导出配置</span></div>
      <textarea id="profile-export-text" class="input mono profile-text" readonly rows="8" spellcheck="false">${esc(json)}</textarea>
      <div class="form-actions">
        <button type="button" class="btn btn-primary sm" data-action="profile-copy">复制</button>
        <button type="button" class="btn sm" data-action="profile-download">下载</button>
        <button type="button" class="btn btn-ghost sm" data-action="profile-close">关闭</button>
      </div>
    </div>`;
  }
  if (state.profilePanel === "import") {
    return `<div class="subcard">
      <div class="subcard-head"><span class="card-title">导入配置</span></div>
      <textarea id="profile-import-text" class="input mono profile-text" rows="8" placeholder="{ ... }" spellcheck="false">${esc(state.profileImportText)}</textarea>
      <input id="profile-file" type="file" accept=".json,application/json" hidden />
      <div class="form-actions">
        <button type="button" class="btn sm" data-action="profile-pick-file">选择文件</button>
        <button type="button" class="btn btn-primary sm" data-action="profile-apply">应用</button>
        <button type="button" class="btn btn-ghost sm" data-action="profile-close">关闭</button>
      </div>
    </div>`;
  }
  return "";
}

async function copyProfileText() {
  const el = $("profile-export-text");
  const text = el ? el.value : JSON.stringify(shareableProfile(), null, 2);
  try {
    await navigator.clipboard.writeText(text);
    setToast("已复制", "ok");
  } catch {
    if (el) {
      el.focus();
      el.select();
      el.setSelectionRange(0, el.value.length);
    }
    try {
      document.execCommand("copy");
      setToast("已复制", "ok");
    } catch {
      setToast("失败", "err");
    }
  }
}

function downloadProfile() {
  const text = JSON.stringify(shareableProfile(), null, 2);
  const blob = new Blob([`${text}\n`], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "pig-ravity-config.json";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

async function loadProfileFile(file) {
  if (!file) return;
  try {
    const text = await file.text();
    state.profileImportText = text;
    const el = $("profile-import-text");
    if (el) el.value = text;
  } catch {
    setToast("格式错误", "err");
  }
}

async function applyImportedProfile() {
  const el = $("profile-import-text");
  if (el) state.profileImportText = el.value;
  let parsed;
  try {
    parsed = JSON.parse(String(state.profileImportText || "").trim());
  } catch {
    setToast("格式错误", "err");
    return;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    setToast("格式错误", "err");
    return;
  }
  try {
    const data = await callTool("pig_ui_save_config", { modelProfile: parsed });
    applyConfigData(data);
    state.profilePanel = null;
    state.profileImportText = "";
    renderAll();
    setToast("已导入", "ok");
  } catch {
    setToast("失败", "err");
  }
}

function configHtml() {
  const selected =
    Array.isArray(state.providers) && state.selectedProviderId
      ? state.providers.find((p) => p.id === state.selectedProviderId) || null
      : null;
  const cfg = state.config || {};
  const levels = thinkingLevels();
  const activeEffort = cfg.reasoningEffort || "low";
  const steps = cfg.maxStepsByEffort || {};
  const timeouts = cfg.timeoutSecByEffort || {};
  const editMode = cfg.antigravityCodeEdit?.mode || "ask";
  const allowUnrestricted = Boolean(cfg.allowUnrestricted);
  const autoUpdate = cfg.autoUpdate !== false;
  const customOpen = Boolean(state.customForm);

  const limitsCards = TIERS.map((t) => {
    const sVal = Math.round(num(steps[t.key] ?? DEFAULT_STEPS[t.key]));
    const tVal = Math.round(num(timeouts[t.key] ?? DEFAULT_TIMEOUT[t.key]));
    return `<div class="limit-card">
      <span class="limit-title">${t.label}</span>
      <label class="limit-field">
        <span class="limit-input-wrap">
          <input class="input" type="number" inputmode="numeric" min="1" max="100" data-limit-steps="${t.key}" value="${esc(String(sVal))}" />
          <span class="limit-unit">步</span>
        </span>
      </label>
      <label class="limit-field">
        <span class="limit-input-wrap">
          <input class="input" type="number" inputmode="numeric" min="10" max="3600" data-limit-time="${t.key}" value="${esc(String(tVal))}" />
          <span class="limit-unit">秒</span>
        </span>
      </label>
    </div>`;
  }).join("");

  return `<div class="view">
    <section class="card">
      <div class="card-head">
        <span class="card-title">供应商</span>
        <div class="head-actions">
          <button type="button" class="btn btn-ghost sm" data-action="profile-export" data-host="provider">导出</button>
          <button type="button" class="btn btn-ghost sm" data-action="profile-import" data-host="provider">导入</button>
        </div>
      </div>
      ${profilePanelHtml("provider")}
      <div class="split">
        <div class="pane-left">
          <div class="search-row">
            <input id="prov-search" class="input search-input" placeholder="搜索供应商" value="${esc(state.providerSearch)}" autocomplete="off" spellcheck="false" />
            <button type="button" class="icon-btn sm" data-action="new-custom" aria-label="新增">${ICON.plus}</button>
          </div>
          <div class="filters">
            ${PROVIDER_FILTERS.map(
              (f) =>
                `<button type="button" class="fchip${state.providerFilter === f.id ? " active" : ""}" data-action="prov-filter" data-filter="${f.id}">${f.label}</button>`
            ).join("")}
          </div>
          <div id="prov-list" class="prov-list">${providerListHtml()}</div>
        </div>
        <div class="pane-right">
          ${customOpen ? customFormHtml() : ""}
          ${providerDetailHtml(selected)}
        </div>
      </div>
    </section>
    <section class="card">
      <div class="card-head">
        <span class="card-title">执行</span>
        <div class="head-actions">
          <button type="button" class="btn btn-ghost sm" data-action="profile-export" data-host="execution">导出</button>
          <button type="button" class="btn btn-ghost sm" data-action="profile-import" data-host="execution">导入</button>
        </div>
      </div>
      ${profilePanelHtml("execution")}
      <div class="setting-row">
        <span class="setting-label">思考强度</span>
        <div class="setting-controls">
          <div class="seg seg-wrap">
            ${levels
              .map(
                (lvl) =>
                  `<button type="button" class="seg-btn${lvl === activeEffort ? " active" : ""}" data-action="effort" data-value="${esc(lvl)}">${esc(lvl)}</button>`
              )
              .join("")}
          </div>
        </div>
      </div>
      <div class="setting-row setting-row-block">
        <span class="setting-label">步数与超时</span>
        <div class="setting-controls">
          <div class="limits-cards">${limitsCards}</div>
        </div>
      </div>
      <div class="setting-row">
        <span class="setting-label">写入拦截</span>
        <div class="setting-controls">
          <div class="seg">
            ${EDIT_MODES.map(
              (m) =>
                `<button type="button" class="seg-btn${m.id === editMode ? " active" : ""}" data-action="edit-mode" data-mode="${m.id}">${m.label}</button>`
            ).join("")}
          </div>
          <button type="button" class="switch-row" data-action="toggle-unrestricted" role="switch" aria-checked="${allowUnrestricted}">
            <span class="switch${allowUnrestricted ? " on" : ""}"><span class="knob"></span></span>
            <span class="switch-label">允许无白名单</span>
          </button>
          <button type="button" class="switch-row" data-action="toggle-auto-update" role="switch" aria-checked="${autoUpdate}">
            <span class="switch${autoUpdate ? " on" : ""}"><span class="knob"></span></span>
            <span class="switch-label">自动更新</span>
          </button>
        </div>
      </div>
    </section>
  </div>`;
}

function setChartHover(index, clientX, clientY) {
  const prev = document.querySelector(".bar-g.hot");
  if (prev) prev.classList.remove("hot");
  const guide = $("chart-guide");
  if (guide) guide.classList.remove("visible");
  const tip = $("chart-tip");
  if (index === null || index === undefined) {
    state.chartHover = null;
    if (tip) tip.style.display = "none";
    return;
  }
  const series = Array.isArray(state.stats?.series) ? state.stats.series : [];
  const bucket = series[index];
  const geomBucket = chartGeom?.buckets?.[index];
  if (!bucket || !geomBucket) return;
  state.chartHover = { idx: index, clientX: num(clientX), clientY: num(clientY) };
  const group = document.querySelector(`.bar-g[data-bucket="${index}"]`);
  if (group) group.classList.add("hot");
  if (guide) {
    guide.setAttribute("x1", String(geomBucket.cx));
    guide.setAttribute("x2", String(geomBucket.cx));
    guide.classList.add("visible");
  }
  if (!tip) return;
  const inT = num(bucket.inputTokens);
  const outT = num(bucket.outputTokens);
  const total = num(bucket.totalTokens) || inT + outT;
  tip.innerHTML = `<div class="tt-title">${esc(bucket.label ?? "")}</div>
    <div class="tt-row tt-total"><span>Token</span><b>${esc(fmtNum(total))}</b></div>
    <div class="tt-row"><span>IN</span><b>${esc(fmtNum(inT))}</b></div>
    <div class="tt-row"><span>OUT</span><b>${esc(fmtNum(outT))}</b></div>
    <div class="tt-row"><span>次数</span><b>${esc(fmtNum(bucket.runs))}</b></div>
    <div class="tt-row"><span>费用</span><b>${esc(fmtUsd(bucket.costUsd))}</b></div>`;
  tip.style.display = "block";
  const wrap = tip.offsetParent || tip.parentElement;
  if (!wrap) return;
  const wrapRect = wrap.getBoundingClientRect();
  const tw = tip.offsetWidth;
  const th = tip.offsetHeight;
  const maxLeft = Math.max(4, wrapRect.width - tw - 4);
  const maxTop = Math.max(4, wrapRect.height - th - 4);
  let left = clientX - wrapRect.left + 14;
  let top = clientY - wrapRect.top - th - 10;
  if (top < 4) top = clientY - wrapRect.top + 16;
  left = Math.max(4, Math.min(left, maxLeft));
  top = Math.max(4, Math.min(top, maxTop));
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
}

function onMainClick(ev) {
  const el = ev.target?.closest?.("[data-action]");
  if (!el) return;
  const action = el.dataset.action;
  if (action === "tab") {
    const tab = el.dataset.tab === "config" ? "config" : "stats";
    if (tab === state.tab) return;
    state.tab = tab;
    renderAll();
    return;
  }
  if (action === "open-active") {
    const pid = state.activeStatus?.provider || state.config?.defaultProvider;
    if (pid) state.selectedProviderId = pid;
    state.tab = "config";
    if (!Array.isArray(state.providers)) preloadCatalog();
    renderAll();
    return;
  }
  if (action === "refresh") {
    refreshAll();
    return;
  }
  if (action === "range") {
    const range = el.dataset.range;
    if (!RANGES.some((r) => r.id === range) || range === state.range) return;
    state.range = range;
    renderMain();
    refreshStats(range, { silent: false });
    return;
  }
  if (action === "select-provider") {
    const id = el.dataset.id;
    if (!id) return;
    state.selectedProviderId = id;
    state.modelSearch = "";
    state.secretDraft = "";
    state.secretVisible = false;
    state.customForm = null;
    rerenderConfig();
    return;
  }
  if (action === "prov-filter") {
    const filter = el.dataset.filter;
    if (!PROVIDER_FILTERS.some((f) => f.id === filter)) return;
    state.providerFilter = filter;
    rerenderConfig();
    return;
  }
  if (action === "new-custom") {
    if (state.customForm?.mode === "create") {
      state.customForm = null;
      rerenderConfig();
    } else {
      openCustomForm("create");
    }
    return;
  }
  if (action === "edit-custom") {
    const id = el.dataset.id;
    if (id) openCustomForm("edit", id);
    return;
  }
  if (action === "cancel-custom") {
    state.customForm = null;
    rerenderConfig();
    return;
  }
  if (action === "save-custom") {
    saveCustomProvider();
    return;
  }
  if (action === "delete-custom") {
    const id = el.dataset.id;
    if (id) deleteCustomProvider(id);
    return;
  }
  if (action === "toggle-secret") {
    state.secretVisible = !state.secretVisible;
    const input = $("secret-input");
    if (input) input.type = state.secretVisible ? "text" : "password";
    el.innerHTML = state.secretVisible ? ICON.eyeOff : ICON.eye;
    return;
  }
  if (action === "save-key") {
    const id = el.dataset.id;
    const val = String(state.secretDraft || "").trim();
    if (!id) return;
    if (!val) {
      setToast("未输入", "warn");
      return;
    }
    setCredential(id, val);
    return;
  }
  if (action === "clear-key") {
    const id = el.dataset.id;
    if (id) setCredential(id, "");
    return;
  }
  if (action === "test-provider") {
    const id = el.dataset.id;
    const entry = Array.isArray(state.providers)
      ? state.providers.find((p) => p.id === id)
      : null;
    if (entry) testProvider(entry);
    return;
  }
  if (action === "pick-model") {
    pickModel(el.dataset.provider, el.dataset.model);
    return;
  }
  if (action === "effort") {
    const value = el.dataset.value;
    if (!value || value === state.config?.reasoningEffort) return;
    saveConfigPatch({ reasoningEffort: value });
    return;
  }
  if (action === "edit-mode") {
    const mode = el.dataset.mode;
    if (!mode || mode === (state.config?.antigravityCodeEdit?.mode || "ask")) return;
    saveConfigPatch({ antigravityCodeEdit: { mode } });
    return;
  }
  if (action === "toggle-unrestricted") {
    saveConfigPatch({ allowUnrestricted: !state.config?.allowUnrestricted });
    return;
  }
  if (action === "toggle-auto-update") {
    saveConfigPatch({ autoUpdate: state.config?.autoUpdate === false });
    return;
  }
  if (action === "profile-export") {
    const host = el.dataset.host || "provider";
    state.profilePanel =
      state.profilePanel === "export" && state.profilePanelHost === host ? null : "export";
    state.profilePanelHost = host;
    rerenderConfig();
    return;
  }
  if (action === "profile-import") {
    const host = el.dataset.host || "provider";
    state.profilePanel =
      state.profilePanel === "import" && state.profilePanelHost === host ? null : "import";
    state.profilePanelHost = host;
    rerenderConfig();
    return;
  }
  if (action === "profile-close") {
    state.profilePanel = null;
    rerenderConfig();
    return;
  }
  if (action === "profile-copy") {
    copyProfileText();
    return;
  }
  if (action === "profile-download") {
    downloadProfile();
    return;
  }
  if (action === "profile-pick-file") {
    $("profile-file")?.click();
    return;
  }
  if (action === "profile-apply") {
    applyImportedProfile();
  }
}

function onInput(ev) {
  const target = ev.target;
  if (!target) return;
  if (target.id === "prov-search") {
    state.providerSearch = target.value;
    const list = $("prov-list");
    if (list) list.innerHTML = providerListHtml();
    return;
  }
  if (target.id === "model-search") {
    state.modelSearch = target.value;
    const entry = Array.isArray(state.providers)
      ? state.providers.find((p) => p.id === state.selectedProviderId)
      : null;
    const list = $("model-list");
    if (list) list.innerHTML = modelListHtml(entry);
    return;
  }
  if (target.id === "secret-input") {
    state.secretDraft = target.value;
    return;
  }
  if (target.id === "profile-import-text") {
    state.profileImportText = target.value;
    return;
  }
  if (target.dataset && target.dataset.cf && state.customForm) {
    state.customForm[target.dataset.cf] = target.value;
  }
}

function onChange(ev) {
  const target = ev.target;
  if (target?.id === "profile-file") {
    const file = target.files?.[0];
    target.value = "";
    loadProfileFile(file);
    return;
  }
  if (target?.dataset?.limitSteps || target?.dataset?.limitTime) {
    saveLimitInput(target);
    return;
  }
  if (target?.dataset?.cf && state.customForm) {
    state.customForm[target.dataset.cf] = target.value;
  }
}

function onKeydown(ev) {
  if (ev.key !== "Enter") return;
  const target = ev.target;
  if (!target?.dataset) return;
  if (target.dataset.limitSteps || target.dataset.limitTime) {
    ev.preventDefault();
    saveLimitInput(target);
  }
}

function wireEvents() {
  document.addEventListener("click", (ev) => {
    if (ev.target?.closest?.("#app-main")) {
      onMainClick(ev);
      return;
    }
    const el = ev.target?.closest?.("[data-action]");
    if (!el) return;
    const action = el.dataset.action;
    if (action === "tab") {
      const tab = el.dataset.tab === "config" ? "config" : "stats";
      if (tab !== state.tab) {
        state.tab = tab;
        renderAll();
      }
    } else if (action === "refresh") {
      refreshAll();
    } else if (action === "open-active") {
      onMainClick(ev);
    } else if (action === "toggle-update-bar") {
      state.updateBarOpen = !state.updateBarOpen;
      renderChrome();
    } else if (action === "check-update") {
      checkUpdateManual();
    } else if (action === "apply-update") {
      applyUpdateNow();
    } else if (action === "update-open-repo") {
      openUpdateRepo();
    } else if (action === "update-copy-cmd") {
      copyUpdateCommand();
    } else if (action === "update-close-bar") {
      state.updateBarOpen = false;
      renderChrome();
    }
  });
  document.addEventListener("input", onInput);
  document.addEventListener("change", onChange);
  document.addEventListener("keydown", onKeydown);
}

function applyHostContext(ctx) {
  if (!ctx) return;
  try {
    if (ctx.theme) applyDocumentTheme(ctx.theme);
  } catch {
    // ignore
  }
  try {
    if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  } catch {
    // ignore
  }
}

function startAutoRefresh() {
  if (autoTimer) clearInterval(autoTimer);
  autoTimer = setInterval(() => {
    if (state.tab === "stats" && document.visibilityState === "visible" && !statsLoading) {
      refreshStats(state.range, { silent: true });
    }
  }, 15000);
  if (runsTimer) clearInterval(runsTimer);
  runsTimer = setInterval(tickRuns, 1000);
}

app.ontoolinput = (input) => {
  const args = input?.arguments || {};
  if (args.range && RANGES.some((r) => r.id === args.range)) state.range = args.range;
  if (args.tab === "config" || args.tab === "stats") state.tab = args.tab;
  renderChrome();
};

app.ontoolresult = (result) => {
  const sc = result?.structuredContent;
  if (!sc || typeof sc !== "object") return;
  if (sc.initialTab !== undefined || (sc.stats && sc.config && sc.activeProviderStatus)) {
    applyDashboard(sc);
  }
};

app.onhostcontextchanged = (ctx) => {
  applyHostContext(ctx);
};

wireEvents();
renderAll();

(async () => {
  try {
    await app.connect();
    applyHostContext(app.getHostContext?.());
  } catch {
    // standalone fallback
  }
  startAutoRefresh();
})();
