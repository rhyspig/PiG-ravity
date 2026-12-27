import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isPidAlive } from "./scope-guard.mjs";

const IS_CASE_INSENSITIVE_FS = process.platform === "win32" || process.platform === "darwin";

export function getDefaultAntigravityProjectsDir() {
  const explicit = process.env.PIG_ANTIGRAVITY_PROJECTS_DIR;
  if (explicit !== undefined && explicit !== null) {
    return explicit.trim();
  }
  const geminiDir =
    process.env.ANTIGRAVITY_GEMINI_DIR || path.join(os.homedir(), ".gemini");
  const relDir = process.env.ANTIGRAVITY_CONFIG_REL_DIR || "config";
  return path.join(geminiDir, relDir, "projects");
}

export function uriToLocalPath(rawUri) {
  if (typeof rawUri !== "string") return "";
  const trimmed = rawUri.trim();
  if (!trimmed) return "";
  if (!/^file:\/\//i.test(trimmed)) return trimmed;
  try {
    return fileURLToPath(trimmed);
  } catch {
    // fall back to manual decoding (e.g. Windows drive-letter percent encoding)
  }
  let decoded = trimmed.replace(/^file:\/\//i, "");
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // keep raw body when percent decoding fails
  }
  decoded = decoded.replace(/^localhost(?=\/)/i, "");
  if (/^\/[A-Za-z]:/.test(decoded)) decoded = decoded.slice(1);
  if (process.platform === "win32") decoded = decoded.replaceAll("/", "\\");
  return decoded;
}

export function extractResourceFolderPaths(projectObj) {
  const resources = projectObj?.projectResources?.resources;
  if (!Array.isArray(resources)) return [];
  const collected = [];
  const pushUri = (value) => {
    if (typeof value === "string" && value.trim()) collected.push(value.trim());
  };
  const scanNestedFolderUri = (node, depth) => {
    if (!node || typeof node !== "object" || depth > 6) return;
    if (Array.isArray(node)) {
      for (const item of node) scanNestedFolderUri(item, depth + 1);
      return;
    }
    if (typeof node.folderUri === "string") pushUri(node.folderUri);
    for (const [key, value] of Object.entries(node)) {
      if (key === "folderUri") continue;
      if (value && typeof value === "object") scanNestedFolderUri(value, depth + 1);
    }
  };
  for (const r of resources) {
    if (!r || typeof r !== "object") continue;
    pushUri(r.folderUri);
    if (r.gitFolder && typeof r.gitFolder === "object") pushUri(r.gitFolder.folderUri);
    pushUri(r.workspaceUri);
    pushUri(r.uri);
    pushUri(r.path);
    scanNestedFolderUri(r, 0);
  }
  return [...new Set(collected)];
}

function toForwardSlashes(p) {
  let s = String(p).replaceAll("\\", "/");
  s = s.replace(/\/+/g, "/");
  if (s.length > 1 && !/^[A-Za-z]:\/$/.test(s)) {
    s = s.replace(/\/+$/, "");
  }
  return s;
}

function normalizeKey(p) {
  const fwd = toForwardSlashes(p);
  return IS_CASE_INSENSITIVE_FS ? fwd.toLowerCase() : fwd;
}

function realKeyFor(localPath) {
  try {
    return normalizeKey(fs.realpathSync.native(localPath));
  } catch {
    return null;
  }
}

export function loadAntigravityProjects(projectsDir = getDefaultAntigravityProjectsDir()) {
  const dir = typeof projectsDir === "string" ? projectsDir.trim() : "";
  const inactive = { active: false, projectsDir: dir, signature: "", projects: [] };
  if (!dir) return inactive;
  let stat;
  try {
    stat = fs.statSync(dir);
  } catch {
    return inactive;
  }
  if (!stat.isDirectory()) return inactive;

  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return inactive;
  }

  const jsonNames = entries
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith(".json"))
    .map((e) => e.name)
    .sort();

  const signatureParts = [];
  const projects = [];
  for (const name of jsonNames) {
    const fullPath = path.join(dir, name);
    let fileStat;
    try {
      fileStat = fs.statSync(fullPath);
    } catch {
      continue;
    }
    if (!fileStat.isFile()) continue;
    signatureParts.push(`${name}:${fileStat.mtimeMs}:${fileStat.size}`);

    let obj;
    try {
      obj = JSON.parse(fs.readFileSync(fullPath, "utf8"));
    } catch {
      continue;
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) continue;
    if (obj.sidecar) continue;

    const id =
      typeof obj.id === "string" && obj.id.trim()
        ? obj.id.trim()
        : path.basename(name, path.extname(name));
    const displayName =
      typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : id;

    const resourcePaths = extractResourceFolderPaths(obj);
    const roots = [];
    const seenKeys = new Set();
    for (const rawUri of resourcePaths) {
      const localPath = uriToLocalPath(rawUri);
      if (!localPath) continue;
      const raw = toForwardSlashes(path.resolve(localPath));
      const key = normalizeKey(raw);
      if (!key || seenKeys.has(key)) continue;
      seenKeys.add(key);
      roots.push({ raw, key, realKey: realKeyFor(localPath) });
    }
    if (roots.length === 0) continue;
    projects.push({ id, name: displayName, roots });
  }

  return {
    active: true,
    projectsDir: dir,
    signature: signatureParts.join("|"),
    projects,
  };
}

export function resolveAntigravityProject(cwd, projects, { projectId = "" } = {}) {
  const list = Array.isArray(projects) ? projects : [];
  const cwdStr = typeof cwd === "string" ? cwd.trim() : "";
  if (cwdStr) {
    const cwdKeys = [];
    const addKey = (p) => {
      const k = normalizeKey(p);
      if (k && !cwdKeys.includes(k)) cwdKeys.push(k);
    };
    addKey(path.resolve(cwdStr));
    try {
      addKey(fs.realpathSync.native(cwdStr));
    } catch {
      // cwd may not exist; key-only matching still applies
    }

    let best = null;
    for (const proj of list) {
      const roots = Array.isArray(proj?.roots) ? proj.roots : [];
      for (const root of roots) {
        const rootKeys = [root?.key, root?.realKey].filter(
          (k) => typeof k === "string" && k.length > 0
        );
        for (const rootKey of rootKeys) {
          const prefix = rootKey.endsWith("/") ? rootKey : `${rootKey}/`;
          for (const cwdKey of cwdKeys) {
            const matches = cwdKey === rootKey || cwdKey.startsWith(prefix);
            if (!matches) continue;
            if (!best || rootKey.length > best.matchedLen) {
              best = { proj, root, matchedLen: rootKey.length };
            }
          }
        }
      }
    }
    if (best) {
      return { id: best.proj.id, name: best.proj.name, root: best.root.raw };
    }
  }

  const pid = typeof projectId === "string" ? projectId.trim() : "";
  if (pid) {
    const proj = list.find((p) => p?.id === pid);
    if (proj && Array.isArray(proj.roots) && proj.roots.length > 0) {
      return { id: proj.id, name: proj.name, root: proj.roots[0].raw };
    }
  }
  return null;
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function hasLiveLock(dirPath) {
  const lockPath = path.join(dirPath, "lock");
  if (!fs.existsSync(lockPath)) return false;
  const lock = readJsonSafe(lockPath);
  if (!lock || typeof lock !== "object") return false;
  return isPidAlive(Number(lock.pid));
}

function extractRepoDirCwd(dirPath) {
  const meta = readJsonSafe(path.join(dirPath, "meta.json"));
  if (meta && typeof meta === "object") {
    if (typeof meta.cwd === "string" && meta.cwd.trim()) return meta.cwd.trim();
    if (typeof meta.lockRoot === "string" && meta.lockRoot.trim()) {
      return meta.lockRoot.trim();
    }
  }

  try {
    const mapPath = path.join(dirPath, "repo-map.txt");
    if (fs.existsSync(mapPath)) {
      const firstLine = fs.readFileSync(mapPath, "utf8").split(/\r?\n/)[0] || "";
      const m = firstLine.match(/^#\s*Repo Map \((.+)\)\s*$/);
      if (m) {
        let p = m[1].trim();
        const sepIdx = p.lastIndexOf(" / ");
        if (sepIdx > 0) {
          const tail = p.slice(sepIdx + 3);
          if (!/^[A-Za-z]:[\\/]/.test(tail)) p = p.slice(0, sepIdx).trim();
        }
        if (p) return p;
      }
    }
  } catch {
    // ignore unreadable repo-map
  }

  try {
    const reportsDir = path.join(dirPath, "reports");
    if (fs.existsSync(reportsDir)) {
      const reportFiles = fs
        .readdirSync(reportsDir)
        .filter((n) => n.endsWith(".md"))
        .sort()
        .reverse();
      for (const name of reportFiles) {
        try {
          const content = fs.readFileSync(path.join(reportsDir, name), "utf8");
          const m = content.match(/^-\s*cwd:\s*(.+)$/m);
          if (m && m[1].trim()) return m[1].trim();
        } catch {
          // try next report
        }
      }
    }
  } catch {
    // ignore reports read failures
  }

  return "";
}

export function pruneOrphanedProjectArtifacts(stateRoot, projectsInfo) {
  const result = { removedRepos: 0, removedSessions: 0 };
  if (!projectsInfo || projectsInfo.active !== true) return result;
  const projects = Array.isArray(projectsInfo.projects) ? projectsInfo.projects : [];

  const reposDir = path.join(stateRoot, "repos");
  try {
    if (fs.existsSync(reposDir)) {
      for (const entry of fs.readdirSync(reposDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const dirPath = path.join(reposDir, entry.name);
        if (hasLiveLock(dirPath)) continue;
        const cwd = extractRepoDirCwd(dirPath);
        if (!cwd) continue;
        if (resolveAntigravityProject(cwd, projects)) continue;
        try {
          fs.rmSync(dirPath, { recursive: true, force: true });
          result.removedRepos += 1;
        } catch {
          // best-effort removal
        }
      }
    }
  } catch {
    // ignore repos scan failures
  }

  const sessionsDir = path.join(stateRoot, "sessions");
  try {
    if (fs.existsSync(sessionsDir)) {
      for (const entry of fs.readdirSync(sessionsDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".json")) continue;
        const filePath = path.join(sessionsDir, entry.name);
        const data = readJsonSafe(filePath);
        if (!data || typeof data !== "object") continue;
        const cwd = typeof data.cwd === "string" ? data.cwd.trim() : "";
        const projectId = typeof data.projectId === "string" ? data.projectId.trim() : "";
        if (!cwd && !projectId) continue;
        if (resolveAntigravityProject(cwd, projects, { projectId })) continue;
        try {
          fs.rmSync(filePath, { force: true });
          result.removedSessions += 1;
        } catch {
          // best-effort removal
        }
      }
    }
  } catch {
    // ignore sessions scan failures
  }

  return result;
}
