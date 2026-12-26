import fs from "node:fs";
import path from "node:path";

export const MAX_LOG_BYTES = 512 * 1024; // 512 KB per file, 2 files max => <= 1 MB total

const SECRET_PATTERNS = [
  /oc_sk_[A-Za-z0-9_-]{8,}/g,
  /sk-[A-Za-z0-9_-]{12,}/g,
  /Bearer\s+[A-Za-z0-9._-]{12,}/gi,
];

export function redactSecrets(text) {
  if (typeof text !== "string") return String(text ?? "");
  let out = text;
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, "[REDACTED]");
  }
  return out;
}

function formatFields(fields) {
  if (!fields || typeof fields !== "object") return "";
  const parts = [];
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined || v === null) continue;
    const raw = typeof v === "string" ? v : JSON.stringify(v);
    const cleaned = redactSecrets(raw).replace(/\s+/g, " ").trim();
    const clipped = cleaned.length > 240 ? cleaned.slice(0, 240) + "..." : cleaned;
    parts.push(`${k}=${clipped}`);
  }
  return parts.length > 0 ? " " + parts.join(" ") : "";
}

export function createLogger(stateRoot, maxBytes = MAX_LOG_BYTES) {
  const logPath = path.join(stateRoot, "mcp.log");
  const backupPath = path.join(stateRoot, "mcp.log.1");

  function rotateIfNeeded() {
    try {
      if (!fs.existsSync(logPath)) return;
      const st = fs.statSync(logPath);
      if (st.size >= maxBytes) {
        try {
          if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath);
        } catch {
          // ignore
        }
        fs.renameSync(logPath, backupPath);
      }
    } catch {
      // best-effort rotation
    }
  }

  function write(level, event, fields) {
    try {
      fs.mkdirSync(stateRoot, { recursive: true });
      rotateIfNeeded();
      const line = `[${new Date().toISOString()}] [${level}] ${event}${formatFields(fields)}\n`;
      fs.appendFileSync(logPath, line, "utf8");
    } catch {
      // never crash MCP server on log write failure
    }
  }

  return {
    logPath,
    backupPath,
    info: (event, fields) => write("INFO", event, fields),
    warn: (event, fields) => write("WARN", event, fields),
    error: (event, fields) => write("ERROR", event, fields),
  };
}

export function pruneOldFiles(dirPath, maxKeep, predicate = () => true) {
  try {
    if (!fs.existsSync(dirPath)) return 0;
    const entries = fs
      .readdirSync(dirPath, { withFileTypes: true })
      .filter((e) => e.isFile() && predicate(e.name))
      .map((e) => {
        const full = path.join(dirPath, e.name);
        let mtimeMs = 0;
        try {
          mtimeMs = fs.statSync(full).mtimeMs;
        } catch {
          // ignore
        }
        return { full, mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    let removed = 0;
    for (let i = maxKeep; i < entries.length; i++) {
      try {
        fs.unlinkSync(entries[i].full);
        removed += 1;
      } catch {
        // ignore
      }
    }
    return removed;
  } catch {
    return 0;
  }
}
