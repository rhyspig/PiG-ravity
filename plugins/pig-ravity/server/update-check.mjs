import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { makeTmpPath, readJsonSafeSync, writeJsonAtomicSync } from "./fs-utils.mjs";
import { acquireLockWithStaleRecovery } from "./scope-guard.mjs";

export const UPDATE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

export const GITHUB_UPDATE_SOURCE = Object.freeze({
  id: "github",
  pluginJsonUrl:
    "https://raw.githubusercontent.com/rhyspig/PiG-ravity/main/plugins/pig-ravity/plugin.json",
  commitApiUrl: "https://api.github.com/repos/rhyspig/PiG-ravity/commits/main",
  tarballUrl:
    "https://codeload.github.com/rhyspig/PiG-ravity/tar.gz/refs/heads/main",
  releaseUrl: "https://github.com/rhyspig/PiG-ravity",
});

export const DEFAULT_UPDATE_SOURCES = [GITHUB_UPDATE_SOURCE];

const PROXY_CACHE_TTL_MS = 60 * 1000;
let windowsProxyCache = null;

const FIXED_PLUGIN_FILES = [
  "assets/logo.png",
  "plugin.json",
  "README.md",
  "hooks.json",
  "hooks/block-code-writes.mjs",
  "rules/AGENTS.md",
];

const SERVER_COPY_EXTS = new Set([".mjs", ".json", ".html"]);

const inProcessUpdates = new Set();

/** Short per-cache failure backoff so non-forced checks do not hammer a dead remote. */
const UPDATE_FAILURE_BACKOFF_MS = 5 * 60 * 1000;
const updateFailureBackoff = new Map();

function markCheckFailure(cachePath, nowMs) {
  if (!cachePath) return;
  updateFailureBackoff.set(cachePath, nowMs);
}

function clearCheckFailure(cachePath) {
  if (!cachePath) return;
  updateFailureBackoff.delete(cachePath);
}

function isBackingOff(cachePath, nowMs) {
  if (!cachePath) return false;
  const failedAt = updateFailureBackoff.get(cachePath);
  return Number.isFinite(failedAt) && nowMs - failedAt < UPDATE_FAILURE_BACKOFF_MS;
}

function sanitizeTimeout(timeoutMs, fallback) {
  const n = Number(timeoutMs);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function normalizeProxyServer(raw) {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return value;
  if (value.includes("=")) {
    const map = {};
    for (const part of value.split(";")) {
      const idx = part.indexOf("=");
      if (idx <= 0) continue;
      const key = part.slice(0, idx).trim().toLowerCase();
      const val = part.slice(idx + 1).trim();
      if (key && val) map[key] = val;
    }
    const picked = map.https || map.http || Object.values(map)[0];
    return picked ? normalizeProxyServer(picked) : null;
  }
  return `http://${value}`;
}

function readEnvProxy() {
  for (const key of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]) {
    const raw = process.env[key];
    if (typeof raw === "string" && raw.trim()) return raw.trim();
  }
  return null;
}

function readWindowsRegistryProxy() {
  try {
    const out = execFileSync(
      "reg",
      [
        "query",
        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
      ],
      {
        encoding: "utf8",
        timeout: 3000,
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      }
    );
    const enableMatch = out.match(/^\s*ProxyEnable\s+REG_DWORD\s+0x([0-9a-fA-F]+)\s*$/m);
    const serverMatch = out.match(/^\s*ProxyServer\s+REG_SZ\s+(.+?)\s*$/m);
    if (!enableMatch || !serverMatch) return null;
    const enabled = Number.parseInt(enableMatch[1], 16) === 1;
    if (!enabled) return null;
    return normalizeProxyServer(serverMatch[1]);
  } catch {
    return null;
  }
}

export function detectSystemProxy({ forceRefresh = false } = {}) {
  const envProxy = readEnvProxy();
  if (envProxy) return envProxy;
  if (process.platform !== "win32") return null;
  const now = Date.now();
  if (
    !forceRefresh &&
    windowsProxyCache &&
    now - windowsProxyCache.ts < PROXY_CACHE_TTL_MS
  ) {
    return windowsProxyCache.value;
  }
  const value = readWindowsRegistryProxy();
  windowsProxyCache = { ts: now, value };
  return value;
}

/**
 * Shared curl invocation. Returns captured stdout for text fetches, or the
 * downloaded byte count when `destPath` is given; null on any failure.
 */
function runCurl(url, proxy, timeoutMs, destPath = null) {
  const ms = sanitizeTimeout(timeoutMs, destPath ? 30000 : 6000);
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  const args = ["-fsSL", "--max-time", String(seconds), "--proxy", proxy];
  if (destPath) args.push("-o", destPath);
  args.push(url);
  try {
    const res = spawnSync("curl", args, {
      encoding: "utf8",
      timeout: ms + 5000,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (res.error || res.status !== 0) return null;
    if (!destPath) return typeof res.stdout === "string" ? res.stdout : "";
    const st = fs.statSync(destPath);
    if (!st.isFile() || st.size <= 0) return null;
    return st.size;
  } catch {
    return null;
  }
}

/** Shared fetch + abort-timeout skeleton (timeout covers the body read too). */
async function fetchWithAbort(fetchFn, url, ms, headers, consume) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  timer.unref();
  try {
    const res = await fetchFn(url, {
      method: "GET",
      headers,
      signal: controller.signal,
    });
    if (!res || !res.ok) {
      throw new Error(`HTTP ${res?.status ?? "error"}`);
    }
    return await consume(res);
  } finally {
    clearTimeout(timer);
  }
}

async function responseToBuffer(res) {
  if (typeof res.arrayBuffer === "function") return Buffer.from(await res.arrayBuffer());
  if (typeof res.text === "function") return Buffer.from(await res.text(), "utf8");
  if (typeof res.json === "function") {
    return Buffer.from(JSON.stringify(await res.json()), "utf8");
  }
  throw new Error("unsupported fetch response");
}

async function responseToText(res) {
  if (typeof res.text === "function") return await res.text();
  if (typeof res.json === "function") return JSON.stringify(await res.json());
  if (typeof res.arrayBuffer === "function") {
    return (await responseToBuffer(res)).toString("utf8");
  }
  throw new Error("unsupported fetch response");
}

export async function fetchTextWithProxy(
  url,
  { timeoutMs = 6000, proxy, fetchImpl } = {}
) {
  const resolvedProxy = proxy === undefined ? detectSystemProxy() : proxy;
  const customFetch = typeof fetchImpl === "function" ? fetchImpl : null;
  const fetchFn = customFetch || globalThis.fetch;
  const ms = sanitizeTimeout(timeoutMs, 6000);

  if (resolvedProxy && !customFetch) {
    const curlOut = runCurl(url, resolvedProxy, ms);
    if (curlOut !== null) return curlOut;
  }

  if (typeof fetchFn !== "function") {
    throw new Error("fetch is not available in this runtime");
  }
  return await fetchWithAbort(
    fetchFn,
    url,
    ms,
    {
      accept: "application/json, text/plain, */*",
      "user-agent": "pig-ravity-update-check",
    },
    responseToText
  );
}

export async function downloadFileWithProxy(
  url,
  destPath,
  { timeoutMs = 30000, proxy, fetchImpl } = {}
) {
  const resolvedProxy = proxy === undefined ? detectSystemProxy() : proxy;
  const customFetch = typeof fetchImpl === "function" ? fetchImpl : null;
  const fetchFn = customFetch || globalThis.fetch;
  const ms = sanitizeTimeout(timeoutMs, 30000);

  fs.mkdirSync(path.dirname(destPath), { recursive: true });

  if (resolvedProxy && !customFetch) {
    const bytes = runCurl(url, resolvedProxy, ms, destPath);
    if (bytes !== null) return { ok: true, path: destPath, bytes };
  }

  if (typeof fetchFn !== "function") {
    throw new Error("fetch is not available in this runtime");
  }
  try {
    const buf = await fetchWithAbort(
      fetchFn,
      url,
      ms,
      { "user-agent": "pig-ravity-update-check" },
      responseToBuffer
    );
    fs.writeFileSync(destPath, buf);
    return { ok: true, path: destPath, bytes: buf.length };
  } catch (err) {
    try {
      fs.rmSync(destPath, { force: true });
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
}

function parseSemverParts(value) {
  const raw = typeof value === "string" ? value.trim().replace(/^v/i, "") : "";
  const core = raw.split(/[-+]/)[0] || "";
  const parts = core.split(".");
  const nums = [0, 0, 0];
  for (let i = 0; i < 3; i += 1) {
    const n = Number.parseInt(parts[i], 10);
    nums[i] = Number.isFinite(n) ? n : 0;
  }
  return nums;
}

export function compareSemver(a, b) {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] < pb[i]) return -1;
    if (pa[i] > pb[i]) return 1;
  }
  return 0;
}

export function readLocalInstallInfo(pluginRoot) {
  const info = {
    currentVersion: "",
    currentCommit: "",
    sourceRepoDir: "",
    installedAt: "",
  };
  if (typeof pluginRoot !== "string" || pluginRoot.trim().length === 0) {
    return info;
  }
  try {
    const pluginJsonPath = path.join(pluginRoot, "plugin.json");
    const parsed = JSON.parse(fs.readFileSync(pluginJsonPath, "utf8"));
    if (typeof parsed?.version === "string") info.currentVersion = parsed.version.trim();
  } catch {
    // ignore missing/invalid plugin.json
  }
  try {
    const metaPath = path.join(pluginRoot, "install-meta.json");
    const parsed = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    if (typeof parsed?.commit === "string") info.currentCommit = parsed.commit.trim();
    if (typeof parsed?.sourceRepoDir === "string") {
      info.sourceRepoDir = parsed.sourceRepoDir.trim();
    }
    if (typeof parsed?.installedAt === "string") {
      info.installedAt = parsed.installedAt.trim();
    }
  } catch {
    // ignore missing/invalid install-meta.json
  }
  return info;
}

function getUpdateCommand() {
  return process.platform === "win32"
    ? "git pull; powershell -ExecutionPolicy Bypass -File .\\install.ps1"
    : "git pull && ./install.sh";
}

function getCachePath(stateRoot) {
  if (typeof stateRoot !== "string" || stateRoot.trim().length === 0) return null;
  return path.join(stateRoot, "update-check.json");
}

function readCacheFile(cachePath) {
  if (!cachePath) return null;
  const parsed = readJsonSafeSync(cachePath);
  return parsed && typeof parsed === "object" ? parsed : null;
}

function writeJsonAtomic(filePath, payload) {
  try {
    writeJsonAtomicSync(filePath, payload);
  } catch {
    // best-effort write
  }
}

function writeCacheFileAtomic(cachePath, payload) {
  if (!cachePath) return;
  writeJsonAtomic(cachePath, payload);
}

/** True when the cached payload is unexpired and matches the local install. */
function isCacheFresh(cached, local, sourceId, nowMs) {
  const checkedAtMs = Number(cached?.checkedAtMs);
  return Boolean(
    cached &&
      cached.source === sourceId &&
      Number.isFinite(checkedAtMs) &&
      nowMs - checkedAtMs < UPDATE_CACHE_TTL_MS &&
      cached.currentVersion === local.currentVersion &&
      (cached.currentCommit || "") === (local.currentCommit || "")
  );
}

function extractRemoteCommit(data) {
  if (!data || typeof data !== "object") return "";
  if (typeof data.commit?.id === "string" && data.commit.id.trim()) {
    return data.commit.id.trim().slice(0, 7);
  }
  if (typeof data.sha === "string" && data.sha.trim()) {
    return data.sha.trim().slice(0, 7);
  }
  return "";
}

function findGitRoot(startDir) {
  let cur = path.resolve(startDir);
  while (true) {
    if (fs.existsSync(path.join(cur, ".git"))) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

function copyFileAtomic(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = makeTmpPath(dest);
  fs.copyFileSync(src, tmp);
  try {
    fs.renameSync(tmp, dest);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
}

function sha256File(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
  } catch {
    return null;
  }
}

function defaultExtractTar({ archivePath, extractDir, timeoutMs }) {
  fs.mkdirSync(extractDir, { recursive: true });
  const res = spawnSync("tar", ["-xzf", archivePath, "-C", extractDir], {
    encoding: "utf8",
    timeout: sanitizeTimeout(timeoutMs, 30000) + 5000,
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(
      `tar extraction failed (exit ${res.status}): ${(res.stderr || "").trim()}`
    );
  }
}

function findExtractedPluginDir(extractDir) {
  const candidates = [
    path.join(extractDir, "plugins", "pig-ravity"),
  ];
  let entries = [];
  try {
    entries = fs.readdirSync(extractDir, { withFileTypes: true });
  } catch {
    entries = [];
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const top = path.join(extractDir, entry.name);
    candidates.push(path.join(top, "plugins", "pig-ravity"));
    try {
      for (const sub of fs.readdirSync(top, { withFileTypes: true })) {
        if (!sub.isDirectory()) continue;
        candidates.push(path.join(top, sub.name, "plugins", "pig-ravity"));
      }
    } catch {
      // ignore unreadable dirs
    }
  }
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, "plugin.json"))) return candidate;
  }
  return null;
}

function deepMergeDefaults(defaults, user) {
  if (user === null || user === undefined) return defaults;
  if (typeof user !== "object" || Array.isArray(user)) return user;
  const out = { ...defaults };
  for (const [key, value] of Object.entries(user)) {
    const base = defaults && typeof defaults === "object" ? defaults[key] : undefined;
    if (
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      base !== null &&
      typeof base === "object" &&
      !Array.isArray(base)
    ) {
      out[key] = deepMergeDefaults(base, value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

/** Existing user config object, falling back to {} when missing or unreadable. */
function readUserConfig(destConfig) {
  const parsed = readJsonSafeSync(destConfig);
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
}

/** Shared merge-and-write path used by both the scripted and inline branches. */
function mergeConfigInto({ srcConfig, destConfig, mergeFn }) {
  const defaults = JSON.parse(fs.readFileSync(srcConfig, "utf8"));
  const merged = mergeFn(defaults, readUserConfig(destConfig));
  writeJsonAtomicSync(destConfig, merged);
}

/**
 * Commit SHA recorded for an applied update: explicit argument first, then the
 * cached latest commit for the same source. Never falls back to the previous
 * local commit (which would re-trigger updates forever).
 */
function resolveUpdateCommit({ latestCommit = "", stateRoot = "", sourceId = "github" } = {}) {
  const explicit = typeof latestCommit === "string" ? latestCommit.trim().slice(0, 7) : "";
  if (explicit) return explicit;
  const cached = readCacheFile(getCachePath(stateRoot));
  if (cached && cached.source === sourceId && typeof cached.latestCommit === "string") {
    return cached.latestCommit.trim().slice(0, 7);
  }
  return "";
}

async function mergePluginConfig({ sourcePluginDir, archiveRoot, pluginRoot, logger }) {
  const srcConfig = path.join(sourcePluginDir, "config.json");
  const destConfig = path.join(pluginRoot, "config.json");
  if (!fs.existsSync(srcConfig)) return { merged: false };

  // GitHub tarballs ship scripts/merge-config.mjs at the repo root, while a
  // standalone plugin install keeps it next to the plugin files.
  const mergeScriptCandidates = [
    path.join(archiveRoot, "scripts", "merge-config.mjs"),
    path.join(sourcePluginDir, "scripts", "merge-config.mjs"),
  ];
  for (const candidate of mergeScriptCandidates) {
    if (!fs.existsSync(candidate)) continue;
    try {
      const mod = await import(pathToFileURL(candidate).href);
      if (typeof mod.mergeConfigFiles === "function") {
        mod.mergeConfigFiles(srcConfig, destConfig);
        return { merged: true, via: "script" };
      }
      if (typeof mod.deepMergeDefaults === "function") {
        mergeConfigInto({ srcConfig, destConfig, mergeFn: mod.deepMergeDefaults });
        return { merged: true, via: "script-deep" };
      }
    } catch (err) {
      logger?.warn?.("update.merge_config_script_failed", {
        error: err?.message || String(err),
      });
    }
  }

  try {
    mergeConfigInto({ srcConfig, destConfig, mergeFn: deepMergeDefaults });
    return { merged: true, via: "inline" };
  } catch (err) {
    logger?.warn?.("update.merge_config_failed", {
      error: err?.message || String(err),
    });
    return { merged: false };
  }
}

function runNpmCi(serverDir, timeoutMs = 180000) {
  const isWin = process.platform === "win32";
  try {
    const res = spawnSync(
      isWin ? "npm.cmd" : "npm",
      ["ci", "--omit=dev", "--no-audit", "--no-fund"],
      {
        cwd: serverDir,
        encoding: "utf8",
        timeout: timeoutMs,
        windowsHide: true,
        shell: isWin,
        maxBuffer: 16 * 1024 * 1024,
      }
    );
    if (res.error) return { ok: false, error: res.error.message };
    if (res.status !== 0) {
      const detail = `${res.stderr || ""}${res.stdout || ""}`.trim().slice(0, 500);
      return { ok: false, error: detail || `npm ci exited with ${res.status}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

function triggerMcpRefreshBestEffort(logger) {
  const address = String(process.env.ANTIGRAVITY_LS_ADDRESS || "").trim();
  const csrf = String(process.env.ANTIGRAVITY_CSRF_TOKEN || "").trim();
  if (!address || !csrf) return false;
  if (typeof globalThis.fetch !== "function") return false;
  const run = async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    timer.unref();
    try {
      const base = /^https?:\/\//i.test(address) ? address : `http://${address}`;
      const url = `${base.replace(/\/+$/, "")}/RefreshMcpServers`;
      await globalThis.fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrf,
          "x-codeium-csrf-token": csrf,
        },
        body: JSON.stringify({
          mcpServerName: "pig-ravity_pig-ravity",
          serverName: "pig-ravity_pig-ravity",
        }),
        signal: controller.signal,
      });
    } catch (err) {
      logger?.warn?.("update.mcp_refresh_failed", {
        error: err?.message || String(err),
      });
    } finally {
      clearTimeout(timer);
    }
  };
  run().catch(() => {});
  return true;
}

function sourceIdOf(source) {
  return typeof source?.id === "string" && source.id ? source.id : "github";
}

export async function applyPluginUpdate({
  pluginRoot,
  stateRoot,
  source = GITHUB_UPDATE_SOURCE,
  latestVersion = "",
  latestCommit = "",
  fetchImpl,
  extractTarImpl,
  logger,
  allowInRepo = false,
  timeoutMs = 30000,
} = {}) {
  const rootStr = typeof pluginRoot === "string" ? pluginRoot.trim() : "";
  if (!rootStr) return { ok: false, error: "pluginRoot is required" };
  const resolvedPluginRoot = path.resolve(rootStr);
  const resolvedStateRoot =
    typeof stateRoot === "string" && stateRoot.trim()
      ? path.resolve(stateRoot)
      : path.join(resolvedPluginRoot, "state");
  const sourceId = sourceIdOf(source);

  if (!allowInRepo) {
    const gitRoot = findGitRoot(resolvedPluginRoot);
    if (gitRoot) {
      return {
        ok: false,
        skipped: "dev_repo",
        error: "refusing to overwrite source repository",
      };
    }
  }

  if (!source || typeof source.tarballUrl !== "string" || !source.tarballUrl) {
    return { ok: false, error: "update source is missing tarballUrl" };
  }

  const lockKey =
    process.platform === "win32"
      ? resolvedStateRoot.toLowerCase()
      : resolvedStateRoot;
  if (inProcessUpdates.has(lockKey)) {
    return { ok: false, skipped: "locked", error: "update already in progress" };
  }

  const lockPath = path.join(resolvedStateRoot, "update.lock");
  let lockAcquired = false;
  let tmpDir = null;
  let result;

  inProcessUpdates.add(lockKey);
  try {
    const lock = acquireLockWithStaleRecovery(lockPath);
    if (!lock.acquired) {
      return {
        ok: false,
        skipped: "locked",
        error: lock.reason || "update already in progress",
      };
    }
    lockAcquired = true;

    const local = readLocalInstallInfo(resolvedPluginRoot);
    const updatedFrom = local.currentVersion || "";

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pig-ravity-upd-"));
    const archivePath = path.join(tmpDir, "archive.tar.gz");
    const extractDir = path.join(tmpDir, "extract");
    const resolvedTimeout = sanitizeTimeout(timeoutMs, 30000);
    const fetchOpts = typeof fetchImpl === "function" ? { fetchImpl } : {};

    await downloadFileWithProxy(source.tarballUrl, archivePath, {
      timeoutMs: resolvedTimeout,
      ...fetchOpts,
    });

    const extractFn = typeof extractTarImpl === "function" ? extractTarImpl : defaultExtractTar;
    await extractFn({ archivePath, extractDir, timeoutMs: resolvedTimeout });

    const sourcePluginDir = findExtractedPluginDir(extractDir);
    if (!sourcePluginDir) {
      throw new Error("extracted archive does not contain plugins/pig-ravity/plugin.json");
    }
    let newPluginJson;
    try {
      newPluginJson = JSON.parse(
        fs.readFileSync(path.join(sourcePluginDir, "plugin.json"), "utf8")
      );
    } catch (err) {
      throw new Error(`invalid plugin.json in archive: ${err?.message || String(err)}`);
    }
    const newVersion =
      typeof newPluginJson?.version === "string" && newPluginJson.version.trim()
        ? newPluginJson.version.trim()
        : String(latestVersion || "").trim();
    if (!newVersion) throw new Error("archive plugin.json missing version");

    const destServerDir = path.join(resolvedPluginRoot, "server");
    const oldLockHash = sha256File(path.join(destServerDir, "package-lock.json"));

    for (const rel of FIXED_PLUGIN_FILES) {
      const src = path.join(sourcePluginDir, rel);
      if (!fs.existsSync(src)) continue;
      copyFileAtomic(src, path.join(resolvedPluginRoot, rel));
    }
    const srcServerDir = path.join(sourcePluginDir, "server");
    if (fs.existsSync(srcServerDir)) {
      for (const entry of fs.readdirSync(srcServerDir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        if (!SERVER_COPY_EXTS.has(path.extname(entry.name).toLowerCase())) continue;
        copyFileAtomic(
          path.join(srcServerDir, entry.name),
          path.join(destServerDir, entry.name)
        );
      }
    }
    for (const obsolete of ["usage.mjs", "usage-app.html", "repo-map.mjs"]) {
      if (!fs.existsSync(path.join(srcServerDir, obsolete))) {
        fs.rmSync(path.join(destServerDir, obsolete), { force: true });
      }
    }

    const newLockHash = sha256File(path.join(destServerDir, "package-lock.json"));
    const commit = resolveUpdateCommit({
      latestCommit,
      stateRoot: resolvedStateRoot,
      sourceId,
    });
    let depsUpdated = false;
    if (newLockHash && newLockHash !== oldLockHash) {
      const npmRes = runNpmCi(destServerDir);
      if (!npmRes.ok) {
        logger?.warn?.("update.npm_ci_failed", { error: npmRes.error });
        return {
          ok: false,
          updatedFrom,
          updatedTo: newVersion,
          commit,
          depsUpdated: false,
          error: npmRes.error || "npm ci failed",
        };
      }
      depsUpdated = true;
    }

    const archiveRoot = path.resolve(sourcePluginDir, "..", "..");
    const cfgMerge = await mergePluginConfig({
      sourcePluginDir,
      archiveRoot,
      pluginRoot: resolvedPluginRoot,
      logger,
    });

    const installedAt = new Date().toISOString();
    const metaPath = path.join(resolvedPluginRoot, "install-meta.json");
    const prevMeta = readJsonSafeSync(metaPath);
    const metaBase =
      prevMeta && typeof prevMeta === "object" && !Array.isArray(prevMeta) ? prevMeta : {};
    writeJsonAtomic(metaPath, {
      ...metaBase,
      version: newVersion,
      commit,
      source: sourceId,
      installedAt,
    });

    const nowIso = new Date().toISOString();
    writeCacheFileAtomic(getCachePath(resolvedStateRoot), {
      currentVersion: newVersion,
      latestVersion: newVersion,
      currentCommit: commit,
      latestCommit: commit,
      hasUpdate: false,
      source: sourceId,
      checkedAt: nowIso,
      checkedAtMs: Date.now(),
      releaseUrl: typeof source?.releaseUrl === "string" ? source.releaseUrl : null,
      updateCommand: getUpdateCommand(),
      autoUpdated: false,
      updatedTo: newVersion,
      restartRequired: true,
      justUpdatedAt: nowIso,
      error: null,
    });

    const hotReloaded = triggerMcpRefreshBestEffort(logger);

    result = {
      ok: true,
      updatedFrom,
      updatedTo: newVersion,
      commit,
      depsUpdated,
      hotReloaded,
    };
    if (cfgMerge?.merged) result.configMerged = true;
  } catch (err) {
    result = { ok: false, error: err?.message || String(err) };
  } finally {
    if (tmpDir) {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore temp cleanup failure
      }
    }
    if (lockAcquired) {
      try {
        fs.unlinkSync(lockPath);
      } catch {
        // ignore lock cleanup failure
      }
    }
    inProcessUpdates.delete(lockKey);
  }

  return result;
}

async function runAutoUpdate({
  result,
  pluginRoot,
  stateRoot,
  source,
  latestVersion,
  latestCommit,
  fetchImpl,
  logger,
  allowInRepo,
  timeoutMs,
}) {
  try {
    const applied = await applyPluginUpdate({
      pluginRoot,
      stateRoot,
      source,
      latestVersion,
      latestCommit: latestCommit || "",
      fetchImpl,
      logger,
      allowInRepo,
      timeoutMs: Math.max(sanitizeTimeout(timeoutMs, 6000), 30000),
    });
    if (applied?.ok) {
      result.autoUpdated = true;
      result.updatedTo = applied.updatedTo || latestVersion;
      result.restartRequired = true;
      result.hasUpdate = false;
    } else if (applied?.skipped) {
      result.autoUpdateSkipped = applied.skipped;
    } else if (applied && applied.ok === false) {
      result.autoUpdateError = applied.error || "auto update failed";
    }
  } catch (err) {
    result.autoUpdateError = err?.message || String(err);
  }
  return result;
}

function isRemoteCommitAncestorOfLocal(sourceRepoDir, remoteCommit, localCommit) {
  if (!sourceRepoDir || !remoteCommit || !localCommit) return false;
  if (!fs.existsSync(sourceRepoDir)) return false;
  const res = spawnSync(
    "git",
    ["-C", sourceRepoDir, "merge-base", "--is-ancestor", remoteCommit, localCommit],
    { encoding: "utf8", timeout: 3000, windowsHide: true }
  );
  return !res.error && res.status === 0;
}

export async function checkForPluginUpdate({
  pluginRoot,
  stateRoot,
  force = false,
  source = GITHUB_UPDATE_SOURCE,
  fetchImpl,
  nowMs = Date.now(),
  timeoutMs = 6000,
  autoUpdate = false,
  logger,
  allowInRepo = false,
} = {}) {
  const local = readLocalInstallInfo(pluginRoot);
  const cachePath = getCachePath(stateRoot);
  const localCommit = local.currentCommit || "";
  const sourceId = sourceIdOf(source);
  const customFetch = typeof fetchImpl === "function" ? fetchImpl : undefined;

  const baseResult = {
    currentVersion: local.currentVersion,
    latestVersion: null,
    currentCommit: localCommit,
    latestCommit: null,
    hasUpdate: false,
    source: sourceId,
    checkedAt: new Date(nowMs).toISOString(),
    releaseUrl: typeof source?.releaseUrl === "string" ? source.releaseUrl : null,
    updateCommand: getUpdateCommand(),
    autoUpdated: false,
    updatedTo: null,
    restartRequired: false,
    error: null,
  };

  if (!force) {
    const cached = readCacheFile(cachePath);
    const backingOff = isBackingOff(cachePath, nowMs);
    if (isCacheFresh(cached, local, sourceId, nowMs)) {
      if (autoUpdate === true && cached.hasUpdate === true && !backingOff) {
        const cachedResult = {
          ...baseResult,
          latestVersion: cached.latestVersion ?? null,
          latestCommit: cached.latestCommit || "",
          hasUpdate: true,
          source: sourceId,
          checkedAt: new Date(nowMs).toISOString(),
          releaseUrl:
            typeof cached.releaseUrl === "string" ? cached.releaseUrl : baseResult.releaseUrl,
          updateCommand: getUpdateCommand(),
          error: null,
        };
        await runAutoUpdate({
          result: cachedResult,
          pluginRoot,
          stateRoot,
          source,
          latestVersion: cachedResult.latestVersion || "",
          latestCommit: cachedResult.latestCommit || "",
          fetchImpl: customFetch,
          logger,
          allowInRepo,
          timeoutMs,
        });
        if (cachedResult.autoUpdated) clearCheckFailure(cachePath);
        else markCheckFailure(cachePath, nowMs);
        return { ...cachedResult, cached: true };
      }
      const { checkedAtMs: _checkedAtMs, ...rest } = cached;
      return { ...baseResult, ...rest, cached: true };
    }
    if (backingOff) {
      const cachedView = cached && typeof cached === "object" ? cached : null;
      return {
        ...baseResult,
        latestVersion: cachedView?.latestVersion ?? null,
        latestCommit: cachedView?.latestCommit ?? null,
        hasUpdate: Boolean(cachedView?.hasUpdate),
        error: "update check failed recently; retry later",
        cached: Boolean(cachedView),
      };
    }
  }

  if (!customFetch && typeof globalThis.fetch !== "function") {
    return {
      ...baseResult,
      error: "fetch is not available in this runtime",
      cached: false,
    };
  }

  const fetchOpts = customFetch ? { fetchImpl: customFetch } : {};

  let latestVersion = "";
  try {
    const rawJson = await fetchTextWithProxy(source.pluginJsonUrl, {
      timeoutMs,
      ...fetchOpts,
    });
    const pluginJson = JSON.parse(rawJson);
    const remoteVersion =
      typeof pluginJson?.version === "string" ? pluginJson.version.trim() : "";
    if (!remoteVersion) throw new Error("remote plugin.json missing version");
    latestVersion = remoteVersion;
  } catch (err) {
    markCheckFailure(cachePath, nowMs);
    return {
      ...baseResult,
      error: err?.message || String(err),
      cached: false,
    };
  }

  let latestCommit = "";
  if (typeof source?.commitApiUrl === "string" && source.commitApiUrl) {
    try {
      const rawCommit = await fetchTextWithProxy(source.commitApiUrl, {
        timeoutMs,
        ...fetchOpts,
      });
      latestCommit = extractRemoteCommit(JSON.parse(rawCommit));
    } catch {
      latestCommit = "";
    }
  }

  let hasUpdate = false;
  if (local.currentVersion) {
    const cmp = compareSemver(latestVersion, local.currentVersion);
    if (cmp > 0) {
      hasUpdate = true;
    } else if (cmp === 0) {
      const localCommit7 = localCommit.slice(0, 7);
      const remoteCommit7 = (latestCommit || "").slice(0, 7);
      if (
        localCommit7 &&
        remoteCommit7 &&
        localCommit7 !== remoteCommit7 &&
        !isRemoteCommitAncestorOfLocal(local.sourceRepoDir, remoteCommit7, localCommit7)
      ) {
        hasUpdate = true;
      }
    }
  } else if (
    localCommit &&
    latestCommit &&
    localCommit.slice(0, 7) !== latestCommit.slice(0, 7) &&
    !isRemoteCommitAncestorOfLocal(
      local.sourceRepoDir,
      latestCommit.slice(0, 7),
      localCommit.slice(0, 7)
    )
  ) {
    hasUpdate = true;
  }

  const result = {
    ...baseResult,
    latestVersion,
    latestCommit: latestCommit || "",
    hasUpdate,
    source: sourceId,
    checkedAt: new Date(nowMs).toISOString(),
    updateCommand: getUpdateCommand(),
    error: null,
  };

  clearCheckFailure(cachePath);

  if (hasUpdate && autoUpdate === true) {
    await runAutoUpdate({
      result,
      pluginRoot,
      stateRoot,
      source,
      latestVersion,
      latestCommit: latestCommit || "",
      fetchImpl: customFetch,
      logger,
      allowInRepo,
      timeoutMs,
    });
  }

  if (!result.autoUpdated) {
    writeCacheFileAtomic(cachePath, {
      ...result,
      checkedAtMs: nowMs,
    });
  }

  return { ...result, cached: false };
}

export function getCachedUpdateStatus({ pluginRoot, stateRoot } = {}) {
  const cachePath = getCachePath(stateRoot);
  const cached = readCacheFile(cachePath);
  if (!cached) return null;
  try {
    const local = readLocalInstallInfo(pluginRoot);
    const stale = !isCacheFresh(cached, local, cached.source, Date.now());
    const { checkedAtMs: _checkedAtMs, ...rest } = cached;
    return { ...rest, cached: true, stale };
  } catch {
    return null;
  }
}
