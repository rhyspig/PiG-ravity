import fs from "node:fs";
import path from "node:path";

export const IS_CASE_INSENSITIVE_FS =
  process.platform === "win32" || process.platform === "darwin";

export function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/**
 * Resolve a path to its canonical real path, walking up to the nearest existing
 * ancestor when the target itself does not exist yet. Prevents symlink escapes.
 */
export function canonicalRealpath(targetPath) {
  if (typeof targetPath !== "string" || !targetPath.trim()) return "";
  const resolved = path.resolve(targetPath);
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    // fall through to ancestor walk
  }
  const tail = [];
  let cur = resolved;
  for (let i = 0; i < 512; i++) {
    const parent = path.dirname(cur);
    if (parent === cur) return resolved;
    tail.unshift(path.basename(cur));
    cur = parent;
    try {
      const realParent = fs.realpathSync.native(cur);
      return tail.length > 0 ? path.join(realParent, ...tail) : realParent;
    } catch {
      // keep walking up
    }
  }
  return resolved;
}

export function makeTmpPath(filePath) {
  return `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
}

export function writeFileAtomicSync(filePath, content, { mode, encoding = "utf8" } = {}) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = makeTmpPath(filePath);
  try {
    const options = mode !== undefined ? { encoding, mode } : encoding;
    fs.writeFileSync(tmpPath, content, options);
    if (mode !== undefined && process.platform !== "win32") {
      try {
        fs.chmodSync(tmpPath, mode);
      } catch {
        // ignore chmod failure (best-effort)
      }
    }
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore tmp cleanup failure
    }
    throw err;
  }
}

export function writeJsonAtomicSync(filePath, data, { mode, spaces = 2 } = {}) {
  writeFileAtomicSync(filePath, JSON.stringify(data, null, spaces) + "\n", { mode });
}

export function readJsonSafeSync(filePath, { onError } = {}) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (err) {
    if (err?.code !== "ENOENT") onError?.(err);
    return null;
  }
}

export function parseJsonl(rawText) {
  const items = [];
  let malformedCount = 0;
  for (const line of String(rawText ?? "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (isPlainObject(parsed)) items.push(parsed);
    } catch {
      malformedCount += 1;
    }
  }
  return { items, malformedCount };
}
