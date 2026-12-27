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
};

const state = {
  tab: "stats",
  range: "30d",
  stats: null,
  config: null,
  activeStatus: null,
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
};

let toastTimer = null;
let statsSeq = 0;
let statsLoading = false;
let autoTimer = null;
let catalogLoading = false;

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

function applyLimits() {
  const patch = { maxStepsByEffort: {}, timeoutSecByEffort: {} };
  for (const t of TIERS) {
    const sEl = document.querySelector(`[data-limit-steps="${t.key}"]`);
    const tEl = document.querySelector(`[data-limit-time="${t.key}"]`);
    const s = parseInt(sEl?.value ?? "", 10);
    const to = parseInt(tEl?.value ?? "", 10);
    patch.maxStepsByEffort[t.key] = Number.isFinite(s)
      ? s
      : num(state.config?.maxStepsByEffort?.[t.key] ?? DEFAULT_STEPS[t.key]);
    patch.timeoutSecByEffort[t.key] = Number.isFinite(to)
      ? to
      : num(state.config?.timeoutSecByEffort?.[t.key] ?? DEFAULT_TIMEOUT[t.key]);
  }
  saveConfigPatch(patch);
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
}

function renderMain() {
  const main = $("app-main");
  if (!main) return;
  state.hoverIdx = null;
  main.innerHTML = state.tab === "config" ? configHtml() : statsHtml();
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
  const successRate = num(summary.successRate);
  const rateCls = successRate >= 95 ? "ok" : successRate >= 85 ? "warn" : summary.runs > 0 ? "err" : "";
  const avgSteps = num(summary.avgSteps);

  const rangeSeg = `<div class="seg">${RANGES.map(
    (r) =>
      `<button type="button" class="seg-btn${r.id === state.range ? " active" : ""}" data-action="range" data-range="${r.id}">${r.label}</button>`
  ).join("")}</div>`;

  const kpis = `
    <div class="kpi-grid">
      <div class="kpi">
        <div class="kpi-top"><span class="kpi-label">Token</span></div>
        <div class="kpi-val">${esc(fmtNum(summary.totalTokens))}</div>
        <div class="kpi-foot">IN ${esc(fmtNum(summary.inputTokens))} · OUT ${esc(fmtNum(summary.outputTokens))}</div>
      </div>
      <div class="kpi">
        <div class="kpi-top">
          <span class="kpi-label">调用</span>
          <span class="pill sm${rateCls ? ` ${rateCls}` : ""}">${esc(fmtRate(successRate))}%</span>
        </div>
        <div class="kpi-val">${esc(fmtNum(summary.runs))}</div>
        <div class="kpi-foot"></div>
      </div>
      <div class="kpi">
        <div class="kpi-top"><span class="kpi-label">费用</span></div>
        <div class="kpi-val">${esc(fmtUsd(summary.costUsd))}</div>
        <div class="kpi-foot"></div>
      </div>
      <div class="kpi">
        <div class="kpi-top"><span class="kpi-label">耗时</span></div>
        <div class="kpi-val">${esc(fmtAvgSec(summary.avgElapsedMs))}</div>
        <div class="kpi-foot">步均 ${esc(avgSteps > 0 ? trimFixed(avgSteps, 1) : "—")}</div>
      </div>
    </div>`;

  const chart = buildChart(series);

  const modelRows = byModel.slice(0, 8);
  const maxModel = Math.max(1, ...modelRows.map((m) => num(m.totalTokens)));
  const modelHtml = modelRows.length
    ? `<div class="dist-list">${modelRows
        .map((m) => {
          const total = num(m.totalTokens);
          const pct = total > 0 ? Math.max(2, Math.min(100, Math.round((total / maxModel) * 100))) : 0;
          return `<div class="dist-row">
            <div class="dist-top">
              <div class="dist-name">
                <span class="tag-prov">${esc(shortProvider(m.provider))}</span>
                <span class="name-ellipsis">${esc(m.model || "—")}</span>
              </div>
              <div class="dist-val">
                <span class="dist-tokens">${esc(fmtNum(total))}</span>
                <span class="dist-cost">${esc(fmtUsd(m.costUsd))}</span>
              </div>
            </div>
            <div class="bar-track"><div class="bar-fill model" style="width:${pct}%"></div></div>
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
          return `<div class="dist-row">
            <div class="dist-top">
              <div class="dist-name">
                <span class="name-ellipsis">${esc(label)}</span>
                <span class="pill sm">${esc(fmtNum(p.runs))}</span>
              </div>
              <div class="dist-val"><span class="dist-tokens">${esc(fmtNum(total))}</span></div>
            </div>
            <div class="bar-track"><div class="bar-fill alt" style="width:${pct}%"></div></div>
          </div>`;
        })
        .join("")}</div>`
    : `<div class="dash">—</div>`;

  const recentRows = recent.slice(0, 15);
  const recentHtml = recentRows.length
    ? recentRows
        .map((rec) => {
          const dot =
            rec.status === "0" ? "ok" : rec.status === "MAX_STEPS_REACHED" ? "warn" : "err";
          const steps = num(rec.steps) > 0 ? String(Math.round(num(rec.steps))) : "—";
          const projectLabel = rec.project || "—";
          const modelLabel = rec.model || "—";
          return `<tr>
            <td class="col-dot cell-dot"><i class="dot dot-${dot}"></i></td>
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

  return `<div class="view">
    <div class="stats-bar">
      <span class="badge"><i class="dot dot-live"></i>5h · ${esc(fmtNum(h5.totalTokens))}</span>
      ${rangeSeg}
    </div>
    ${kpis}
    <section class="card">
      <div class="card-head">
        <span class="card-title">趋势</span>
        <span id="chart-metric" class="chart-metric">—</span>
      </div>
      ${chart}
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
              <th class="col-dot cell-dot"></th>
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

function buildChart(series) {
  const list = Array.isArray(series) ? series : [];
  const W = 1000;
  const H = 140;
  const TOP = 10;
  const BOTTOM = 130;
  const PLOT = BOTTOM - TOP;
  const max = Math.max(
    1,
    ...list.map((s) => Math.max(num(s.totalTokens), num(s.inputTokens) + num(s.outputTokens)))
  );
  const n = list.length || 1;
  const slot = W / n;
  const barW = Math.max(2, Math.min(44, slot * 0.62));
  const grid = [TOP, TOP + PLOT / 2, BOTTOM]
    .map(
      (y) =>
        `<line class="grid-line" x1="0" y1="${y}" x2="${W}" y2="${y}" vector-effect="non-scaling-stroke"/>`
    )
    .join("");
  const bars = list
    .map((s, i) => {
      const inT = num(s.inputTokens);
      const outT = num(s.outputTokens);
      const total = num(s.totalTokens) || inT + outT;
      if (total <= 0) {
        return `<g class="bar-g" data-bucket="${i}"><rect class="bar-hit" x="${(i * slot).toFixed(2)}" y="0" width="${slot.toFixed(2)}" height="${H}" fill="transparent"/></g>`;
      }
      const h = Math.max(2, (total / max) * PLOT);
      const inH = Math.max(0, h * (inT / (inT + outT || 1)));
      const outH = Math.max(0, h - inH);
      const x = i * slot + (slot - barW) / 2;
      const y = BOTTOM - h;
      const inY = BOTTOM - inH;
      const r = Math.min(barW / 2, 3);
      const inRect =
        inH > 0
          ? `<rect class="bar-in" x="${x.toFixed(2)}" y="${inY.toFixed(2)}" width="${barW.toFixed(2)}" height="${inH.toFixed(2)}" rx="${Math.min(r, inH / 2).toFixed(2)}"/>`
          : "";
      const outRect =
        outH > 0
          ? `<rect class="bar-out" x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${barW.toFixed(2)}" height="${outH.toFixed(2)}" rx="${Math.min(r, outH / 2).toFixed(2)}"/>`
          : "";
      return `<g class="bar-g" data-bucket="${i}"><rect class="bar-hit" x="${(i * slot).toFixed(2)}" y="0" width="${slot.toFixed(2)}" height="${H}" fill="transparent"/>${inRect}${outRect}</g>`;
    })
    .join("");
  const xLabels = list.length
    ? `<div class="chart-x"><span>${esc(list[0].label)}</span><span>${esc(list[Math.floor((list.length - 1) / 2)]?.label ?? "")}</span><span>${esc(list[list.length - 1].label)}</span></div>`
    : "";
  return `<div class="chart-wrap">
    <svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img">
      ${grid}
      ${bars}
    </svg>
    ${xLabels}
  </div>`;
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
  return filtered
    .map((p) => {
      const count = p.totalModels ?? (Array.isArray(p.models) ? p.models.length : 0);
      return `<button type="button" class="prov-item${state.selectedProviderId === p.id ? " sel" : ""}" data-action="select-provider" data-id="${esc(p.id)}">
        <i class="dot ${p.available ? "dot-ok" : "dot-off"}"></i>
        <span class="prov-name">${esc(p.name || p.id)}</span>
        ${p.id === defProv ? `<span class="mini-badge">默认</span>` : ""}
        <span class="prov-count">${esc(String(num(count)))}</span>
      </button>`;
    })
    .join("");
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
      if (m.reasoning) tags.push(`<span class="tag-icon" aria-hidden="true">${ICON.zap}</span>`);
      const ctx = fmtCtx(m.contextWindow);
      if (ctx) tags.push(`<span class="tag tag-ctx">${esc(ctx)}</span>`);
      const price = fmtPrice(m.cost);
      if (price) tags.push(`<span class="tag tag-price">${esc(price)}</span>`);
      return `<button type="button" class="model-row${active ? " active" : ""}" title="${esc(m.id)}" data-action="pick-model" data-provider="${esc(entry.id)}" data-model="${esc(m.id)}">
        <i class="dot ${active ? "dot-ok" : "dot-off"}"></i>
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
  const customOpen = Boolean(state.customForm);

  const limitsRows = TIERS.map((t) => {
    const sVal = num(steps[t.key] ?? DEFAULT_STEPS[t.key]);
    const tVal = num(timeouts[t.key] ?? DEFAULT_TIMEOUT[t.key]);
    return `<span class="limits-row-label">${t.label}</span>
      <input class="input" type="number" inputmode="numeric" min="1" max="100" data-limit-steps="${t.key}" value="${esc(String(Math.round(sVal)))}" />
      <input class="input" type="number" inputmode="numeric" min="10" max="3600" data-limit-time="${t.key}" value="${esc(String(Math.round(tVal)))}" />`;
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
      <div class="setting-row">
        <span class="setting-label">步数</span>
        <div class="setting-controls">
          <div class="limits">
            <span></span>
            <span class="limits-head">步数</span>
            <span class="limits-head">超时(s)</span>
            ${limitsRows}
            <div class="limits-actions">
              <button type="button" class="btn sm" data-action="apply-limits">应用</button>
            </div>
          </div>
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
        </div>
      </div>
    </section>
  </div>`;
}

function setChartHover(index) {
  const prev = document.querySelector(".bar-g.hot");
  if (prev) prev.classList.remove("hot");
  const metric = $("chart-metric");
  if (index === null || index === undefined) {
    state.hoverIdx = null;
    if (metric) metric.textContent = "—";
    return;
  }
  const series = Array.isArray(state.stats?.series) ? state.stats.series : [];
  const bucket = series[index];
  if (!bucket) return;
  state.hoverIdx = index;
  const group = document.querySelector(`.bar-g[data-bucket="${index}"]`);
  if (group) group.classList.add("hot");
  if (metric) {
    const total = num(bucket.totalTokens) || num(bucket.inputTokens) + num(bucket.outputTokens);
    metric.textContent = `${bucket.label} · ${fmtNum(total)} · ${num(bucket.runs)} · ${fmtUsd(bucket.costUsd)}`;
  }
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
  if (action === "apply-limits") {
    applyLimits();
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
  if (target?.dataset?.cf && state.customForm) {
    state.customForm[target.dataset.cf] = target.value;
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
    }
  });
  document.addEventListener("input", onInput);
  document.addEventListener("change", onChange);

  const main = $("app-main");
  if (main) {
    main.addEventListener("mouseover", (ev) => {
      const g = ev.target?.closest?.("[data-bucket]");
      if (!g) return;
      const idx = Number(g.dataset.bucket);
      if (Number.isFinite(idx) && idx !== state.hoverIdx) setChartHover(idx);
    });
    main.addEventListener("mouseout", (ev) => {
      const g = ev.target?.closest?.("[data-bucket]");
      if (!g) return;
      const to = ev.relatedTarget;
      if (to && to.closest?.("[data-bucket]") === g) return;
      const next = to && to.closest?.("[data-bucket]");
      if (next) {
        setChartHover(Number(next.dataset.bucket));
      } else {
        setChartHover(null);
      }
    });
  }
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
