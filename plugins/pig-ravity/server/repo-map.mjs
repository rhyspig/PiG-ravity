import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  ensureProjectDataDir,
  getProjectDataDir,
  resolveProjectDataRoot,
} from "./projects.mjs";
import { isPlainObject, makeTmpPath, readJsonSafeSync, writeJsonAtomicSync } from "./fs-utils.mjs";

const execFileAsync = promisify(execFile);

export const PARSER_VERSION = 2;
const LOCK_FILES = new Set(["package-lock.json", "pnpm-lock.yaml", "yarn.lock"]);

const DEFAULT_IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  "target",
  ".next",
  ".nuxt",
  ".svelte-kit",
  "__pycache__",
  ".venv",
  "venv",
  "vendor",
  ".idea",
  ".vscode",
  ".pig-ravity",
  ".dsh-exec",
  "coverage",
  ".turbo",
  ".cache",
]);

const SKIPPED_EXTS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".svg", ".bmp",
  ".mp3", ".mp4", ".wav", ".webm", ".avi", ".mov",
  ".zip", ".tar", ".gz", ".7z", ".rar", ".jar", ".war", ".wasm",
  ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
  ".exe", ".dll", ".so", ".dylib", ".bin", ".pdb", ".map",
  ".ttf", ".otf", ".woff", ".woff2", ".eot",
  ".lock",
]);

const JS_EXTS = new Set([
  ".ts", ".tsx", ".mts", ".cts",
  ".js", ".jsx", ".mjs", ".cjs",
  ".vue", ".svelte",
]);

const CODE_EXTS = new Set([
  ...JS_EXTS,
  ".py", ".go", ".rs", ".java", ".kt", ".cs",
  ".c", ".h", ".cpp", ".hpp", ".rb", ".php",
]);

const MAX_FILE_BYTES = 256 * 1024;
const MAX_FILES_WALK = 2000;

function globToRegex(pattern) {
  let p = pattern.trim().replaceAll("\\", "/");
  if (p.endsWith("/")) p = p.slice(0, -1);
  const anchored = p.startsWith("/");
  if (anchored) p = p.slice(1);

  const escaped = p
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "__GLOBSTAR__")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .replace(/__GLOBSTAR__/g, ".*");

  const prefix = anchored ? "^" : "(?:^|/)";
  const suffix = "(?:/|$)";
  return new RegExp(`${prefix}${escaped}${suffix}`, "i");
}

async function loadGitIgnoreRules(rootDir) {
  const ignorePath = path.join(rootDir, ".gitignore");
  try {
    const lines = (await fs.promises.readFile(ignorePath, "utf8")).split(/\r?\n/);
    const rules = [];
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const negated = line.startsWith("!");
      const body = negated ? line.slice(1).trim() : line;
      if (!body) continue;
      rules.push({ negated, regex: globToRegex(body) });
    }
    return rules;
  } catch {
    return [];
  }
}

function isIgnoredByGitIgnore(relPath, rules) {
  if (rules.length === 0) return false;
  let ignored = false;
  for (const r of rules) {
    if (r.regex.test(relPath)) {
      ignored = !r.negated;
    }
  }
  return ignored;
}

export function extractSymbolsFromSource(relPath, content) {
  const ext = path.extname(relPath).toLowerCase();
  if (!CODE_EXTS.has(ext)) return [];

  let text = content;
  if (ext === ".vue" || ext === ".svelte") {
    // Merge every <script> block (SFCs may carry both <script> and <script setup>).
    const blocks = [];
    for (const m of content.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)) {
      blocks.push(m[1]);
    }
    if (blocks.length === 0) return [];
    text = blocks.join("\n");
  }

  const symbols = [];
  const seen = new Set();
  const push = (label) => {
    if (!label || seen.has(label) || symbols.length >= 24) return;
    seen.add(label);
    symbols.push(label);
  };

  const scan = (re, fn) => {
    for (const m of text.matchAll(re)) fn(m);
  };
  const kindOf = (raw) => (raw === "function" ? "fn" : raw);

  if (JS_EXTS.has(ext)) {
    scan(
      /^[ \t]*export\s+(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(function|class|interface|type|enum|const|let)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm,
      (m) => push(`${kindOf(m[1])} ${m[2]}`)
    );
    if (symbols.length === 0) {
      scan(
        /^(?:async\s+)?(function|class|interface|type)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm,
        (m) => push(`${kindOf(m[1])} ${m[2]}`)
      );
    }
  } else if (ext === ".py") {
    scan(/^(?:async\s+)?(class|def)\s+([A-Za-z_][A-Za-z0-9_]*)/gm, (m) => {
      if (m[2].startsWith("_") && !m[2].startsWith("__init__")) return;
      push(`${m[1]} ${m[2]}`);
    });
  } else if (ext === ".go") {
    scan(/^type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(struct|interface)\b/gm, (m) =>
      push(`${m[2]} ${m[1]}`)
    );
    scan(/^func\s+(?:\([^)]*\)\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/gm, (m) => push(`fn ${m[1]}`));
  } else if (ext === ".rs") {
    scan(
      /^[ \t]*pub(?:\([^)]*\))?\s+(?:async\s+)?(fn|struct|enum|trait|mod|type)\s+([A-Za-z_][A-Za-z0-9_]*)/gm,
      (m) => push(`${m[1]} ${m[2]}`)
    );
  } else if ([".java", ".kt", ".cs"].includes(ext)) {
    scan(
      /^[ \t]*(?:public|internal|export)\s+(?:static\s+|final\s+|abstract\s+|sealed\s+|data\s+)*(class|interface|enum|record|struct)\s+([A-Za-z_][A-Za-z0-9_]*)/gm,
      (m) => push(`${m[1]} ${m[2]}`)
    );
  }

  return symbols;
}

function isFilteredOut(rel, basename) {
  // Only directory segments are checked so plain files named e.g. "build" survive.
  const dirParts = rel.split("/").slice(0, -1);
  for (const seg of dirParts) {
    if (DEFAULT_IGNORED_DIRS.has(seg)) return true;
  }
  const ext = path.extname(basename).toLowerCase();
  if (SKIPPED_EXTS.has(ext)) return true;
  if (LOCK_FILES.has(basename)) return true;
  return false;
}

async function listFilesWithGit(rootDir, relSubdir) {
  const args = ["ls-files", "-z", "--cached", "--others", "--exclude-standard"];
  if (relSubdir) args.push("--", relSubdir);
  const { stdout } = await execFileAsync("git", args, {
    cwd: rootDir,
    maxBuffer: 32 * 1024 * 1024,
    timeout: 10000,
    windowsHide: true,
  });
  const out = [];
  for (const item of String(stdout).split("\0")) {
    if (!item) continue;
    const rel = item.replaceAll("\\", "/");
    if (rel.startsWith("../") || path.isAbsolute(rel)) continue;
    const basename = path.posix.basename(rel);
    if (isFilteredOut(rel, basename)) continue;
    out.push({ full: path.join(rootDir, rel), rel });
  }
  return out;
}

async function walkFilesAsync(rootDir, scanRoot, gitIgnoreRules) {
  const files = [];
  let truncatedWalk = false;

  async function walk(dir) {
    let entries = [];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (files.length >= MAX_FILES_WALK) {
        truncatedWalk = true;
        return;
      }
      const full = path.join(dir, entry.name);
      const rel = path.relative(rootDir, full).replaceAll("\\", "/");

      if (entry.isDirectory()) {
        if (DEFAULT_IGNORED_DIRS.has(entry.name)) continue;
        if (isIgnoredByGitIgnore(rel + "/", gitIgnoreRules)) continue;
        await walk(full);
      } else if (entry.isFile()) {
        if (isFilteredOut(rel, entry.name)) continue;
        if (isIgnoredByGitIgnore(rel, gitIgnoreRules)) continue;
        files.push({ full, rel });
      }
    }
  }

  await walk(scanRoot);
  return { files, truncatedWalk };
}

async function writeFileAtomic(filePath, content) {
  const tmpPath = makeTmpPath(filePath);
  try {
    await fs.promises.writeFile(tmpPath, content, "utf8");
    await fs.promises.rename(tmpPath, filePath);
  } catch (err) {
    await fs.promises.rm(tmpPath, { force: true });
    throw err;
  }
}

function normalizeSubdirPrefix(subdir) {
  if (typeof subdir !== "string") return "";
  const cleaned = subdir
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\.?\/+/, "")
    .replace(/\/+$/, "");
  // "." resolves to the scan root itself, not a real sub-path.
  return cleaned === "." ? "" : cleaned;
}

function isInsideBaseDir(baseDir, targetDir) {
  const rel = path.relative(baseDir, targetDir);
  return (
    Boolean(rel) &&
    rel !== ".." &&
    !rel.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(rel)
  );
}

function loadRepoMapCacheState(cwd, { subdir = "", antigravityProjectsDir } = {}) {
  const rootDir = path.resolve(typeof cwd === "string" && cwd.trim() ? cwd : ".");
  const { projectRoot } = resolveProjectDataRoot(rootDir, { antigravityProjectsDir });
  const cacheDir = getProjectDataDir(projectRoot);
  const cacheJsonPath = path.join(cacheDir, "repo-map.json");
  const cacheTxtPath = path.join(cacheDir, "repo-map.txt");
  const statePath = path.join(cacheDir, "repo-map-state.json");
  const stateObj = readJsonSafeSync(statePath);
  const skipped = Boolean(stateObj?.skipped === true);
  // Shared .pig-ravity cache is keyed relative to projectRoot so scans from
  // nested cwds never collide with (or prune) the main project's keys.
  const relFromProjectPrefix = isInsideBaseDir(projectRoot, rootDir)
    ? normalizeSubdirPrefix(path.relative(projectRoot, rootDir))
    : "";
  const keyPrefix = relFromProjectPrefix ? `${relFromProjectPrefix}/` : "";
  const normalizedSubdir = normalizeSubdirPrefix(subdir);
  const prefix = normalizedSubdir
    ? `${keyPrefix}${normalizedSubdir}`
    : relFromProjectPrefix;

  const parsed = readJsonSafeSync(cacheJsonPath);
  const cache =
    isPlainObject(parsed) &&
    parsed.parserVersion === PARSER_VERSION &&
    isPlainObject(parsed.files)
      ? parsed
      : null;

  return {
    rootDir,
    projectRoot,
    cacheDir,
    cacheJsonPath,
    cacheTxtPath,
    statePath,
    skipped,
    prefix,
    keyPrefix,
    cache,
  };
}

function buildRepoMapCacheInfo({ cacheDir, cacheJsonPath, cacheTxtPath, prefix, cache, skipped }) {
  const base = {
    exists: false,
    empty: true,
    skipped: Boolean(skipped),
    cacheDir,
    cacheJsonPath,
    cacheTxtPath,
    fileCount: 0,
    updatedAt: null,
  };
  if (!cache) return base;

  const allKeys = Object.keys(cache.files);
  if (allKeys.length === 0) {
    return {
      ...base,
      exists: true,
      empty: true,
      updatedAt: typeof cache.updatedAt === "string" ? cache.updatedAt : null,
    };
  }

  const scopedKeys = prefix
    ? allKeys.filter((k) => k === prefix || k.startsWith(`${prefix}/`))
    : allKeys;
  const updatedAt = typeof cache.updatedAt === "string" ? cache.updatedAt : null;

  return {
    exists: true,
    empty: scopedKeys.length === 0,
    skipped: Boolean(skipped),
    cacheDir,
    cacheJsonPath,
    cacheTxtPath,
    fileCount: scopedKeys.length,
    updatedAt,
  };
}

export function checkRepoMapCache({ cwd, subdir = "", antigravityProjectsDir } = {}) {
  return buildRepoMapCacheInfo(
    loadRepoMapCacheState(cwd, { subdir, antigravityProjectsDir })
  );
}

export async function generateRepoMap({
  cwd,
  subdir = "",
  maxLines = 250,
  refresh = false,
  generate = false,
  skip = false,
  stateRoot,
  antigravityProjectsDir,
}) {
  const startedAt = Date.now();
  const rootDir = path.resolve(cwd);
  try {
    await fs.promises.access(rootDir);
  } catch {
    throw new Error(`cwd does not exist: ${rootDir}`);
  }

  const hasSubdir = Boolean(subdir && subdir.trim());
  const scanRoot = hasSubdir ? path.resolve(rootDir, subdir.trim()) : rootDir;
  const relScan = path.relative(rootDir, scanRoot);
  if (
    relScan === ".." ||
    relScan.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relScan)
  ) {
    throw new Error(`subdir resolves outside cwd: ${subdir}`);
  }
  try {
    await fs.promises.access(scanRoot);
  } catch {
    throw new Error(`subdir does not exist: ${scanRoot}`);
  }

  const normalizedRelScan = normalizeSubdirPrefix(relScan);
  const subdirPrefix = normalizedRelScan ? `${normalizedRelScan}/` : "";
  const cacheState = loadRepoMapCacheState(rootDir, {
    subdir: normalizedRelScan,
    antigravityProjectsDir,
  });
  const cacheInfo = buildRepoMapCacheInfo(cacheState);
  const emptyLabel = `${rootDir.replaceAll("\\", "/")}${subdir ? ` / ${subdir}` : ""}`;
  const emptyCacheJson = cacheInfo.cacheJsonPath.replaceAll("\\", "/");
  if (skip && !generate && !refresh) {
    ensureProjectDataDir(cacheState.projectRoot);
    writeJsonAtomicSync(cacheState.statePath, {
      skipped: true,
      updatedAt: new Date().toISOString(),
    });
    const elapsedMs = Date.now() - startedAt;
    return {
      text: [
        `# Repo Map (${emptyLabel})`,
        "status=SKIPPED",
        `cache=${emptyCacheJson}`,
        "hint=已记录本项目跳过索引，后续 pig_run 不再重复询问。",
        "",
      ].join("\n"),
      stats: {
        empty: true,
        generated: false,
        skipped: true,
        totalFiles: 0,
        shownLines: 0,
        parsedCount: 0,
        cacheHits: 0,
        elapsedMs,
        cachePath: emptyCacheJson,
      },
    };
  }
  if (!generate && !refresh && cacheInfo.empty) {
    const elapsedMs = Date.now() - startedAt;
    if (cacheInfo.skipped === true) {
      return {
        text: [
          `# Repo Map (${emptyLabel})`,
          "status=SKIPPED",
          `cache=${emptyCacheJson}`,
          "hint=用户已拒绝建立本项目索引，不再重复询问。",
          "",
        ].join("\n"),
        stats: {
          empty: true,
          generated: false,
          skipped: true,
          totalFiles: 0,
          shownLines: 0,
          parsedCount: 0,
          cacheHits: 0,
          elapsedMs,
          cachePath: emptyCacheJson,
        },
      };
    }
    return {
      text: [
        `# Repo Map (${emptyLabel})`,
        "status=EMPTY",
        "action_required=ASK_USER_VIA_ASK_QUESTION",
        `cache=${emptyCacheJson}`,
        "hint=项目 .pig-ravity 中尚未建立代码地图索引。不论项目大小，请立即调用 Antigravity 的 ask_question 工具向用户询问是否需要建立项目索引（选项示例：「(Recommended) 建立索引，后续增量加速」「暂不建立，直接继续任务」）；用户同意则传 generate: true 生成索引，用户拒绝则调用 pig_repo_map({ cwd, skip: true }) 记录本项目跳过，后续不再重复询问。",
        "",
      ].join("\n"),
      stats: {
        empty: true,
        generated: false,
        skipped: false,
        totalFiles: 0,
        shownLines: 0,
        parsedCount: 0,
        cacheHits: 0,
        elapsedMs,
        cachePath: emptyCacheJson,
      },
    };
  }

  const { cacheDir, cacheJsonPath, cacheTxtPath, keyPrefix } = cacheState;
  // Cache-key namespace owned by this scan (empty means the whole cache).
  const scanPrefix = `${keyPrefix}${subdirPrefix}`;
  ensureProjectDataDir(cacheState.projectRoot);

  let prevCache = {};
  if (!refresh && cacheState.cache) {
    prevCache = cacheState.cache.files;
  }

  let files = [];
  let truncatedWalk = false;
  try {
    files = await listFilesWithGit(rootDir, normalizedRelScan);
    if (files.length > MAX_FILES_WALK) {
      files = files.slice(0, MAX_FILES_WALK);
      truncatedWalk = true;
    }
  } catch {
    const gitIgnoreRules = await loadGitIgnoreRules(rootDir);
    const walked = await walkFilesAsync(rootDir, scanRoot, gitIgnoreRules);
    files = walked.files;
    truncatedWalk = walked.truncatedWalk;
  }

  const nextCache = { ...prevCache };
  let cacheHits = 0;
  let parsedCount = 0;
  const outputLines = [];
  // Only files that still exist on disk are considered live for pruning.
  const liveSet = new Set();

  for (const { full, rel } of files) {
    let st;
    try {
      st = await fs.promises.stat(full);
    } catch {
      continue;
    }

    const cacheKey = `${keyPrefix}${rel}`;
    liveSet.add(cacheKey);
    const prev = prevCache[cacheKey];
    let symbols = [];
    if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size && Array.isArray(prev.symbols)) {
      symbols = prev.symbols;
      cacheHits += 1;
    } else {
      if (st.size <= MAX_FILE_BYTES && CODE_EXTS.has(path.extname(rel).toLowerCase())) {
        try {
          const content = await fs.promises.readFile(full, "utf8");
          symbols = extractSymbolsFromSource(rel, content);
        } catch {
          symbols = [];
        }
      }
      nextCache[cacheKey] = { mtimeMs: st.mtimeMs, size: st.size, symbols };
      parsedCount += 1;
    }

    outputLines.push(symbols.length > 0 ? `${rel} | ${symbols.join(", ")}` : rel);
  }

  // Prune deleted keys: a scan scoped to a subdir/subproject prunes only its own prefix.
  if (scanPrefix) {
    for (const key of Object.keys(nextCache)) {
      if (key.startsWith(scanPrefix) && !liveSet.has(key)) delete nextCache[key];
    }
  } else {
    for (const key of Object.keys(nextCache)) {
      if (!liveSet.has(key)) delete nextCache[key];
    }
  }

  const limit = Math.max(20, Math.min(800, Number(maxLines) || 250));
  const clipped = outputLines.slice(0, limit);
  const elapsedMs = Date.now() - startedAt;

  const header = [
    `# Repo Map (${rootDir.replaceAll("\\", "/")}${subdir ? ` / ${subdir}` : ""})`,
    `files=${files.length} parsed=${parsedCount} cached=${cacheHits} elapsedMs=${elapsedMs}${truncatedWalk ? " (file limit reached)" : ""}${outputLines.length > limit ? ` (showing ${limit}/${outputLines.length})` : ""}`,
    "",
  ].join("\n");

  const mapText = header + clipped.join("\n") + "\n";

  let cacheSaved = false;
  try {
    await fs.promises.mkdir(cacheDir, { recursive: true });
    await writeFileAtomic(
      cacheJsonPath,
      JSON.stringify({ parserVersion: PARSER_VERSION, updatedAt: new Date().toISOString(), files: nextCache })
    );
    if (!hasSubdir) {
      await writeFileAtomic(cacheTxtPath, mapText);
    }
    cacheSaved = true;
  } catch {
    // best-effort cache save
  }

  if ((generate || refresh) && cacheState.statePath) {
    try {
      await fs.promises.rm(cacheState.statePath, { force: true });
    } catch {
      // best-effort skip-state cleanup
    }
  }

  return {
    text: mapText,
    stats: {
      empty: false,
      generated: true,
      totalFiles: files.length,
      shownLines: clipped.length,
      parsedCount,
      cacheHits,
      elapsedMs,
      cachePath: cacheTxtPath.replaceAll("\\", "/"),
      cacheSaved,
    },
  };
}
