import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

const app = new App({ name: "OpenCode Usage", version: "1.0.0" }, {});

const AUTO_REFRESH_MS = 15_000;
const FOCUS_DEBOUNCE_MS = 5_000;

let currentRange = "30d";
let isLoading = false;
let latestData = null;
let lastFetchAt = 0;
let autoTimer = null;

const $ = (id) => document.getElementById(id);

function fmtNum(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return "0";
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(2) + "M";
  if (n >= 1_000) return (n / 1_000).toFixed(1) + "K";
  return String(Math.round(n));
}

function fmtUsd(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return "$0.00";
  return "$" + n.toFixed(4).replace(/0+$/, "").replace(/\.$/, ".00");
}

function esc(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function setLoading(loading, silent = false) {
  isLoading = loading;
  if (silent) return;
  const btn = $("btn-refresh");
  if (btn) {
    btn.disabled = loading;
    btn.textContent = loading ? "刷新中..." : "刷新";
  }
}

function renderRangeTabs(activeRange) {
  const ranges = [
    { id: "7d", label: "近 7 天" },
    { id: "30d", label: "近 30 天" },
    { id: "90d", label: "近 90 天" },
  ];
  return `
    <div class="tabs">
      ${ranges
        .map(
          (r) =>
            `<button class="tab${r.id === activeRange ? " active" : ""}" data-range="${r.id}">${r.label}</button>`
        )
        .join("")}
    </div>
  `;
}

function renderData(data) {
  latestData = data;
  lastFetchAt = Date.now();
  if (!data || typeof data !== "object") {
    $("content").innerHTML = `<div class="empty">暂无数据，点击右上角「刷新」获取最新用量。</div>`;
    return;
  }

  if (data.range) currentRange = data.range;

  const wsName = data.me?.workspace?.name;
  const keyBadge = data.apiKeyPresent
    ? wsName
      ? `工作区：${wsName}`
      : `API Key 已配置 (${data.keySource || "env"})`
    : "未检测到 OPENCODE_GO_API_KEY";
  $("subtitle").textContent = `${keyBadge} · 更新于 ${data.fetchedAtLocal || ""}`;

  const sections = [];

  // 1. Global cross-project PiG-ravity ledger (3 clean KPI cards)
  const local = data.local || {};
  const windows = [
    {
      title: "5 小时窗口",
      runs: local.h5?.runs ?? 0,
      inTok: local.h5?.inputTokens ?? 0,
      outTok: local.h5?.outputTokens ?? 0,
    },
    {
      title: "近 7 天",
      runs: local.d7?.runs ?? 0,
      inTok: local.d7?.inputTokens ?? 0,
      outTok: local.d7?.outputTokens ?? 0,
    },
    {
      title: "近 30 天",
      runs: local.d30?.runs ?? 0,
      inTok: local.d30?.inputTokens ?? 0,
      outTok: local.d30?.outputTokens ?? 0,
    },
  ];

  sections.push(`
    <div class="card">
      <div class="card-head">
        <span class="card-title">本机 PiG-ravity 执行统计（跨项目）</span>
      </div>
      <div class="kpi-grid">
        ${windows
          .map((w) => {
            const total = w.inTok + w.outTok;
            return `
              <div class="kpi">
                <div class="kpi-label">${esc(w.title)}</div>
                <div class="kpi-val">${fmtNum(total)} <span class="unit">tok</span></div>
                <div class="kpi-sub">${w.runs} 次执行 · in ${fmtNum(w.inTok)} / out ${fmtNum(w.outTok)}</div>
              </div>
            `;
          })
          .join("")}
      </div>
    </div>
  `);

  // 2. OpenCode Console API Usage Export
  const api = data.consoleUsage || {};
  const tabsHtml = renderRangeTabs(currentRange);

  if (!data.apiKeyPresent) {
    sections.push(`
      <div class="card warn">
        <div class="card-head">
          <span class="card-title">OpenCode Console 官方用量</span>
          ${tabsHtml}
        </div>
        <p class="muted">未检测到 <code>OPENCODE_GO_API_KEY</code>。配置系统用户环境变量后点击右上角「刷新」即可生效。</p>
      </div>
    `);
  } else if (api.error) {
    sections.push(`
      <div class="card warn">
        <div class="card-head">
          <span class="card-title">OpenCode Console 官方用量</span>
          <div class="head-right">
            <span class="badge warn">HTTP ${esc(api.status || "ERR")}</span>
            ${tabsHtml}
          </div>
        </div>
        <p class="muted">${esc(api.error)}</p>
        ${
          data.me?.credential
            ? `<p class="muted">当前凭据类型：${esc(data.me.credential.kind || data.me.credential.type || "unknown")}，权限：${esc((data.me.scopes || []).join(", ") || "无")}</p>`
            : ""
        }
      </div>
    `);
  } else {
    const models = Array.isArray(api.byModel) ? api.byModel : [];
    const maxModelTokens = Math.max(1, ...models.map((m) => m.totalTokens || 0));
    const days = Array.isArray(api.byDay) ? api.byDay.slice(0, 10) : [];

    sections.push(`
      <div class="card">
        <div class="card-head">
          <span class="card-title">OpenCode Console 官方用量</span>
          <div class="head-right">
            <span class="badge ok">${api.rowCount ?? 0} 条记录</span>
            ${tabsHtml}
          </div>
        </div>
        ${
          api.zeroParsedWarning
            ? `<div class="diag">诊断提示：CSV 返回了 ${api.rowCount} 行但解析出的 Token/费用均为 0，实际表头为 <code>${esc((api.headers || []).join(", "))}</code></div>`
            : ""
        }
        <div class="kpi-grid">
          <div class="kpi">
            <div class="kpi-label">总请求</div>
            <div class="kpi-val">${fmtNum(api.totals?.requests ?? api.rowCount ?? 0)}</div>
          </div>
          <div class="kpi">
            <div class="kpi-label">总 Token</div>
            <div class="kpi-val">${fmtNum(api.totals?.totalTokens ?? 0)}</div>
          </div>
          <div class="kpi">
            <div class="kpi-label">费用合计</div>
            <div class="kpi-val">${fmtUsd(api.totals?.costUsd ?? 0)}</div>
          </div>
        </div>
        ${
          models.length > 0
            ? `
          <div class="subhead">按模型分布</div>
          <div class="window-list">
            ${models
              .slice(0, 8)
              .map((m) => {
                const pct = Math.max(3, Math.round(((m.totalTokens || 0) / maxModelTokens) * 100));
                return `
                  <div class="window-row">
                    <div class="window-meta">
                      <div class="window-name">${esc(m.model)}</div>
                      <div class="window-sub">${esc(m.provider || "")} · ${fmtUsd(m.costUsd || 0)}</div>
                    </div>
                    <div class="bar-track"><div class="bar-fill accent" style="width:${pct}%"></div></div>
                    <div class="window-val">${fmtNum(m.totalTokens || 0)}</div>
                  </div>
                `;
              })
              .join("")}
          </div>
        `
            : `<div class="empty">所选时间段内暂无官方聚合用量记录。</div>`
        }
        ${
          days.length > 0
            ? `
          <div class="subhead">最近每日明细（UTC）</div>
          <table class="tbl">
            <thead>
              <tr><th>日期</th><th class="num">Token</th><th class="num">费用</th></tr>
            </thead>
            <tbody>
              ${days
                .map(
                  (d) =>
                    `<tr><td>${esc(d.day)}</td><td class="num">${fmtNum(d.totalTokens)}</td><td class="num">${fmtUsd(d.costUsd)}</td></tr>`
                )
                .join("")}
            </tbody>
          </table>
        `
            : ""
        }
      </div>
    `);
  }

  $("content").innerHTML = sections.join("");
}

async function fetchUsage(range, { silent = false, force = false } = {}) {
  if (isLoading) return;
  currentRange = range || currentRange;
  setLoading(true, silent);
  try {
    const res = await app.callServerTool({
      name: "opencode_usage",
      arguments: { range: currentRange, force },
    });
    if (res?.structuredContent) {
      renderData(res.structuredContent);
    }
  } catch (err) {
    if (!silent) {
      $("content").innerHTML = `<div class="card warn"><div class="card-title">刷新失败</div><p class="muted">${esc(err?.message || String(err))}</p></div>`;
    }
  } finally {
    setLoading(false, silent);
  }
}

function startAutoRefresh() {
  if (autoTimer) clearInterval(autoTimer);
  autoTimer = setInterval(() => {
    if (document.visibilityState === "visible" && !isLoading) {
      fetchUsage(currentRange, { silent: true, force: false });
    }
  }, AUTO_REFRESH_MS);

  const onVisible = () => {
    if (
      document.visibilityState === "visible" &&
      !isLoading &&
      Date.now() - lastFetchAt >= FOCUS_DEBOUNCE_MS
    ) {
      fetchUsage(currentRange, { silent: true, force: false });
    }
  };
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("focus", onVisible);
}

function wireEvents() {
  $("btn-refresh").addEventListener("click", () =>
    fetchUsage(currentRange, { silent: false, force: true })
  );
  $("btn-console").addEventListener("click", () => {
    app.openLink({ url: "https://opencode.ai/console" }).catch(() => {});
  });
  $("content").addEventListener("click", (ev) => {
    const btn = ev.target?.closest?.(".tab");
    if (!btn) return;
    const r = btn.dataset.range;
    if (r && r !== currentRange) {
      fetchUsage(r, { silent: false, force: false });
    }
  });
}

app.ontoolinput = ({ arguments: args }) => {
  if (args?.range) currentRange = args.range;
  setLoading(true, false);
};

app.ontoolresult = (result) => {
  setLoading(false, false);
  if (result?.structuredContent) {
    renderData(result.structuredContent);
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

wireEvents();

(async () => {
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  startAutoRefresh();
})();
