import fs from "node:fs";
import path from "node:path";
import {
  ensureProjectDataDir,
  getProjectDataDir,
  loadAntigravityProjects,
  resolveAntigravityProject,
  syncKnownProjectsAndCleanupDeleted,
} from "./projects.mjs";

export const LEDGER_FILENAME = "usage-ledger.jsonl";
export const MAX_LEDGER_BYTES = 4 * 1024 * 1024;
export const MAX_RETENTION_DAYS = 180;
export const VALID_RANGES = ["24h", "7d", "30d", "all"];

const ARCHIVE_SUFFIX = ".1";
const MS_HOUR = 60 * 60 * 1000;
const MS_DAY = 24 * MS_HOUR;

/** In-process parsed-record cache keyed by absolute ledger file path. */
const fileCache = new Map();

function roundUsd(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 1e6) / 1e6;
}

function toNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function localDayKey(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function localDayLabel(date) {
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function localHourKey(date) {
  return `${localDayKey(date)} ${pad2(date.getHours())}`;
}

function localHourLabel(date) {
  return `${pad2(date.getHours())}:00`;
}

function getArchivePath(stateRoot) {
  return getLedgerPath(stateRoot) + ARCHIVE_SUFFIX;
}

export function getLedgerPath(stateRoot) {
  return path.join(stateRoot, LEDGER_FILENAME);
}

export function getProjectLedgerPath(projectRoot) {
  return path.join(projectRoot, ".pig-ravity", LEDGER_FILENAME);
}

function projectArchivePath(projectRoot) {
  return getProjectLedgerPath(projectRoot) + ARCHIVE_SUFFIX;
}

export function clearStatsCache() {
  fileCache.clear();
}

function normalizeRecord(raw) {
  const ts = Number(raw?.ts);
  if (!Number.isFinite(ts)) return null;
  const cwd = typeof raw?.cwd === "string" ? raw.cwd : "";
  const projectRaw = raw?.project ? String(raw.project) : "";
  const project = projectRaw || (cwd ? path.basename(cwd) || cwd : "");
  const inputTokens = toNumber(raw?.inputTokens);
  const outputTokens = toNumber(raw?.outputTokens);
  const status = String(raw?.status ?? raw?.exitCode ?? "0");
  return {
    ts,
    cwd,
    project,
    projectId: raw?.projectId != null ? String(raw.projectId) : "",
    projectRoot: raw?.projectRoot != null ? String(raw.projectRoot) : "",
    provider: raw?.provider != null ? String(raw.provider) : "",
    model: raw?.model != null ? String(raw.model) : "",
    reasoningEffort: raw?.reasoningEffort != null ? String(raw.reasoningEffort) : "",
    readOnly: Boolean(raw?.readOnly),
    steps: toNumber(raw?.steps),
    elapsedMs: toNumber(raw?.elapsedMs),
    inputTokens,
    outputTokens,
    cacheReadTokens: toNumber(raw?.cacheReadTokens),
    cacheWriteTokens: toNumber(raw?.cacheWriteTokens),
    totalTokens: inputTokens + outputTokens,
    costUsd: roundUsd(raw?.costUsd),
    status,
  };
}

function readRecordsCached(filePath) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    fileCache.delete(filePath);
    return [];
  }
  if (!stat.isFile()) {
    fileCache.delete(filePath);
    return [];
  }
  const signature = `${stat.mtimeMs}:${stat.size}`;
  const hit = fileCache.get(filePath);
  if (hit && hit.signature === signature) return hit.records;

  let rawText = "";
  try {
    rawText = fs.readFileSync(filePath, "utf8");
  } catch {
    return [];
  }
  const records = [];
  for (const line of rawText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const rec = normalizeRecord(JSON.parse(trimmed));
      if (rec) records.push(rec);
    } catch {
      // skip malformed line
    }
  }
  fileCache.set(filePath, { signature, records });
  return records;
}

function rotateLedgerFileIfNeeded(
  ledgerPath,
  archivePath,
  nowMs = Date.now(),
  maxBytes = MAX_LEDGER_BYTES
) {
  let stat;
  try {
    stat = fs.statSync(ledgerPath);
  } catch {
    return false;
  }
  if (!stat.isFile() || stat.size < maxBytes) return false;

  let rawText = "";
  try {
    rawText = fs.readFileSync(ledgerPath, "utf8");
  } catch {
    return false;
  }

  const cutoff = nowMs - MAX_RETENTION_DAYS * MS_DAY;
  const kept = [];
  for (const line of rawText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const rec = JSON.parse(trimmed);
      const ts = Number(rec?.ts);
      if (!Number.isFinite(ts)) continue;
      if (ts < cutoff) continue;
      kept.push(trimmed);
    } catch {
      // drop malformed line
    }
  }

  const tmpPath = `${archivePath}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
    fs.writeFileSync(tmpPath, kept.length ? kept.join("\n") + "\n" : "", "utf8");
    fs.renameSync(tmpPath, archivePath);
    fs.writeFileSync(ledgerPath, "", "utf8");
    fileCache.delete(ledgerPath);
    fileCache.delete(archivePath);
    return true;
  } catch {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore
    }
    return false;
  }
}

export function rotateLedgerIfNeeded(stateRoot, nowMs = Date.now(), maxBytes = MAX_LEDGER_BYTES) {
  return rotateLedgerFileIfNeeded(
    getLedgerPath(stateRoot),
    getArchivePath(stateRoot),
    nowMs,
    maxBytes
  );
}

export function appendInvocationLedger(
  stateRoot,
  entry,
  { antigravityProjectsDir, projectRoot } = {}
) {
  try {
    const now = Date.now();
    const ts = Number(entry?.ts);
    const cwd = typeof entry?.cwd === "string" ? entry.cwd : "";
    const projectRaw = entry?.project ? String(entry.project) : "";
    let project = projectRaw || (cwd ? path.basename(cwd) || cwd : "");
    let projectId = entry?.projectId != null ? String(entry.projectId) : "";
    let projectRootValue = entry?.projectRoot != null ? String(entry.projectRoot) : "";
    const projectsInfo = loadAntigravityProjects(antigravityProjectsDir);

    let targetProjectRoot = null;
    let targetLedgerPath = null;
    let targetArchivePath = null;

    if (projectsInfo.active === true) {
      const proj = resolveAntigravityProject(cwd, projectsInfo.projects, { projectId });
      if (!proj) return;
      project = proj.name;
      projectId = proj.id;
      projectRootValue = proj.root;
      targetProjectRoot = proj.root;
    } else {
      const explicitRoot =
        typeof projectRoot === "string" && projectRoot.trim() ? projectRoot.trim() : "";
      if (explicitRoot && fs.existsSync(explicitRoot)) {
        targetProjectRoot = explicitRoot;
        if (!projectRootValue) projectRootValue = explicitRoot;
      } else {
        fs.mkdirSync(stateRoot, { recursive: true });
        targetLedgerPath = getLedgerPath(stateRoot);
        targetArchivePath = getArchivePath(stateRoot);
      }
    }

    const record = {
      ts: Number.isFinite(ts) ? ts : now,
      cwd,
      project,
      ...(projectId ? { projectId } : {}),
      ...(projectRootValue ? { projectRoot: projectRootValue } : {}),
      provider: entry?.provider != null ? String(entry.provider) : "",
      model: entry?.model != null ? String(entry.model) : "",
      reasoningEffort: entry?.reasoningEffort != null ? String(entry.reasoningEffort) : "",
      readOnly: Boolean(entry?.readOnly),
      steps: toNumber(entry?.steps),
      elapsedMs: toNumber(entry?.elapsedMs),
      inputTokens: toNumber(entry?.inputTokens),
      outputTokens: toNumber(entry?.outputTokens),
      cacheReadTokens: toNumber(entry?.cacheReadTokens),
      cacheWriteTokens: toNumber(entry?.cacheWriteTokens),
      costUsd: roundUsd(entry?.costUsd),
      status: String(entry?.status ?? entry?.exitCode ?? "0"),
    };

    if (targetProjectRoot) {
      ensureProjectDataDir(targetProjectRoot);
      targetLedgerPath = getProjectLedgerPath(targetProjectRoot);
      targetArchivePath = projectArchivePath(targetProjectRoot);
    }

    rotateLedgerFileIfNeeded(targetLedgerPath, targetArchivePath, now, MAX_LEDGER_BYTES);
    fs.appendFileSync(targetLedgerPath, JSON.stringify(record) + "\n", "utf8");
  } catch {
    // best-effort
  }
}

export const appendUsageLedger = appendInvocationLedger;

/** In-process cache keyed by stateRoot+projectsDir for maintenance signature dedup. */
const maintenanceCache = new Map();

function maintenanceSignature(stateRoot, projectsInfo) {
  const parts = [
    path.resolve(stateRoot),
    projectsInfo?.projectsDir || "",
    projectsInfo?.signature || "",
  ];
  for (const filePath of [
    getLedgerPath(stateRoot),
    getArchivePath(stateRoot),
    path.join(stateRoot, "known-projects.json"),
  ]) {
    try {
      const st = fs.statSync(filePath);
      parts.push(st.isFile() ? `${st.mtimeMs}:${st.size}` : "-");
    } catch {
      parts.push("-");
    }
  }
  return parts.join("|");
}

function maintenanceCacheKey(stateRoot, projectsInfo) {
  return `${path.resolve(stateRoot)}|${projectsInfo?.projectsDir || ""}`;
}

function recordDedupKey(rec) {
  if (!rec || typeof rec !== "object") return "";
  return [
    rec.ts ?? "",
    rec.cwd ?? "",
    rec.provider ?? "",
    rec.model ?? "",
    rec.inputTokens ?? 0,
    rec.outputTokens ?? 0,
    rec.steps ?? 0,
    rec.elapsedMs ?? 0,
    rec.status ?? "",
  ].join("|");
}

function readExistingLedgerKeys(filePath) {
  const keys = new Set();
  let rawText = "";
  try {
    rawText = fs.readFileSync(filePath, "utf8");
  } catch {
    return keys;
  }
  for (const line of rawText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      keys.add(recordDedupKey(JSON.parse(trimmed)));
    } catch {
      // skip malformed existing line
    }
  }
  return keys;
}

export function migrateLegacyGlobalLedgerToProjects(stateRoot, projectsInfo) {
  const result = { migratedRecords: 0, droppedRecords: 0 };
  if (!projectsInfo || projectsInfo.active !== true) return result;
  const projects = Array.isArray(projectsInfo.projects) ? projectsInfo.projects : [];
  const existingLegacy = [getArchivePath(stateRoot), getLedgerPath(stateRoot)].filter(
    (filePath) => {
      try {
        return fs.statSync(filePath).isFile();
      } catch {
        return false;
      }
    }
  );
  if (existingLegacy.length === 0) return result;

  const perProjectLines = new Map();
  const existingKeysByRoot = new Map();

  for (const legacyPath of existingLegacy) {
    let rawText = "";
    try {
      rawText = fs.readFileSync(legacyPath, "utf8");
    } catch {
      continue;
    }
    for (const line of rawText.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        result.droppedRecords += 1;
        continue;
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        result.droppedRecords += 1;
        continue;
      }
      const proj = resolveAntigravityProject(parsed.cwd, projects, {
        projectId: parsed.projectId,
      });
      if (!proj) {
        result.droppedRecords += 1;
        continue;
      }
      const ledgerPath = getProjectLedgerPath(proj.root);
      if (!existingKeysByRoot.has(proj.root)) {
        const keys = readExistingLedgerKeys(ledgerPath);
        for (const k of readExistingLedgerKeys(ledgerPath + ARCHIVE_SUFFIX)) keys.add(k);
        existingKeysByRoot.set(proj.root, keys);
      }
      const keys = existingKeysByRoot.get(proj.root);
      const rec = {
        ...parsed,
        project: proj.name,
        projectId: proj.id,
        projectRoot: proj.root,
      };
      const key = recordDedupKey(rec);
      if (keys.has(key)) continue;
      keys.add(key);
      let bucket = perProjectLines.get(proj.root);
      if (!bucket) {
        bucket = { root: proj.root, lines: [] };
        perProjectLines.set(proj.root, bucket);
      }
      bucket.lines.push(JSON.stringify(rec));
      result.migratedRecords += 1;
    }
  }

  for (const bucket of perProjectLines.values()) {
    if (bucket.lines.length === 0) continue;
    try {
      ensureProjectDataDir(bucket.root);
      const ledgerPath = getProjectLedgerPath(bucket.root);
      rotateLedgerFileIfNeeded(ledgerPath, ledgerPath + ARCHIVE_SUFFIX);
      fs.appendFileSync(ledgerPath, bucket.lines.join("\n") + "\n", "utf8");
      clearStatsCache();
    } catch {
      // best-effort migration
    }
  }

  for (const legacyPath of existingLegacy) {
    try {
      fs.rmSync(legacyPath, { force: true });
    } catch {
      // ignore
    }
    fileCache.delete(legacyPath);
  }
  return result;
}

export function syncLedgerWithAntigravityProjects(stateRoot, projectsInfo) {
  const result = {
    skipped: false,
    removed: 0,
    normalized: 0,
    removedRepos: 0,
    removedSessions: 0,
  };
  if (!projectsInfo || projectsInfo.active !== true) return result;
  const cacheKey = maintenanceCacheKey(stateRoot, projectsInfo);
  const preSignature = maintenanceSignature(stateRoot, projectsInfo);
  if (maintenanceCache.get(cacheKey) === preSignature) {
    result.skipped = true;
    return result;
  }
  const migrated = migrateLegacyGlobalLedgerToProjects(stateRoot, projectsInfo);
  const cleanup = syncKnownProjectsAndCleanupDeleted(stateRoot, projectsInfo);
  result.removed = migrated.droppedRecords;
  result.normalized = migrated.migratedRecords;
  result.removedRepos = cleanup.removedLegacyRepos.length;
  result.removedSessions = cleanup.removedLegacySessions.length;
  maintenanceCache.set(cacheKey, maintenanceSignature(stateRoot, projectsInfo));
  return result;
}

function readProjectLedgerRecords(projectsInfo) {
  const projects = Array.isArray(projectsInfo.projects) ? projectsInfo.projects : [];
  const records = [];
  const seenFiles = new Set();
  const caseInsensitive = process.platform === "win32" || process.platform === "darwin";
  for (const proj of projects) {
    const roots = Array.isArray(proj?.roots) ? proj.roots : [];
    if (roots.length === 0) continue;
    const primaryRoot = roots[0].raw;
    for (const root of roots) {
      if (!root?.raw) continue;
      const dataDir = getProjectDataDir(root.raw);
      for (const filePath of [
        path.join(dataDir, `${LEDGER_FILENAME}${ARCHIVE_SUFFIX}`),
        path.join(dataDir, LEDGER_FILENAME),
      ]) {
        const fileKey = caseInsensitive ? filePath.toLowerCase() : filePath;
        if (seenFiles.has(fileKey)) continue;
        seenFiles.add(fileKey);
        for (const rec of readRecordsCached(filePath)) {
          records.push({
            ...rec,
            project: proj.name,
            projectId: proj.id,
            projectRoot: primaryRoot,
          });
        }
      }
    }
  }
  return records.sort((a, b) => a.ts - b.ts);
}

function emptyAggregate() {
  return {
    runs: 0,
    okRuns: 0,
    warnRuns: 0,
    errorRuns: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    elapsedSum: 0,
    elapsedCount: 0,
    stepsSum: 0,
    stepsCount: 0,
  };
}

function emptyWindow() {
  return { runs: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0 };
}

function emptyBucket(key, label) {
  return { key, label, runs: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0 };
}

function addToBucket(bucket, rec) {
  bucket.runs += 1;
  bucket.inputTokens += rec.inputTokens;
  bucket.outputTokens += rec.outputTokens;
  bucket.totalTokens += rec.totalTokens;
  bucket.costUsd = roundUsd(bucket.costUsd + rec.costUsd);
}

function rangeSpanMs(range) {
  if (range === "24h") return MS_DAY;
  if (range === "7d") return 7 * MS_DAY;
  if (range === "30d") return 30 * MS_DAY;
  return Infinity;
}

function buildSeries(range, records, nowMs) {
  const buckets = [];
  const index = new Map();
  const push = (key, label) => {
    const bucket = emptyBucket(key, label);
    buckets.push(bucket);
    index.set(key, bucket);
  };

  if (range === "24h") {
    const anchor = new Date(nowMs);
    anchor.setMinutes(0, 0, 0);
    for (let i = 23; i >= 0; i -= 1) {
      const d = new Date(anchor.getTime());
      d.setHours(anchor.getHours() - i);
      push(localHourKey(d), localHourLabel(d));
    }
    for (const rec of records) {
      const b = index.get(localHourKey(new Date(rec.ts)));
      if (b) addToBucket(b, rec);
    }
    return buckets;
  }

  let days;
  if (range === "7d") days = 7;
  else if (range === "30d") days = 30;
  else days = null;

  const today = new Date(nowMs);
  today.setHours(0, 0, 0, 0);

  if (days != null) {
    for (let i = days - 1; i >= 0; i -= 1) {
      const d = new Date(today.getTime());
      d.setDate(d.getDate() - i);
      push(localDayKey(d), localDayLabel(d));
    }
  } else {
    let earliest = Infinity;
    for (const rec of records) {
      if (rec.ts < earliest) earliest = rec.ts;
    }
    if (!Number.isFinite(earliest)) return [];
    const earliestDay = new Date(earliest);
    earliestDay.setHours(0, 0, 0, 0);
    const maxDays = 60;
    const limitDay = new Date(today.getTime());
    limitDay.setDate(limitDay.getDate() - (maxDays - 1));
    const startDay = earliestDay.getTime() < limitDay.getTime() ? limitDay : earliestDay;
    const cursor = new Date(startDay.getTime());
    while (cursor.getTime() <= today.getTime()) {
      push(localDayKey(cursor), localDayLabel(cursor));
      cursor.setDate(cursor.getDate() + 1);
    }
  }

  for (const rec of records) {
    const b = index.get(localDayKey(new Date(rec.ts)));
    if (b) addToBucket(b, rec);
  }
  return buckets;
}

export function aggregatePluginStats(
  stateRoot,
  { range = "30d", nowMs = Date.now(), antigravityProjectsDir } = {}
) {
  const normalizedRange = VALID_RANGES.includes(range) ? range : "30d";
  const projectsInfo = loadAntigravityProjects(antigravityProjectsDir);
  let allRecords;
  if (projectsInfo.active === true) {
    syncLedgerWithAntigravityProjects(stateRoot, projectsInfo);
    allRecords = readProjectLedgerRecords(projectsInfo);
  } else {
    const mainPath = getLedgerPath(stateRoot);
    const archivePath = getArchivePath(stateRoot);
    allRecords = [...readRecordsCached(archivePath), ...readRecordsCached(mainPath)].sort(
      (a, b) => a.ts - b.ts,
    );
  }

  const span = rangeSpanMs(normalizedRange);
  const cutoff = Number.isFinite(span) ? nowMs - span : -Infinity;
  const inWindow = (rec, winCutoff) => rec.ts >= winCutoff && rec.ts <= nowMs;

  const selected = allRecords.filter((rec) => inWindow(rec, cutoff));

  const totals = emptyAggregate();
  for (const rec of selected) {
    totals.runs += 1;
    if (rec.status === "0") totals.okRuns += 1;
    else if (rec.status === "MAX_STEPS_REACHED") totals.warnRuns += 1;
    else totals.errorRuns += 1;
    totals.inputTokens += rec.inputTokens;
    totals.outputTokens += rec.outputTokens;
    totals.cacheReadTokens += rec.cacheReadTokens;
    totals.cacheWriteTokens += rec.cacheWriteTokens;
    totals.totalTokens += rec.totalTokens;
    totals.costUsd = roundUsd(totals.costUsd + rec.costUsd);
    if (rec.elapsedMs > 0) {
      totals.elapsedSum += rec.elapsedMs;
      totals.elapsedCount += 1;
    }
    if (rec.steps > 0) {
      totals.stepsSum += rec.steps;
      totals.stepsCount += 1;
    }
  }

  const summary = {
    runs: totals.runs,
    okRuns: totals.okRuns,
    warnRuns: totals.warnRuns,
    errorRuns: totals.errorRuns,
    successRate: totals.runs > 0 ? Math.round((totals.okRuns / totals.runs) * 1000) / 10 : 0,
    inputTokens: totals.inputTokens,
    outputTokens: totals.outputTokens,
    cacheReadTokens: totals.cacheReadTokens,
    cacheWriteTokens: totals.cacheWriteTokens,
    totalTokens: totals.totalTokens,
    costUsd: roundUsd(totals.costUsd),
    avgElapsedMs: totals.elapsedCount > 0 ? Math.round(totals.elapsedSum / totals.elapsedCount) : 0,
    avgSteps:
      totals.stepsCount > 0 ? Math.round((totals.stepsSum / totals.stepsCount) * 10) / 10 : 0,
  };

  const windows = {
    h5: emptyWindow(),
    d7: emptyWindow(),
    d30: emptyWindow(),
  };
  for (const rec of allRecords) {
    if (rec.ts > nowMs) continue;
    const age = nowMs - rec.ts;
    if (age <= 5 * MS_HOUR) addToBucket(windows.h5, rec);
    if (age <= 7 * MS_DAY) addToBucket(windows.d7, rec);
    if (age <= 30 * MS_DAY) addToBucket(windows.d30, rec);
  }

  const series = buildSeries(normalizedRange, selected, nowMs);

  const modelMap = new Map();
  const providerMap = new Map();
  const projectMap = new Map();
  for (const rec of selected) {
    const modelKey = `${rec.provider}\u0000${rec.model}`;
    let m = modelMap.get(modelKey);
    if (!m) {
      m = {
        provider: rec.provider,
        model: rec.model,
        runs: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        costUsd: 0,
      };
      modelMap.set(modelKey, m);
    }
    m.runs += 1;
    m.inputTokens += rec.inputTokens;
    m.outputTokens += rec.outputTokens;
    m.totalTokens += rec.totalTokens;
    m.costUsd = roundUsd(m.costUsd + rec.costUsd);

    let p = providerMap.get(rec.provider);
    if (!p) {
      p = {
        provider: rec.provider,
        runs: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        costUsd: 0,
      };
      providerMap.set(rec.provider, p);
    }
    p.runs += 1;
    p.inputTokens += rec.inputTokens;
    p.outputTokens += rec.outputTokens;
    p.totalTokens += rec.totalTokens;
    p.costUsd = roundUsd(p.costUsd + rec.costUsd);

    let projectKey;
    let projectName = rec.project;
    let projectCwd = rec.cwd;
    if (projectsInfo.active === true) {
      const proj = rec.projectId
        ? projectsInfo.projects.find((p) => p?.id === rec.projectId)
        : null;
      if (proj) {
        projectKey = `ag:${proj.id}`;
        projectName = proj.name;
        projectCwd = proj.roots?.[0]?.raw || rec.projectRoot || rec.cwd;
      } else {
        projectKey = `ag:${rec.projectId || rec.projectRoot || rec.cwd || rec.project}`;
        projectName = rec.project;
        projectCwd = rec.projectRoot || rec.cwd;
      }
    } else {
      projectKey = `${rec.cwd}\u0000${rec.project}`;
    }
    let pr = projectMap.get(projectKey);
    if (!pr) {
      pr = {
        project: projectName,
        cwd: projectCwd,
        runs: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        costUsd: 0,
      };
      projectMap.set(projectKey, pr);
    }
    pr.runs += 1;
    pr.inputTokens += rec.inputTokens;
    pr.outputTokens += rec.outputTokens;
    pr.totalTokens += rec.totalTokens;
    pr.costUsd = roundUsd(pr.costUsd + rec.costUsd);
  }

  const byModel = [...modelMap.values()].sort((a, b) => b.totalTokens - a.totalTokens);
  const byProvider = [...providerMap.values()].sort((a, b) => b.totalTokens - a.totalTokens);
  const byProject = [...projectMap.values()].sort((a, b) => b.totalTokens - a.totalTokens);

  const recent = [...selected]
    .sort((a, b) => b.ts - a.ts)
    .slice(0, 20)
    .map((rec) => ({
      ts: rec.ts,
      project: rec.project,
      cwd: rec.cwd,
      provider: rec.provider,
      model: rec.model,
      reasoningEffort: rec.reasoningEffort,
      readOnly: rec.readOnly,
      steps: rec.steps,
      elapsedMs: rec.elapsedMs,
      inputTokens: rec.inputTokens,
      outputTokens: rec.outputTokens,
      totalTokens: rec.totalTokens,
      costUsd: rec.costUsd,
      status: rec.status,
    }));

  return {
    range: normalizedRange,
    updatedAt: new Date(nowMs).toISOString(),
    summary,
    windows,
    series,
    byModel,
    byProvider,
    byProject,
    recent,
  };
}
