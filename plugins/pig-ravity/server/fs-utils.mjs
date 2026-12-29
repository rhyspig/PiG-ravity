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
  let cur = path.resolve(targetPath);
  let tail = [];
  let symlinkHops = 0;
  for (let i = 0; i < 512; i++) {
    let realCur = null;
    try {
      realCur = fs.realpathSync.native(cur);
    } catch {
      realCur = null;
    }
    if (realCur !== null) {
      if (tail.length === 0) return realCur;
      const nextPath = path.join(realCur, tail[0]);
      let nextStat = null;
      try {
        nextStat = fs.lstatSync(nextPath);
      } catch {
        nextStat = null;
      }
      if (!nextStat) {
        return path.join(realCur, ...tail);
      }
      if (nextStat.isSymbolicLink()) {
        if (symlinkHops >= 32) return path.join(realCur, ...tail);
        symlinkHops += 1;
        let linkTarget;
        try {
          linkTarget = fs.readlinkSync(nextPath);
        } catch {
          return path.join(realCur, ...tail);
        }
        const expanded = path.resolve(path.dirname(nextPath), linkTarget);
        const rest = tail.slice(1);
        cur = rest.length > 0 ? path.join(expanded, ...rest) : expanded;
        tail = [];
        continue;
      }
      cur = nextPath;
      tail = tail.slice(1);
      continue;
    }
    let curStat = null;
    try {
      curStat = fs.lstatSync(cur);
    } catch {
      curStat = null;
    }
    if (curStat && curStat.isSymbolicLink()) {
      if (symlinkHops >= 32) {
        return tail.length > 0 ? path.join(cur, ...tail) : cur;
      }
      symlinkHops += 1;
      let linkTarget;
      try {
        linkTarget = fs.readlinkSync(cur);
      } catch {
        return tail.length > 0 ? path.join(cur, ...tail) : cur;
      }
      const expanded = path.resolve(path.dirname(cur), linkTarget);
      cur = tail.length > 0 ? path.join(expanded, ...tail) : expanded;
      tail = [];
      continue;
    }
    const parent = path.dirname(cur);
    if (parent === cur) {
      return tail.length > 0 ? path.join(cur, ...tail) : cur;
    }
    tail.unshift(path.basename(cur));
    cur = parent;
  }
  return tail.length > 0 ? path.join(cur, ...tail) : cur;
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
