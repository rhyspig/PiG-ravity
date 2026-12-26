import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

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
  const dirOnly = p.endsWith("/");
  if (dirOnly) p = p.slice(0, -1);
  const anchored = p.startsWith("/");
  if (anchored) p = p.slice(1);

  const escaped = p
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "__GLOBSTAR__")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .replace(/__GLOBSTAR__/g, ".*");

  const prefix = anchored ? "^" : "(?:^|/)";
  const suffix = dirOnly ? "(?:/|$)" : "(?:/|$)";
  return new RegExp(`${prefix}${escaped}${suffix}`, "i");
}

function loadGitIgnoreRules(rootDir) {
  const ignorePath = path.join(rootDir, ".gitignore");
  if (!fs.existsSync(ignorePath)) return [];
  try {
    const lines = fs.readFileSync(ignorePath, "utf8").split(/\r?\n/);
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

function repoHashFor(rootDir) {
  const norm = path.resolve(rootDir).replaceAll("\\", "/").toLowerCase();
  const hash = crypto.createHash("sha1").update(norm).digest("hex").slice(0, 12);
  const slug = path.basename(rootDir).replace(/[^a-zA-Z0-9._-]/g, "_") || "repo";
  return `${slug}-${hash}`;
}

export function generateRepoMap({
  cwd,
  subdir = "",
  maxLines = 250,
  refresh = false,
  stateRoot,
}) {
  const startedAt = Date.now();
  const rootDir = path.resolve(cwd);
  if (!fs.existsSync(rootDir)) {
    throw new Error(`cwd does not exist: ${rootDir}`);
  }

  const scanRoot = subdir && subdir.trim() ? path.resolve(rootDir, subdir.trim()) : rootDir;
  const relScan = path.relative(rootDir, scanRoot);
  if (relScan.startsWith("..") || path.isAbsolute(relScan)) {
    throw new Error(`subdir resolves outside cwd: ${subdir}`);
  }
  if (!fs.existsSync(scanRoot)) {
    throw new Error(`subdir does not exist: ${scanRoot}`);
  }

  const cacheDir = path.join(stateRoot, "repos", repoHashFor(rootDir));
  const cacheJsonPath = path.join(cacheDir, "repo-map.json");
  const cacheTxtPath = path.join(cacheDir, "repo-map.txt");

  let prevCache = {};
  if (!refresh && fs.existsSync(cacheJsonPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(cacheJsonPath, "utf8"));
      if (parsed && typeof parsed.files === "object") prevCache = parsed.files;
    } catch {
      prevCache = {};
    }
  }

  const gitIgnoreRules = loadGitIgnoreRules(rootDir);
  const files = [];
  let truncatedWalk = false;

  function walk(dir) {
    if (files.length >= MAX_FILES_WALK) {
      truncatedWalk = true;
      return;
    }
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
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
        walk(full);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (SKIPPED_EXTS.has(ext) || entry.name === "package-lock.json" || entry.name === "pnpm-lock.yaml" || entry.name === "yarn.lock") {
          continue;
        }
        if (isIgnoredByGitIgnore(rel, gitIgnoreRules)) continue;
        files.push({ full, rel });
      }
    }
  }

  walk(scanRoot);

  const nextCache = { ...prevCache };
  let cacheHits = 0;
  let parsedCount = 0;
  const outputLines = [];

  for (const { full, rel } of files) {
    let st;
    try {
      st = fs.statSync(full);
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
          const content = fs.readFileSync(full, "utf8");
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

  // Only prune deleted keys when doing a full-root scan
  if (!subdir || !subdir.trim()) {
    const liveSet = new Set(files.map((f) => f.rel));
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

  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(
      cacheJsonPath,
      JSON.stringify({ updatedAt: new Date().toISOString(), files: nextCache }),
      "utf8"
    );
    if (!subdir || !subdir.trim()) {
      fs.writeFileSync(cacheTxtPath, mapText, "utf8");
    }
  } catch {
    // best-effort cache save
  }

  return {
    text: mapText,
    stats: {
      totalFiles: files.length,
      shownLines: clipped.length,
      parsedCount,
      cacheHits,
      elapsedMs,
      cachePath: cacheTxtPath.replaceAll("\\", "/"),
    },
  };
}
