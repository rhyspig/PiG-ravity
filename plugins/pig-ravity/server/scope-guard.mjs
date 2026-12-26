import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

export function normalizeRelPath(p) {
  if (typeof p !== "string") return "";
  return p.trim().replaceAll("\\", "/").replace(/^\.\//, "");
}

function hashFileSafe(absPath) {
  try {
    const st = fs.statSync(absPath);
    if (!st.isFile()) return null;
    const h = crypto.createHash("sha256");
    h.update(fs.readFileSync(absPath));
    return h.digest("hex");
  } catch {
    return null;
  }
}

function parseGitPorcelainZ(cwd) {
  const out = execFileSync("git", ["status", "--porcelain", "-z", "-uall"], {
    cwd,
    encoding: "utf8",
    timeout: 10000,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const statusMap = new Map();
  const renamedFrom = new Map();
  const entries = out.split("\0");
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry || entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    const filePath = normalizeRelPath(entry.slice(3));
    if (filePath) statusMap.set(filePath, xy);
    if ((xy[0] === "R" || xy[0] === "C") && i + 1 < entries.length) {
      const origPath = normalizeRelPath(entries[i + 1]);
      if (filePath && origPath) {
        renamedFrom.set(filePath, origPath);
      }
      i += 1;
    }
  }
  return { statusMap, renamedFrom };
}

export function captureRepoSnapshot(targetCwd) {
  let repoRoot = null;
  try {
    repoRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: targetCwd,
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return { isGitRepo: false, repoRoot: null, cwdPrefix: "", statusMap: null, dirtyHashes: null };
  }
  if (!repoRoot) {
    return { isGitRepo: false, repoRoot: null, cwdPrefix: "", statusMap: null, dirtyHashes: null };
  }

  const resolvedRoot = path.resolve(repoRoot);
  const resolvedCwd = path.resolve(targetCwd);
  const rawRel = path.relative(resolvedRoot, resolvedCwd);
  const cwdPrefix =
    rawRel && !rawRel.startsWith("..") && !path.isAbsolute(rawRel)
      ? normalizeRelPath(rawRel)
      : "";

  try {
    const { statusMap, renamedFrom } = parseGitPorcelainZ(resolvedRoot);
    const dirtyHashes = new Map();
    for (const relPath of statusMap.keys()) {
      dirtyHashes.set(relPath, hashFileSafe(path.join(resolvedRoot, relPath)));
    }
    return {
      isGitRepo: true,
      repoRoot: resolvedRoot,
      cwdPrefix,
      statusMap,
      renamedFrom,
      dirtyHashes,
    };
  } catch {
    return { isGitRepo: false, repoRoot: resolvedRoot, cwdPrefix, statusMap: null, dirtyHashes: null };
  }
}

function expandAllowedPatterns(allowedFiles, cwdPrefix) {
  const expanded = [];
  for (const raw of allowedFiles) {
    const pat = normalizeRelPath(raw);
    if (!pat) continue;
    expanded.push(pat);
    if (cwdPrefix && !pat.toLowerCase().startsWith(cwdPrefix.toLowerCase() + "/")) {
      expanded.push(`${cwdPrefix}/${pat}`);
    }
  }
  return expanded;
}

export function isPathAllowedByWhitelist(relPath, allowedList) {
  const norm = normalizeRelPath(relPath);
  const lower = norm.toLowerCase();
  for (const rawPattern of allowedList) {
    const pat = normalizeRelPath(rawPattern).toLowerCase();
    if (!pat) continue;
    if (pat.endsWith("/")) {
      if (lower.startsWith(pat)) return true;
    } else if (lower === pat || lower.startsWith(pat + "/")) {
      return true;
    }
  }
  return false;
}

/**
 * Tool-level proactive guard for write/edit tools BEFORE touching disk.
 * Rejects path traversal outside cwd/repoRoot and anything outside allowedFiles.
 */
export function isToolWritePathAllowed(rawToolPath, targetCwd, repoSnapshot, allowedFiles, allowUnrestricted = false) {
  if (typeof rawToolPath !== "string" || !rawToolPath.trim()) {
    return { allowed: false, reason: "missing file path" };
  }
  const absTarget = path.resolve(targetCwd, rawToolPath.trim());
  const baseRoot = repoSnapshot?.isGitRepo && repoSnapshot.repoRoot ? repoSnapshot.repoRoot : path.resolve(targetCwd);

  // Never allow writing outside baseRoot (prevents ../ escape)
  const relFromBase = path.relative(baseRoot, absTarget);
  if (!relFromBase || relFromBase.startsWith("..") || path.isAbsolute(relFromBase)) {
    return {
      allowed: false,
      reason: `path "${rawToolPath}" resolves outside workspace root (${baseRoot})`,
    };
  }

  if (allowUnrestricted) {
    return { allowed: true, relPath: normalizeRelPath(relFromBase) };
  }

  if (!Array.isArray(allowedFiles) || allowedFiles.length === 0) {
    return { allowed: false, reason: "no allowed_files whitelist configured" };
  }

  const normRelFromBase = normalizeRelPath(relFromBase);
  const relFromCwd = normalizeRelPath(path.relative(path.resolve(targetCwd), absTarget));
  const expanded = expandAllowedPatterns(allowedFiles, repoSnapshot?.cwdPrefix || "");

  if (
    isPathAllowedByWhitelist(normRelFromBase, expanded) ||
    isPathAllowedByWhitelist(relFromCwd, allowedFiles)
  ) {
    return { allowed: true, relPath: normRelFromBase };
  }

  return {
    allowed: false,
    reason: `OUT_OF_SCOPE_BLOCKED: "${normRelFromBase}" is not in allowed_files [${allowedFiles.join(", ")}]`,
  };
}

const FORBIDDEN_GIT_CMD_RE =
  /\bgit\s+(?:(?:-C\s+\S+|-c\s+\S+|--git-dir(?:=|\s+)\S+|--work-tree(?:=|\s+)\S+|-[^\s]+)\s+)*(?:commit|push)\b/i;

export function isForbiddenBashCommand(command) {
  if (typeof command !== "string") return { forbidden: false };
  if (FORBIDDEN_GIT_CMD_RE.test(command)) {
    return {
      forbidden: true,
      reason: "FORBIDDEN_COMMAND: workers are prohibited from running `git commit` or `git push`. Commit authority belongs strictly to Antigravity.",
    };
  }
  return { forbidden: false };
}

function restoreTrackedPath(repoRoot, relPath) {
  try {
    execFileSync("git", ["restore", "--staged", "--worktree", "--", relPath], {
      cwd: repoRoot,
      stdio: "ignore",
      timeout: 10000,
    });
    return true;
  } catch {
    try {
      execFileSync("git", ["checkout", "HEAD", "--", relPath], {
        cwd: repoRoot,
        stdio: "ignore",
        timeout: 10000,
      });
      return true;
    } catch {
      return false;
    }
  }
}

export function enforceScopeAndRollback(snapshot, allowedFiles, readOnly) {
  if (!snapshot || !snapshot.isGitRepo || !snapshot.statusMap) {
    return {
      checked: false,
      reason: "not_a_git_repo",
      rolledBack: [],
      modifiedPreExisting: [],
      keptAllowed: [],
    };
  }

  const enforceList = readOnly
    ? []
    : Array.isArray(allowedFiles) && allowedFiles.length > 0
      ? expandAllowedPatterns(allowedFiles, snapshot.cwdPrefix)
      : null;

  if (enforceList === null) {
    return {
      checked: false,
      reason: "unrestricted",
      rolledBack: [],
      modifiedPreExisting: [],
      keptAllowed: [],
    };
  }

  let after = null;
  try {
    after = parseGitPorcelainZ(snapshot.repoRoot);
  } catch {
    return {
      checked: false,
      reason: "git_status_failed",
      rolledBack: [],
      modifiedPreExisting: [],
      keptAllowed: [],
    };
  }

  const rolledBack = [];
  const modifiedPreExisting = [];
  const keptAllowed = [];
  const handledPaths = new Set();

  // 1. Catch rename escapes
  for (const [newPath, oldPath] of after.renamedFrom.entries()) {
    if (snapshot.renamedFrom?.get(newPath) === oldPath) continue;
    const oldAllowed = !readOnly && isPathAllowedByWhitelist(oldPath, enforceList);
    const newAllowed = !readOnly && isPathAllowedByWhitelist(newPath, enforceList);
    if (!oldAllowed || !newAllowed) {
      try {
        execFileSync("git", ["reset", "HEAD", "--", newPath, oldPath], {
          cwd: snapshot.repoRoot,
          stdio: "ignore",
          timeout: 10000,
        });
      } catch {
        // ignore
      }
      if (!snapshot.statusMap.has(newPath)) {
        try {
          fs.rmSync(path.join(snapshot.repoRoot, newPath), { recursive: true, force: true });
        } catch {
          // ignore
        }
      } else {
        restoreTrackedPath(snapshot.repoRoot, newPath);
      }
      if (!snapshot.statusMap.has(oldPath)) {
        restoreTrackedPath(snapshot.repoRoot, oldPath);
      }
      rolledBack.push(`${oldPath} -> ${newPath} (reverted rename)`);
      handledPaths.add(newPath);
      handledPaths.add(oldPath);
    }
  }

  // 2. Check all entries in after.statusMap
  for (const [relPath, afterXY] of after.statusMap.entries()) {
    if (handledPaths.has(relPath)) continue;

    const beforeXY = snapshot.statusMap.get(relPath);
    const absPath = path.join(snapshot.repoRoot, relPath);
    const afterHash = hashFileSafe(absPath);
    const beforeHash = snapshot.dirtyHashes.get(relPath);
    const changed = beforeXY !== afterXY || (beforeXY !== undefined && beforeHash !== afterHash);

    if (!readOnly && isPathAllowedByWhitelist(relPath, enforceList)) {
      if (changed) keptAllowed.push(relPath);
      continue;
    }

    if (!changed) continue;

    if (beforeXY === undefined && afterXY === "??") {
      try {
        fs.rmSync(absPath, { recursive: true, force: true });
        rolledBack.push(`${relPath} (deleted untracked)`);
      } catch {
        modifiedPreExisting.push(`${relPath} (failed to delete untracked)`);
      }
    } else if (beforeXY === undefined) {
      const ok = restoreTrackedPath(snapshot.repoRoot, relPath);
      if (ok) {
        rolledBack.push(`${relPath} (reverted)`);
      } else {
        modifiedPreExisting.push(`${relPath} (failed to revert)`);
      }
    } else {
      modifiedPreExisting.push(`${relPath} (pre-existing dirty file modified by worker)`);
    }
  }

  return {
    checked: true,
    reason: null,
    rolledBack,
    modifiedPreExisting,
    keptAllowed,
  };
}

export function isPidAlive(pid) {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

export function acquireLockWithStaleRecovery(lockPath) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lockPath, "wx");
      fs.writeFileSync(
        fd,
        JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }) + "\n",
        "utf8"
      );
      fs.closeSync(fd);
      return { acquired: true, recoveredStale: attempt > 0 };
    } catch (err) {
      if (!err || err.code !== "EEXIST") throw err;
      let isStale = false;
      let existingPid = null;
      try {
        const raw = fs.readFileSync(lockPath, "utf8").trim();
        if (raw) {
          const info = JSON.parse(raw);
          existingPid = info?.pid;
          if (typeof existingPid === "number" && !isPidAlive(existingPid)) {
            isStale = true;
          }
        } else {
          const st = fs.statSync(lockPath);
          if (Date.now() - st.mtimeMs > 5000) isStale = true;
        }
      } catch {
        try {
          const st = fs.statSync(lockPath);
          if (Date.now() - st.mtimeMs > 5000) isStale = true;
        } catch {
          isStale = true;
        }
      }

      if (isStale && attempt === 0) {
        try {
          fs.unlinkSync(lockPath);
        } catch {
          // ignore
        }
        continue;
      }

      return {
        acquired: false,
        reason: `busy: another pig_run execution is currently in progress (lock=${lockPath}${existingPid ? `, pid=${existingPid}` : ""})`,
      };
    }
  }
  return { acquired: false, reason: `busy: failed to acquire lock (${lockPath})` };
}
