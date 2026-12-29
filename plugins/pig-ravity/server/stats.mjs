import fs from "node:fs";
import path from "node:path";
import { IS_CASE_INSENSITIVE_FS, parseJsonl, writeFileAtomicSync } from "./fs-utils.mjs";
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
const SERIES_DAYS = { "7d": 7, "30d": 30 };
const MAX_ALL_DAYS = 60;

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

function str(value) {
  return value != null ? String(value) : "";
}

function projectsOf(projectsInfo) {
  return Array.isArray(projectsInfo?.projects) ? projectsInfo.projects : [];
}

/** Shared normalizer for ledger record fields (reads and writes). */
function buildRecord(raw, { ts = 0, project, projectId, projectRoot } = {}) {
  const rawTs = Number(raw?.ts);
  const cwd = typeof raw?.cwd === "string" ? raw.cwd : "";
  const inputTokens = toNumber(raw?.inputTokens);
  const outputTokens = toNumber(raw?.outputTokens);
  return {
    ts: Number.isFinite(rawTs) ? rawTs : ts,
    cwd,
    project: project ?? (str(raw?.project) || (cwd ? path.basename(cwd) || cwd : "")),
    projectId: projectId ?? str(raw?.projectId),
    projectRoot: projectRoot ?? str(raw?.projectRoot),
    provider: str(raw?.provider),
    model: str(raw?.model),
    reasoningEffort: str(raw?.reasoningEffort),
    readOnly: Boolean(raw?.readOnly),
    steps: toNumber(raw?.steps),
    elapsedMs: toNumber(raw?.elapsedMs),
    inputTokens,
    outputTokens,
    cacheReadTokens: toNumber(raw?.cacheReadTokens),
    cacheWriteTokens: toNumber(raw?.cacheWriteTokens),
    totalTokens: inputTokens + outputTokens,
    costUsd: roundUsd(raw?.costUsd),
    status: String(raw?.status ?? raw?.exitCode ?? "0"),
  };
}

function normalizeRecord(raw) {
  if (!Number.isFinite(Number(raw?.ts))) return null;
  return buildRecord(raw);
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
  for (const item of parseJsonl(rawText).items) {
    const rec = normalizeRecord(item);
    if (rec) records.push(rec);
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
  // Merge any previously archived records so repeated rotations never drop history.
  let existingArchiveText = "";
  try {
    existingArchiveText = fs.readFileSync(archivePath, "utf8");
  } catch {
    existingArchiveText = "";
  }
  const mergedRecords = [];
  const seenKeys = new Set();
  for (const source of [existingArchiveText, rawText]) {
    for (const rec of parseJsonl(source).items) {
      const ts = Number(rec.ts);
      if (!Number.isFinite(ts) || ts < cutoff) continue;
      const key = recordDedupKey(rec);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      mergedRecords.push(rec);
    }
  }
  mergedRecords.sort((a, b) => Number(a.ts) - Number(b.ts));
  const kept = mergedRecords.map((rec) => JSON.stringify(rec));

  try {
    writeFileAtomicSync(archivePath, kept.length ? kept.join("\n") + "\n" : "", {
      encoding: "utf8",
    });
    fs.writeFileSync(ledgerPath, "", "utf8");
    fileCache.delete(ledgerPath);
    fileCache.delete(archivePath);
    return true;
  } catch {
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
  const now = Date.now();
  const cwd = typeof entry?.cwd === "string" ? entry.cwd : "";
  let project = str(entry?.project) || (cwd ? path.basename(cwd) || cwd : "");
  let projectId = str(entry?.projectId);
  let projectRootValue = str(entry?.projectRoot);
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
      targetLedgerPath = getLedgerPath(stateRoot);
      targetArchivePath = getArchivePath(stateRoot);
    }
  }

  const record = buildRecord(entry, {
    ts: now,
    project,
    projectId,
    projectRoot: projectRootValue,
  });
  // Keep the emitted record compact: empty project identity fields are omitted.
  if (!projectId) delete record.projectId;
  if (!projectRootValue) delete record.projectRoot;

  // Non-Antigravity mode always records to the global ledger that
  // aggregatePluginStats reads from, regardless of any projectRoot hint.
  const globalLedgerPath = getLedgerPath(stateRoot);
  if (projectsInfo.active !== true && targetLedgerPath !== globalLedgerPath) {
    try {
      fs.mkdirSync(stateRoot, { recursive: true });
      rotateLedgerFileIfNeeded(
        globalLedgerPath,
        getArchivePath(stateRoot),
        now,
        MAX_LEDGER_BYTES
      );
      fs.appendFileSync(globalLedgerPath, JSON.stringify(record) + "\n", "utf8");
    } catch (err) {
      // best-effort: never break the caller's invocation on ledger IO failure
      console.error(
        "[pig-ravity] failed to append global invocation ledger:",
        err?.message || String(err)
      );
    }
  }

  try {
    if (targetProjectRoot) {
      ensureProjectDataDir(targetProjectRoot);
      targetLedgerPath = getProjectLedgerPath(targetProjectRoot);
      targetArchivePath = projectArchivePath(targetProjectRoot);
    } else {
      fs.mkdirSync(stateRoot, { recursive: true });
    }
    rotateLedgerFileIfNeeded(targetLedgerPath, targetArchivePath, now, MAX_LEDGER_BYTES);
    fs.appendFileSync(targetLedgerPath, JSON.stringify(record) + "\n", "utf8");
  } catch (err) {
    // best-effort: never break the caller's invocation on ledger IO failure
    console.error(
      "[pig-ravity] failed to append invocation ledger:",
      err?.message || String(err)
    );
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
  let rawText = "";
  try {
    rawText = fs.readFileSync(filePath, "utf8");
  } catch {
    return new Set();
  }
  return new Set(parseJsonl(rawText).items.map(recordDedupKey));
}

export function migrateLegacyGlobalLedgerToProjects(stateRoot, projectsInfo) {
  const result = { migratedRecords: 0, droppedRecords: 0 };
  if (!projectsInfo || projectsInfo.active !== true) return result;
  const projects = projectsOf(projectsInfo);
  const legacyPaths = [getArchivePath(stateRoot), getLedgerPath(stateRoot)];
  const perProjectLines = new Map();
  const existingKeysByRoot = new Map();
  let readableLegacyCount = 0;

  for (const legacyPath of legacyPaths) {
    let rawText = "";
    try {
      rawText = fs.readFileSync(legacyPath, "utf8");
    } catch {
      continue;
    }
    readableLegacyCount += 1;
    const { items, malformedCount } = parseJsonl(rawText);
    result.droppedRecords += malformedCount;
    for (const parsed of items) {
      const proj = resolveAntigravityProject(parsed.cwd, projects, {
        projectId: parsed.projectId,
      });
      if (!proj) {
        result.droppedRecords += 1;
        continue;
      }
      if (!existingKeysByRoot.has(proj.root)) {
        const keys = readExistingLedgerKeys(getProjectLedgerPath(proj.root));
        for (const k of readExistingLedgerKeys(projectArchivePath(proj.root))) keys.add(k);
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
  if (readableLegacyCount === 0) return result;

  let failedBuckets = 0;
  for (const bucket of perProjectLines.values()) {
    if (bucket.lines.length === 0) continue;
    try {
      ensureProjectDataDir(bucket.root);
      const ledgerPath = getProjectLedgerPath(bucket.root);
      rotateLedgerFileIfNeeded(ledgerPath, projectArchivePath(bucket.root));
      fs.appendFileSync(ledgerPath, bucket.lines.join("\n") + "\n", "utf8");
      clearStatsCache();
    } catch {
      // best-effort migration: keep legacy file for a later retry
      failedBuckets += 1;
    }
  }
  if (failedBuckets > 0) return result;

  for (const legacyPath of legacyPaths) {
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
  const projects = projectsOf(projectsInfo);
  const records = [];
  const seenFiles = new Set();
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
        const fileKey = IS_CASE_INSENSITIVE_FS ? filePath.toLowerCase() : filePath;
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

function emptyCounters() {
  return { runs: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0 };
}

function emptyWindow() {
  return emptyCounters();
}

function emptyBucket(key, label) {
  return { key, label, ...emptyCounters() };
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

  const days = SERIES_DAYS[range] || null;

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
    const limitDay = new Date(today.getTime());
    limitDay.setDate(limitDay.getDate() - (MAX_ALL_DAYS - 1));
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
  const projById = new Map(projectsOf(projectsInfo).map((p) => [p?.id, p]));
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

  const cutoff = nowMs - rangeSpanMs(normalizedRange);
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
  const accumulate = (map, key, init, rec) => {
    let bucket = map.get(key);
    if (!bucket) {
      bucket = { ...init, ...emptyCounters() };
      map.set(key, bucket);
    }
    addToBucket(bucket, rec);
  };
  for (const rec of selected) {
    accumulate(
      modelMap,
      `${rec.provider}\u0000${rec.model}`,
      { provider: rec.provider, model: rec.model },
      rec
    );
    accumulate(providerMap, rec.provider, { provider: rec.provider }, rec);

    let projectKey;
    let projectName = rec.project;
    let projectCwd = rec.cwd;
    if (projectsInfo.active === true) {
      const proj = rec.projectId ? projById.get(rec.projectId) : null;
      if (proj) {
        projectKey = `ag:${proj.id}`;
        projectName = proj.name;
        projectCwd = proj.roots?.[0]?.raw || rec.projectRoot || rec.cwd;
      } else {
        projectKey = `ag:${rec.projectId || rec.projectRoot || rec.cwd || rec.project}`;
        projectCwd = rec.projectRoot || rec.cwd;
      }
    } else {
      projectKey = `${rec.cwd}\u0000${rec.project}`;
    }
    accumulate(projectMap, projectKey, { project: projectName, cwd: projectCwd }, rec);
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
