import fs from "node:fs";
import path from "node:path";
import { resolveOpenCodeApiKey } from "./config.mjs";

export const OPENCODE_CONSOLE_BASE = "https://opencode.ai/console";

export function getLedgerPath(stateRoot) {
  return path.join(stateRoot, "usage-ledger.jsonl");
}

export function appendUsageLedger(stateRoot, entry) {
  try {
    fs.mkdirSync(stateRoot, { recursive: true });
    const record = {
      ts: entry.ts ?? Date.now(),
      cwd: entry.cwd ?? "",
      provider: entry.provider ?? "",
      model: entry.model ?? "",
      inputTokens: Number(entry.inputTokens) || 0,
      outputTokens: Number(entry.outputTokens) || 0,
      exitCode: String(entry.exitCode ?? ""),
    };
    fs.appendFileSync(getLedgerPath(stateRoot), JSON.stringify(record) + "\n", "utf8");
  } catch {
    // best-effort
  }
}

export function aggregateGlobalUsageLedger(stateRoot, nowMs = Date.now()) {
  const ms5h = 5 * 60 * 60 * 1000;
  const ms7d = 7 * 24 * 60 * 60 * 1000;
  const ms30d = 30 * 24 * 60 * 60 * 1000;

  const stats = {
    source: "global-ledger",
    h5: { runs: 0, inputTokens: 0, outputTokens: 0 },
    d7: { runs: 0, inputTokens: 0, outputTokens: 0 },
    d30: { runs: 0, inputTokens: 0, outputTokens: 0 },
  };

  const ledgerPath = getLedgerPath(stateRoot);
  if (!fs.existsSync(ledgerPath)) return stats;

  let lines = [];
  try {
    lines = fs.readFileSync(ledgerPath, "utf8").split(/\r?\n/);
  } catch {
    return stats;
  }

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const rec = JSON.parse(trimmed);
      const ts = Number(rec.ts);
      if (!Number.isFinite(ts)) continue;
      const age = nowMs - ts;
      if (age < 0 || age > ms30d) continue;
      const inTok = Number(rec.inputTokens) || 0;
      const outTok = Number(rec.outputTokens) || 0;
      const add = (bucket) => {
        bucket.runs += 1;
        bucket.inputTokens += inTok;
        bucket.outputTokens += outTok;
      };
      add(stats.d30);
      if (age <= ms7d) add(stats.d7);
      if (age <= ms5h) add(stats.h5);
    } catch {
      // skip malformed line
    }
  }
  return stats;
}

export function parseCsvLine(line) {
  const cells = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      cells.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells;
}

export function parseOpenCodeUsageCsv(csvText) {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) {
    return {
      rowCount: 0,
      headers: [],
      zeroParsedWarning: false,
      totals: { requests: 0, totalTokens: 0, costUsd: 0 },
      byModel: [],
      byDay: [],
    };
  }

  const headers = parseCsvLine(lines[0]).map((h) => h.trim().toLowerCase());
  const idxOf = (...names) => {
    for (const n of names) {
      const i = headers.indexOf(n);
      if (i !== -1) return i;
    }
    return -1;
  };

  const iDay = idxOf("day", "date", "utc_day", "usage_date", "timestamp");
  const iProvider = idxOf("provider", "provider_id");
  const iModel = idxOf("model", "model_id");
  const iIn = idxOf("input_tokens", "prompt_tokens", "input");
  const iOut = idxOf("output_tokens", "completion_tokens", "output");
  const iCacheRead = idxOf("cache_read_tokens", "cached_tokens", "cache_read_input_tokens");
  const iCacheWrite = idxOf("cache_write_tokens", "cache_creation_input_tokens");
  const iCacheWrite5m = idxOf("cache_write_5m_tokens");
  const iCacheWrite1h = idxOf("cache_write_1h_tokens");
  const iTotal = idxOf("total_tokens", "tokens");
  const iCost = idxOf("cost_usd", "cost", "spend_usd", "total_cost", "total_cost_usd");
  const iReq = idxOf("requests", "request_count", "count");

  const num = (row, idx) => {
    if (idx < 0 || idx >= row.length) return 0;
    const v = Number(row[idx]);
    return Number.isFinite(v) ? v : 0;
  };

  const byModelMap = new Map();
  const byDayMap = new Map();
  let totalReq = 0;
  let totalTokens = 0;
  let totalCost = 0;
  let rowCount = 0;
  let sampleRow = null;

  for (let r = 1; r < lines.length; r++) {
    const row = parseCsvLine(lines[r]);
    if (row.length < 2) continue;
    if (!sampleRow) sampleRow = row;
    rowCount += 1;
    const day = iDay >= 0 ? row[iDay] : "unknown";
    const provider = iProvider >= 0 ? row[iProvider] : "";
    const model = iModel >= 0 ? row[iModel] : "unknown";
    const tok =
      iTotal >= 0
        ? num(row, iTotal)
        : num(row, iIn) +
          num(row, iOut) +
          num(row, iCacheRead) +
          num(row, iCacheWrite) +
          num(row, iCacheWrite5m) +
          num(row, iCacheWrite1h);
    const cost = num(row, iCost);
    const req = iReq >= 0 ? num(row, iReq) : 1;

    totalTokens += tok;
    totalCost += cost;
    totalReq += req;

    const mKey = `${provider}|${model}`;
    const mCur = byModelMap.get(mKey) || { provider, model, totalTokens: 0, costUsd: 0, requests: 0 };
    mCur.totalTokens += tok;
    mCur.costUsd += cost;
    mCur.requests += req;
    byModelMap.set(mKey, mCur);

    const dCur = byDayMap.get(day) || { day, totalTokens: 0, costUsd: 0, requests: 0 };
    dCur.totalTokens += tok;
    dCur.costUsd += cost;
    dCur.requests += req;
    byDayMap.set(day, dCur);
  }

  const byModel = Array.from(byModelMap.values()).sort((a, b) => b.totalTokens - a.totalTokens);
  const byDay = Array.from(byDayMap.values()).sort((a, b) => b.day.localeCompare(a.day));
  const zeroParsedWarning = rowCount > 0 && totalTokens === 0 && totalCost === 0;

  return {
    rowCount,
    headers,
    sampleRow: zeroParsedWarning ? sampleRow : undefined,
    zeroParsedWarning,
    totals: { requests: totalReq, totalTokens, costUsd: totalCost },
    byModel,
    byDay,
  };
}

const CONSOLE_CACHE_TTL_MS = 60 * 1000;
const consoleCache = new Map();

async function fetchConsoleSnapshot(apiKey, resolvedRange) {
  let me = null;
  let consoleUsage = null;
  let unauthorized = false;

  try {
    const meRes = await fetch(`${OPENCODE_CONSOLE_BASE}/api/v2/me`, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    });
    if (meRes.ok) {
      me = await meRes.json();
    } else if (meRes.status === 401) {
      unauthorized = true;
    }
  } catch {
    // ignore
  }

  try {
    const usageRes = await fetch(
      `${OPENCODE_CONSOLE_BASE}/api/v2/usage/export?range=${encodeURIComponent(resolvedRange)}`,
      {
        headers: { Authorization: `Bearer ${apiKey}`, Accept: "text/csv, application/json" },
        signal: AbortSignal.timeout(15000),
      }
    );
    if (usageRes.ok) {
      const csvText = await usageRes.text();
      consoleUsage = parseOpenCodeUsageCsv(csvText);
    } else {
      if (usageRes.status === 401) unauthorized = true;
      let detail = "";
      try {
        detail = (await usageRes.text()).slice(0, 300);
      } catch {
        // ignore
      }
      const hint =
        usageRes.status === 403
          ? "当前 API Key 缺少 usage:read 权限（或为纯推理 Key），无法拉取 Console CSV 报表；可点击右上角「控制台」查看实时 Go 配额，或配置带 usage:read 权限的 Key。"
          : usageRes.status === 503
            ? "OpenCode 每日用量汇总暂未就绪（HTTP 503），请稍后重试。"
            : usageRes.status === 401
              ? "API Key 无效或已失效（HTTP 401），请更新 OPENCODE_GO_API_KEY。"
              : `请求 OpenCode Console API 失败（HTTP ${usageRes.status}）${detail ? ": " + detail : ""}`;
      consoleUsage = { status: usageRes.status, error: hint };
    }
  } catch (err) {
    consoleUsage = { status: "NET", error: `网络请求失败：${err?.message || String(err)}` };
  }

  return { me, consoleUsage, unauthorized };
}

export async function handleOpenCodeUsage({ range, force } = {}, { stateRoot }) {
  const resolvedRange = ["7d", "30d", "90d"].includes(range) ? range : "30d";
  const forceRefresh = Boolean(force);
  let { key: apiKey, source: keySource } = resolveOpenCodeApiKey({ forceRefresh });
  const local = aggregateGlobalUsageLedger(stateRoot);
  const now = Date.now();
  const fetchedAtLocal = new Date(now).toLocaleString("zh-CN", { hour12: false });

  let me = null;
  let consoleUsage = null;
  let consoleCached = false;

  if (apiKey) {
    const cached = consoleCache.get(resolvedRange);
    const cacheFresh =
      !forceRefresh &&
      cached &&
      cached.apiKey === apiKey &&
      now - cached.fetchedAt < CONSOLE_CACHE_TTL_MS;

    if (cacheFresh) {
      me = cached.me;
      consoleUsage = cached.consoleUsage;
      consoleCached = true;
    } else {
      let res = await fetchConsoleSnapshot(apiKey, resolvedRange);
      if (res.unauthorized && process.platform === "win32") {
        const refreshed = resolveOpenCodeApiKey({ forceRefresh: true });
        if (refreshed.key && refreshed.key !== apiKey) {
          apiKey = refreshed.key;
          keySource = refreshed.source;
          res = await fetchConsoleSnapshot(apiKey, resolvedRange);
        }
      }
      me = res.me;
      consoleUsage = res.consoleUsage;
      if (consoleUsage && !consoleUsage.error) {
        consoleCache.set(resolvedRange, {
          fetchedAt: Date.now(),
          apiKey,
          me,
          consoleUsage,
        });
      } else {
        consoleCache.delete(resolvedRange);
      }
    }
  }

  const structuredContent = {
    range: resolvedRange,
    fetchedAtLocal,
    consoleCached,
    apiKeyPresent: Boolean(apiKey),
    keySource,
    me,
    consoleUsage,
    local,
  };

  const lines = [
    `OpenCode Go 用量概览（range=${resolvedRange}，${fetchedAtLocal}）`,
    `- API Key: ${apiKey ? `已配置 (${keySource})` : "未配置"}`,
    `- 本机 PiG-ravity 5小时窗口（跨项目）: ${local.h5.runs} 次执行 (in:${local.h5.inputTokens}, out:${local.h5.outputTokens})`,
    `- 本机 PiG-ravity 近7天（跨项目）: ${local.d7.runs} 次执行 (in:${local.d7.inputTokens}, out:${local.d7.outputTokens})`,
    `- 本机 PiG-ravity 近30天（跨项目）: ${local.d30.runs} 次执行 (in:${local.d30.inputTokens}, out:${local.d30.outputTokens})`,
  ];
  if (consoleUsage && !consoleUsage.error) {
    lines.push(
      `- OpenCode Console 官方用量 (${resolvedRange}): ${consoleUsage.totals.totalTokens} tokens, $${consoleUsage.totals.costUsd.toFixed(4)} (${consoleUsage.rowCount} 条聚合记录${consoleCached ? "，缓存" : ""})`
    );
    if (consoleUsage.zeroParsedWarning) {
      lines.push(
        `- [诊断] CSV 有 ${consoleUsage.rowCount} 行但解析出的 Token/费用全为 0，实际表头为: ${consoleUsage.headers.join(", ")}`
      );
    }
  } else if (consoleUsage?.error) {
    lines.push(`- OpenCode Console 官方用量: ${consoleUsage.error}`);
  }

  return {
    content: [{ type: "text", text: lines.join("\n") }],
    structuredContent,
  };
}
