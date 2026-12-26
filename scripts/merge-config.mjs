import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Deep-merge user config over defaults: keep every existing user value while
 * filling in any newly-added default fields.
 */
export function deepMergeDefaults(defaults, user) {
  if (user === null || user === undefined) return defaults;
  if (typeof user !== "object" || Array.isArray(user)) return user;
  const out = { ...defaults };
  for (const [key, value] of Object.entries(user)) {
    const base = defaults && typeof defaults === "object" ? defaults[key] : undefined;
    if (
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      base !== null &&
      typeof base === "object" &&
      !Array.isArray(base)
    ) {
      out[key] = deepMergeDefaults(base, value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Read the default config and the user's config, deep-merge them and write the
 * result atomically (temp file + rename) to dstUserPath.
 * A missing or corrupted user config falls back safely to the defaults.
 */
export function mergeConfigFiles(srcDefaultPath, dstUserPath) {
  let defaults;
  try {
    defaults = JSON.parse(fs.readFileSync(srcDefaultPath, "utf8"));
  } catch (err) {
    throw new Error(`Failed to read default config at ${srcDefaultPath}: ${err.message}`);
  }

  let user = {};
  if (fs.existsSync(dstUserPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(dstUserPath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        user = parsed;
      } else {
        console.error(
          `[merge-config] Warning: ${dstUserPath} is not a JSON object; falling back to default config.`
        );
      }
    } catch (err) {
      console.error(
        `[merge-config] Warning: ${dstUserPath} is corrupted (${err.message}); falling back to default config.`
      );
    }
  }

  const merged = deepMergeDefaults(defaults, user);
  const dir = path.dirname(dstUserPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(dstUserPath)}.tmp-${process.pid}-${Date.now()}`
  );
  fs.writeFileSync(tmpPath, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
  try {
    fs.renameSync(tmpPath, dstUserPath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      /* ignore cleanup failure */
    }
    throw err;
  }
  return merged;
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const [srcArg, dstArg] = process.argv.slice(2);
  if (!srcArg || !dstArg) {
    console.error(
      "Usage: node scripts/merge-config.mjs <defaultConfigPath> <targetConfigPath>"
    );
    process.exit(1);
  }
  try {
    mergeConfigFiles(path.resolve(srcArg), path.resolve(dstArg));
    console.log(`[merge-config] Merged ${srcArg} -> ${dstArg}`);
  } catch (err) {
    console.error(`[merge-config] Error: ${err.message}`);
    process.exit(1);
  }
}
