import path from "node:path";
import { isPlainObject, readJsonSafeSync, writeJsonAtomicSync } from "./fs-utils.mjs";

export function getCredentialsPath(stateRoot) {
  return path.join(stateRoot, "credentials.json");
}

export function maskSecret(secret) {
  if (typeof secret !== "string") return "";
  const value = secret.trim();
  if (!value) return "";
  if (value.length <= 4) return "****";
  if (value.length <= 8) {
    return `${value.slice(0, 2)}****`;
  }
  return `${value.slice(0, 4)}...${value.slice(-4)}`;
}

function normalizeProviderId(providerId) {
  return typeof providerId === "string" ? providerId.trim() : "";
}

export function loadStoredCredentials(stateRoot) {
  const parsed = readJsonSafeSync(getCredentialsPath(stateRoot), {
    onError: (err) =>
      console.error("[pig-ravity] failed to load credentials.json:", err?.message || err),
  });
  if (!isPlainObject(parsed)) return {};
  const source = isPlainObject(parsed.providers) ? parsed.providers : parsed;
  const out = {};
  for (const [providerId, value] of Object.entries(source)) {
    const id = providerId.trim();
    if (!id || typeof value !== "string") continue;
    const secret = value.trim();
    if (secret) out[id] = secret;
  }
  return out;
}

export function getStoredApiKey(providerId, stateRoot) {
  const id = normalizeProviderId(providerId);
  if (!id) return null;
  return loadStoredCredentials(stateRoot)[id] ?? null;
}

export function deleteStoredApiKey(providerId, stateRoot) {
  const id = normalizeProviderId(providerId);
  if (!id) {
    throw new Error("providerId is required");
  }
  const stored = loadStoredCredentials(stateRoot);
  if (Object.prototype.hasOwnProperty.call(stored, id)) {
    delete stored[id];
    writeJsonAtomicSync(getCredentialsPath(stateRoot), stored, { mode: 0o600 });
  }
  return { configured: false, source: "none", maskedHint: "" };
}

export function setStoredApiKey(providerId, apiKey, stateRoot) {
  const id = normalizeProviderId(providerId);
  if (!id) {
    throw new Error("providerId is required");
  }
  const secret = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!secret) {
    return deleteStoredApiKey(id, stateRoot);
  }
  const stored = loadStoredCredentials(stateRoot);
  stored[id] = secret;
  writeJsonAtomicSync(getCredentialsPath(stateRoot), stored, { mode: 0o600 });
  return {
    configured: true,
    source: "stored",
    maskedHint: maskSecret(secret),
  };
}
