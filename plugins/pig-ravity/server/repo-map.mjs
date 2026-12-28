import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  ensureProjectDataDir,
  getProjectDataDir,
  resolveProjectDataRoot,
} from "./projects.mjs";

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

const CODE_EXTS = new Set([
  ".ts", ".tsx", ".mts", ".cts",
  ".js", ".jsx", ".mjs", ".cjs",
  ".py", ".go", ".rs", ".java", ".kt", ".cs", ".vue", ".svelte",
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
      try {
        rules.push({ negated, regex: globToRegex(body) });
      } catch {
        // ignore invalid regex
      }
    }
    return rules;
  } catch {
    return [];
  }
}

function isIgnoredByGitIgnore(relPath, rules) {
  if (!rules || rules.length === 0) return false;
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
    const m = content.match(/<script[^>]*>([\s\S]*?)<\/script>/i);
    if (!m) return [];
    text = m[1];
  }

  const symbols = [];
  const seen = new Set();
  const push = (label) => {
    if (!label || seen.has(label) || symbols.length >= 24) return;
    seen.add(label);
    symbols.push(label);
  };

  if ([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".svelte"].includes(ext)) {
    const exportRe =
      /^[ \t]*export\s+(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(function|class|interface|type|enum|const|let)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm;
    let m;
    while ((m = exportRe.exec(text)) !== null) {
      const kind = m[1] === "function" ? "fn" : m[1];
      push(`${kind} ${m[2]}`);
    }
    if (symbols.length === 0) {
      const topRe = /^(?:async\s+)?(function|class|interface|type)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm;
      while ((m = topRe.exec(text)) !== null) {
        const kind = m[1] === "function" ? "fn" : m[1];
        push(`${kind} ${m[2]}`);
      }
    }
  } else if (ext === ".py") {
    const pyRe = /^(?:async\s+)?(class|def)\s+([A-Za-z_][A-Za-z0-9_]*)/gm;
    let m;
    while ((m = pyRe.exec(text)) !== null) {
      if (m[2].startsWith("_") && !m[2].startsWith("__init__")) continue;
      push(`${m[1]} ${m[2]}`);
    }
  } else if (ext === ".go") {
    const goTypeRe = /^type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(struct|interface)\b/gm;
    let m;
    while ((m = goTypeRe.exec(text)) !== null) push(`${m[2]} ${m[1]}`);
    const goFnRe = /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/gm;
    while ((m = goFnRe.exec(text)) !== null) push(`fn ${m[1]}`);
  } else if (ext === ".rs") {
    const rsRe = /^[ \t]*pub(?:\([^)]*\))?\s+(?:async\s+)?(fn|struct|enum|trait|mod|type)\s+([A-Za-z_][A-Za-z0-9_]*)/gm;
    let m;
    while ((m = rsRe.exec(text)) !== null) push(`${m[1]} ${m[2]}`);
  } else if ([".java", ".kt", ".cs"].includes(ext)) {
    const jvmRe = /^[ \t]*(?:public|internal|export)\s+(?:static\s+|final\s+|abstract\s+|sealed\s+|data\s+)*(class|interface|enum|record|struct)\s+([A-Za-z_][A-Za-z0-9_]*)/gm;
    let m;
    while ((m = jvmRe.exec(text)) !== null) push(`${m[1]} ${m[2]}`);
  }

  return symbols;
}

function isFilteredOut(rel, basename) {
  const parts = rel.split("/");
  for (const seg of parts) {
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
    if (files.length >= MAX_FILES_WALK) {
      truncatedWalk = true;
      return;
    }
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
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    await fs.promises.writeFile(tmpPath, content, "utf8");
    await fs.promises.rename(tmpPath, filePath);
  } catch (err) {
    try {
      await fs.promises.rm(tmpPath, { force: true });
    } catch {
      // ignore tmp cleanup failure
    }
    throw err;
  }
}

function normalizeSubdirPrefix(subdir) {
  if (typeof subdir !== "string") return "";
  return subdir
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\.?\/+/, "")
    .replace(/\/+$/, "");
}

function loadRepoMapCacheState(cwd, { subdir = "", antigravityProjectsDir } = {}) {
  const rootDir = path.resolve(typeof cwd === "string" && cwd.trim() ? cwd : ".");
  const { projectRoot } = resolveProjectDataRoot(rootDir, { antigravityProjectsDir });
  const cacheDir = getProjectDataDir(projectRoot);
  const cacheJsonPath = path.join(cacheDir, "repo-map.json");
  const cacheTxtPath = path.join(cacheDir, "repo-map.txt");
  const prefix = normalizeSubdirPrefix(subdir);

  let parsed = null;
  try {
    if (fs.existsSync(cacheJsonPath)) {
      parsed = JSON.parse(fs.readFileSync(cacheJsonPath, "utf8"));
    }
  } catch {
    parsed = null;
  }

  const cache =
    parsed &&
    typeof parsed === "object" &&
    parsed.parserVersion === PARSER_VERSION &&
    parsed.files &&
    typeof parsed.files === "object" &&
    !Array.isArray(parsed.files)
      ? parsed
      : null;

  return { rootDir, projectRoot, cacheDir, cacheJsonPath, cacheTxtPath, prefix, cache };
}

function buildRepoMapCacheInfo({ cacheDir, cacheJsonPath, cacheTxtPath, prefix, cache }) {
  const base = {
    exists: false,
    empty: true,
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
  if (relScan.startsWith("..") || path.isAbsolute(relScan)) {
    throw new Error(`subdir resolves outside cwd: ${subdir}`);
  }
  try {
    await fs.promises.access(scanRoot);
  } catch {
    throw new Error(`subdir does not exist: ${scanRoot}`);
  }

  const normalizedRelScan = normalizeSubdirPrefix(relScan);
  const subdirPrefix = hasSubdir && normalizedRelScan ? `${normalizedRelScan}/` : "";
  const cacheState = loadRepoMapCacheState(rootDir, { subdir, antigravityProjectsDir });
  const cacheInfo = buildRepoMapCacheInfo(cacheState);
  if (!generate && !refresh && cacheInfo.empty) {
    const elapsedMs = Date.now() - startedAt;
    const emptyLabel = `${rootDir.replaceAll("\\", "/")}${subdir ? ` / ${subdir}` : ""}`;
    const emptyCacheJson = cacheInfo.cacheJsonPath.replaceAll("\\", "/");
    return {
      text: [
        `# Repo Map (${emptyLabel})`,
        "status=EMPTY",
        `cache=${emptyCacheJson}`,
        "hint=项目 .pig-ravity 中尚未生成代码地图缓存。请由宿主模型结合当前任务复杂度自主决定是否需要生成；如需生成，请再次调用 pig_repo_map 并传入 generate: true。",
        "",
      ].join("\n"),
      stats: {
        empty: true,
        generated: false,
        totalFiles: 0,
        shownLines: 0,
        parsedCount: 0,
        cacheHits: 0,
        elapsedMs,
        cachePath: emptyCacheJson,
      },
    };
  }

  const { cacheDir, cacheJsonPath, cacheTxtPath } = cacheState;
  ensureProjectDataDir(cacheState.projectRoot);

  let prevCache = {};
  if (!refresh && cacheState.cache) {
    prevCache = cacheState.cache.files;
  }

  let files = [];
  let truncatedWalk = false;
  try {
    files = await listFilesWithGit(rootDir, hasSubdir ? subdirPrefix.replace(/\/$/, "") : "");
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

  for (const { full, rel } of files) {
    let st;
    try {
      st = await fs.promises.stat(full);
    } catch {
      continue;
    }

    const prev = prevCache[rel];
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
      nextCache[rel] = { mtimeMs: st.mtimeMs, size: st.size, symbols };
      parsedCount += 1;
    }

    outputLines.push(symbols.length > 0 ? `${rel} | ${symbols.join(", ")}` : rel);
  }

  // Prune deleted keys: full scan prunes all; subdir scan prunes only its own prefix
  const liveSet = new Set(files.map((f) => f.rel));
  if (!hasSubdir) {
    for (const key of Object.keys(nextCache)) {
      if (!liveSet.has(key)) delete nextCache[key];
    }
  } else {
    for (const key of Object.keys(nextCache)) {
      if (key.startsWith(subdirPrefix) && !liveSet.has(key)) delete nextCache[key];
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
