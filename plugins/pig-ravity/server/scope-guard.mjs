import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { IS_CASE_INSENSITIVE_FS, canonicalRealpath } from "./fs-utils.mjs";

export const IS_CASE_INSENSITIVE = IS_CASE_INSENSITIVE_FS;
export { canonicalRealpath };

function compareKey(p) {
  const s = String(p ?? "");
  return IS_CASE_INSENSITIVE ? s.toLowerCase() : s;
}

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

const PROJECT_DATA_DIRNAME = ".pig-ravity";

function isProjectDataRelPath(relPath) {
  return relPath === PROJECT_DATA_DIRNAME || relPath.startsWith(`${PROJECT_DATA_DIRNAME}/`);
}

function parseGitPorcelainZ(cwd) {
  const out = execFileSync("git", ["status", "--porcelain", "-z", "-uall"], {
    cwd,
    encoding: "utf8",
    timeout: 10000,
    maxBuffer: 32 * 1024 * 1024,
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
    const filePathIsProjectData = filePath ? isProjectDataRelPath(filePath) : false;
    if (filePath && !filePathIsProjectData) statusMap.set(filePath, xy);
    if ((xy[0] === "R" || xy[0] === "C") && i + 1 < entries.length) {
      const origPath = normalizeRelPath(entries[i + 1]);
      if (
        filePath &&
        origPath &&
        !filePathIsProjectData &&
        !isProjectDataRelPath(origPath)
      ) {
        renamedFrom.set(filePath, origPath);
      }
      i += 1;
    }
  }
  return { statusMap, renamedFrom };
}

export function captureRepoSnapshot(targetCwd) {
  const notGit = { isGitRepo: false, repoRoot: null, cwdPrefix: "", statusMap: null, dirtyHashes: null };
  let repoRoot = null;
  try {
    repoRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: targetCwd,
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return { ...notGit };
  }
  if (!repoRoot) return { ...notGit };

  const resolvedRoot = canonicalRealpath(repoRoot);
  const resolvedCwd = canonicalRealpath(targetCwd);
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
  } catch (err) {
    // git rev-parse succeeded: stay isGitRepo=true but surface the status failure.
    return {
      isGitRepo: true,
      repoRoot: resolvedRoot,
      cwdPrefix,
      statusMap: null,
      renamedFrom: new Map(),
      dirtyHashes: null,
      gitStatusError: err?.message || String(err),
    };
  }
}

function expandAllowedPatterns(allowedFiles, cwdPrefix) {
  const expanded = [];
  const prefix = normalizeRelPath(cwdPrefix || "").replace(/\/+$/, "");
  const prefixKey = compareKey(prefix);
  for (const raw of allowedFiles) {
    const pat = normalizeRelPath(raw);
    if (!pat) continue;
    if (!prefix) {
      expanded.push(pat);
      continue;
    }
    const patKey = compareKey(pat);
    if (patKey === prefixKey || patKey.startsWith(prefixKey + "/")) {
      expanded.push(pat);
    } else {
      // Sub-directory run: scope the pattern strictly under cwdPrefix (never the repo root).
      expanded.push(`${prefix}/${pat}`);
    }
  }
  return expanded;
}

function compileWhitelist(allowedList) {
  const out = [];
  for (const rawPattern of allowedList || []) {
    const pat = compareKey(normalizeRelPath(rawPattern));
    if (pat) out.push(pat);
  }
  return out;
}

function matchesCompiledWhitelist(normKey, compiled) {
  for (const pat of compiled) {
    if (pat.endsWith("/")) {
      if (normKey.startsWith(pat)) return true;
    } else if (normKey === pat || normKey.startsWith(pat + "/")) {
      return true;
    }
  }
  return false;
}

export function isPathAllowedByWhitelist(relPath, allowedList) {
  return matchesCompiledWhitelist(
    compareKey(normalizeRelPath(relPath)),
    compileWhitelist(allowedList)
  );
}

/**
 * Tool-level proactive guard for write/edit tools BEFORE touching disk.
 * Rejects path traversal outside cwd/repoRoot and anything outside allowedFiles.
 */
export function isToolWritePathAllowed(rawToolPath, targetCwd, repoSnapshot, allowedFiles, allowUnrestricted = false) {
  if (typeof rawToolPath !== "string" || !rawToolPath.trim()) {
    return { allowed: false, reason: "missing file path" };
  }
  // Never allow writing outside baseRoot (prevents ../ escape and symlink escape)
  const absTarget = canonicalRealpath(path.resolve(targetCwd, rawToolPath.trim()));
  const baseRoot = canonicalRealpath(
    repoSnapshot?.isGitRepo && repoSnapshot.repoRoot
      ? repoSnapshot.repoRoot
      : path.resolve(targetCwd)
  );
  const relFromBase = path.relative(baseRoot, absTarget);
  if (!relFromBase || relFromBase.startsWith("..") || path.isAbsolute(relFromBase)) {
    return {
      allowed: false,
      reason: `path "${rawToolPath}" resolves outside workspace root (${baseRoot})`,
    };
  }

  const normRelFromBase = normalizeRelPath(relFromBase);

  if (isProjectDataRelPath(normRelFromBase)) {
    const explicitlyAllowed =
      Array.isArray(allowedFiles) &&
      allowedFiles.some((p) => normalizeRelPath(p).replace(/\/+$/, "") === PROJECT_DATA_DIRNAME);
    if (!explicitlyAllowed) {
      return {
        allowed: false,
        reason: `PROJECT_DATA_BLOCKED: "${normRelFromBase}" is inside plugin project data (${PROJECT_DATA_DIRNAME}/) and cannot be modified by workers`,
      };
    }
  }

  if (allowUnrestricted) {
    return { allowed: true, relPath: normRelFromBase };
  }

  if (!Array.isArray(allowedFiles) || allowedFiles.length === 0) {
    return { allowed: false, reason: "no allowed_files whitelist configured" };
  }

  const expanded = expandAllowedPatterns(allowedFiles, repoSnapshot?.cwdPrefix || "");

  if (isPathAllowedByWhitelist(normRelFromBase, expanded)) {
    return { allowed: true, relPath: normRelFromBase };
  }

  return {
    allowed: false,
    reason: `OUT_OF_SCOPE_BLOCKED: "${normRelFromBase}" is not in allowed_files [${allowedFiles.join(", ")}]`,
  };
}

const GIT_PREFIX_ARGS_RE =
  "(?:(?:-C\\s+\\S+|-c\\s+\\S+|--git-dir(?:=|\\s+)\\S+|--work-tree(?:=|\\s+)\\S+|-[^\\s]+)\\s+)*";

const FORBIDDEN_GIT_CMD_RE = new RegExp(
  `\\bgit\\s+${GIT_PREFIX_ARGS_RE}(?:commit(?:-tree)?|push|update-ref)\\b`,
  "i"
);
const FORBIDDEN_GIT_RESET_HARD_RE = new RegExp(
  `\\bgit\\s+${GIT_PREFIX_ARGS_RE}reset\\b[^;&|]*--hard\\b`,
  "i"
);
const FORBIDDEN_GIT_CHECKOUT_PATH_RE = new RegExp(
  `\\bgit\\s+${GIT_PREFIX_ARGS_RE}checkout\\b[^;&|]*\\s--(?:\\s|$)`,
  "i"
);
const FORBIDDEN_GIT_CLEAN_FORCE_RE = new RegExp(
  `\\bgit\\s+${GIT_PREFIX_ARGS_RE}clean\\b[^;&|]*(?:--force\\b|(?:^|\\s)-[a-zA-Z]*f)`,
  "i"
);

function normalizeCommandForGuard(command) {
  const joined = command.replace(/\\\r?\n/g, " ");
  const tokens = [];
  let token = "";
  let hasToken = false;
  let quote = "";
  const pushToken = () => {
    if (!hasToken) return;
    const cleaned = token.replace(/\s+/g, "_").trim();
    if (cleaned) tokens.push(cleaned);
    token = "";
    hasToken = false;
  };
  for (let i = 0; i < joined.length; i++) {
    const ch = joined[i];
    if (quote) {
      if (ch === quote) {
        quote = "";
        continue;
      }
      if (quote === '"' && ch === "\\" && i + 1 < joined.length) {
        const next = joined[i + 1];
        if (next === '"' || next === "\\" || next === "`") {
          token += next;
          hasToken = true;
          i += 1;
          continue;
        }
      }
      token += ch;
      hasToken = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (ch === "`") {
      // PowerShell escape / concatenation character: drop it so `comm`it` -> commit.
      if (i + 1 < joined.length && !/\s/.test(joined[i + 1])) {
        hasToken = true;
        continue;
      }
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      pushToken();
      continue;
    }
    token += ch;
    hasToken = true;
  }
  pushToken();
  return tokens.join(" ");
}

export function isForbiddenBashCommand(command) {
  if (typeof command !== "string") return { forbidden: false };
  const normalized = normalizeCommandForGuard(command);
  if (!normalized) return { forbidden: false };
  if (FORBIDDEN_GIT_CMD_RE.test(normalized)) {
    return {
      forbidden: true,
      reason:
        "FORBIDDEN_COMMAND: workers are prohibited from running `git commit`, `git commit-tree`, `git push` or `git update-ref`. Commit authority belongs strictly to Antigravity.",
    };
  }
  if (FORBIDDEN_GIT_RESET_HARD_RE.test(normalized)) {
    return {
      forbidden: true,
      reason:
        "FORBIDDEN_COMMAND: workers are prohibited from running `git reset --hard` (destructive history/worktree rewrite).",
    };
  }
  if (FORBIDDEN_GIT_CHECKOUT_PATH_RE.test(normalized)) {
    return {
      forbidden: true,
      reason:
        "FORBIDDEN_COMMAND: workers are prohibited from running `git checkout -- <path>` (destructive worktree overwrite).",
    };
  }
  if (FORBIDDEN_GIT_CLEAN_FORCE_RE.test(normalized)) {
    return {
      forbidden: true,
      reason:
        "FORBIDDEN_COMMAND: workers are prohibited from running `git clean -f/--force` (destructive untracked file deletion).",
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

function emptyScopeResult(reason) {
  return {
    checked: false,
    reason,
    rolledBack: [],
    modifiedPreExisting: [],
    restoreFailed: [],
    keptAllowed: [],
  };
}

export function enforceScopeAndRollback(snapshot, allowedFiles, readOnly, opts = {}) {
  const { allowUnrestricted = false } = opts || {};
  if (!snapshot || !snapshot.isGitRepo || (!snapshot.statusMap && !snapshot.gitStatusError)) {
    return emptyScopeResult("not_a_git_repo");
  }

  if (snapshot.gitStatusError || !snapshot.statusMap) {
    return emptyScopeResult("git_status_failed");
  }

  // Explicit unrestricted mode skips whitelist rollback, but read-only always enforces rollback.
  if (!readOnly && allowUnrestricted === true) {
    return emptyScopeResult("unrestricted");
  }

  const enforceList = readOnly
    ? []
    : Array.isArray(allowedFiles) && allowedFiles.length > 0
      ? expandAllowedPatterns(allowedFiles, snapshot.cwdPrefix)
      : null;

  if (enforceList === null) {
    return emptyScopeResult("unrestricted");
  }

  let after = null;
  try {
    after = parseGitPorcelainZ(snapshot.repoRoot);
  } catch {
    return emptyScopeResult("git_status_failed");
  }

  const compiledWhitelist = compileWhitelist(enforceList);
  const isWhitelisted = (relPath) =>
    matchesCompiledWhitelist(compareKey(normalizeRelPath(relPath)), compiledWhitelist);

  const rolledBack = [];
  const modifiedPreExisting = [];
  const restoreFailed = [];
  const keptAllowed = [];
  const handledPaths = new Set();

  // 1. Catch rename escapes
  for (const [newPath, oldPath] of after.renamedFrom.entries()) {
    if (snapshot.renamedFrom.get(newPath) === oldPath) continue;
    const oldAllowed = isWhitelisted(oldPath);
    const newAllowed = isWhitelisted(newPath);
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
          restoreFailed.push(`${newPath} (failed to delete renamed file)`);
        }
      } else if (!restoreTrackedPath(snapshot.repoRoot, newPath)) {
        restoreFailed.push(`${newPath} (failed to restore renamed file)`);
      }
      if (!snapshot.statusMap.has(oldPath)) {
        if (!restoreTrackedPath(snapshot.repoRoot, oldPath)) {
          restoreFailed.push(`${oldPath} (failed to restore rename source)`);
        }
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
    let changed = beforeXY !== afterXY;
    if (!changed && beforeXY !== undefined) {
      changed = snapshot.dirtyHashes.get(relPath) !== hashFileSafe(absPath);
    }

    if (isWhitelisted(relPath)) {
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
        restoreFailed.push(`${relPath} (failed to delete untracked)`);
      }
    } else if (beforeXY === undefined) {
      const ok = restoreTrackedPath(snapshot.repoRoot, relPath);
      if (ok) {
        rolledBack.push(`${relPath} (reverted)`);
      } else {
        modifiedPreExisting.push(`${relPath} (failed to revert)`);
        restoreFailed.push(`${relPath} (failed to revert)`);
      }
    } else {
      modifiedPreExisting.push(`${relPath} (pre-existing dirty file modified by worker)`);
    }
  }

  // 3. Reverse check: pre-existing files that disappeared from post-run status
  for (const relPath of snapshot.statusMap.keys()) {
    if (handledPaths.has(relPath)) continue;
    if (after.statusMap.has(relPath)) continue;
    if (isWhitelisted(relPath)) continue;
    modifiedPreExisting.push(
      `${relPath} (pre-existing file deleted or reverted by worker)`
    );
  }

  return {
    checked: true,
    reason: null,
    rolledBack,
    modifiedPreExisting,
    restoreFailed,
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
      const staleByMtime = () => {
        try {
          return Date.now() - fs.statSync(lockPath).mtimeMs > 5000;
        } catch {
          return true;
        }
      };
      try {
        const raw = fs.readFileSync(lockPath, "utf8").trim();
        if (raw) {
          const info = JSON.parse(raw);
          existingPid = info?.pid;
          if (typeof existingPid === "number" && !isPidAlive(existingPid)) {
            isStale = true;
          }
        } else {
          isStale = staleByMtime();
        }
      } catch {
        isStale = staleByMtime();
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
