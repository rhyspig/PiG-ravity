import fs from "node:fs";
import path from "node:path";

export function getCredentialsPath(stateRoot) {
  return path.join(stateRoot, "credentials.json");
}

export function maskSecret(secret) {
  if (typeof secret !== "string") return "";
  const value = secret.trim();
  if (!value) return "";
  if (value.length <= 8) {
    return `${value.slice(0, 2)}****`;
  }
  return `${value.slice(0, 4)}...${value.slice(-4)}`;
}

export function loadStoredCredentials(stateRoot) {
  const filePath = getCredentialsPath(stateRoot);
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const source =
      parsed.providers && typeof parsed.providers === "object" && !Array.isArray(parsed.providers)
        ? parsed.providers
        : parsed;
    const out = {};
    for (const [providerId, value] of Object.entries(source)) {
      const id = typeof providerId === "string" ? providerId.trim() : "";
      if (!id || typeof value !== "string") continue;
      const secret = value.trim();
      if (secret) out[id] = secret;
    }
    return out;
  } catch (err) {
    if (err?.code !== "ENOENT") {
      console.error("[pig-ravity] failed to load credentials.json:", err?.message || err);
    }
    return {};
  }
}

export function getStoredApiKey(providerId, stateRoot) {
  const id = typeof providerId === "string" ? providerId.trim() : "";
  if (!id) return null;
  const stored = loadStoredCredentials(stateRoot);
  const value = stored[id];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function writeCredentialsAtomic(stateRoot, credentials) {
  const filePath = getCredentialsPath(stateRoot);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random()
    .toString(16)
    .slice(2)}.tmp`;
  try {
    fs.writeFileSync(tmpPath, `${JSON.stringify(credentials, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    fs.renameSync(tmpPath, filePath);
    if (process.platform !== "win32") {
      fs.chmodSync(filePath, 0o600);
    }
  } catch (error) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
    throw error;
  }
}

export function deleteStoredApiKey(providerId, stateRoot) {
  const id = typeof providerId === "string" ? providerId.trim() : "";
  if (!id) {
    throw new Error("providerId is required");
  }
  const stored = loadStoredCredentials(stateRoot);
  if (Object.prototype.hasOwnProperty.call(stored, id)) {
    delete stored[id];
    writeCredentialsAtomic(stateRoot, stored);
  }
  return { configured: false, source: "none", maskedHint: "" };
}

export function setStoredApiKey(providerId, apiKey, stateRoot) {
  const id = typeof providerId === "string" ? providerId.trim() : "";
  if (!id) {
    throw new Error("providerId is required");
  }
  const secret = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!secret) {
    return deleteStoredApiKey(id, stateRoot);
  }
  const stored = loadStoredCredentials(stateRoot);
  stored[id] = secret;
  writeCredentialsAtomic(stateRoot, stored);
  return {
    configured: true,
    source: "stored",
    maskedHint: maskSecret(secret),
  };
}
