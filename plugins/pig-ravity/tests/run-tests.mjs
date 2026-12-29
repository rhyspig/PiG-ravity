import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  MODEL_PROFILE_SCHEMA,
  exportShareableModelConfig,
  getFullProviderCatalog,
  importShareableModelConfig,
  loadPluginConfig,
  rankRecommendedModels,
  resolvePiModel,
  resolveProviderApiKey,
  savePluginConfig,
} from "../server/config.mjs";
import {
  deleteStoredApiKey,
  getCredentialsPath,
  getStoredApiKey,
  maskSecret,
  setStoredApiKey,
} from "../server/credentials.mjs";
import { createLogger, pruneOldFiles, redactSecrets } from "../server/logger.mjs";
import {
  canonicalRealpath as fsCanonicalRealpath,
  parseJsonl,
  readJsonSafeSync,
  writeJsonAtomicSync,
} from "../server/fs-utils.mjs";
import {
  PARSER_VERSION,
  extractSymbolsFromSource,
  generateRepoMap,
} from "../server/repo-map.mjs";
import {
  acquireLockWithStaleRecovery,
  canonicalRealpath,
  captureRepoSnapshot,
  enforceScopeAndRollback,
  isForbiddenBashCommand,
  isToolWritePathAllowed,
} from "../server/scope-guard.mjs";
import {
  aggregatePluginStats,
  appendInvocationLedger,
  getLedgerPath,
  getProjectLedgerPath,
  migrateLegacyGlobalLedgerToProjects,
  rotateLedgerIfNeeded,
  syncLedgerWithAntigravityProjects,
} from "../server/stats.mjs";
import {
  PROJECT_DATA_DIRNAME,
  ensureGitInfoExclude,
  ensureProjectDataDir,
  getDefaultAntigravityProjectsDir,
  getProjectDataDir,
  loadAntigravityProjects,
  resolveAntigravityProject,
  resolveProjectDataRoot,
  syncKnownProjectsAndCleanupDeleted,
  uriToLocalPath,
} from "../server/projects.mjs";
import {
  extractTargetPaths,
  evaluateWriteDecision,
  isAllowedWriteTarget,
  loadEditGuardConfig,
  canonicalRealpath as hookCanonicalRealpath,
} from "../hooks/block-code-writes.mjs";
import {
  getActiveWorkerRuns,
  runPiWorkerTask,
  waitForActiveWorkersShutdown,
} from "../server/worker.mjs";
import {
  DEFAULT_UPDATE_SOURCES,
  GITHUB_UPDATE_SOURCE,
  UPDATE_CACHE_TTL_MS,
  applyPluginUpdate,
  checkForPluginUpdate,
  compareSemver,
  getCachedUpdateStatus,
} from "../server/update-check.mjs";
import {
  DASHBOARD_APP_URI,
  executeToolCall,
  getToolDefinitions,
  scheduleBackgroundUpdateChecks,
  validateToolArgs,
} from "../server/server.mjs";
import {
  deepMergeDefaults,
  mergeConfigFiles,
} from "../../../scripts/merge-config.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, "..");
const HOOK_SCRIPT = path.resolve(PLUGIN_ROOT, "hooks", "block-code-writes.mjs");

// Keep the test suite independent from the host machine's real Antigravity
// project registry (~/.gemini/config/projects). Tests that need it pass an
// explicit temporary projects directory.
process.env.PIG_ANTIGRAVITY_PROJECTS_DIR = "";

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // ignore cleanup failures
  }
}

async function withTmp(prefix, fn) {
  const dir = mkTmp(prefix);
  try {
    return await fn(dir);
  } finally {
    rmDir(dir);
  }
}

function git(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function initGitRepo(dir) {
  git(dir, ["init"]);
  git(dir, ["config", "core.autocrlf", "false"]);
  git(dir, ["config", "commit.gpgsign", "false"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test"]);
}

function runHook(payload, extraEnv = {}) {
  const res = spawnSync(process.execPath, [HOOK_SCRIPT], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, ...extraEnv },
  });
  assert.equal(res.status, 0, `hook exited with ${res.status}: ${res.stderr}`);
  return JSON.parse(res.stdout.trim());
}

function approx(actual, expected, epsilon = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) < epsilon,
    `expected ${actual} to be within ${epsilon} of ${expected}`
  );
}

function pathToFileUri(localPath) {
  const fwd = path.resolve(localPath).replaceAll("\\", "/");
  if (/^[A-Za-z]:\//.test(fwd)) return `file:///${fwd}`;
  return `file://${fwd.startsWith("/") ? "" : "/"}${fwd}`;
}

function normalizedLocalPath(localPath) {
  return path.resolve(localPath).replaceAll("\\", "/");
}

// ===========================================================================
// 1. Credentials, provider catalog & config
// ===========================================================================

await test("Credentials store writes atomically, masks secrets, and deletes cleanly", () => {
  const stateRoot = mkTmp("pig-cred-test-");
  try {
    assert.equal(maskSecret(""), "");
    assert.equal(maskSecret("short"), "sh****");
    assert.equal(maskSecret("12345678"), "12****");
    assert.equal(maskSecret("sk-abcdefgh1234"), "sk-a...1234");

    const secret = "sk-abcdefgh12345678";
    const saved = setStoredApiKey("openai", secret, stateRoot);
    assert.equal(saved.configured, true);
    assert.equal(saved.source, "stored");
    assert.equal(saved.maskedHint, maskSecret(secret));
    assert.notEqual(saved.maskedHint, secret);

    assert.equal(fs.existsSync(getCredentialsPath(stateRoot)), true);
    assert.deepEqual(fs.readdirSync(stateRoot), ["credentials.json"]);
    if (process.platform !== "win32") {
      const mode = fs.statSync(getCredentialsPath(stateRoot)).mode & 0o777;
      assert.equal(mode, 0o600);
    }
    assert.equal(getStoredApiKey("openai", stateRoot), secret);

    const removed = deleteStoredApiKey("openai", stateRoot);
    assert.deepEqual(removed, { configured: false, source: "none", maskedHint: "" });
    assert.equal(getStoredApiKey("openai", stateRoot), null);

    // Setting an empty key also deletes the stored credential.
    setStoredApiKey("openai", secret, stateRoot);
    const cleared = setStoredApiKey("openai", "   ", stateRoot);
    assert.equal(cleared.configured, false);
    assert.equal(getStoredApiKey("openai", stateRoot), null);

    assert.throws(() => setStoredApiKey("", "x", stateRoot), /providerId is required/);
    assert.throws(() => deleteStoredApiKey("", stateRoot), /providerId is required/);
    assert.deepEqual(fs.readdirSync(stateRoot), ["credentials.json"]);
  } finally {
    rmDir(stateRoot);
  }
});

await test("Config defaults & savePluginConfig validation, clamping and unknown key preservation", () => {
  const tmp = mkTmp("pig-cfg-test-");
  try {
    const missingPath = path.join(tmp, "missing.json");
    const defaults = loadPluginConfig(missingPath);
    assert.equal(defaults.defaultProvider, "");
    assert.equal(defaults.allowUnrestricted, false);
    assert.equal(defaults.antigravityCodeEdit.mode, "ask");
    assert.equal(defaults.reasoningEffort, "low");

    const cfgPath = path.join(tmp, "config.json");
    const saved = savePluginConfig(
      {
        maxStepsByEffort: { low: 0, high: 500, max: 50 },
        timeoutSecByEffort: { low: 1, high: 99999, max: 600 },
      },
      cfgPath
    );
    assert.deepEqual(saved.maxStepsByEffort, { low: 1, high: 100, max: 50 });
    assert.deepEqual(saved.timeoutSecByEffort, { low: 10, high: 3600, max: 600 });

    // Three-state mode
    assert.equal(
      savePluginConfig({ antigravityCodeEdit: { mode: "strict" } }, cfgPath).antigravityCodeEdit
        .mode,
      "strict"
    );
    assert.equal(
      savePluginConfig({ antigravityCodeEdit: { mode: "allow" } }, cfgPath).antigravityCodeEdit
        .mode,
      "allow"
    );
    assert.equal(
      savePluginConfig({ antigravityCodeEdit: { mode: "ask" } }, cfgPath).antigravityCodeEdit.mode,
      "ask"
    );
    assert.throws(
      () => savePluginConfig({ antigravityCodeEdit: { mode: "yolo" } }, cfgPath),
      /antigravityCodeEdit\.mode must be one of/
    );
    assert.throws(
      () => savePluginConfig({ antigravityCodeEdit: "strict" }, cfgPath),
      /antigravityCodeEdit must be an object/
    );

    // Unknown top-level keys preserved across saves
    const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    raw.customTopLevel = "keep-me";
    raw.experimentalFlag = { enabled: true };
    fs.writeFileSync(cfgPath, `${JSON.stringify(raw, null, 2)}\n`, "utf8");
    savePluginConfig({ reasoningEffort: "high" }, cfgPath);
    const afterRaw = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    assert.equal(afterRaw.customTopLevel, "keep-me");
    assert.deepEqual(afterRaw.experimentalFlag, { enabled: true });
    assert.equal(afterRaw.reasoningEffort, "high");

    // Reject invalid customProviders
    assert.throws(
      () =>
        savePluginConfig(
          {
            customProviders: {
              badproto: {
                baseUrl: "ftp://example.com/v1",
                api: "openai-completions",
                models: [{ id: "m1" }],
              },
            },
          },
          cfgPath
        ),
      /Invalid custom provider/
    );
    assert.throws(
      () =>
        savePluginConfig(
          {
            customProviders: {
              badapi: {
                baseUrl: "https://example.com/v1",
                api: "bogus-api",
                models: [{ id: "m1" }],
              },
            },
          },
          cfgPath
        ),
      /Invalid custom provider/
    );
    assert.throws(
      () =>
        savePluginConfig(
          {
            customProviders: {
              nomodels: {
                baseUrl: "https://example.com/v1",
                api: "openai-completions",
                models: [],
              },
            },
          },
          cfgPath
        ),
      /Invalid custom provider/
    );
  } finally {
    rmDir(tmp);
  }
});

await test("Provider catalog discovers >=40 builtins and detects openai/opencode-go env vars", async () => {
  const tmp = mkTmp("pig-catalog-test-");
  try {
    const cfg = loadPluginConfig(path.join(tmp, "missing.json"));
    const catalog = await getFullProviderCatalog(cfg, { stateRoot: tmp });
    assert.ok(catalog.length >= 40, `expected >=40 providers, got ${catalog.length}`);

    const openai = catalog.find((p) => p.id === "openai");
    assert.ok(openai, "openai provider missing from catalog");
    assert.ok(
      openai.envVars.includes("OPENAI_API_KEY"),
      `openai envVars=${openai.envVars.join(",")}`
    );

    const opencodeGo = catalog.find((p) => p.id === "opencode-go");
    assert.ok(opencodeGo, "opencode-go provider missing from catalog");
    assert.ok(
      opencodeGo.envVars.includes("OPENCODE_API_KEY"),
      `opencode-go envVars=${opencodeGo.envVars.join(",")}`
    );
    assert.ok(
      opencodeGo.envVars.includes("OPENCODE_GO_API_KEY"),
      `opencode-go envVars=${opencodeGo.envVars.join(",")}`
    );
  } finally {
    rmDir(tmp);
  }
});

await test("Provider catalog sorts models: enabled default first, rest case-insensitive natural order", async () => {
  const tmp = mkTmp("pig-model-sort-test-");
  try {
    const cfgPath = path.join(tmp, "config.json");
    const cfg = savePluginConfig(
      {
        defaultProvider: "sort-test",
        defaultModel: "gpt-4o",
        customProviders: {
          "sort-test": {
            name: "Sort Test",
            baseUrl: "https://api.example.com/v1",
            api: "openai-completions",
            apiKeyEnv: "SORT_TEST_API_KEY",
            models: [
              { id: "zeta" },
              { id: "alpha" },
              { id: "gpt-4o" },
              { id: "model10" },
              { id: "Model2" },
              { id: "beta" },
            ],
          },
        },
      },
      cfgPath
    );
    const catalog = await getFullProviderCatalog(cfg, { stateRoot: tmp });
    const entry = catalog.find((p) => p.id === "sort-test");
    assert.ok(entry, "custom provider missing from catalog");
    const ids = entry.models.map((m) => m.id);
    assert.equal(
      ids[0],
      "gpt-4o",
      `expected enabled default model first, got ${ids.join(",")}`
    );
    const rest = ids.slice(1);
    assert.deepEqual(
      rest,
      ["alpha", "beta", "Model2", "model10", "zeta"],
      `expected case-insensitive natural order for remaining models, got ${rest.join(",")}`
    );
  } finally {
    rmDir(tmp);
  }
});

await test("Custom openai-completions provider resolves and passes requireChatProvider", async () => {
  const tmp = mkTmp("pig-custom-provider-test-");
  try {
    const cfgPath = path.join(tmp, "config.json");
    const cfg = savePluginConfig(
      {
        customProviders: {
          "my-local-llm": {
            name: "My Local LLM",
            baseUrl: "https://api.example.com/v1",
            api: "openai-completions",
            apiKeyEnv: "MY_LLM_API_KEY",
            models: [
              {
                id: "my-model-1",
                name: "My Model 1",
                contextWindow: 32000,
                maxTokens: 4096,
              },
            ],
          },
        },
      },
      cfgPath
    );

    const resolved = await resolvePiModel("my-local-llm", "my-model-1", cfg);
    assert.ok(resolved.model, "expected resolved model");
    assert.equal(resolved.model.id, "my-model-1");
    assert.equal(resolved.model.provider, "my-local-llm");

    let chatProvider = null;
    assert.doesNotThrow(() => {
      chatProvider = resolved.models.requireChatProvider(resolved.model);
    });
    assert.ok(chatProvider);
    assert.equal(chatProvider.id, "my-local-llm");
  } finally {
    rmDir(tmp);
  }
});

await test("rankRecommendedModels never fabricates unknown preferredModelId", () => {
  const models = [
    { id: "alpha", name: "Alpha" },
    { id: "beta", name: "Beta" },
  ];
  const picked = rankRecommendedModels(models, 6, "ghost-model-id");
  assert.deepEqual(
    picked.map((m) => m.id),
    ["alpha", "beta"]
  );
  assert.equal(picked.some((m) => m.id === "ghost-model-id"), false);

  const withRealPreference = rankRecommendedModels(models, 6, "beta");
  assert.equal(withRealPreference[0].id, "beta");
});

await test("resolveProviderApiKey prefers stored credential then falls back to env", () => {
  const tmp = mkTmp("pig-key-resolve-test-");
  const prevEnv = process.env.OPENAI_API_KEY;
  try {
    process.env.OPENAI_API_KEY = "env-key-1234567890abcdef";
    const cfg = loadPluginConfig(path.join(tmp, "missing.json"));

    const storedSecret = "stored-key-9876543210";
    setStoredApiKey("openai", storedSecret, tmp);
    const stored = resolveProviderApiKey("openai", cfg, { stateRoot: tmp });
    assert.equal(stored.source, "stored");
    assert.equal(stored.key, storedSecret);
    assert.notEqual(stored.maskedHint, storedSecret);

    deleteStoredApiKey("openai", tmp);
    const env = resolveProviderApiKey("openai", cfg, { stateRoot: tmp });
    assert.equal(env.source, "env:OPENAI_API_KEY");
    assert.equal(env.key, "env-key-1234567890abcdef");
  } finally {
    if (prevEnv === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevEnv;
    rmDir(tmp);
  }
});

// ===========================================================================
// 2. Single-plugin stats engine
// ===========================================================================

await test("aggregatePluginStats accurately summarizes new & legacy records across all ranges", () => {
  const stateRoot = mkTmp("pig-stats-test-");
  try {
    const now = Date.now();
    const HOUR = 60 * 60 * 1000;
    const DAY = 24 * HOUR;
    const baseCwd = path.join(os.tmpdir(), "pig-stats-projects");

    const cwdAlpha = path.join(baseCwd, "proj-alpha");
    const cwdBeta = path.join(baseCwd, "proj-beta");
    const cwdGamma = path.join(baseCwd, "proj-gamma");

    // R1: 10 minutes ago, ok
    appendInvocationLedger(stateRoot, {
      ts: now - 10 * 60 * 1000,
      cwd: cwdAlpha,
      provider: "prov-a",
      model: "model-1",
      reasoningEffort: "low",
      readOnly: false,
      steps: 4,
      elapsedMs: 1000,
      inputTokens: 100,
      outputTokens: 50,
      cacheReadTokens: 10,
      cacheWriteTokens: 5,
      costUsd: 0.001,
      status: "0",
    });
    // R2: 2 hours ago, ok
    appendInvocationLedger(stateRoot, {
      ts: now - 2 * HOUR,
      cwd: cwdAlpha,
      provider: "prov-a",
      model: "model-1",
      steps: 6,
      elapsedMs: 2000,
      inputTokens: 200,
      outputTokens: 100,
      costUsd: 0.002,
      status: "0",
    });
    // R3: 3 days ago, MAX_STEPS_REACHED
    appendInvocationLedger(stateRoot, {
      ts: now - 3 * DAY,
      cwd: cwdBeta,
      provider: "prov-b",
      model: "model-2",
      steps: 10,
      elapsedMs: 3000,
      inputTokens: 300,
      outputTokens: 150,
      costUsd: 0.003,
      status: "MAX_STEPS_REACHED",
    });
    // R4: 10 days ago, error, elapsed 0 is excluded from avgElapsedMs
    appendInvocationLedger(stateRoot, {
      ts: now - 10 * DAY,
      cwd: cwdGamma,
      provider: "prov-a",
      model: "model-3",
      steps: 2,
      elapsedMs: 0,
      inputTokens: 50,
      outputTokens: 25,
      costUsd: 0.0005,
      status: "ERROR",
    });

    const ledgerPath = getLedgerPath(stateRoot);
    // Legacy format records (only ts + exitCode)
    fs.appendFileSync(
      ledgerPath,
      `${JSON.stringify({ ts: now - 1 * HOUR, exitCode: 0 })}\n`,
      "utf8"
    );
    fs.appendFileSync(
      ledgerPath,
      `${JSON.stringify({ ts: now - 40 * DAY, exitCode: 1 })}\n`,
      "utf8"
    );

    // 24h
    const s24 = aggregatePluginStats(stateRoot, { range: "24h", nowMs: now });
    assert.equal(s24.range, "24h");
    assert.equal(s24.series.length, 24);
    assert.equal(s24.summary.runs, 3);
    assert.equal(s24.summary.okRuns, 3);
    assert.equal(s24.summary.successRate, 100);
    assert.equal(s24.summary.inputTokens, 300);
    assert.equal(s24.summary.outputTokens, 150);
    assert.equal(s24.summary.totalTokens, 450);
    assert.equal(s24.summary.cacheReadTokens, 10);
    assert.equal(s24.summary.cacheWriteTokens, 5);
    approx(s24.summary.costUsd, 0.003);
    assert.equal(s24.summary.avgElapsedMs, 1500);
    assert.equal(s24.summary.avgSteps, 5);
    assert.equal(
      s24.series.reduce((acc, b) => acc + b.runs, 0),
      s24.summary.runs
    );
    assert.equal(s24.windows.h5.runs, 3);
    assert.equal(s24.windows.h5.totalTokens, 450);
    assert.equal(s24.windows.d7.runs, 4);
    assert.equal(s24.windows.d30.runs, 5);
    approx(s24.windows.d30.costUsd, 0.0065);

    // 7d
    const s7 = aggregatePluginStats(stateRoot, { range: "7d", nowMs: now });
    assert.equal(s7.series.length, 7);
    assert.equal(s7.summary.runs, 4);
    assert.equal(s7.summary.okRuns, 3);
    assert.equal(s7.summary.warnRuns, 1);
    assert.equal(s7.summary.errorRuns, 0);
    assert.equal(s7.summary.successRate, 75);
    assert.equal(s7.summary.totalTokens, 900);
    approx(s7.summary.costUsd, 0.006);
    assert.equal(s7.summary.avgElapsedMs, 2000);
    assert.equal(s7.summary.avgSteps, 6.7);
    assert.equal(
      s7.series.reduce((acc, b) => acc + b.runs, 0),
      s7.summary.runs
    );
    assert.equal(s7.recent.length, 4);
    assert.equal(s7.recent[0].project, "proj-alpha");
    assert.equal(s7.recent[0].model, "model-1");
    assert.equal(s7.recent[1].totalTokens, 0);
    assert.equal(s7.recent[1].status, "0");

    // 30d
    const s30 = aggregatePluginStats(stateRoot, { range: "30d", nowMs: now });
    assert.equal(s30.series.length, 30);
    assert.equal(s30.summary.runs, 5);
    assert.equal(s30.summary.okRuns, 3);
    assert.equal(s30.summary.warnRuns, 1);
    assert.equal(s30.summary.errorRuns, 1);
    assert.equal(s30.summary.successRate, 60);
    assert.equal(s30.summary.inputTokens, 650);
    assert.equal(s30.summary.outputTokens, 325);
    assert.equal(s30.summary.totalTokens, 975);
    approx(s30.summary.costUsd, 0.0065);
    assert.equal(s30.summary.avgElapsedMs, 2000);
    assert.equal(s30.summary.avgSteps, 5.5);
    assert.equal(s30.recent.length, 5);
    assert.equal(
      s30.series.reduce((acc, b) => acc + b.runs, 0),
      s30.summary.runs
    );

    const m1 = s30.byModel.find((m) => m.model === "model-1");
    assert.ok(m1);
    assert.equal(m1.provider, "prov-a");
    assert.equal(m1.runs, 2);
    assert.equal(m1.totalTokens, 450);
    approx(m1.costUsd, 0.003);

    const m2 = s30.byModel.find((m) => m.model === "model-2");
    assert.ok(m2);
    assert.equal(m2.runs, 1);
    assert.equal(m2.totalTokens, 450);

    const m3 = s30.byModel.find((m) => m.model === "model-3");
    assert.ok(m3);
    assert.equal(m3.totalTokens, 75);

    const pa = s30.byProvider.find((p) => p.provider === "prov-a");
    assert.ok(pa);
    assert.equal(pa.runs, 3);
    assert.equal(pa.totalTokens, 525);
    approx(pa.costUsd, 0.0035);

    const pb = s30.byProvider.find((p) => p.provider === "prov-b");
    assert.ok(pb);
    assert.equal(pb.runs, 1);
    assert.equal(pb.totalTokens, 450);

    const projAlpha = s30.byProject.find((p) => p.project === "proj-alpha");
    assert.ok(projAlpha);
    assert.equal(projAlpha.runs, 2);
    assert.equal(projAlpha.totalTokens, 450);
    const projBeta = s30.byProject.find((p) => p.project === "proj-beta");
    assert.ok(projBeta);
    assert.equal(projBeta.runs, 1);
    const legacyProject = s30.byProject.find((p) => p.project === "");
    assert.ok(legacyProject);
    assert.equal(legacyProject.runs, 1);
    assert.equal(legacyProject.totalTokens, 0);

    // all
    const sAll = aggregatePluginStats(stateRoot, { range: "all", nowMs: now });
    assert.ok(sAll.series.length >= 40 && sAll.series.length <= 42);
    assert.equal(sAll.summary.runs, 6);
    assert.equal(sAll.summary.okRuns, 3);
    assert.equal(sAll.summary.warnRuns, 1);
    assert.equal(sAll.summary.errorRuns, 2);
    assert.equal(sAll.summary.successRate, 50);
    assert.equal(sAll.summary.totalTokens, 975);
    approx(sAll.summary.costUsd, 0.0065);
    assert.equal(sAll.summary.avgElapsedMs, 2000);
    assert.equal(sAll.summary.avgSteps, 5.5);
    assert.equal(
      sAll.series.reduce((acc, b) => acc + b.runs, 0),
      sAll.summary.runs
    );
    assert.equal(sAll.windows.h5.runs, 3);
    assert.equal(sAll.windows.d7.runs, 4);
    assert.equal(sAll.windows.d30.runs, 5);
  } finally {
    rmDir(stateRoot);
  }
});

await test("rotateLedgerIfNeeded rotates over-size ledgers, prunes >180d records, and keeps cache consistent", () => {
  const stateRoot = mkTmp("pig-rotate-test-");
  try {
    const now = Date.now();
    const DAY = 24 * 60 * 60 * 1000;
    const ledgerPath = getLedgerPath(stateRoot);
    const archivePath = `${ledgerPath}.1`;

    const oldRecord = {
      ts: now - 200 * DAY,
      provider: "old-prov",
      model: "old-model",
      inputTokens: 999,
      status: "0",
    };
    const recentRecord = {
      ts: now - 10 * DAY,
      provider: "new-prov",
      model: "new-model",
      inputTokens: 100,
      status: "0",
    };
    fs.writeFileSync(
      ledgerPath,
      `${JSON.stringify(oldRecord)}\n${JSON.stringify(recentRecord)}\n{broken-json\n`,
      "utf8"
    );

    // Populates the in-process mtime/size cache.
    const before = aggregatePluginStats(stateRoot, { range: "all", nowMs: now });
    assert.equal(before.summary.runs, 2);
    assert.equal(before.summary.inputTokens, 1099);

    assert.equal(rotateLedgerIfNeeded(stateRoot, now, 10), true);
    assert.equal(fs.existsSync(archivePath), true);
    assert.equal(fs.readFileSync(ledgerPath, "utf8"), "");
    const archived = fs
      .readFileSync(archivePath, "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    assert.equal(archived.length, 1);
    const archivedRecord = JSON.parse(archived[0]);
    assert.equal(archivedRecord.provider, "new-prov");
    assert.equal(archivedRecord.ts, recentRecord.ts);
    assert.equal(fs.readFileSync(archivePath, "utf8").includes("old-model"), false);
    assert.equal(fs.readFileSync(archivePath, "utf8").includes("broken-json"), false);

    // Rotation invalidated the cache: only the retained archive record remains.
    const afterRotate = aggregatePluginStats(stateRoot, { range: "all", nowMs: now });
    assert.equal(afterRotate.summary.runs, 1);
    assert.equal(afterRotate.summary.inputTokens, 100);

    // Re-checking an empty (now below threshold) ledger is a no-op.
    assert.equal(rotateLedgerIfNeeded(stateRoot, now, 10), false);

    // Appending a new record changes the cache signature and is observed.
    appendInvocationLedger(stateRoot, {
      ts: now - 1000,
      provider: "newer-prov",
      model: "newer-model",
      inputTokens: 50,
      status: "0",
    });
    const afterAppend = aggregatePluginStats(stateRoot, { range: "all", nowMs: now });
    assert.equal(afterAppend.summary.runs, 2);
    assert.equal(afterAppend.summary.inputTokens, 150);
  } finally {
    rmDir(stateRoot);
  }
});

// ===========================================================================
// 2b. Antigravity project registry, merge & linkage cleanup
// ===========================================================================

await test("Antigravity projects registry parses folderUri/gitFolder/file URIs and skips sidecar", () => {
  const tmp = mkTmp("pig-ag-projects-");
  try {
    const projectsDir = path.join(tmp, "projects");
    fs.mkdirSync(projectsDir, { recursive: true });
    const alphaDir = path.join(tmp, "AlphaApp");
    const alphaWebDir = path.join(alphaDir, "packages", "web");
    const betaDir = path.join(tmp, "BetaApp");
    fs.mkdirSync(alphaWebDir, { recursive: true });
    fs.mkdirSync(betaDir, { recursive: true });

    fs.writeFileSync(
      path.join(projectsDir, "alpha.json"),
      JSON.stringify({
        id: "id-alpha",
        name: "AlphaApp",
        projectResources: { resources: [{ folderUri: pathToFileUri(alphaDir) }] },
      }),
      "utf8"
    );
    fs.writeFileSync(
      path.join(projectsDir, "alpha-web.json"),
      JSON.stringify({
        id: "id-alpha-web",
        name: "Alpha Web",
        projectResources: { resources: [{ folderUri: pathToFileUri(alphaWebDir) }] },
      }),
      "utf8"
    );
    fs.writeFileSync(
      path.join(projectsDir, "beta.json"),
      JSON.stringify({
        id: "id-beta",
        name: "BetaApp",
        projectResources: {
          resources: [
            { gitFolder: { folderUri: pathToFileUri(betaDir), defaultBranch: "main" } },
          ],
        },
      }),
      "utf8"
    );
    fs.writeFileSync(
      path.join(projectsDir, "sidecar.json"),
      JSON.stringify({
        id: "id-sidecar",
        name: "swarm/swarm_board",
        projectResources: { resources: [] },
        sidecar: { sidecarId: "swarm/swarm_board" },
      }),
      "utf8"
    );

    // Env override resolves the default dir; explicit empty disables sync.
    const prevEnv = process.env.PIG_ANTIGRAVITY_PROJECTS_DIR;
    try {
      process.env.PIG_ANTIGRAVITY_PROJECTS_DIR = projectsDir;
      assert.equal(getDefaultAntigravityProjectsDir(), projectsDir);
      process.env.PIG_ANTIGRAVITY_PROJECTS_DIR = "";
      assert.equal(getDefaultAntigravityProjectsDir(), "");
      assert.equal(loadAntigravityProjects().active, false);
    } finally {
      process.env.PIG_ANTIGRAVITY_PROJECTS_DIR = prevEnv;
    }

    const info = loadAntigravityProjects(projectsDir);
    assert.equal(info.active, true);
    assert.ok(info.signature.length > 0);
    assert.equal(info.projects.length, 3);
    const alpha = info.projects.find((p) => p.id === "id-alpha");
    const beta = info.projects.find((p) => p.id === "id-beta");
    const alphaWeb = info.projects.find((p) => p.id === "id-alpha-web");
    assert.ok(alpha && beta && alphaWeb);
    assert.equal(alpha.name, "AlphaApp");
    assert.equal(alpha.roots.length, 1);
    assert.equal(alpha.roots[0].raw, normalizedLocalPath(alphaDir));
    assert.equal(beta.name, "BetaApp");
    assert.equal(beta.roots.length, 1);
    assert.equal(beta.roots[0].raw, normalizedLocalPath(betaDir));
    assert.equal(info.projects.some((p) => p.id === "id-sidecar"), false);

    // file:///d%3A/... Windows drive encoding plus plain local path passthrough
    const decoded = uriToLocalPath("file:///d%3A/Document/MyProject/PiG-ravity")
      .replaceAll("\\", "/")
      .toLowerCase();
    assert.ok(
      decoded.includes("d:/document/myproject/pig-ravity"),
      `unexpected decoded path: ${decoded}`
    );
    assert.equal(uriToLocalPath("relative/plain/path"), "relative/plain/path");

    // Nested project: longest root wins
    const webResolved = resolveAntigravityProject(alphaWebDir, info.projects);
    assert.equal(webResolved.id, "id-alpha-web");
    assert.equal(webResolved.root, normalizedLocalPath(alphaWebDir));
    const alphaSubResolved = resolveAntigravityProject(
      path.join(alphaDir, "src", "nested"),
      info.projects
    );
    assert.equal(alphaSubResolved.id, "id-alpha");
    assert.equal(alphaSubResolved.root, normalizedLocalPath(alphaDir));
    assert.equal(resolveAntigravityProject(path.join(tmp, "Elsewhere"), info.projects), null);

    // projectId fallback when cwd is outside all registered roots
    const viaId = resolveAntigravityProject(path.join(tmp, "Elsewhere"), info.projects, {
      projectId: "id-beta",
    });
    assert.equal(viaId.id, "id-beta");
    assert.equal(viaId.root, normalizedLocalPath(betaDir));
  } finally {
    rmDir(tmp);
  }
});

await test("Same Antigravity project merges root + subprojects/subdirs into one byProject row", () => {
  const tmp = mkTmp("pig-ag-merge-");
  const stateRoot = mkTmp("pig-ag-merge-state-");
  try {
    const projectsDir = path.join(tmp, "projects");
    fs.mkdirSync(projectsDir, { recursive: true });
    const sbRoot = path.join(tmp, "StupidBrain");
    const webDir = path.join(sbRoot, "packages", "web");
    const subRepo = path.join(sbRoot, "sub-repo");
    const outside = path.join(tmp, "Outside");
    fs.mkdirSync(webDir, { recursive: true });
    fs.mkdirSync(subRepo, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(
      path.join(projectsDir, "sb.json"),
      JSON.stringify({
        id: "proj-sb",
        name: "StupidBrain",
        projectResources: {
          resources: [
            { gitFolder: { folderUri: pathToFileUri(sbRoot), defaultBranch: "main" } },
          ],
        },
      }),
      "utf8"
    );

    const now = Date.now();
    const baseTs = now - 60 * 60 * 1000;
    const common = { provider: "prov-x", model: "model-x", status: "0" };
    const opts = { antigravityProjectsDir: projectsDir };
    appendInvocationLedger(
      stateRoot,
      { ...common, ts: baseTs, cwd: sbRoot, inputTokens: 100, outputTokens: 50, costUsd: 0.01 },
      opts
    );
    appendInvocationLedger(
      stateRoot,
      { ...common, ts: baseTs + 1000, cwd: webDir, inputTokens: 200, outputTokens: 100, costUsd: 0.02 },
      opts
    );
    appendInvocationLedger(
      stateRoot,
      { ...common, ts: baseTs + 2000, cwd: subRepo, inputTokens: 300, outputTokens: 150, costUsd: 0.03 },
      opts
    );
    appendInvocationLedger(
      stateRoot,
      {
        ...common,
        ts: baseTs + 3000,
        cwd: outside,
        projectId: "proj-sb",
        inputTokens: 40,
        outputTokens: 10,
        costUsd: 0.005,
      },
      opts
    );
    // Outside every Antigravity project without projectId: skipped in active mode.
    appendInvocationLedger(
      stateRoot,
      { ...common, ts: baseTs + 4000, cwd: outside, inputTokens: 999, outputTokens: 999, costUsd: 9 },
      opts
    );

    // All writes (root, subproject subdir, projectId fallback) land in the parent project's
    // <projectRoot>/.pig-ravity/usage-ledger.jsonl, not in the legacy global stateRoot ledger.
    const sbLedgerPath = path.join(sbRoot, PROJECT_DATA_DIRNAME, "usage-ledger.jsonl");
    assert.equal(sbLedgerPath, getProjectLedgerPath(sbRoot));
    assert.equal(fs.existsSync(sbLedgerPath), true);
    assert.equal(fs.existsSync(getLedgerPath(stateRoot)), false);
    assert.equal(fs.existsSync(path.join(webDir, PROJECT_DATA_DIRNAME)), false);
    assert.equal(fs.existsSync(path.join(subRepo, PROJECT_DATA_DIRNAME)), false);
    assert.equal(fs.existsSync(path.join(outside, PROJECT_DATA_DIRNAME)), false);
    const ledgerLines = fs
      .readFileSync(sbLedgerPath, "utf8")
      .split(/\r?\n/)
      .filter(Boolean);
    assert.equal(ledgerLines.length, 4);
    for (const line of ledgerLines) {
      const rec = JSON.parse(line);
      assert.equal(rec.project, "StupidBrain");
      assert.equal(rec.projectId, "proj-sb");
      assert.equal(rec.projectRoot, normalizedLocalPath(sbRoot));
    }
    // Git exclude stays local (.git/info/exclude) without touching .gitignore.
    assert.equal(fs.existsSync(path.join(sbRoot, ".gitignore")), false);

    const stats = aggregatePluginStats(stateRoot, {
      range: "24h",
      nowMs: now,
      antigravityProjectsDir: projectsDir,
    });
    assert.equal(stats.summary.runs, 4);
    assert.equal(stats.summary.inputTokens, 640);
    assert.equal(stats.summary.outputTokens, 310);
    assert.equal(stats.summary.totalTokens, 950);
    approx(stats.summary.costUsd, 0.065);
    assert.equal(stats.byProject.length, 1);
    const sb = stats.byProject[0];
    assert.equal(sb.project, "StupidBrain");
    assert.equal(sb.cwd, normalizedLocalPath(sbRoot));
    assert.equal(sb.runs, 4);
    assert.equal(sb.totalTokens, 950);
    approx(sb.costUsd, 0.065);
  } finally {
    rmDir(tmp);
    rmDir(stateRoot);
  }
});

await test("Deleting an Antigravity project removes its .pig-ravity data (with live-lock protection) and legacy state dirs", () => {
  const tmp = mkTmp("pig-ag-delete-");
  const stateRoot = mkTmp("pig-ag-delete-state-");
  try {
    const projectsDir = path.join(tmp, "projects");
    fs.mkdirSync(projectsDir, { recursive: true });
    const sbRoot = path.join(tmp, "StupidBrain");
    const sbSub = path.join(sbRoot, "packages", "web");
    const keepRoot = path.join(tmp, "KeepMe");
    const lockedRoot = path.join(tmp, "LockedProj");
    fs.mkdirSync(sbSub, { recursive: true });
    fs.mkdirSync(keepRoot, { recursive: true });
    fs.mkdirSync(lockedRoot, { recursive: true });

    const writeProject = (file, id, name, root) =>
      fs.writeFileSync(
        path.join(projectsDir, file),
        JSON.stringify({
          id,
          name,
          projectResources: { resources: [{ folderUri: pathToFileUri(root) }] },
        }),
        "utf8"
      );
    writeProject("sb.json", "proj-sb", "StupidBrain", sbRoot);
    writeProject("keep.json", "proj-keep", "KeepMe", keepRoot);
    writeProject("locked.json", "proj-locked", "LockedProj", lockedRoot);

    const now = Date.now();
    const HOUR = 60 * 60 * 1000;
    const recLine = (ts, cwd, model, tokens, cost, status = "0") =>
      JSON.stringify({
        ts,
        cwd,
        project: path.basename(cwd),
        provider: "prov",
        model,
        inputTokens: tokens,
        outputTokens: 0,
        costUsd: cost,
        status,
      });

    const sbLedger = getProjectLedgerPath(sbRoot);
    const sbArchive = `${sbLedger}.1`;
    const keepLedger = getProjectLedgerPath(keepRoot);
    const keepArchive = `${keepLedger}.1`;
    fs.mkdirSync(path.dirname(sbLedger), { recursive: true });
    fs.mkdirSync(path.dirname(keepLedger), { recursive: true });
    fs.writeFileSync(
      sbLedger,
      [
        recLine(now - 1 * HOUR, sbRoot, "sb-model", 100, 0.01),
        recLine(now - 2 * HOUR, sbSub, "sb-model", 200, 0.02),
      ].join("\n") + "\n",
      "utf8"
    );
    fs.writeFileSync(
      sbArchive,
      `${recLine(now - 20 * HOUR, sbSub, "sb-model", 400, 0.04, "ERROR")}\n`,
      "utf8"
    );
    fs.writeFileSync(
      keepLedger,
      `${recLine(now - 3 * HOUR, keepRoot, "keep-model", 300, 0.03)}\n`,
      "utf8"
    );
    fs.writeFileSync(
      keepArchive,
      `${recLine(now - 21 * HOUR, keepRoot, "keep-model", 500, 0.05)}\n`,
      "utf8"
    );

    // Business files must never be touched by project cleanup.
    fs.writeFileSync(path.join(sbRoot, "business.txt"), "keep me\n", "utf8");
    fs.writeFileSync(path.join(keepRoot, "business.txt"), "keep me too\n", "utf8");

    // Live-locked project data must be preserved even after the project is deleted.
    const lockedDataDir = ensureProjectDataDir(lockedRoot);
    fs.writeFileSync(
      path.join(lockedDataDir, "lock"),
      JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }),
      "utf8"
    );

    // Legacy stateRoot/repos + sessions fixtures: unreferenced entries are purged,
    // live-locked entries are preserved.
    const legacyLiveLockDir = path.join(stateRoot, "repos", "legacy-live");
    fs.mkdirSync(legacyLiveLockDir, { recursive: true });
    fs.writeFileSync(
      path.join(legacyLiveLockDir, "lock"),
      JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }),
      "utf8"
    );
    const legacyRepoDir = path.join(stateRoot, "repos", "legacy-old");
    fs.mkdirSync(legacyRepoDir, { recursive: true });
    fs.writeFileSync(path.join(legacyRepoDir, "meta.json"), "{}", "utf8");
    const legacySessionsDir = path.join(stateRoot, "sessions");
    fs.mkdirSync(legacySessionsDir, { recursive: true });
    fs.writeFileSync(path.join(legacySessionsDir, "old.json"), "{}", "utf8");

    // Baseline aggregate creates known-projects.json and records all project roots.
    const before = aggregatePluginStats(stateRoot, {
      range: "all",
      nowMs: now,
      antigravityProjectsDir: projectsDir,
    });
    assert.equal(before.summary.runs, 5);
    assert.equal(before.byProject.length, 2);
    const knownPath = path.join(stateRoot, "known-projects.json");
    assert.equal(fs.existsSync(knownPath), true);
    const known = JSON.parse(fs.readFileSync(knownPath, "utf8"));
    assert.equal(known["proj-sb"].root, normalizedLocalPath(sbRoot));
    assert.equal(known["proj-locked"].root, normalizedLocalPath(lockedRoot));

    // Legacy state dirs cleaned while live locks survive.
    assert.equal(fs.existsSync(legacyRepoDir), false);
    assert.equal(fs.existsSync(legacyLiveLockDir), true);
    assert.equal(fs.existsSync(legacySessionsDir), false);

    // Simulate deleting StupidBrain + LockedProj from Antigravity.
    fs.rmSync(path.join(projectsDir, "sb.json"));
    fs.rmSync(path.join(projectsDir, "locked.json"));

    const cleanup = syncKnownProjectsAndCleanupDeleted(
      stateRoot,
      loadAntigravityProjects(projectsDir)
    );
    assert.equal(
      cleanup.removedProjectDataDirs.includes(path.resolve(sbRoot, PROJECT_DATA_DIRNAME)),
      true
    );
    assert.equal(
      cleanup.removedProjectDataDirs.some((p) => p.includes("LockedProj")),
      false
    );

    // Deleted project's data dir removed, business files intact, live-locked dir kept.
    assert.equal(fs.existsSync(path.join(sbRoot, PROJECT_DATA_DIRNAME)), false);
    assert.equal(fs.readFileSync(path.join(sbRoot, "business.txt"), "utf8"), "keep me\n");
    assert.equal(fs.existsSync(lockedDataDir), true);
    assert.equal(fs.existsSync(keepLedger), true);
    assert.equal(fs.readFileSync(path.join(keepRoot, "business.txt"), "utf8"), "keep me too\n");

    const after = aggregatePluginStats(stateRoot, {
      range: "all",
      nowMs: now,
      antigravityProjectsDir: projectsDir,
    });
    assert.equal(after.summary.runs, 2);
    assert.equal(after.summary.totalTokens, 800);
    approx(after.summary.costUsd, 0.08);
    assert.equal(after.byModel.some((m) => m.model === "sb-model"), false);
    assert.equal(after.byModel.some((m) => m.model === "keep-model"), true);
    assert.equal(after.byProject.length, 1);
    assert.equal(after.byProject[0].project, "KeepMe");
    assert.equal(after.byProject[0].runs, 2);
    assert.equal(after.recent.length, 2);
    assert.equal(after.recent.some((r) => r.project === "StupidBrain"), false);

    const knownAfter = JSON.parse(fs.readFileSync(knownPath, "utf8"));
    assert.equal(Object.prototype.hasOwnProperty.call(knownAfter, "proj-sb"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(knownAfter, "proj-keep"), true);

    // Cached: no project/ledger change means the next sync is skipped.
    const secondSync = syncLedgerWithAntigravityProjects(
      stateRoot,
      loadAntigravityProjects(projectsDir)
    );
    assert.equal(secondSync.skipped, true);
    assert.equal(secondSync.removed, 0);
  } finally {
    rmDir(tmp);
    rmDir(stateRoot);
  }
});

await test("Legacy global ledger migrates losslessly into per-project .pig-ravity ledgers", () => {
  const tmp = mkTmp("pig-migrate-");
  const stateRoot = mkTmp("pig-migrate-state-");
  try {
    const projectsDir = path.join(tmp, "projects");
    fs.mkdirSync(projectsDir, { recursive: true });
    const alphaRoot = path.join(tmp, "Alpha");
    const betaRoot = path.join(tmp, "Beta");
    const outside = path.join(tmp, "Outside");
    fs.mkdirSync(alphaRoot, { recursive: true });
    fs.mkdirSync(betaRoot, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    const writeProject = (file, id, name, root) =>
      fs.writeFileSync(
        path.join(projectsDir, file),
        JSON.stringify({
          id,
          name,
          projectResources: { resources: [{ folderUri: pathToFileUri(root) }] },
        }),
        "utf8"
      );
    writeProject("alpha.json", "id-alpha", "Alpha", alphaRoot);
    writeProject("beta.json", "id-beta", "Beta", betaRoot);

    const now = Date.now();
    const HOUR = 60 * 60 * 1000;
    const legacyMain = getLedgerPath(stateRoot);
    const legacyArchive = `${legacyMain}.1`;
    fs.mkdirSync(stateRoot, { recursive: true });

    // Pre-existing project record that must dedup against legacy migration.
    const alphaExisting = {
      ts: now - 5 * HOUR,
      cwd: alphaRoot,
      project: "Alpha",
      projectId: "id-alpha",
      projectRoot: normalizedLocalPath(alphaRoot),
      provider: "prov-a",
      model: "model-a",
      steps: 2,
      elapsedMs: 1200,
      inputTokens: 111,
      outputTokens: 22,
      costUsd: 0.011,
      status: "0",
    };
    const alphaLedger = getProjectLedgerPath(alphaRoot);
    fs.mkdirSync(path.dirname(alphaLedger), { recursive: true });
    fs.writeFileSync(alphaLedger, `${JSON.stringify(alphaExisting)}\n`, "utf8");

    const alphaRec1 = {
      ts: now - 1 * HOUR,
      cwd: alphaRoot,
      project: "Alpha",
      provider: "prov-a",
      model: "model-a",
      steps: 3,
      elapsedMs: 2000,
      inputTokens: 100,
      outputTokens: 20,
      costUsd: 0.01,
      status: "0",
    };
    const alphaRec2 = {
      ts: now - 2 * HOUR,
      cwd: path.join(alphaRoot, "packages", "web"),
      project: "Alpha",
      provider: "prov-a",
      model: "model-a2",
      steps: 1,
      elapsedMs: 500,
      inputTokens: 50,
      outputTokens: 10,
      costUsd: 0.005,
      status: "MAX_STEPS_REACHED",
    };
    const betaRec = {
      ts: now - 3 * HOUR,
      cwd: outside,
      project: "Beta",
      projectId: "id-beta",
      provider: "prov-b",
      model: "model-b",
      steps: 4,
      elapsedMs: 3000,
      inputTokens: 200,
      outputTokens: 40,
      costUsd: 0.02,
      status: "0",
    };
    const orphanRec = {
      ts: now - 4 * HOUR,
      cwd: outside,
      project: "Orphan",
      provider: "prov-o",
      model: "model-o",
      inputTokens: 999,
      outputTokens: 999,
      costUsd: 9,
      status: "0",
    };
    fs.writeFileSync(
      legacyMain,
      `${[alphaRec1, betaRec, orphanRec, alphaExisting]
        .map((r) => JSON.stringify(r))
        .join("\n")}\n{broken-json\n`,
      "utf8"
    );
    fs.writeFileSync(
      legacyArchive,
      `${[alphaRec2, alphaRec1].map((r) => JSON.stringify(r)).join("\n")}\n`,
      "utf8"
    );

    const projectsInfo = loadAntigravityProjects(projectsDir);
    const mig = migrateLegacyGlobalLedgerToProjects(stateRoot, projectsInfo);
    assert.equal(mig.migratedRecords, 3);
    assert.equal(mig.droppedRecords, 2); // orphan record + malformed line
    assert.equal(fs.existsSync(legacyMain), false);
    assert.equal(fs.existsSync(legacyArchive), false);

    const alphaLines = fs
      .readFileSync(alphaLedger, "utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    assert.equal(alphaLines.length, 3); // existing + alphaRec1 + alphaRec2 (deduped)
    for (const rec of alphaLines) {
      assert.equal(rec.project, "Alpha");
      assert.equal(rec.projectId, "id-alpha");
      assert.equal(rec.projectRoot, normalizedLocalPath(alphaRoot));
    }
    const alphaSubRec = alphaLines.find((r) => r.model === "model-a2");
    assert.ok(alphaSubRec);
    assert.equal(alphaSubRec.status, "MAX_STEPS_REACHED");
    assert.equal(alphaSubRec.inputTokens, 50);
    approx(alphaSubRec.costUsd, 0.005);

    const betaLedger = getProjectLedgerPath(betaRoot);
    const betaLines = fs
      .readFileSync(betaLedger, "utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    assert.equal(betaLines.length, 1);
    assert.equal(betaLines[0].project, "Beta");
    assert.equal(betaLines[0].projectId, "id-beta");
    assert.equal(betaLines[0].projectRoot, normalizedLocalPath(betaRoot));
    assert.equal(betaLines[0].inputTokens, 200);
    approx(betaLines[0].costUsd, 0.02);

    // Second migration is a no-op and aggregation sees both projects without duplication.
    const again = migrateLegacyGlobalLedgerToProjects(stateRoot, projectsInfo);
    assert.equal(again.migratedRecords, 0);
    const stats = aggregatePluginStats(stateRoot, {
      range: "all",
      nowMs: now,
      antigravityProjectsDir: projectsDir,
    });
    assert.equal(stats.summary.runs, 4);
    assert.equal(stats.byProject.length, 2);
    assert.equal(stats.summary.inputTokens, 111 + 100 + 50 + 200);
    assert.equal(stats.summary.outputTokens, 22 + 20 + 10 + 40);
    approx(stats.summary.costUsd, 0.011 + 0.01 + 0.005 + 0.02);
    assert.equal(stats.byModel.some((m) => m.model === "model-o"), false);
  } finally {
    rmDir(tmp);
    rmDir(stateRoot);
  }
});

await test("ensureGitInfoExclude injects .pig-ravity locally for repos and worktrees, skipping non-git dirs", () => {
  const tmp = mkTmp("pig-exclude-");
  try {
    const repo = path.join(tmp, "repo");
    fs.mkdirSync(path.join(repo, ".git", "info"), { recursive: true });
    const excludePath = path.join(repo, ".git", "info", "exclude");
    fs.writeFileSync(excludePath, "# custom\ncustom.tmp\n", "utf8");
    assert.equal(ensureGitInfoExclude(repo), true);
    const content = fs.readFileSync(excludePath, "utf8");
    assert.match(content, /# custom\ncustom\.tmp/);
    assert.match(content, /# PiG-ravity local project data\n\.pig-ravity\/\n/);
    assert.equal(ensureGitInfoExclude(repo), false);
    assert.equal(fs.readFileSync(excludePath, "utf8"), content);
    assert.equal(fs.existsSync(path.join(repo, ".gitignore")), false);

    // An existing `.pig-ravity` line (without trailing slash) also counts as present.
    const repo2 = path.join(tmp, "repo2");
    fs.mkdirSync(path.join(repo2, ".git", "info"), { recursive: true });
    const exclude2 = path.join(repo2, ".git", "info", "exclude");
    fs.writeFileSync(exclude2, ".pig-ravity\n", "utf8");
    assert.equal(ensureGitInfoExclude(repo2), false);
    assert.equal(fs.readFileSync(exclude2, "utf8"), ".pig-ravity\n");

    // Worktree/submodule style: .git file -> gitdir + commondir -> main repo info/exclude.
    const main = path.join(tmp, "main");
    const worktreeGitDir = path.join(main, ".git", "worktrees", "wt");
    fs.mkdirSync(worktreeGitDir, { recursive: true });
    fs.writeFileSync(path.join(worktreeGitDir, "commondir"), "../..\n", "utf8");
    const wt = path.join(tmp, "wt");
    fs.mkdirSync(wt, { recursive: true });
    fs.writeFileSync(
      path.join(wt, ".git"),
      `gitdir: ${path.relative(wt, worktreeGitDir).replaceAll("\\", "/")}\n`,
      "utf8"
    );
    assert.equal(ensureGitInfoExclude(wt), true);
    const mainExclude = path.join(main, ".git", "info", "exclude");
    assert.equal(fs.existsSync(mainExclude), true);
    assert.match(fs.readFileSync(mainExclude, "utf8"), /\.pig-ravity\//);

    // Non-git directory is silently skipped.
    const plain = path.join(tmp, "plain");
    fs.mkdirSync(plain, { recursive: true });
    assert.equal(ensureGitInfoExclude(plain), false);
    assert.equal(fs.existsSync(path.join(plain, ".git")), false);
    assert.equal(fs.existsSync(path.join(plain, ".pig-ravity")), false);
    assert.equal(ensureProjectDataDir(plain), getProjectDataDir(plain));
    assert.equal(fs.existsSync(path.join(plain, ".gitignore")), false);

    // resolveProjectDataRoot: inactive falls back to repoRoot/cwd; active prefers project root.
    const prevEnv = process.env.PIG_ANTIGRAVITY_PROJECTS_DIR;
    try {
      process.env.PIG_ANTIGRAVITY_PROJECTS_DIR = "";
      assert.equal(
        resolveProjectDataRoot(path.join(repo, "sub"), { repoRoot: repo }).projectRoot,
        repo
      );
      assert.equal(resolveProjectDataRoot(plain).projectRoot, path.resolve(plain));

      const projectsDir = path.join(tmp, "projects");
      fs.mkdirSync(projectsDir, { recursive: true });
      fs.writeFileSync(
        path.join(projectsDir, "p.json"),
        JSON.stringify({
          id: "p1",
          name: "P1",
          projectResources: { resources: [{ folderUri: pathToFileUri(plain) }] },
        }),
        "utf8"
      );
      process.env.PIG_ANTIGRAVITY_PROJECTS_DIR = projectsDir;
      const r3 = resolveProjectDataRoot(path.join(plain, "nested"), { repoRoot: repo });
      assert.equal(r3.projectRoot, normalizedLocalPath(plain));
      assert.equal(r3.project?.id, "p1");
      assert.equal(r3.dataDir, path.join(normalizedLocalPath(plain), PROJECT_DATA_DIRNAME));
      const r4 = resolveProjectDataRoot(path.join(tmp, "elsewhere"), { repoRoot: repo });
      assert.equal(r4.projectRoot, repo);
      assert.equal(r4.project, null);
    } finally {
      process.env.PIG_ANTIGRAVITY_PROJECTS_DIR = prevEnv;
    }
  } finally {
    rmDir(tmp);
  }
});

// ===========================================================================
// 3. Scope guard, Git rollback & lock
// ===========================================================================

await test("isToolWritePathAllowed enforces whitelist, traversal and subdir root disambiguation", () => {
  const base = mkTmp("pig-scope-test-");
  try {
    const subDir = path.join(base, "sub");
    fs.mkdirSync(subDir, { recursive: true });
    fs.mkdirSync(path.join(base, "src", "sub"), { recursive: true });

    const flatSnap = { isGitRepo: false, repoRoot: null, cwdPrefix: "" };
    assert.equal(isToolWritePathAllowed("src/a.ts", base, flatSnap, ["src/a.ts"]).allowed, true);
    assert.equal(isToolWritePathAllowed("src/sub/x.ts", base, flatSnap, ["src/"]).allowed, true);
    assert.equal(isToolWritePathAllowed("src/b.ts", base, flatSnap, ["src/a.ts"]).allowed, false);
    assert.equal(
      isToolWritePathAllowed("../outside.txt", base, flatSnap, ["src/"], true).allowed,
      false
    );
    assert.equal(isToolWritePathAllowed("", base, flatSnap, ["src/"]).allowed, false);
    assert.equal(isToolWritePathAllowed("src/a.ts", base, flatSnap, []).allowed, false);
    assert.equal(
      isToolWritePathAllowed("src/b.ts", base, flatSnap, ["src/a.ts"], true).allowed,
      true
    );

    const gitSubSnap = { isGitRepo: true, repoRoot: base, cwdPrefix: "sub" };
    const rootPkg = isToolWritePathAllowed("package.json", subDir, gitSubSnap, ["package.json"]);
    assert.equal(rootPkg.allowed, true);
    assert.equal(rootPkg.relPath, "sub/package.json");

    const escapePkg = isToolWritePathAllowed(
      "../package.json",
      subDir,
      gitSubSnap,
      ["package.json"]
    );
    assert.equal(escapePkg.allowed, false);

    // .pig-ravity/ is blocked even when unrestricted or matching a broad whitelist,
    // unless explicitly listed in allowedFiles.
    const ledgerPath = `${PROJECT_DATA_DIRNAME}/usage-ledger.jsonl`;
    const blockedUnrestricted = isToolWritePathAllowed(
      ledgerPath,
      base,
      flatSnap,
      ["src/"],
      true
    );
    assert.equal(blockedUnrestricted.allowed, false);
    assert.match(blockedUnrestricted.reason, /PROJECT_DATA_BLOCKED/);
    const blockedBroad = isToolWritePathAllowed(ledgerPath, base, flatSnap, ["src/"]);
    assert.equal(blockedBroad.allowed, false);
    assert.match(blockedBroad.reason, /PROJECT_DATA_BLOCKED/);
    assert.equal(
      isToolWritePathAllowed(ledgerPath, base, flatSnap, [`${PROJECT_DATA_DIRNAME}/`]).allowed,
      true
    );
    assert.equal(
      isToolWritePathAllowed(`${PROJECT_DATA_DIRNAME}-other/x.ts`, base, flatSnap, [
        `${PROJECT_DATA_DIRNAME}-other/`,
      ]).allowed,
      true
    );
  } finally {
    rmDir(base);
  }
});

await test("captureRepoSnapshot and enforceScopeAndRollback ignore .pig-ravity project data", () => {
  const tmpRepo = mkTmp("pig-guard-pigravity-");
  try {
    initGitRepo(tmpRepo);
    fs.writeFileSync(path.join(tmpRepo, "allowed.txt"), "v1\n");
    fs.writeFileSync(path.join(tmpRepo, "outside.txt"), "orig\n");
    git(tmpRepo, ["add", "."]);
    git(tmpRepo, ["commit", "-m", "init"]);

    // Simulate worker/plugin writing runtime data inside .pig-ravity before snapshot.
    fs.mkdirSync(path.join(tmpRepo, PROJECT_DATA_DIRNAME), { recursive: true });
    fs.writeFileSync(
      path.join(tmpRepo, PROJECT_DATA_DIRNAME, "usage-ledger.jsonl"),
      "{\"ts\":1}\n",
      "utf8"
    );
    fs.writeFileSync(path.join(tmpRepo, "untracked.txt"), "x\n");

    const snap = captureRepoSnapshot(tmpRepo);
    assert.equal(snap.isGitRepo, true);
    assert.equal(snap.statusMap.has("untracked.txt"), true);
    assert.equal(snap.statusMap.has(`${PROJECT_DATA_DIRNAME}/usage-ledger.jsonl`), false);
    assert.equal(snap.statusMap.has(`${PROJECT_DATA_DIRNAME}/reports/new.md`), false);

    // Runtime writes under .pig-ravity must never be rolled back as scope escapes.
    fs.writeFileSync(path.join(tmpRepo, "allowed.txt"), "v2\n");
    fs.writeFileSync(path.join(tmpRepo, "outside.txt"), "bad\n");
    fs.mkdirSync(path.join(tmpRepo, PROJECT_DATA_DIRNAME, "reports"), { recursive: true });
    const reportPath = path.join(tmpRepo, PROJECT_DATA_DIRNAME, "reports", "run.md");
    fs.writeFileSync(reportPath, "report\n", "utf8");

    const res = enforceScopeAndRollback(snap, ["allowed.txt"], false);
    assert.equal(res.checked, true);
    assert.deepEqual(res.keptAllowed, ["allowed.txt"]);
    assert.equal(fs.readFileSync(path.join(tmpRepo, "outside.txt"), "utf8"), "orig\n");
    assert.equal(fs.readFileSync(reportPath, "utf8"), "report\n");
    assert.equal(
      fs.existsSync(path.join(tmpRepo, PROJECT_DATA_DIRNAME, "usage-ledger.jsonl")),
      true
    );
    assert.equal(
      res.rolledBack.some((x) => x.includes(PROJECT_DATA_DIRNAME)),
      false
    );
    assert.equal(
      res.modifiedPreExisting.some((x) => x.includes(PROJECT_DATA_DIRNAME)),
      false
    );
  } finally {
    rmDir(tmpRepo);
  }
});

await test("isForbiddenBashCommand blocks history/destructive git commands and allows read-only ones", () => {
  const forbidden = [
    "git commit -m 'hi'",
    "git push origin main",
    "git -C . push origin main",
    "git reset --hard HEAD~1",
    "git checkout -- src/a.ts",
    "git clean -fd",
    "git commit-tree abc123 -m msg",
    "git update-ref refs/heads/main abc",
  ];
  for (const cmd of forbidden) {
    assert.equal(isForbiddenBashCommand(cmd).forbidden, true, `expected forbidden: ${cmd}`);
  }
  const allowed = ["git status", "git diff --stat", "git log --oneline -5"];
  for (const cmd of allowed) {
    assert.equal(isForbiddenBashCommand(cmd).forbidden, false, `expected allowed: ${cmd}`);
  }
});

await test("enforceScopeAndRollback reverts escapes, restores renames, and detects pre-existing tampering", () => {
  const tmpRepo = mkTmp("pig-guard-test-");
  try {
    initGitRepo(tmpRepo);
    fs.writeFileSync(path.join(tmpRepo, "allowed.txt"), "v1\n");
    fs.writeFileSync(path.join(tmpRepo, "outside.txt"), "orig\n");
    fs.writeFileSync(path.join(tmpRepo, "predirty-untouched.txt"), "base\n");
    fs.writeFileSync(path.join(tmpRepo, "predirty-tampered.txt"), "base\n");
    fs.writeFileSync(path.join(tmpRepo, "predirty-reverted.txt"), "base\n");
    fs.writeFileSync(path.join(tmpRepo, "rename-src.txt"), "secret\n");
    git(tmpRepo, ["add", "."]);
    git(tmpRepo, ["commit", "-m", "init"]);

    fs.writeFileSync(path.join(tmpRepo, "predirty-untouched.txt"), "user-edit\n");
    fs.writeFileSync(path.join(tmpRepo, "predirty-tampered.txt"), "user-edit\n");
    fs.writeFileSync(path.join(tmpRepo, "predirty-reverted.txt"), "user-edit\n");

    const snap = captureRepoSnapshot(tmpRepo);
    assert.equal(snap.isGitRepo, true);

    // Simulated worker actions
    fs.writeFileSync(path.join(tmpRepo, "allowed.txt"), "v2\n");
    fs.writeFileSync(path.join(tmpRepo, "outside.txt"), "bad\n");
    fs.writeFileSync(path.join(tmpRepo, "sneaky.txt"), "untracked\n");
    fs.writeFileSync(path.join(tmpRepo, "predirty-tampered.txt"), "tampered\n");
    git(tmpRepo, ["mv", "rename-src.txt", "allowed-renamed.txt"]);
    // Pre-existing dirty tracked file wiped via git checkout
    git(tmpRepo, ["checkout", "--", "predirty-reverted.txt"]);

    const res = enforceScopeAndRollback(snap, ["allowed.txt", "allowed-renamed.txt"], false);
    assert.equal(res.checked, true);
    assert.deepEqual(res.keptAllowed, ["allowed.txt"]);
    assert.equal(fs.readFileSync(path.join(tmpRepo, "outside.txt"), "utf8"), "orig\n");
    assert.equal(fs.existsSync(path.join(tmpRepo, "sneaky.txt")), false);
    assert.equal(fs.existsSync(path.join(tmpRepo, "rename-src.txt")), true);
    assert.equal(fs.existsSync(path.join(tmpRepo, "allowed-renamed.txt")), false);
    assert.equal(
      res.modifiedPreExisting.some((x) => x.includes("predirty-tampered.txt")),
      true
    );
    assert.equal(
      res.modifiedPreExisting.some((x) => x.includes("predirty-untouched.txt")),
      false
    );
    assert.equal(
      res.modifiedPreExisting.some((x) => x.includes("predirty-reverted.txt")),
      true
    );
  } finally {
    rmDir(tmpRepo);
  }
});

await test("enforceScopeAndRollback detects deletion of a pre-existing untracked file", () => {
  const tmpRepo = mkTmp("pig-guard-untracked-test-");
  try {
    initGitRepo(tmpRepo);
    fs.writeFileSync(path.join(tmpRepo, "tracked.txt"), "base\n");
    git(tmpRepo, ["add", "."]);
    git(tmpRepo, ["commit", "-m", "init"]);

    const untracked = path.join(tmpRepo, "pre-existing-untracked.txt");
    fs.writeFileSync(untracked, "keep-me\n");

    const snap = captureRepoSnapshot(tmpRepo);
    assert.equal(snap.statusMap.get("pre-existing-untracked.txt"), "??");

    fs.rmSync(untracked, { force: true });

    const res = enforceScopeAndRollback(snap, ["tracked.txt"], false);
    assert.equal(res.checked, true);
    assert.equal(
      res.modifiedPreExisting.some((x) => x.includes("pre-existing-untracked.txt")),
      true
    );
  } finally {
    rmDir(tmpRepo);
  }
});

await test("acquireLockWithStaleRecovery recovers dead PID locks and rejects live PID locks", () => {
  const tmpDir = mkTmp("pig-lock-test-");
  const lockPath = path.join(tmpDir, "lock");
  try {
    const dead = spawnSync(process.execPath, ["-e", "process.exit(0)"], {
      encoding: "utf8",
    });
    const deadPid = dead.pid;
    fs.writeFileSync(
      lockPath,
      JSON.stringify({ pid: deadPid, startedAt: new Date().toISOString() }),
      "utf8"
    );
    const r1 = acquireLockWithStaleRecovery(lockPath);
    assert.equal(r1.acquired, true);
    assert.equal(r1.recoveredStale, true);
    const r2 = acquireLockWithStaleRecovery(lockPath);
    assert.equal(r2.acquired, false);
    assert.match(r2.reason, /busy: another pig_run execution/);
  } finally {
    rmDir(tmpDir);
  }
});

// ===========================================================================
// 4. Worker end-to-end with mock Agent/models
// ===========================================================================

function makeWorkerModel(id = "mock-model") {
  return {
    id,
    name: id,
    provider: "mock-prov",
    api: "openai-completions",
    baseUrl: "https://example.invalid/v1",
    reasoning: true,
    input: ["text"],
    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 8192,
    maxTokens: 1024,
  };
}

function createMockModels(model) {
  return {
    getProviders: () => [{ id: model.provider, name: "Mock Provider" }],
    getProvider: (id) =>
      id === model.provider
        ? {
            id,
            getModels: () => [model],
            getDefaultModelId: () => model.id,
          }
        : null,
    getModels: (id) => (id === model.provider ? [model] : []),
    getModel: (pid, mid) =>
      pid === model.provider && mid === model.id ? model : null,
    checkProviderAuth: async () => false,
    checkAuth: async () => false,
  };
}

function makeMockCoding() {
  return {
    createReadOnlyTools: () => [
      { name: "read" },
      { name: "grep" },
      { name: "find" },
      { name: "ls" },
    ],
    createReadTool: () => ({ name: "read" }),
    createEditTool: () => ({ name: "edit" }),
    createWriteTool: () => ({ name: "write" }),
    createBashTool: () => ({ name: "bash" }),
    createPowerShellTool: () => ({ name: "powershell" }),
    createGrepTool: () => ({ name: "grep" }),
    createFindTool: () => ({ name: "find" }),
    createLsTool: () => ({ name: "ls" }),
  };
}

function createMockAgentClass({ onPrompt, captured } = {}) {
  return class MockAgent {
    constructor(options) {
      this.options = options;
      this.state = { messages: [] };
      this.aborted = false;
      if (captured) captured.options = options;
    }
    subscribe() {
      return () => {};
    }
    abort() {
      this.aborted = true;
    }
    async prompt(promptText) {
      if (onPrompt) await onPrompt(this, promptText);
      const usage = {
        input: 100,
        output: 50,
        cacheRead: 10,
        cacheWrite: 5,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      };
      const message = {
        role: "assistant",
        content: [{ type: "text", text: "mock step complete" }],
        usage,
        stopReason: "stop",
      };
      this.state.messages.push(message);
      if (typeof this.options.finishTurn === "function") {
        await this.options.finishTurn({ message, toolResults: [] });
      }
      return "done";
    }
  };
}

function makeWorkerDeps(overrides = {}) {
  const { model = makeWorkerModel(), mockModels, ...rest } = overrides;
  const models = mockModels || createMockModels(model);
  const defaults = {
    getPiModels: async () => models,
    getBuiltinProviderEnvMap: async () =>
      new Map([[model.provider, ["MOCK_API_KEY"]]]),
    resolveProviderApiKey: () => ({
      key: "test-key-1234567890",
      source: "test",
      maskedHint: "test...7890",
      envCandidates: ["MOCK_API_KEY"],
    }),
    resolvePiModel: async (pid, mid) => ({
      models,
      model: pid === model.provider && mid === model.id ? model : null,
      supportedThinkingLevels: ["low", "high"],
    }),
    captureRepoSnapshot: () => ({
      isGitRepo: false,
      repoRoot: null,
      cwdPrefix: "",
      statusMap: null,
      dirtyHashes: null,
    }),
    enforceScopeAndRollback: () => ({
      checked: false,
      reason: "not_a_git_repo",
      rolledBack: [],
      modifiedPreExisting: [],
      restoreFailed: [],
      keptAllowed: [],
    }),
    Agent: createMockAgentClass(),
    coding: makeMockCoding(),
  };
  return { ...defaults, ...rest };
}

await test("Worker read_only mounts only read/grep/find/ls and writes new-format ledger entry", async () => {
  const tmp = mkTmp("pig-worker-ro-test-");
  const stateRoot = mkTmp("pig-worker-ro-state-");
  try {
    const captured = {};
    const model = makeWorkerModel();
    const deps = makeWorkerDeps({
      model,
      Agent: createMockAgentClass({ captured }),
    });
    const res = await runPiWorkerTask(
      {
        task: "Inspect repository",
        provider: "mock-prov",
        model: "mock-model",
        read_only: true,
        cwd: tmp,
      },
      { stateRoot, logger: { info() {}, warn() {}, error() {} }, deps }
    );

    assert.equal(res.isError, false);
    assert.match(res.content[0].text, /status: 0/);

    const tools = captured.options?.initialState?.tools || [];
    const toolNames = tools.map((t) => t.name);
    assert.deepEqual(toolNames, ["read", "grep", "find", "ls"]);
    assert.equal(toolNames.includes("bash"), false);
    assert.equal(toolNames.includes("powershell"), false);

    // Project data (ledger, reports, sessions, lock) lives in <projectRoot>/.pig-ravity/.
    const dataDir = getProjectDataDir(path.resolve(tmp));
    assert.equal(fs.existsSync(path.join(dataDir, "lock")), false);
    const reportFiles = fs
      .readdirSync(path.join(dataDir, "reports"))
      .filter((n) => n.endsWith(".md"));
    assert.ok(reportFiles.length >= 1);
    assert.equal(fs.existsSync(path.join(stateRoot, "repos")), false);
    assert.equal(fs.existsSync(path.join(stateRoot, "sessions")), false);

    const ledgerLines = fs
      .readFileSync(getProjectLedgerPath(tmp), "utf8")
      .split(/\r?\n/)
      .filter(Boolean);
    assert.ok(ledgerLines.length >= 1);
    const last = JSON.parse(ledgerLines[ledgerLines.length - 1]);
    assert.equal(last.readOnly, true);
    assert.equal(last.provider, "mock-prov");
    assert.equal(last.model, "mock-model");
    assert.equal(last.status, "0");
    assert.equal(last.steps, 1);
    assert.equal(typeof last.elapsedMs, "number");
    assert.equal(typeof last.costUsd, "number");
    assert.ok(last.costUsd > 0);
    assert.equal(last.inputTokens, 115);
    assert.equal(last.outputTokens, 50);
    assert.equal(last.cacheReadTokens, 10);
    assert.equal(last.cacheWriteTokens, 5);
  } finally {
    rmDir(tmp);
    rmDir(stateRoot);
  }
});

await test("Worker rejects disallowed arguments and missing provider configuration", async () => {
  const tmp = mkTmp("pig-worker-validate-test-");
  const stateRoot = mkTmp("pig-worker-validate-state-");
  try {
    const restricted = await runPiWorkerTask(
      {
        task: "Try unrestricted",
        allow_unrestricted: true,
        allowed_files: ["a.txt"],
        provider: "mock-prov",
        model: "mock-model",
        cwd: tmp,
      },
      { stateRoot, deps: makeWorkerDeps() }
    );
    assert.equal(restricted.isError, true);
    assert.match(restricted.content[0].text, /ALLOW_UNRESTRICTED_DISABLED/);

    const badBool = await runPiWorkerTask(
      { task: "Bad bool", read_only: "false", cwd: tmp },
      { stateRoot, deps: makeWorkerDeps() }
    );
    assert.equal(badBool.isError, true);
    assert.match(badBool.content[0].text, /read_only must be a boolean/);

    const noProvider = await runPiWorkerTask(
      { task: "No provider", read_only: true, cwd: tmp },
      { stateRoot, deps: makeWorkerDeps() }
    );
    assert.equal(noProvider.isError, true);
    assert.match(noProvider.content[0].text, /NO_PROVIDER_CONFIGURED/);
  } finally {
    rmDir(tmp);
    rmDir(stateRoot);
  }
});

await test("Worker clamps huge timeout_sec instead of overflowing to immediate timeout", async () => {
  const tmp = mkTmp("pig-worker-timeout-test-");
  const stateRoot = mkTmp("pig-worker-timeout-state-");
  try {
    let startFields = null;
    const logger = {
      info(event, fields) {
        if (event === "pig_run.start") startFields = fields;
      },
      warn() {},
      error() {},
    };
    const res = await runPiWorkerTask(
      {
        task: "Clamp timeout",
        provider: "mock-prov",
        model: "mock-model",
        read_only: true,
        timeout_sec: 999999999,
        cwd: tmp,
      },
      { stateRoot, logger, deps: makeWorkerDeps() }
    );
    assert.equal(res.isError, false);
    assert.match(res.content[0].text, /status: 0/);
    assert.ok(startFields, "expected pig_run.start log");
    assert.equal(startFields.timeoutSec, 3600);
  } finally {
    rmDir(tmp);
    rmDir(stateRoot);
  }
});

await test("Worker keeps lock held during rollback, releases it afterward, and never leaks on exception", async () => {
  const tmp = mkTmp("pig-worker-lock-test-");
  const stateRoot = mkTmp("pig-worker-lock-state-");
  try {
    const lockPath = path.join(getProjectDataDir(path.resolve(tmp)), "lock");

    let lockDuringRun = false;
    let lockDuringRollback = false;
    const model = makeWorkerModel();
    const Agent = createMockAgentClass({
      onPrompt: async () => {
        lockDuringRun = fs.existsSync(lockPath);
      },
    });
    const res = await runPiWorkerTask(
      {
        task: "Write allowed file",
        provider: "mock-prov",
        model: "mock-model",
        allowed_files: ["allowed.txt"],
        cwd: tmp,
      },
      {
        stateRoot,
        deps: makeWorkerDeps({
          model,
          Agent,
          enforceScopeAndRollback: () => {
            lockDuringRollback = fs.existsSync(lockPath);
            return {
              checked: false,
              reason: "not_a_git_repo",
              rolledBack: [],
              modifiedPreExisting: [],
              restoreFailed: [],
              keptAllowed: [],
            };
          },
        }),
      }
    );
    assert.equal(res.isError, false);
    assert.equal(lockDuringRun, true, "lock must be held during worker execution");
    assert.equal(lockDuringRollback, true, "lock must be held while rollback runs");
    assert.equal(fs.existsSync(lockPath), false, "lock must be released after completion");

    // Exception thrown during execution must not leak the lock.
    let threw = false;
    try {
      await runPiWorkerTask(
        {
          task: "Throw during rollback",
          provider: "mock-prov",
          model: "mock-model",
          allowed_files: ["allowed.txt"],
          cwd: tmp,
        },
        {
          stateRoot,
          deps: makeWorkerDeps({
            model,
            enforceScopeAndRollback: () => {
              throw new Error("rollback boom");
            },
          }),
        }
      );
    } catch (err) {
      threw = true;
      assert.match(err.message, /rollback boom/);
    }
    assert.equal(threw, true);
    assert.equal(fs.existsSync(lockPath), false, "lock must not leak after exception");
    const settled = await waitForActiveWorkersShutdown(1000);
    assert.equal(settled, true);
  } finally {
    rmDir(tmp);
    rmDir(stateRoot);
  }
});

await test("Worker shares the same repo lock between repo root and repo/sub", async () => {
  const tmpRepo = mkTmp("pig-worker-shared-lock-repo-");
  const stateRoot = mkTmp("pig-worker-shared-lock-state-");
  let releaseGate = null;
  let firstPromise = null;
  try {
    initGitRepo(tmpRepo);
    fs.writeFileSync(path.join(tmpRepo, "seed.txt"), "seed\n");
    const subDir = path.join(tmpRepo, "sub");
    fs.mkdirSync(subDir, { recursive: true });

    let markStarted;
    const started = new Promise((resolve) => {
      markStarted = resolve;
    });
    const gate = new Promise((resolve) => {
      releaseGate = resolve;
    });
    const model = makeWorkerModel();
    const Agent1 = createMockAgentClass({
      onPrompt: async () => {
        markStarted();
        await gate;
      },
    });
    firstPromise = runPiWorkerTask(
      {
        task: "Hold repo lock",
        provider: "mock-prov",
        model: "mock-model",
        read_only: true,
        cwd: tmpRepo,
      },
      {
        stateRoot,
        deps: makeWorkerDeps({
          model,
          Agent: Agent1,
          captureRepoSnapshot,
          enforceScopeAndRollback,
        }),
      }
    );
    await started;

    const lockPath = path.join(getProjectDataDir(canonicalRealpath(tmpRepo)), "lock");
    assert.equal(fs.existsSync(lockPath), true, "root worker should hold the repo lock");

    const subResult = await runPiWorkerTask(
      {
        task: "Subdir should be busy",
        provider: "mock-prov",
        model: "mock-model",
        read_only: true,
        cwd: subDir,
      },
      {
        stateRoot,
        deps: makeWorkerDeps({
          model,
          captureRepoSnapshot,
          enforceScopeAndRollback,
        }),
      }
    );
    assert.equal(subResult.isError, true);
    assert.match(subResult.content[0].text, /busy: another pig_run execution/);

    releaseGate();
    releaseGate = null;
    const firstResult = await firstPromise;
    firstPromise = null;
    assert.equal(firstResult.isError, false);
    assert.match(firstResult.content[0].text, /status: 0/);
    assert.equal(fs.existsSync(lockPath), false);
  } finally {
    if (releaseGate) releaseGate();
    if (firstPromise) {
      try {
        await firstPromise;
      } catch {
        // ignore cleanup errors
      }
    }
    rmDir(tmpRepo);
    rmDir(stateRoot);
  }
});

await test("Worker escalates git_status_failed to SCOPE_CHECK_FAILED error result", async () => {
  const tmpRepo = mkTmp("pig-worker-status-fail-");
  const stateRoot = mkTmp("pig-worker-status-fail-state-");
  try {
    const root = canonicalRealpath(tmpRepo);
    const snapshot = {
      isGitRepo: true,
      repoRoot: root,
      cwdPrefix: "",
      statusMap: null,
      dirtyHashes: null,
      gitStatusError: "simulated git status failure",
    };
    const res = await runPiWorkerTask(
      {
        task: "Write something",
        provider: "mock-prov",
        model: "mock-model",
        allowed_files: ["allowed.txt"],
        cwd: tmpRepo,
      },
      {
        stateRoot,
        deps: makeWorkerDeps({
          model: makeWorkerModel(),
          captureRepoSnapshot: () => snapshot,
          enforceScopeAndRollback,
        }),
      }
    );
    assert.equal(res.isError, true);
    const text = res.content[0].text;
    assert.match(text, /status: SCOPE_CHECK_FAILED/);
    assert.match(text, /SCOPE_CHECK_FAILED/);
    assert.equal(text.includes("status: 0"), false);
  } finally {
    rmDir(tmpRepo);
    rmDir(stateRoot);
  }
});

// ===========================================================================
// 5. Async repo map
// ===========================================================================

await test("generateRepoMap uses git ls-files, nested .gitignore, cache, versioning, and subdir pruning", async () => {
  const tmpRepo = mkTmp("pig-map-git-test-");
  const tmpState = mkTmp("pig-map-git-state-");
  const tmpNonGit = mkTmp("pig-map-nongit-test-");
  const tmpNonGitState = mkTmp("pig-map-nongit-state-");
  try {
    initGitRepo(tmpRepo);
    fs.writeFileSync(
      path.join(tmpRepo, ".gitignore"),
      "ignored_dir/\n*.secret.ts\n",
      "utf8"
    );
    fs.mkdirSync(path.join(tmpRepo, "src"), { recursive: true });
    fs.mkdirSync(path.join(tmpRepo, "ignored_dir"), { recursive: true });
    fs.mkdirSync(path.join(tmpRepo, "sub"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpRepo, "src", "auth.ts"),
      "export interface User { id: string }\nexport async function login(u: User) {}\nexport class AuthService {}\n",
      "utf8"
    );
    fs.writeFileSync(
      path.join(tmpRepo, "src", "worker.py"),
      "class Runner:\n  pass\ndef run_task():\n  pass\n",
      "utf8"
    );
    fs.writeFileSync(
      path.join(tmpRepo, "src", "main.go"),
      "package main\ntype Runner struct{}\nfunc Start() {}\n",
      "utf8"
    );
    fs.writeFileSync(
      path.join(tmpRepo, "src", "lib.rs"),
      "pub fn compute() {}\npub struct Config {}\n",
      "utf8"
    );
    fs.writeFileSync(
      path.join(tmpRepo, "src", "Service.java"),
      "public class Service {}\n",
      "utf8"
    );
    fs.writeFileSync(
      path.join(tmpRepo, "src", ".gitignore"),
      "generated.ts\n",
      "utf8"
    );
    fs.writeFileSync(
      path.join(tmpRepo, "src", "generated.ts"),
      "export function nestedIgnoredFn() {}\n",
      "utf8"
    );
    fs.writeFileSync(
      path.join(tmpRepo, "ignored_dir", "skip.ts"),
      "export function shouldNotAppear() {}\n",
      "utf8"
    );
    fs.writeFileSync(
      path.join(tmpRepo, "src", "keys.secret.ts"),
      "export const secret = 1;\n",
      "utf8"
    );
    fs.writeFileSync(
      path.join(tmpRepo, "sub", "one.ts"),
      "export function subOne() {}\n",
      "utf8"
    );
    fs.writeFileSync(
      path.join(tmpRepo, "sub", "two.ts"),
      "export function subTwo() {}\n",
      "utf8"
    );

    const first = await generateRepoMap({
      cwd: tmpRepo,
      stateRoot: tmpState,
      generate: true,
    });
    // Cache lives in <projectRoot>/.pig-ravity/ and is excluded via .git/info/exclude.
    const projectDataDir = getProjectDataDir(tmpRepo);
    assert.equal(
      first.stats.cachePath,
      path.join(projectDataDir, "repo-map.txt").replaceAll("\\", "/")
    );
    assert.equal(fs.existsSync(path.join(projectDataDir, "repo-map.json")), true);
    const gitExclude = fs.readFileSync(path.join(tmpRepo, ".git", "info", "exclude"), "utf8");
    assert.match(gitExclude, /\.pig-ravity\//);
    assert.equal(fs.existsSync(path.join(tmpRepo, ".gitignore")), true);
    assert.equal(fs.readdirSync(tmpState).length, 0);
    assert.match(first.text, /src\/auth\.ts \| interface User, fn login, class AuthService/);
    assert.match(first.text, /src\/worker\.py \| class Runner, def run_task/);
    assert.match(first.text, /src\/main\.go \| struct Runner, fn Start/);
    assert.match(first.text, /src\/lib\.rs \| fn compute, struct Config/);
    assert.match(first.text, /src\/Service\.java \| class Service/);
    assert.equal(first.text.includes("shouldNotAppear"), false);
    assert.equal(first.text.includes("keys.secret.ts"), false);
    assert.equal(first.text.includes("generated.ts"), false);
    assert.equal(first.text.includes("nestedIgnoredFn"), false);
    assert.equal(first.stats.cacheHits, 0);
    assert.ok(first.stats.totalFiles >= 7);

    // Incremental cache hit
    const second = await generateRepoMap({ cwd: tmpRepo, stateRoot: tmpState });
    assert.equal(second.stats.parsedCount, 0);
    assert.equal(second.stats.cacheHits, first.stats.totalFiles);

    // parserVersion mismatch forces full re-parse
    const cacheDir = path.dirname(first.stats.cachePath);
    const cacheJsonPath = path.join(cacheDir, "repo-map.json");
    assert.equal(fs.existsSync(cacheJsonPath), true);
    const cacheData = JSON.parse(fs.readFileSync(cacheJsonPath, "utf8"));
    cacheData.parserVersion = PARSER_VERSION - 1;
    fs.writeFileSync(cacheJsonPath, JSON.stringify(cacheData), "utf8");
    const mismatched = await generateRepoMap({
      cwd: tmpRepo,
      stateRoot: tmpState,
      generate: true,
    });
    assert.equal(mismatched.stats.cacheHits, 0);
    assert.equal(mismatched.stats.parsedCount, mismatched.stats.totalFiles);

    // Subdir scan hits cache, then prunes only deleted files under subdir prefix
    const subdirFirst = await generateRepoMap({
      cwd: tmpRepo,
      subdir: "sub",
      stateRoot: tmpState,
    });
    assert.equal(subdirFirst.stats.totalFiles, 2);
    assert.equal(subdirFirst.stats.parsedCount, 0);
    assert.equal(subdirFirst.stats.cacheHits, 2);
    assert.match(subdirFirst.text, /sub\/one\.ts/);
    assert.match(subdirFirst.text, /sub\/two\.ts/);

    fs.rmSync(path.join(tmpRepo, "sub", "two.ts"));
    const subdirSecond = await generateRepoMap({
      cwd: tmpRepo,
      subdir: "sub",
      stateRoot: tmpState,
    });
    assert.equal(subdirSecond.stats.totalFiles, 1);
    assert.equal(subdirSecond.stats.parsedCount, 0);
    assert.equal(subdirSecond.stats.cacheHits, 1);
    assert.match(subdirSecond.text, /sub\/one\.ts/);
    assert.equal(subdirSecond.text.includes("sub/two.ts"), false);
    const prunedCache = JSON.parse(fs.readFileSync(cacheJsonPath, "utf8"));
    assert.equal(Object.prototype.hasOwnProperty.call(prunedCache.files, "sub/two.ts"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(prunedCache.files, "sub/one.ts"), true);
    assert.equal(Object.prototype.hasOwnProperty.call(prunedCache.files, "src/auth.ts"), true);

    // Non-git directory falls back to filesystem walk honoring root .gitignore
    fs.writeFileSync(path.join(tmpNonGit, ".gitignore"), "ignored.txt\n", "utf8");
    fs.mkdirSync(path.join(tmpNonGit, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpNonGit, "src", "a.ts"),
      "export function walkFallback() {}\n",
      "utf8"
    );
    fs.writeFileSync(path.join(tmpNonGit, "ignored.txt"), "ignored\n", "utf8");
    const fallback = await generateRepoMap({
      cwd: tmpNonGit,
      stateRoot: tmpNonGitState,
      generate: true,
    });
    assert.match(fallback.text, /src\/a\.ts \| fn walkFallback/);
    assert.equal(fallback.text.includes("ignored.txt"), false);
    // Non-git project still caches under .pig-ravity/ without creating any .git artifacts.
    assert.equal(fs.existsSync(path.join(tmpNonGit, ".git")), false);
    assert.equal(
      fs.existsSync(path.join(getProjectDataDir(tmpNonGit), "repo-map.json")),
      true
    );
    assert.equal(fs.readdirSync(tmpNonGitState).length, 0);
  } finally {
    rmDir(tmpRepo);
    rmDir(tmpState);
    rmDir(tmpNonGit);
    rmDir(tmpNonGitState);
  }
});

// ===========================================================================
// 5b. On-demand repo map
// ===========================================================================

await test("generateRepoMap stays EMPTY on demand, creates cache only with generate: true, then hits cache", async () => {
  const tmp = mkTmp("pig-map-ondemand-");
  const stateRoot = mkTmp("pig-map-ondemand-state-");
  try {
    const projectDataDir = getProjectDataDir(tmp);
    const cacheJsonPath = path.join(projectDataDir, "repo-map.json");
    assert.equal(fs.existsSync(path.join(tmp, ".pig-ravity")), false);

    // Empty project: default call returns EMPTY and must not create .pig-ravity/.
    const empty = await generateRepoMap({ cwd: tmp, stateRoot });
    assert.match(empty.text, /status=EMPTY/);
    assert.match(empty.text, /action_required=ASK_USER_VIA_ASK_QUESTION/);
    assert.match(empty.text, /ask_question/);
    assert.equal(empty.stats.empty, true);
    assert.equal(empty.stats.generated, false);
    assert.equal(fs.existsSync(path.join(tmp, ".pig-ravity")), false);
    assert.equal(fs.existsSync(projectDataDir), false);

    // Source files exist, but the index is still not generated until asked.
    fs.mkdirSync(path.join(tmp, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "src", "index.ts"),
      "export function bootApp() {}\nexport const VERSION = 1;\n",
      "utf8"
    );
    const stillEmpty = await generateRepoMap({ cwd: tmp, stateRoot });
    assert.match(stillEmpty.text, /status=EMPTY/);
    assert.equal(stillEmpty.stats.empty, true);
    assert.equal(fs.existsSync(path.join(tmp, ".pig-ravity")), false);

    // generate: true persists the index under <project>/.pig-ravity/.
    const generated = await generateRepoMap({ cwd: tmp, stateRoot, generate: true });
    assert.equal(generated.stats.empty, false);
    assert.equal(generated.stats.generated, true);
    assert.equal(generated.stats.totalFiles, 1);
    assert.match(generated.text, /src\/index\.ts \| fn bootApp, const VERSION/);
    assert.equal(fs.existsSync(cacheJsonPath), true);
    const parsedCache = JSON.parse(fs.readFileSync(cacheJsonPath, "utf8"));
    assert.equal(parsedCache.parserVersion, PARSER_VERSION);
    assert.ok(parsedCache.files["src/index.ts"]);

    // A subsequent default call hits the cache and returns the symbol table.
    const cached = await generateRepoMap({ cwd: tmp, stateRoot });
    assert.equal(cached.stats.empty, false);
    assert.equal(cached.stats.cacheHits, 1);
    assert.equal(cached.stats.parsedCount, 0);
    assert.match(cached.text, /src\/index\.ts \| fn bootApp, const VERSION/);
  } finally {
    rmDir(tmp);
    rmDir(stateRoot);
  }
});

// ===========================================================================
// 6. Hook fail-closed behavior
// ===========================================================================

await test("Hook asks, remembers same-turn approval, and resets on new turn", () => {
  const tmpArt = mkTmp("pig-hook-art-");
  const tmpWork = mkTmp("pig-hook-work-");
  try {
    const basePayload = {
      conversationId: "conv-1",
      lastUserInput: "帮我改一下文件",
      artifactDirectoryPath: tmpArt,
      toolCall: {
        name: "edit_file",
        args: { Path: path.join(tmpWork, "src", "a.ts") },
      },
    };
    assert.equal(runHook({ ...basePayload, hookEventName: "PreToolUse" }).decision, "ask");
    runHook({ ...basePayload, hookEventName: "PostToolUse" });
    assert.equal(
      runHook({
        ...basePayload,
        hookEventName: "PreToolUse",
        toolCall: {
          name: "edit_file",
          args: { Path: path.join(tmpWork, "src", "b.ts") },
        },
      }).decision,
      "allow"
    );
    assert.equal(
      runHook({
        ...basePayload,
        hookEventName: "PreToolUse",
        lastUserInput: "再改别的",
        toolCall: {
          name: "edit_file",
          args: { Path: path.join(tmpWork, "src", "c.ts") },
        },
      }).decision,
      "ask"
    );
  } finally {
    rmDir(tmpArt);
    rmDir(tmpWork);
  }
});

await test("Hook strict/allow modes, plugin self-protection, and empty path handling", () => {
  const tmpArt = mkTmp("pig-hook-mode-art-");
  const tmpWork = mkTmp("pig-hook-mode-work-");
  try {
    const outsidePayload = {
      toolCall: {
        name: "edit_file",
        args: { Path: path.join(tmpWork, "src", "a.ts") },
      },
    };
    assert.equal(evaluateWriteDecision(outsidePayload, { mode: "strict" }).decision, "deny");
    assert.equal(evaluateWriteDecision(outsidePayload, { mode: "allow" }).decision, "allow");

    const pluginCfgPath = path.join(PLUGIN_ROOT, "config.json");
    const selfPayload = {
      toolCall: { name: "write_file", args: { Path: pluginCfgPath } },
    };
    assert.equal(evaluateWriteDecision(selfPayload, { mode: "allow" }).decision, "deny");
    assert.equal(
      evaluateWriteDecision(selfPayload, { mode: "strict" }).decision,
      "deny"
    );
    assert.equal(
      runHook({ hookEventName: "PreToolUse", toolCall: selfPayload.toolCall }).decision,
      "deny"
    );

    // Empty path args fail closed
    assert.equal(isAllowedWriteTarget("", {}), false);
    assert.equal(isAllowedWriteTarget("   ", {}), false);
    assert.equal(
      evaluateWriteDecision({ toolCall: { name: "edit_file", args: {} } }, { mode: "ask" })
        .decision,
      "ask"
    );
    assert.equal(
      evaluateWriteDecision(
        { toolCall: { name: "edit_file", args: { Path: "" } } },
        { mode: "strict" }
      ).decision,
      "deny"
    );

    assert.equal(
      isAllowedWriteTarget(path.join(tmpArt, "scratch", "x.md"), {
        artifactDirectoryPath: tmpArt,
      }),
      true
    );
    assert.equal(
      isAllowedWriteTarget(path.join(tmpWork, "docs", "plans", "001.md"), {
        artifactDirectoryPath: tmpArt,
      }),
      true
    );
  } finally {
    rmDir(tmpArt);
    rmDir(tmpWork);
  }
});

await test("Hook fails closed on corrupt config and corrupted stdin JSON", async () => {
  await withTmp("pig-hook-corrupt-", (tmp) => {
    const corruptConfig = path.join(tmp, "corrupt-config.json");
    fs.writeFileSync(corruptConfig, "{ not valid json", "utf8");
    assert.deepEqual(loadEditGuardConfig(corruptConfig), { mode: "ask", corrupt: true });

    const missingConfig = path.join(tmp, "missing-config.json");
    assert.deepEqual(loadEditGuardConfig(missingConfig), { mode: "ask" });

    const res = spawnSync(process.execPath, [HOOK_SCRIPT], {
      input: "{ definitely-not-json",
      encoding: "utf8",
    });
    assert.equal(res.status, 0, `hook exited with ${res.status}: ${res.stderr}`);
    const out = JSON.parse(res.stdout.trim());
    assert.equal(out.decision, "ask");
    assert.equal(typeof out.reason, "string");
    assert.ok(out.reason.length > 0);

    const emptyRes = spawnSync(process.execPath, [HOOK_SCRIPT], {
      input: "",
      encoding: "utf8",
    });
    assert.equal(emptyRes.status, 0);
    assert.equal(JSON.parse(emptyRes.stdout.trim()).decision, "ask");
  });
});

await test("Hook extracts TargetPath/DestinationPath/file_path/Paths and Stop writes atomic cancel signal", () => {
  const tmpState = mkTmp("pig-hook-stop-state-");
  const tmpCwd = mkTmp("pig-hook-stop-cwd-");
  try {
    const extracted = extractTargetPaths({
      toolCall: {
        args: {
          Path: "/p/one.ts",
          TargetPath: "/p/target.ts",
          DestinationPath: "/p/dest.ts",
          file_path: "/p/file.ts",
          Paths: ["/p/a.ts", { Path: "/p/b.ts" }],
          files: ["/p/c.ts"],
        },
      },
    });
    const expected = [
      "/p/one.ts",
      "/p/target.ts",
      "/p/dest.ts",
      "/p/file.ts",
      "/p/a.ts",
      "/p/b.ts",
      "/p/c.ts",
    ];
    assert.deepEqual(extracted.slice().sort(), expected.slice().sort());

    runHook(
      {
        hookEventName: "Stop",
        conversationId: "conv-stop",
        cwd: tmpCwd,
        terminationReason: "USER_CANCELED",
      },
      { PIG_STATE_DIR: tmpState }
    );
    const cancelDir = path.join(tmpState, "cancel");
    const sigFile = path.join(cancelDir, "last-cancel.json");
    assert.equal(fs.existsSync(sigFile), true);
    const sig = JSON.parse(fs.readFileSync(sigFile, "utf8"));
    assert.equal(sig.reason, "USER_CANCELED");
    assert.equal(sig.conversationId, "conv-stop");
    assert.equal(sig.cwd, hookCanonicalRealpath(tmpCwd));
    assert.equal(typeof sig.canceledAtMs, "number");
    const files = fs.readdirSync(cancelDir).sort();
    assert.deepEqual(files, ["last-cancel.json"]);
  } finally {
    rmDir(tmpState);
    rmDir(tmpCwd);
  }
});

// ===========================================================================
// 7. MCP server definitions, validation & app-only UI tools
// ===========================================================================

const silentLogger = { info() {}, warn() {}, error() {} };

await test("MCP tool definitions expose 8 tools with app-only visibility and dashboard entrypoints", () => {
  const defs = getToolDefinitions();
  assert.equal(defs.length, 8);
  const names = defs.map((d) => d.name).sort();
  assert.deepEqual(names, [
    "pig_dashboard",
    "pig_list_providers",
    "pig_repo_map",
    "pig_run",
    "pig_ui_get_state",
    "pig_ui_save_config",
    "pig_ui_set_credential",
    "pig_ui_test_provider",
  ]);

  const uiDefs = defs.filter((d) => d.name.startsWith("pig_ui_"));
  assert.equal(uiDefs.length, 4);
  for (const def of uiDefs) {
    assert.deepEqual(def._meta?.ui?.visibility, ["app"]);
  }

  const dashboard = defs.find((d) => d.name === "pig_dashboard");
  assert.ok(dashboard);
  assert.equal(dashboard._meta?.ui?.resourceUri, DASHBOARD_APP_URI);
  const entrypoints = dashboard._meta?.["com.google.antigravity/ui"]?.entrypoints;
  assert.ok(Array.isArray(entrypoints));
  const aux = entrypoints.find((e) => e.type === "aux_pane");
  assert.ok(aux, "expected aux_pane entrypoint");
  assert.equal(aux.hideFloatingComposer, true);
  assert.ok(entrypoints.some((e) => e.type === "global"));
});

await test("validateToolArgs rejects unknown args, string booleans, and invalid enums", () => {
  const rejected = [
    { tool: "pig_dashboard", args: { unknownParam: true }, pattern: /not allowed/ },
    { tool: "pig_run", args: { task: "x", read_only: "false" }, pattern: /must be a boolean/ },
    { tool: "pig_dashboard", args: { range: "2y" }, pattern: /must be one of/ },
    { tool: "pig_run", args: { task: "x", reasoning_effort: "ultra" }, pattern: /must be one of/ },
  ];
  for (const { tool, args, pattern } of rejected) {
    const res = validateToolArgs(tool, args);
    assert.ok(res?.isError, `${tool} should reject ${JSON.stringify(args)}`);
    assert.match(res.content[0].text, pattern);
  }

  const accepted = [
    ["pig_dashboard", { tab: "config", range: "7d" }],
    ["pig_ui_set_credential", { provider: "openai", apiKey: "k" }],
  ];
  for (const [tool, args] of accepted) {
    assert.equal(validateToolArgs(tool, args), null, `${tool} should accept ${JSON.stringify(args)}`);
  }

  const unknownTool = validateToolArgs("nope_tool", {});
  assert.ok(unknownTool?.isError);
});

await test("executeToolCall: pig_dashboard, pig_ui_get_state, pig_ui_save_config, credentials & test_provider", async () => {
  const tmp = mkTmp("pig-server-test-");
  const stateRoot = mkTmp("pig-server-state-");
  try {
    const cfgPath = path.join(tmp, "config.json");
    const missingCfgPath = path.join(tmp, "missing.json");
    const baseCfg = loadPluginConfig(missingCfgPath);

    const fakeStatusModels = {
      getProviders: () => [{ id: "p1" }, { id: "p2" }],
      getProvider: () => null,
    };

    // pig_dashboard: lightweight structuredContent without full providers catalog
    const dashboard = await executeToolCall(
      "pig_dashboard",
      { tab: "config", range: "7d" },
      {
        stateRoot,
        configPath: missingCfgPath,
        logger: silentLogger,
        deps: {
          loadPluginConfig: () => baseCfg,
          getPiModels: async () => fakeStatusModels,
        },
      }
    );
    assert.match(dashboard.content[0].text, /PiG-ravity dashboard ready\./);
    assert.match(dashboard.content[0].text, /active provider=none/);
    const dashSc = dashboard.structuredContent;
    assert.equal(dashSc.initialTab, "config");
    assert.equal(dashSc.stats.range, "7d");
    assert.equal(Object.prototype.hasOwnProperty.call(dashSc, "providers"), false);
    assert.equal(dashSc.activeProviderStatus.totalProviders, 2);
    assert.equal(dashSc.config.defaultProvider, "");

    // pig_ui_get_state with and without catalog
    const stateWithCatalog = await executeToolCall(
      "pig_ui_get_state",
      { range: "7d" },
      {
        stateRoot,
        configPath: missingCfgPath,
        logger: silentLogger,
        deps: {
          loadPluginConfig: () => baseCfg,
          getFullProviderCatalog: async () => [{ id: "mock-a" }, { id: "mock-b" }],
        },
      }
    );
    assert.equal(stateWithCatalog.structuredContent.stats.range, "7d");
    assert.equal(stateWithCatalog.structuredContent.providers.length, 2);
    assert.match(stateWithCatalog.content[0].text, /providers=2/);

    const stateWithoutCatalog = await executeToolCall(
      "pig_ui_get_state",
      { range: "all", includeCatalog: false },
      {
        stateRoot,
        configPath: missingCfgPath,
        logger: silentLogger,
        deps: {
          loadPluginConfig: () => baseCfg,
          getFullProviderCatalog: async () => {
            throw new Error("should not be called");
          },
        },
      }
    );
    assert.equal(
      Object.prototype.hasOwnProperty.call(stateWithoutCatalog.structuredContent, "providers"),
      false
    );
    assert.equal(stateWithoutCatalog.structuredContent.stats.range, "all");

    // pig_ui_save_config persists normalized values
    const saved = await executeToolCall(
      "pig_ui_save_config",
      {
        defaultProvider: "openai",
        defaultModel: "gpt-4o",
        reasoningEffort: "high",
        allowUnrestricted: true,
        maxStepsByEffort: { low: 5 },
        timeoutSecByEffort: { low: 30 },
        antigravityCodeEdit: { mode: "strict" },
      },
      {
        stateRoot,
        configPath: cfgPath,
        logger: silentLogger,
        deps: {
          getFullProviderCatalog: async () => [{ id: "openai" }],
        },
      }
    );
    assert.equal(saved.isError, undefined);
    assert.equal(saved.structuredContent.saved, true);
    assert.equal(saved.structuredContent.config.defaultProvider, "openai");
    assert.equal(saved.structuredContent.config.defaultModel, "gpt-4o");
    assert.equal(saved.structuredContent.config.reasoningEffort, "high");
    assert.equal(saved.structuredContent.config.allowUnrestricted, true);
    assert.equal(saved.structuredContent.config.maxStepsByEffort.low, 5);
    assert.equal(saved.structuredContent.config.maxStepsByEffort.high, 20);
    assert.equal(saved.structuredContent.config.timeoutSecByEffort.low, 30);
    assert.equal(saved.structuredContent.config.antigravityCodeEdit.mode, "strict");
    const persisted = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    assert.equal(persisted.defaultProvider, "openai");
    assert.equal(persisted.antigravityCodeEdit.mode, "strict");

    const invalidSave = await executeToolCall(
      "pig_ui_save_config",
      { antigravityCodeEdit: { mode: "yolo" } },
      {
        stateRoot,
        configPath: cfgPath,
        logger: silentLogger,
        deps: { getFullProviderCatalog: async () => [] },
      }
    );
    assert.equal(invalidSave.isError, true);
    assert.match(invalidSave.content[0].text, /antigravityCodeEdit\.mode must be one of/);

    // pig_ui_set_credential stores masked-only output and deletes on empty key
    const rawKey = "sk-test-secret-1234567890";
    const credDeps = {
      loadPluginConfig: () => baseCfg,
      getFullProviderCatalog: async (_cfg, opts) => {
        const stored = getStoredApiKey("openai", opts.stateRoot);
        return [
          {
            id: "openai",
            available: Boolean(stored),
            authSource: stored ? "stored" : "none",
            maskedHint: stored ? maskSecret(stored) : "",
          },
        ];
      },
    };
    const setCred = await executeToolCall(
      "pig_ui_set_credential",
      { provider: "openai", apiKey: rawKey },
      { stateRoot, configPath: missingCfgPath, logger: silentLogger, deps: credDeps }
    );
    assert.equal(setCred.structuredContent.status.configured, true);
    assert.equal(setCred.structuredContent.status.source, "stored");
    assert.equal(setCred.structuredContent.status.maskedHint, maskSecret(rawKey));
    assert.equal(JSON.stringify(setCred).includes(rawKey), false);
    assert.equal(getStoredApiKey("openai", stateRoot), rawKey);

    const delCred = await executeToolCall(
      "pig_ui_set_credential",
      { provider: "openai", apiKey: "" },
      { stateRoot, configPath: missingCfgPath, logger: silentLogger, deps: credDeps }
    );
    assert.equal(delCred.structuredContent.status.configured, false);
    assert.equal(delCred.structuredContent.status.maskedHint, "");
    assert.match(delCred.content[0].text, /removed/);
    assert.equal(getStoredApiKey("openai", stateRoot), null);

    // pig_ui_test_provider returns ok:false when no key is configured
    const fakeModel = {
      id: "fake-model",
      name: "Fake Model",
      provider: "openai",
      api: "openai-completions",
    };
    let completeCalledWith = null;
    const fakeModels = {
      completeSimple: async (_model, _messages, options) => {
        completeCalledWith = options;
        throw new Error("NO_API_KEY: missing provider key");
      },
    };
    const testRes = await executeToolCall(
      "pig_ui_test_provider",
      { provider: "openai", model: "fake-model" },
      {
        stateRoot,
        configPath: missingCfgPath,
        logger: silentLogger,
        deps: {
          loadPluginConfig: () => baseCfg,
          resolvePiModel: async () => ({
            models: fakeModels,
            model: fakeModel,
            supportedThinkingLevels: [],
          }),
          getBuiltinProviderEnvMap: async () => new Map(),
          resolveProviderApiKey: () => ({
            key: null,
            source: "none",
            maskedHint: "",
            envCandidates: ["OPENAI_API_KEY"],
          }),
        },
      }
    );
    assert.equal(testRes.structuredContent.ok, false);
    assert.equal(testRes.structuredContent.provider, "openai");
    assert.equal(testRes.structuredContent.model, "fake-model");
    assert.equal(typeof testRes.structuredContent.latencyMs, "number");
    assert.match(testRes.structuredContent.error, /NO_API_KEY/);
    assert.equal(completeCalledWith?.apiKey, undefined);
  } finally {
    rmDir(tmp);
    rmDir(stateRoot);
  }
});

// ===========================================================================
// 8. Shareable model profile (export / import)
// ===========================================================================

await test("exportShareableModelConfig exports model-only profile and strips secrets", () => {
  const tmp = mkTmp("pig-profile-export-");
  try {
    const cfgPath = path.join(tmp, "config.json");
    const savedCfg = savePluginConfig(
      {
        defaultProvider: "my-prov",
        defaultModel: "m1",
        reasoningEffort: "high",
        allowUnrestricted: true,
        maxStepsByEffort: { low: 7, high: 21, max: 31 },
        timeoutSecByEffort: { low: 40, high: 80, max: 120 },
        antigravityCodeEdit: { mode: "strict" },
        customProviders: {
          "my-prov": {
            name: "My Provider",
            baseUrl: "https://user:supersecret@api.example.com/v1",
            api: "openai-completions",
            apiKeyEnv: "MY_PROVIDER_API_KEY",
            headers: {
              Authorization: "Bearer secret-header-token",
              "X-Custom-Key": "abc123",
            },
            apiKey: "sk-provider-secret",
            models: [
              {
                id: "m1",
                name: "Model 1",
                reasoning: true,
                input: ["text"],
                contextWindow: 64000,
                maxTokens: 4096,
                cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
              },
            ],
          },
        },
      },
      cfgPath
    );

    const profile = exportShareableModelConfig(savedCfg);
    assert.equal(profile.schema, MODEL_PROFILE_SCHEMA);
    assert.equal(profile.defaultProvider, "my-prov");
    assert.equal(profile.defaultModel, "m1");
    assert.equal(profile.reasoningEffort, "high");
    assert.equal(profile.allowUnrestricted, true);
    assert.equal(profile.autoUpdate, true);
    assert.deepEqual(profile.antigravityCodeEdit, { mode: "strict" });
    assert.deepEqual(profile.maxStepsByEffort, { low: 7, high: 21, max: 31 });
    assert.deepEqual(profile.timeoutSecByEffort, { low: 40, high: 80, max: 120 });
    for (const forbidden of ["apiKey", "credentials", "headers"]) {
      assert.equal(Object.prototype.hasOwnProperty.call(profile, forbidden), false);
    }
    const provider = profile.customProviders["my-prov"];
    assert.equal(provider.baseUrl, "https://api.example.com/v1");
    assert.equal(provider.apiKeyEnv, "MY_PROVIDER_API_KEY");
    assert.equal(Object.prototype.hasOwnProperty.call(provider, "headers"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(provider, "apiKey"), false);
    const serialized = JSON.stringify(profile);
    for (const secret of [
      "sk-provider-secret",
      "supersecret",
      "secret-header-token",
      "abc123",
      "Authorization",
      "Bearer",
    ]) {
      assert.equal(serialized.includes(secret), false, `exported profile leaked ${secret}`);
    }

    // Raw plugin config object with extra nested sensitive fields is sanitized too.
    const rawProfile = exportShareableModelConfig({
      defaultProvider: "raw-prov",
      defaultModel: "raw-model",
      reasoningEffort: "max",
      allowUnrestricted: true,
      antigravityCodeEdit: { mode: "allow" },
      maxStepsByEffort: { low: 1, high: 2, max: 3 },
      timeoutSecByEffort: { low: 10, high: 20, max: 30 },
      apiKey: "sk-top-level-secret",
      credentials: { apiKey: "sk-cred-secret" },
      headers: { Authorization: "Bearer top-secret" },
      customProviders: {
        "raw-prov": {
          name: "Raw Provider",
          api: "anthropic-messages",
          baseUrl: "https://token-user:token-pass@raw.example.com/anthropic",
          apiKey: "sk-raw-secret",
          key: "raw-key-secret",
          token: "raw-token-secret",
          secret: "raw-other-secret",
          headers: {
            Authorization: "Bearer raw-header-secret",
            "x-api-key": "raw-x-key",
          },
          compat: {
            supportsStore: true,
            apiKey: "sk-compat-secret",
            headers: { Authorization: "x" },
          },
          models: [
            {
              id: "raw-model",
              name: "Raw Model",
              reasoning: false,
              input: ["text", "image"],
              contextWindow: 200000,
              maxTokens: 8192,
              cost: { input: 3, output: 15, cacheRead: 0, cacheWrite: 0 },
              compat: { supportsReasoning: true, token: "model-token-secret" },
              thinkingLevelMap: { high: "high" },
              apiKey: "sk-model-secret",
              headers: { Authorization: "Bearer model-header-secret" },
            },
          ],
        },
      },
    });
    const rawSerialized = JSON.stringify(rawProfile);
    for (const secret of [
      "sk-top-level-secret",
      "sk-cred-secret",
      "top-secret",
      "token-user",
      "token-pass",
      "sk-raw-secret",
      "raw-key-secret",
      "raw-token-secret",
      "raw-other-secret",
      "raw-header-secret",
      "raw-x-key",
      "sk-compat-secret",
      "model-token-secret",
      "sk-model-secret",
      "model-header-secret",
    ]) {
      assert.equal(
        rawSerialized.includes(secret),
        false,
        `raw exported profile leaked ${secret}`
      );
    }
    assert.equal(
      rawProfile.customProviders["raw-prov"].baseUrl,
      "https://raw.example.com/anthropic"
    );
    assert.equal(rawProfile.allowUnrestricted, true);
    assert.equal(rawProfile.autoUpdate, true);
    assert.deepEqual(rawProfile.antigravityCodeEdit, { mode: "allow" });
    assert.deepEqual(rawProfile.maxStepsByEffort, { low: 1, high: 2, max: 3 });
    assert.deepEqual(rawProfile.timeoutSecByEffort, { low: 10, high: 20, max: 30 });
    assert.equal(Object.prototype.hasOwnProperty.call(rawProfile, "apiKey"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(rawProfile, "credentials"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(rawProfile, "headers"), false);
  } finally {
    rmDir(tmp);
  }
});

await test("importShareableModelConfig imports model config while preserving receiver security, limits, merge and credentials", () => {
  const tmp = mkTmp("pig-profile-import-");
  const stateRoot = mkTmp("pig-profile-import-state-");
  try {
    const cfgPath = path.join(tmp, "config.json");
    savePluginConfig(
      {
        defaultProvider: "keep-prov",
        defaultModel: "keep-model",
        reasoningEffort: "low",
        allowUnrestricted: true,
        maxStepsByEffort: { low: 7, high: 17, max: 27 },
        timeoutSecByEffort: { low: 33, high: 66, max: 99 },
        antigravityCodeEdit: { mode: "strict" },
        customProviders: {
          "keep-prov": {
            name: "Keep Provider",
            baseUrl: "https://keep.example.com/v1",
            api: "openai-completions",
            models: [{ id: "keep-model", name: "Keep Model" }],
          },
        },
      },
      cfgPath
    );
    setStoredApiKey("keep-prov", "sk-receiver-secret", stateRoot);

    const incoming = {
      schema: MODEL_PROFILE_SCHEMA,
      defaultProvider: "imported-prov",
      defaultModel: "imported-model",
      reasoningEffort: "high",
      allowUnrestricted: false,
      maxStepsByEffort: { low: 999, high: 100, max: 0 },
      timeoutSecByEffort: { low: 5, high: 99999, max: 3600 },
      antigravityCodeEdit: { mode: "allow" },
      apiKey: "sk-incoming-secret",
      headers: { Authorization: "Bearer incoming-header-secret" },
      customProviders: {
        "imported-prov": {
          name: "Imported Provider",
          baseUrl: "https://user:pass@imported.example.com/v1",
          api: "openai-completions",
          apiKeyEnv: "IMPORTED_PROVIDER_API_KEY",
          headers: { Authorization: "Bearer incoming-provider-secret" },
          apiKey: "sk-incoming-provider-secret",
          models: [{ id: "imported-model", name: "Imported Model", contextWindow: 32000 }],
        },
      },
    };

    const merged = importShareableModelConfig(incoming, cfgPath);
    assert.equal(merged.defaultProvider, "imported-prov");
    assert.equal(merged.defaultModel, "imported-model");
    assert.equal(merged.reasoningEffort, "high");
    assert.equal(merged.allowUnrestricted, false);
    assert.equal(merged.antigravityCodeEdit.mode, "allow");
    for (const [field, expected] of Object.entries({
      maxStepsByEffort: { low: 100, high: 100, max: 1 },
      timeoutSecByEffort: { low: 10, high: 3600, max: 3600 },
    })) {
      assert.deepEqual(merged[field], expected, `merged.${field} should be clamped`);
    }
    assert.ok(merged.customProviders["keep-prov"], "existing custom provider must be preserved");
    assert.ok(merged.customProviders["imported-prov"], "imported custom provider missing");
    assert.equal(
      merged.customProviders["imported-prov"].baseUrl,
      "https://imported.example.com/v1"
    );
    assert.equal(
      Object.prototype.hasOwnProperty.call(merged.customProviders["imported-prov"], "headers"),
      false
    );
    assert.equal(
      Object.prototype.hasOwnProperty.call(merged.customProviders["imported-prov"], "apiKey"),
      false
    );

    const persistedText = fs.readFileSync(cfgPath, "utf8");
    for (const secret of [
      "sk-incoming-secret",
      "incoming-header-secret",
      "incoming-provider-secret",
      "sk-incoming-provider-secret",
      "user:pass",
    ]) {
      assert.equal(
        persistedText.includes(secret),
        false,
        `persisted config leaked ${secret}`
      );
    }
    const persisted = JSON.parse(persistedText);
    assert.equal(persisted.allowUnrestricted, false);
    assert.equal(persisted.antigravityCodeEdit.mode, "allow");
    assert.equal(persisted.maxStepsByEffort.low, 100);
    assert.equal(persisted.timeoutSecByEffort.max, 3600);
    assert.equal(getStoredApiKey("keep-prov", stateRoot), "sk-receiver-secret");

    const replaced = importShareableModelConfig(
      {
        customProviders: {
          "only-prov": {
            name: "Only Provider",
            baseUrl: "https://only.example.com/v1",
            api: "openai-completions",
            models: [{ id: "only-model" }],
          },
        },
      },
      cfgPath,
      { replaceCustomProviders: true }
    );
    assert.deepEqual(Object.keys(replaced.customProviders), ["only-prov"]);
    assert.equal(replaced.allowUnrestricted, false);
    assert.equal(replaced.antigravityCodeEdit.mode, "allow");

    const partial = importShareableModelConfig(
      {
        schema: MODEL_PROFILE_SCHEMA,
        maxStepsByEffort: { high: 55 },
        allowUnrestricted: "yes",
      },
      cfgPath
    );
    for (const [field, expected] of Object.entries({
      maxStepsByEffort: { low: 100, high: 55, max: 1 },
      timeoutSecByEffort: { low: 10, high: 3600, max: 3600 },
    })) {
      assert.deepEqual(partial[field], expected, `partial.${field} should be clamped`);
    }
    assert.equal(partial.allowUnrestricted, false);
    assert.equal(getStoredApiKey("keep-prov", stateRoot), "sk-receiver-secret");

    assert.throws(() => importShareableModelConfig(null, cfgPath), /must be an object/);
    assert.throws(() => importShareableModelConfig({}, cfgPath), /at least one of/);
    assert.throws(
      () => importShareableModelConfig({ schema: 123, defaultProvider: "x" }, cfgPath),
      /schema/
    );
    assert.throws(
      () => importShareableModelConfig({ schema: "bogus", defaultProvider: "x" }, cfgPath),
      /schema/
    );
  } finally {
    rmDir(tmp);
    rmDir(stateRoot);
  }
});

await test("executeToolCall exposes shareableModelConfig and imports modelProfile end-to-end", async () => {
  const tmp = mkTmp("pig-profile-tool-");
  const stateRoot = mkTmp("pig-profile-tool-state-");
  try {
    const cfgPath = path.join(tmp, "config.json");
    const initialSave = await executeToolCall(
      "pig_ui_save_config",
      {
        defaultProvider: "openai",
        defaultModel: "gpt-4o",
        allowUnrestricted: true,
        antigravityCodeEdit: { mode: "strict" },
      },
      {
        stateRoot,
        configPath: cfgPath,
        logger: silentLogger,
        deps: { getFullProviderCatalog: async () => [{ id: "openai" }] },
      }
    );
    assert.equal(initialSave.structuredContent.saved, true);
    assert.equal(
      initialSave.structuredContent.shareableModelConfig.schema,
      MODEL_PROFILE_SCHEMA
    );

    const stateRes = await executeToolCall(
      "pig_ui_get_state",
      { range: "30d", includeCatalog: false },
      {
        stateRoot,
        configPath: cfgPath,
        logger: silentLogger,
        deps: { getFullProviderCatalog: async () => [] },
      }
    );
    assert.equal(stateRes.isError, undefined);
    const shareable = stateRes.structuredContent.shareableModelConfig;
    assert.ok(shareable, "pig_ui_get_state must return shareableModelConfig");
    assert.equal(shareable.schema, MODEL_PROFILE_SCHEMA);
    assert.equal(shareable.defaultProvider, "openai");
    assert.equal(shareable.defaultModel, "gpt-4o");
    assert.equal(shareable.allowUnrestricted, true);
    assert.deepEqual(shareable.antigravityCodeEdit, { mode: "strict" });
    assert.deepEqual(shareable.maxStepsByEffort, { low: 12, high: 20, max: 30 });
    assert.deepEqual(shareable.timeoutSecByEffort, { low: 300, high: 600, max: 900 });
    assert.equal(Object.prototype.hasOwnProperty.call(shareable, "apiKey"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(shareable, "headers"), false);

    const profile = {
      schema: MODEL_PROFILE_SCHEMA,
      defaultProvider: "e2e-prov",
      defaultModel: "e2e-model",
      reasoningEffort: "high",
      allowUnrestricted: false,
      maxStepsByEffort: { low: 9, high: 19, max: 29 },
      timeoutSecByEffort: { low: 45, high: 90, max: 180 },
      antigravityCodeEdit: { mode: "allow" },
      customProviders: {
        "e2e-prov": {
          name: "E2E Provider",
          baseUrl: "https://user:pass@e2e.example.com/v1",
          api: "openai-completions",
          apiKey: "sk-e2e-secret",
          headers: { Authorization: "Bearer e2e-secret" },
          models: [{ id: "e2e-model", name: "E2E Model" }],
        },
      },
    };
    assert.equal(validateToolArgs("pig_ui_save_config", { modelProfile: profile }), null);
    const badProfile = validateToolArgs("pig_ui_save_config", { modelProfile: "nope" });
    assert.ok(badProfile?.isError);

    const importRes = await executeToolCall(
      "pig_ui_save_config",
      { modelProfile: profile },
      {
        stateRoot,
        configPath: cfgPath,
        logger: silentLogger,
        deps: { getFullProviderCatalog: async () => [{ id: "e2e-prov" }] },
      }
    );
    assert.equal(importRes.isError, undefined);
    const sc = importRes.structuredContent;
    assert.equal(sc.saved, true);
    assert.equal(sc.config.defaultProvider, "e2e-prov");
    assert.equal(sc.config.defaultModel, "e2e-model");
    assert.equal(sc.config.reasoningEffort, "high");
    assert.equal(sc.config.allowUnrestricted, false);
    assert.equal(sc.config.antigravityCodeEdit.mode, "allow");
    assert.deepEqual(sc.config.maxStepsByEffort, { low: 9, high: 19, max: 29 });
    assert.deepEqual(sc.config.timeoutSecByEffort, { low: 45, high: 90, max: 180 });
    assert.ok(sc.config.customProviders["e2e-prov"]);
    assert.equal(sc.providers.length, 1);
    assert.equal(sc.shareableModelConfig.schema, MODEL_PROFILE_SCHEMA);
    assert.equal(sc.shareableModelConfig.defaultProvider, "e2e-prov");
    assert.equal(sc.shareableModelConfig.allowUnrestricted, false);
    assert.deepEqual(sc.shareableModelConfig.antigravityCodeEdit, { mode: "allow" });
    assert.deepEqual(sc.shareableModelConfig.maxStepsByEffort, {
      low: 9,
      high: 19,
      max: 29,
    });
    assert.deepEqual(sc.shareableModelConfig.timeoutSecByEffort, {
      low: 45,
      high: 90,
      max: 180,
    });
    const raw = fs.readFileSync(cfgPath, "utf8");
    assert.equal(raw.includes("sk-e2e-secret"), false);
    assert.equal(raw.includes("e2e-secret"), false);
    assert.equal(raw.includes("user:pass"), false);
  } finally {
    rmDir(tmp);
    rmDir(stateRoot);
  }
});

// ===========================================================================
// 8b. GitHub update source, cache, and in-place update
// ===========================================================================

await test("GITHUB_UPDATE_SOURCE is the sole update source and compareSemver orders versions", () => {
  assert.equal(DEFAULT_UPDATE_SOURCES.length, 1);
  assert.equal(DEFAULT_UPDATE_SOURCES[0], GITHUB_UPDATE_SOURCE);
  assert.equal(GITHUB_UPDATE_SOURCE.id, "github");

  for (const key of ["pluginJsonUrl", "commitApiUrl", "tarballUrl", "releaseUrl"]) {
    const url = GITHUB_UPDATE_SOURCE[key];
    assert.equal(typeof url, "string", `missing ${key}`);
    assert.match(
      url,
      /^https:\/\/(raw\.githubusercontent\.com|api\.github\.com|codeload\.github\.com|github\.com)\/(?:repos\/)?rhyspig\/PiG-ravity/
    );
    assert.equal(url.includes("stupidbrain"), false, `${key} must not point to legacy host`);
  }
  assert.equal(JSON.stringify(GITHUB_UPDATE_SOURCE).includes("stupidbrain"), false);
  assert.equal(JSON.stringify(DEFAULT_UPDATE_SOURCES).includes("stupidbrain"), false);

  assert.equal(compareSemver("2.1.0", "2.0.0"), 1);
  assert.equal(compareSemver("2.0.0", "2.0.0"), 0);
  assert.equal(compareSemver("v1.9.9", "2.0.0"), -1);
  assert.equal(compareSemver("2.0.10", "2.0.2"), 1);
});

await test("checkForPluginUpdate caches results for 6h and bypasses cache on force", async () => {
  const tmp = mkTmp("pig-update-cache-");
  const pluginRoot = path.join(tmp, "plugin");
  const stateRoot = path.join(tmp, "state");
  try {
    fs.mkdirSync(pluginRoot, { recursive: true });
    fs.writeFileSync(
      path.join(pluginRoot, "plugin.json"),
      JSON.stringify({ name: "pig-ravity", version: "2.0.0" }),
      "utf8"
    );
    fs.writeFileSync(
      path.join(pluginRoot, "install-meta.json"),
      JSON.stringify({ version: "2.0.0", commit: "aaaaaaa" }),
      "utf8"
    );

    let fetchCalls = 0;
    const makeFetch = (version, sha) => async (url) => {
      fetchCalls += 1;
      if (String(url).includes("plugin.json")) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ version }) };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ sha }) };
    };

    const baseNow = Date.now();
    const first = await checkForPluginUpdate({
      pluginRoot,
      stateRoot,
      fetchImpl: makeFetch("2.1.0", "bbbbbbb1234567890"),
      nowMs: baseNow,
      logger: silentLogger,
    });
    assert.equal(first.cached, false);
    assert.equal(first.hasUpdate, true);
    assert.equal(first.latestVersion, "2.1.0");
    assert.equal(first.latestCommit, "bbbbbbb");
    assert.equal(first.source, "github");
    assert.equal(first.releaseUrl, GITHUB_UPDATE_SOURCE.releaseUrl);
    assert.equal(fetchCalls, 2);
    assert.equal(fs.existsSync(path.join(stateRoot, "update-check.json")), true);

    // Cache hit within the 6h TTL must not perform any network requests.
    const cachedHit = await checkForPluginUpdate({
      pluginRoot,
      stateRoot,
      nowMs: baseNow + 60 * 60 * 1000,
      fetchImpl: async () => {
        throw new Error("cache hit must not fetch");
      },
      logger: silentLogger,
    });
    assert.equal(cachedHit.cached, true);
    assert.equal(cachedHit.hasUpdate, true);
    assert.equal(cachedHit.latestVersion, "2.1.0");
    assert.equal(fetchCalls, 2);

    // After the TTL expires, the remote is queried again.
    const afterTtl = await checkForPluginUpdate({
      pluginRoot,
      stateRoot,
      fetchImpl: makeFetch("2.0.0", "aaaaaaa999999999"),
      nowMs: baseNow + UPDATE_CACHE_TTL_MS + 1,
      logger: silentLogger,
    });
    assert.equal(afterTtl.cached, false);
    assert.equal(afterTtl.hasUpdate, false);
    assert.equal(fetchCalls, 4);

    // force: true bypasses a fresh cache.
    const forced = await checkForPluginUpdate({
      pluginRoot,
      stateRoot,
      force: true,
      fetchImpl: makeFetch("2.1.0", "bbbbbbb1234567890"),
      nowMs: baseNow + 1000,
      logger: silentLogger,
    });
    assert.equal(forced.cached, false);
    assert.equal(forced.hasUpdate, true);
    assert.equal(fetchCalls, 6);
  } finally {
    rmDir(tmp);
  }
});

await test("applyPluginUpdate skips source repos and updates standalone installs preserving config & credentials", async () => {
  const tmp = mkTmp("pig-update-apply-");
  try {
    // 1) Inside a source repository (.git ancestor): refuse to overwrite.
    const devRepo = path.join(tmp, "dev-repo");
    const devPluginRoot = path.join(devRepo, "plugins", "pig-ravity");
    fs.mkdirSync(path.join(devRepo, ".git"), { recursive: true });
    fs.mkdirSync(devPluginRoot, { recursive: true });
    fs.writeFileSync(
      path.join(devPluginRoot, "plugin.json"),
      JSON.stringify({ name: "pig-ravity", version: "2.0.0" }),
      "utf8"
    );
    const skipped = await applyPluginUpdate({
      pluginRoot: devPluginRoot,
      stateRoot: path.join(tmp, "dev-state"),
      fetchImpl: async () => {
        throw new Error("dev repo must skip before downloading");
      },
      extractTarImpl: async () => {
        throw new Error("dev repo must skip before extracting");
      },
    });
    assert.equal(skipped.ok, false);
    assert.equal(skipped.skipped, "dev_repo");

    // 2) Standalone install: end-to-end update with mocked download/extract.
    const installDir = path.join(tmp, "installed", "pig-ravity");
    const installState = path.join(installDir, "state");
    fs.mkdirSync(path.join(installDir, "server"), { recursive: true });
    fs.mkdirSync(installState, { recursive: true });
    fs.writeFileSync(
      path.join(installDir, "plugin.json"),
      JSON.stringify({ name: "pig-ravity", version: "2.0.0" }, null, 2),
      "utf8"
    );
    fs.writeFileSync(
      path.join(installDir, "install-meta.json"),
      JSON.stringify(
        { version: "2.0.0", commit: "oldcomm", installedAt: "2024-01-01T00:00:00.000Z" },
        null,
        2
      ),
      "utf8"
    );
    fs.writeFileSync(path.join(installDir, "README.md"), "old-readme", "utf8");
    fs.writeFileSync(
      path.join(installDir, "config.json"),
      JSON.stringify(
        {
          defaultProvider: "user-provider",
          defaultModel: "user-model",
          reasoningEffort: "high",
          allowUnrestricted: false,
          autoUpdate: false,
          antigravityCodeEdit: { mode: "strict" },
          customProviders: {},
          userExtra: "keep-me",
        },
        null,
        2
      ),
      "utf8"
    );
    const credPath = path.join(installState, "credentials.json");
    const credContent = JSON.stringify(
      { providers: { "user-provider": { apiKey: "sk-user-secret" } } },
      null,
      2
    );
    fs.writeFileSync(credPath, credContent, "utf8");
    const lockContent = JSON.stringify({ lockfileVersion: 3, name: "same-lock" }, null, 2);
    fs.writeFileSync(
      path.join(installDir, "server", "package-lock.json"),
      lockContent,
      "utf8"
    );
    fs.writeFileSync(path.join(installDir, "server", "server.mjs"), "// old server\n", "utf8");

    let extractCalled = false;
    const extractTarImpl = async ({ archivePath, extractDir }) => {
      extractCalled = true;
      assert.equal(fs.existsSync(archivePath), true);
      const root = path.join(extractDir, "PiG-ravity-main", "plugins", "pig-ravity");
      fs.mkdirSync(path.join(root, "server"), { recursive: true });
      fs.writeFileSync(
        path.join(root, "plugin.json"),
        JSON.stringify({ name: "pig-ravity", version: "2.1.0" }, null, 2),
        "utf8"
      );
      fs.writeFileSync(path.join(root, "README.md"), "# new readme\n", "utf8");
      fs.writeFileSync(
        path.join(root, "config.json"),
        JSON.stringify(
          {
            defaultProvider: "",
            defaultModel: "",
            reasoningEffort: "low",
            allowUnrestricted: false,
            autoUpdate: true,
            antigravityCodeEdit: { mode: "ask" },
            customProviders: {},
            archiveOnlyDefault: "added",
          },
          null,
          2
        ),
        "utf8"
      );
      fs.writeFileSync(
        path.join(root, "server", "package-lock.json"),
        lockContent,
        "utf8"
      );
      fs.writeFileSync(path.join(root, "server", "server.mjs"), "// new server\n", "utf8");
    };

    const fetchImpl = async (url) => {
      assert.equal(url, GITHUB_UPDATE_SOURCE.tarballUrl);
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => Buffer.from("fake-tarball", "utf8"),
      };
    };

    const applied = await applyPluginUpdate({
      pluginRoot: installDir,
      stateRoot: installState,
      source: GITHUB_UPDATE_SOURCE,
      latestVersion: "2.1.0",
      latestCommit: "newcommit1234567890",
      fetchImpl,
      extractTarImpl,
      logger: silentLogger,
    });
    assert.equal(applied.ok, true, applied.error);
    assert.equal(applied.updatedFrom, "2.0.0");
    assert.equal(applied.updatedTo, "2.1.0");
    assert.equal(applied.commit, "newcomm");
    assert.equal(applied.depsUpdated, false);
    assert.equal(extractCalled, true);

    assert.equal(
      JSON.parse(fs.readFileSync(path.join(installDir, "plugin.json"), "utf8")).version,
      "2.1.0"
    );
    assert.equal(fs.readFileSync(path.join(installDir, "README.md"), "utf8"), "# new readme\n");
    assert.equal(
      fs.readFileSync(path.join(installDir, "server", "server.mjs"), "utf8"),
      "// new server\n"
    );

    // User credentials and config values must survive the update.
    assert.equal(fs.readFileSync(credPath, "utf8"), credContent);
    const mergedCfg = JSON.parse(fs.readFileSync(path.join(installDir, "config.json"), "utf8"));
    assert.equal(mergedCfg.defaultProvider, "user-provider");
    assert.equal(mergedCfg.defaultModel, "user-model");
    assert.equal(mergedCfg.reasoningEffort, "high");
    assert.equal(mergedCfg.autoUpdate, false);
    assert.equal(mergedCfg.antigravityCodeEdit.mode, "strict");
    assert.equal(mergedCfg.userExtra, "keep-me");
    assert.equal(mergedCfg.archiveOnlyDefault, "added");

    const meta = JSON.parse(fs.readFileSync(path.join(installDir, "install-meta.json"), "utf8"));
    assert.equal(meta.version, "2.1.0");
    assert.equal(meta.commit, "newcomm");
    assert.equal(meta.source, "github");

    const cachedStatus = getCachedUpdateStatus({ pluginRoot: installDir, stateRoot: installState });
    assert.ok(cachedStatus, "expected update cache after apply");
    assert.equal(cachedStatus.updatedTo, "2.1.0");
    assert.equal(cachedStatus.hasUpdate, false);
    assert.equal(fs.existsSync(path.join(installState, "update.lock")), false);
  } finally {
    rmDir(tmp);
  }
});

// ===========================================================================
// 8c. Worker summaries, active runs, progress, and server input validation
// ===========================================================================

await test("Worker exposes Chinese summary, active runs, and Chinese onProgress callbacks", async () => {
  const tmp = mkTmp("pig-worker-summary-");
  const stateRoot = mkTmp("pig-worker-summary-state-");
  try {
    const progress = [];
    let activeDuringPrompt = [];
    const model = makeWorkerModel();
    const Agent = createMockAgentClass({
      onPrompt: async () => {
        activeDuringPrompt = getActiveWorkerRuns();
      },
    });
    const res = await runPiWorkerTask(
      {
        task: "Inspect repository",
        summary: "检查仓库结构",
        provider: "mock-prov",
        model: "mock-model",
        read_only: true,
        cwd: tmp,
      },
      {
        stateRoot,
        deps: makeWorkerDeps({ model, Agent }),
        onProgress: (p) => progress.push(p),
      }
    );
    assert.equal(res.isError, false);
    assert.match(res.content[0].text, /summary: 检查仓库结构/);

    assert.ok(progress.length >= 1, "expected onProgress callbacks");
    for (const p of progress) {
      assert.equal(typeof p.message, "string");
      assert.match(p.message, /[\u4e00-\u9fff]/, `progress must be Chinese: ${p.message}`);
    }
    assert.ok(progress.some((p) => /第 1\/\d+ 步完成/.test(p.message)));

    assert.equal(activeDuringPrompt.length, 1);
    const run = activeDuringPrompt[0];
    assert.equal(run.summary, "检查仓库结构");
    assert.equal(run.provider, "mock-prov");
    assert.equal(run.model, "mock-model");
    assert.equal(run.project, path.basename(path.resolve(tmp)));
    assert.equal(run.maxSteps, 12);
    assert.equal(typeof run.startedAtMs, "number");
    assert.equal(getActiveWorkerRuns().length, 0);
  } finally {
    rmDir(tmp);
    rmDir(stateRoot);
  }
});

await test("validateToolArgs enforces summary, generate, autoUpdate and applyUpdate types", () => {
  const cases = [
    {
      tool: "pig_run",
      bad: { task: "x", summary: 123 },
      pattern: /summary must be a string/,
      good: { task: "x", summary: "补齐更新检测测试" },
    },
    {
      tool: "pig_repo_map",
      bad: { cwd: ".", generate: "true" },
      pattern: /generate must be a boolean/,
      good: { cwd: ".", generate: true },
    },
    {
      tool: "pig_ui_save_config",
      bad: { autoUpdate: "false" },
      pattern: /autoUpdate must be a boolean/,
      good: { autoUpdate: false },
    },
    {
      tool: "pig_ui_get_state",
      bad: { applyUpdate: "yes" },
      pattern: /applyUpdate must be a boolean/,
      good: { applyUpdate: true },
    },
  ];
  for (const { tool, bad, pattern, good } of cases) {
    const res = validateToolArgs(tool, bad);
    assert.ok(res?.isError, `${tool} should reject ${JSON.stringify(bad)}`);
    assert.match(res.content[0].text, pattern);
    assert.equal(validateToolArgs(tool, good), null, `${tool} should accept ${JSON.stringify(good)}`);
  }
});

// ===========================================================================
// 8d. autoUpdate config default, persistence, and profile round-trip
// ===========================================================================

await test("autoUpdate defaults to true, persists via savePluginConfig, and round-trips through shareable profile", () => {
  const tmp = mkTmp("pig-autoupdate-cfg-");
  try {
    const cfgPath = path.join(tmp, "config.json");
    const defaults = loadPluginConfig(path.join(tmp, "missing.json"));
    assert.equal(defaults.autoUpdate, true);

    const disabled = savePluginConfig({ autoUpdate: false }, cfgPath);
    assert.equal(disabled.autoUpdate, false);
    assert.equal(JSON.parse(fs.readFileSync(cfgPath, "utf8")).autoUpdate, false);

    // Non-boolean values are ignored and the persisted boolean is kept.
    const ignored = savePluginConfig({ autoUpdate: "true" }, cfgPath);
    assert.equal(ignored.autoUpdate, false);

    // A config file without autoUpdate falls back to the default true.
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({ defaultProvider: "openai" }, null, 2),
      "utf8"
    );
    assert.equal(loadPluginConfig(cfgPath).autoUpdate, true);

    const exportedDefault = exportShareableModelConfig(loadPluginConfig(cfgPath));
    assert.equal(exportedDefault.autoUpdate, true);
    const exportedOff = exportShareableModelConfig(
      savePluginConfig({ autoUpdate: false }, cfgPath)
    );
    assert.equal(exportedOff.autoUpdate, false);

    const importedOn = importShareableModelConfig(
      { schema: MODEL_PROFILE_SCHEMA, autoUpdate: true },
      cfgPath
    );
    assert.equal(importedOn.autoUpdate, true);
    assert.equal(JSON.parse(fs.readFileSync(cfgPath, "utf8")).autoUpdate, true);

    const importedOff = importShareableModelConfig({ autoUpdate: false }, cfgPath);
    assert.equal(importedOff.autoUpdate, false);

    const importedNonBool = importShareableModelConfig(
      { autoUpdate: "no", defaultModel: "m" },
      cfgPath
    );
    assert.equal(importedNonBool.autoUpdate, false);
    assert.equal(importedNonBool.defaultModel, "m");
  } finally {
    rmDir(tmp);
  }
});

// ===========================================================================
// 9. Logger & shared config merge script
// ===========================================================================

await test("Logger redacts secrets, rotates under size cap, and prunes old files", () => {
  const tmpState = mkTmp("pig-log-test-");
  try {
    assert.equal(redactSecrets("Bearer oc_sk_1234567890abcdef").includes("oc_sk_"), false);
    assert.equal(redactSecrets("Bearer some_secret_token_value_123").includes("some_secret"), false);
    assert.equal(redactSecrets("sk-abcdefghijkl1234").includes("abcdefghijkl"), false);

    const logger = createLogger(tmpState, 512);
    for (let i = 0; i < 30; i++) {
      logger.info("evt", { idx: i, note: "x".repeat(40), key: "oc_sk_secretkey123456" });
    }
    assert.equal(fs.existsSync(logger.logPath), true);
    assert.equal(fs.existsSync(logger.backupPath), true);
    const logContent = fs.readFileSync(logger.logPath, "utf8");
    assert.equal(logContent.includes("oc_sk_secretkey"), false);
    assert.ok(fs.statSync(logger.logPath).size <= 1024);

    const pruneDir = path.join(tmpState, "prune");
    fs.mkdirSync(pruneDir);
    for (let i = 0; i < 5; i++) {
      const f = path.join(pruneDir, `f${i}.md`);
      fs.writeFileSync(f, "hi");
      const t = (Date.now() - (10 - i) * 1000) / 1000;
      fs.utimesSync(f, t, t);
    }
    const removed = pruneOldFiles(pruneDir, 2, (n) => n.endsWith(".md"));
    assert.equal(removed, 3);
    assert.equal(fs.readdirSync(pruneDir).length, 2);
  } finally {
    rmDir(tmpState);
  }
});

await test("mergeConfigFiles preserves user values, fills new defaults, and falls back on corruption", () => {
  const tmp = mkTmp("pig-merge-test-");
  try {
    const defaultsPath = path.join(tmp, "defaults.json");
    const targetPath = path.join(tmp, "user-config.json");
    const defaults = {
      defaultProvider: "",
      defaultModel: "",
      reasoningEffort: "low",
      allowUnrestricted: false,
      antigravityCodeEdit: { mode: "ask" },
      maxStepsByEffort: { low: 12, high: 20, max: 30 },
      newField: { enabled: true, level: 2 },
    };
    fs.writeFileSync(defaultsPath, `${JSON.stringify(defaults, null, 2)}\n`, "utf8");
    fs.writeFileSync(
      targetPath,
      `${JSON.stringify(
        {
          defaultProvider: "openai",
          reasoningEffort: "high",
          maxStepsByEffort: { low: 7 },
          userCustom: "keep-me",
          newField: { level: 9 },
        },
        null,
        2
      )}\n`,
      "utf8"
    );

    const merged = mergeConfigFiles(defaultsPath, targetPath);
    assert.equal(merged.defaultProvider, "openai");
    assert.equal(merged.reasoningEffort, "high");
    assert.equal(merged.defaultModel, "");
    assert.equal(merged.allowUnrestricted, false);
    assert.deepEqual(merged.maxStepsByEffort, { low: 7, high: 20, max: 30 });
    assert.deepEqual(merged.newField, { enabled: true, level: 9 });
    assert.equal(merged.userCustom, "keep-me");
    assert.equal(merged.antigravityCodeEdit.mode, "ask");
    const onDisk = JSON.parse(fs.readFileSync(targetPath, "utf8"));
    assert.deepEqual(onDisk, merged);

    // Missing target receives defaults
    const missingTarget = path.join(tmp, "new-config.json");
    const created = mergeConfigFiles(defaultsPath, missingTarget);
    assert.deepEqual(created, defaults);
    assert.deepEqual(JSON.parse(fs.readFileSync(missingTarget, "utf8")), defaults);

    // Corrupt target safely falls back to defaults
    const corruptTarget = path.join(tmp, "corrupt-config.json");
    fs.writeFileSync(corruptTarget, "{ not valid json", "utf8");
    const origError = console.error;
    let warned = false;
    console.error = () => {
      warned = true;
    };
    let recovered;
    try {
      recovered = mergeConfigFiles(defaultsPath, corruptTarget);
    } finally {
      console.error = origError;
    }
    assert.equal(warned, true);
    assert.deepEqual(recovered, defaults);
    assert.deepEqual(JSON.parse(fs.readFileSync(corruptTarget, "utf8")), defaults);

    // No leftover temp files
    const leftovers = fs.readdirSync(tmp).filter((f) => f.includes(".tmp-"));
    assert.deepEqual(leftovers, []);
  } finally {
    rmDir(tmp);
  }
});

// ===========================================================================
// 10. Batch 1 & 2 regression coverage
// ===========================================================================

await test("generateRepoMap normalizes ./ prefixed subdir and reports cacheSaved", async () => {
  await withTmp("pig-map-subdir-norm-", async (tmpRepo) => {
    fs.mkdirSync(path.join(tmpRepo, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpRepo, "src", "alpha.ts"),
      "export function alpha() {}\n",
      "utf8"
    );
    fs.writeFileSync(
      path.join(tmpRepo, "src", "beta.ts"),
      "export class Beta {}\n",
      "utf8"
    );

    const generated = await generateRepoMap({
      cwd: tmpRepo,
      subdir: "./src",
      generate: true,
    });
    assert.equal(generated.stats.cacheSaved, true);
    assert.equal(generated.stats.totalFiles, 2);
    assert.equal(generated.stats.parsedCount, 2);
    assert.equal(generated.stats.cacheHits, 0);
    assert.match(generated.text, /src\/alpha\.ts \| fn alpha/);
    assert.match(generated.text, /src\/beta\.ts \| class Beta/);

    const cacheJsonPath = path.join(getProjectDataDir(tmpRepo), "repo-map.json");
    const cache = JSON.parse(fs.readFileSync(cacheJsonPath, "utf8"));
    assert.deepEqual(Object.keys(cache.files).sort(), ["src/alpha.ts", "src/beta.ts"]);

    // "./src" and "src" resolve to the same cache keys and hit the cache.
    for (const subdir of ["./src", "src"]) {
      const cached = await generateRepoMap({ cwd: tmpRepo, subdir });
      assert.equal(cached.stats.cacheSaved, true, `${subdir} should save cache`);
      assert.equal(cached.stats.totalFiles, 2);
      assert.equal(cached.stats.cacheHits, 2, `${subdir} should hit cache`);
      assert.equal(cached.stats.parsedCount, 0);
    }
  });
});

await test("fs-utils helpers and pruneOldFiles retain newest files by mtime", () => {
  return withTmp("pig-fs-utils-regression-", (tmp) => {
    // canonicalRealpath resolves existing paths and non-existent descendants.
    const realTmp = fs.realpathSync.native(tmp);
    assert.equal(fsCanonicalRealpath(""), "");
    assert.equal(fsCanonicalRealpath(tmp), realTmp);
    assert.equal(
      fsCanonicalRealpath(path.join(tmp, "missing", "nested", "file.txt")),
      path.join(realTmp, "missing", "nested", "file.txt")
    );

    // parseJsonl keeps plain-object rows and counts malformed lines.
    const parsed = parseJsonl('{"a":1}\n\n{bad json\n[1,2,3]\n{"b":2}\nnot json\n');
    assert.deepEqual(parsed.items, [{ a: 1 }, { b: 2 }]);
    assert.equal(parsed.malformedCount, 2);
    assert.deepEqual(parseJsonl(""), { items: [], malformedCount: 0 });

    // writeJsonAtomicSync creates parent dirs and leaves no temp files behind.
    const jsonPath = path.join(tmp, "nested", "data.json");
    writeJsonAtomicSync(jsonPath, { hello: "世界", n: 1 });
    assert.deepEqual(readJsonSafeSync(jsonPath), { hello: "世界", n: 1 });
    assert.deepEqual(fs.readdirSync(path.dirname(jsonPath)), ["data.json"]);

    // readJsonSafeSync returns null for missing files without calling onError,
    // and returns null for corrupt JSON while reporting the parse error.
    let parseErrors = 0;
    assert.equal(
      readJsonSafeSync(path.join(tmp, "missing.json"), {
        onError: () => {
          parseErrors += 1;
        },
      }),
      null
    );
    assert.equal(parseErrors, 0);
    const corruptPath = path.join(tmp, "corrupt.json");
    fs.writeFileSync(corruptPath, "{ bad", "utf8");
    assert.equal(
      readJsonSafeSync(corruptPath, {
        onError: () => {
          parseErrors += 1;
        },
      }),
      null
    );
    assert.equal(parseErrors, 1);

    // pruneOldFiles keeps the newest N files by mtime and cleans up older ones.
    const pruneDir = path.join(tmp, "prune");
    fs.mkdirSync(pruneDir, { recursive: true });
    const nowSec = Date.now() / 1000;
    for (let i = 0; i < 6; i++) {
      const f = path.join(pruneDir, `f${i}.md`);
      fs.writeFileSync(f, `file-${i}`, "utf8");
      const t = nowSec - (6 - i) * 60;
      fs.utimesSync(f, t, t);
    }
    fs.writeFileSync(path.join(pruneDir, "ignore.txt"), "keep", "utf8");
    const removed = pruneOldFiles(pruneDir, 2, (n) => n.endsWith(".md"));
    assert.equal(removed, 4);
    assert.deepEqual(fs.readdirSync(pruneDir).sort(), [
      "f4.md",
      "f5.md",
      "ignore.txt",
    ]);
  });
});

// ===========================================================================
// 8e. stale update-cache re-check in UI tools + background update scheduler
// ===========================================================================

await test("stale update cache re-checks in UI tools and background scheduler ticks/stops", async () => {
  const tmp = mkTmp("pig-update-stale-");
  const stateRoot = mkTmp("pig-update-stale-state-");
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const waitFor = async (predicate, timeoutMs = 3000) => {
    const startedAt = Date.now();
    while (!predicate()) {
      if (Date.now() - startedAt > timeoutMs) {
        throw new Error("timed out waiting for expected background update check");
      }
      await delay(5);
    }
  };
  try {
    const cfgPath = path.join(tmp, "config.json");
    const writeCfg = (autoUpdate) => {
      fs.writeFileSync(cfgPath, JSON.stringify({ autoUpdate }, null, 2), "utf8");
      return loadPluginConfig(cfgPath);
    };
    const fakeStatusModels = {
      getProviders: () => [],
      getProvider: () => null,
    };

    // (a) pig_dashboard / pig_ui_get_state must re-check when cache is missing or stale,
    //     and must stay silent when the cache is still fresh.
    const toolCases = [
      { cached: { cached: true, stale: true }, autoUpdate: true, expectTrigger: true },
      { cached: null, autoUpdate: true, expectTrigger: true },
      { cached: null, autoUpdate: false, expectTrigger: true },
      { cached: { cached: true, stale: false }, autoUpdate: true, expectTrigger: false },
    ];
    for (const { cached, autoUpdate, expectTrigger } of toolCases) {
      for (const tool of ["pig_dashboard", "pig_ui_get_state"]) {
        const checks = [];
        const cfg = writeCfg(autoUpdate);
        const res = await executeToolCall(
          tool,
          tool === "pig_ui_get_state" ? { includeCatalog: false } : {},
          {
            stateRoot,
            configPath: cfgPath,
            logger: silentLogger,
            deps: {
              loadPluginConfig: () => cfg,
              getPiModels: async () => fakeStatusModels,
              getCachedUpdateStatus: () => cached,
              checkForPluginUpdate: (opts) => {
                checks.push(opts);
                return Promise.resolve({ ok: true });
              },
            },
          }
        );
        await delay(0);
        assert.deepEqual(
          res.structuredContent.updateStatus,
          cached,
          `${tool} must keep returning the cached update status`
        );
        if (expectTrigger) {
          assert.equal(
            checks.length,
            1,
            `${tool} must trigger exactly one background re-check for ${JSON.stringify(cached)}`
          );
          assert.equal(checks[0].autoUpdate, autoUpdate);
          assert.equal(checks[0].stateRoot, stateRoot);
        } else {
          assert.equal(
            checks.length,
            0,
            `${tool} must not re-check while cache is fresh`
          );
        }
      }
    }

    // (b) scheduleBackgroundUpdateChecks: initial delay, periodic ticks, stop().
    const schedCfgPath = path.join(tmp, "sched-config.json");
    const pluginRoot = path.join(tmp, "install");
    fs.writeFileSync(schedCfgPath, JSON.stringify({ autoUpdate: true }, null, 2), "utf8");
    const schedChecks = [];
    const stop = scheduleBackgroundUpdateChecks({
      pluginRoot,
      stateRoot,
      configPath: schedCfgPath,
      logger: silentLogger,
      initialDelayMs: 20,
      intervalMs: 40,
      loadConfigFn: loadPluginConfig,
      checkForUpdateFn: (opts) => {
        schedChecks.push(opts);
        return Promise.resolve(null);
      },
    });
    assert.equal(schedChecks.length, 0, "first check must wait for initialDelayMs");

    await waitFor(() => schedChecks.length >= 1);
    assert.equal(schedChecks[0].pluginRoot, pluginRoot);
    assert.equal(schedChecks[0].stateRoot, stateRoot);
    assert.equal(schedChecks[0].autoUpdate, true);

    // Periodic ticks keep firing and re-read the latest autoUpdate flag each time.
    await waitFor(() => schedChecks.length >= 3);
    fs.writeFileSync(schedCfgPath, JSON.stringify({ autoUpdate: false }, null, 2), "utf8");
    await waitFor(() => schedChecks.some((c) => c.autoUpdate === false));

    stop();
    const countAfterStop = schedChecks.length;
    await delay(120);
    assert.equal(
      schedChecks.length,
      countAfterStop,
      "stop() must clear both timers so no further checks fire"
    );

    // Rejected checks are swallowed and reset the in-flight guard so ticks continue.
    const errorChecks = [];
    const stopErrorScheduler = scheduleBackgroundUpdateChecks({
      pluginRoot,
      stateRoot,
      configPath: schedCfgPath,
      logger: silentLogger,
      initialDelayMs: 5,
      intervalMs: 10,
      loadConfigFn: () => ({ autoUpdate: true }),
      checkForUpdateFn: () => {
        errorChecks.push(1);
        return Promise.reject(new Error("boom"));
      },
    });
    await waitFor(() => errorChecks.length >= 2);
    stopErrorScheduler();
    const errorCountAfterStop = errorChecks.length;
    await delay(60);
    assert.equal(
      errorChecks.length,
      errorCountAfterStop,
      "stop() must halt future ticks for the rejecting scheduler too"
    );
  } finally {
    rmDir(tmp);
    rmDir(stateRoot);
  }
});

// ===========================================================================
// 11. Batch 5 regression coverage (Batch 1-4 fixes)
// ===========================================================================

await test("Batch 5: security & boundary regressions (provider redaction, git guard, proto pollution, profile schema, maskSecret)", async () => {
  await withTmp("pig-batch5-security-", async (tmp) => {
    // pig_list_providers must never expose custom provider headers/secrets.
    const cfgPath = path.join(tmp, "config.json");
    const secretHeader = "Bearer batch5-secret-header-token";
    savePluginConfig(
      {
        customProviders: {
          "leaky-prov": {
            name: "Leaky Provider",
            baseUrl: "https://api.example.com/v1",
            api: "openai-completions",
            apiKeyEnv: "LEAKY_PROVIDER_API_KEY",
            headers: {
              Authorization: secretHeader,
              "X-Api-Key": "batch5-header-key-secret",
            },
            models: [{ id: "leak-model", name: "Leak Model" }],
          },
        },
      },
      cfgPath
    );
    const listed = await executeToolCall("pig_list_providers", {}, {
      stateRoot: tmp,
      configPath: cfgPath,
      logger: silentLogger,
    });
    const listedText = listed.content?.[0]?.text || "";
    const listedJson = JSON.stringify(listed.structuredContent || {});
    for (const haystack of [listedText, listedJson]) {
      for (const secret of [
        secretHeader,
        "batch5-secret-header-token",
        "batch5-header-key-secret",
        "Authorization",
        "headers",
      ]) {
        assert.equal(
          haystack.includes(secret),
          false,
          `pig_list_providers leaked custom provider secret/header: ${secret}`
        );
      }
    }
    assert.ok(
      listed.structuredContent.defaults.customProviders["leaky-prov"],
      "expected sanitized custom provider in defaults"
    );

    // read_only description must not claim shell access.
    const runDef = getToolDefinitions().find((d) => d.name === "pig_run");
    assert.ok(runDef, "pig_run definition missing");
    const readOnlyDesc = runDef.inputSchema.properties.read_only.description;
    assert.match(readOnlyDesc, /read\/grep\/find\/ls/);
    assert.equal(/bash|powershell/i.test(readOnlyDesc), false);
    assert.match(readOnlyDesc, /no shell/i);

    // maskSecret: <=4 chars collapses to ****
    assert.equal(maskSecret("abc"), "****");
    assert.equal(maskSecret("abcd"), "****");
  });

  // isForbiddenBashCommand catches quote/escape obfuscation variants.
  const obfuscatedForbidden = [
    'git com"mit" -m x',
    'g"it" push',
    "git comm`it -m x",
    'git -C "my repo" commit -m x',
    'git reset --ha"rd"',
    'git clean -"f"',
  ];
  for (const cmd of obfuscatedForbidden) {
    assert.equal(
      isForbiddenBashCommand(cmd).forbidden,
      true,
      `expected obfuscated forbidden command to be blocked: ${cmd}`
    );
  }
  for (const cmd of ["git status", "git diff"]) {
    assert.equal(
      isForbiddenBashCommand(cmd).forbidden,
      false,
      `expected read-only command to remain allowed: ${cmd}`
    );
  }

  // deepMergeDefaults ignores prototype-pollution keys at every depth.
  const malicious = JSON.parse(
    '{"__proto__":{"polluted":true},"constructor":{"prototype":{"pollutedCtor":true}},"prototype":{"pollutedProto":true},"nested":{"__proto__":{"nestedPolluted":true},"safe":1}}'
  );
  const merged = deepMergeDefaults({ nested: { keep: true }, ok: "default" }, malicious);
  assert.equal({}.polluted, undefined);
  assert.equal({}.pollutedCtor, undefined);
  assert.equal({}.pollutedProto, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(Object.getPrototypeOf(merged), Object.prototype);
  for (const key of ["__proto__", "constructor", "prototype"]) {
    assert.equal(Object.prototype.hasOwnProperty.call(merged, key), false, `unexpected own ${key}`);
  }
  assert.equal(Object.getPrototypeOf(merged.nested), Object.prototype);
  assert.equal(merged.nested.nestedPolluted, undefined);
  assert.equal(merged.nested.safe, 1);
  assert.equal(merged.nested.keep, true);

  // importShareableModelConfig rejects unknown schema versions.
  await withTmp("pig-batch5-schema-", async (tmp) => {
    const cfgPath = path.join(tmp, "config.json");
    assert.throws(
      () =>
        importShareableModelConfig(
          { schema: "pig-ravity.model-profile/v2", defaultModel: "m" },
          cfgPath
        ),
      /unsupported model profile schema/
    );
  });
});

await test("Batch 5: executor & hook regressions (unrestricted rollback, cancel scoping, PIG_CONFIG_PATH)", async () => {
  await withTmp("pig-batch5-rollback-", async (tmpRepo) => {
    initGitRepo(tmpRepo);
    fs.writeFileSync(path.join(tmpRepo, "allowed.txt"), "v1\n", "utf8");
    fs.writeFileSync(path.join(tmpRepo, "outside.txt"), "orig\n", "utf8");
    git(tmpRepo, ["add", "."]);
    git(tmpRepo, ["commit", "-m", "init"]);

    const snap = captureRepoSnapshot(tmpRepo);
    fs.writeFileSync(path.join(tmpRepo, "outside.txt"), "hacked\n", "utf8");
    const unrestricted = enforceScopeAndRollback(snap, ["allowed.txt"], false, {
      allowUnrestricted: true,
    });
    assert.equal(unrestricted.checked, false);
    assert.equal(unrestricted.reason, "unrestricted");
    assert.equal(fs.readFileSync(path.join(tmpRepo, "outside.txt"), "utf8"), "hacked\n");

    // readOnly always enforces rollback even with allowUnrestricted.
    fs.writeFileSync(path.join(tmpRepo, "outside.txt"), "orig\n", "utf8");
    const snap2 = captureRepoSnapshot(tmpRepo);
    fs.writeFileSync(path.join(tmpRepo, "outside.txt"), "hacked-again\n", "utf8");
    const ro = enforceScopeAndRollback(snap2, ["allowed.txt"], true, {
      allowUnrestricted: true,
    });
    assert.equal(ro.checked, true);
    assert.equal(fs.readFileSync(path.join(tmpRepo, "outside.txt"), "utf8"), "orig\n");
    assert.ok(ro.rolledBack.some((x) => x.includes("outside.txt")));
  });

  // Cancel signal from another conversation (same cwd) must not kill this worker.
  await withTmp("pig-batch5-cancel-", async (tmp) => {
    const stateRoot = mkTmp("pig-batch5-cancel-state-");
    const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    try {
      let capturedAgent = null;
      const Agent = createMockAgentClass({
        onPrompt: async (agent) => {
          capturedAgent = agent;
          const cancelDir = path.join(stateRoot, "cancel");
          fs.mkdirSync(cancelDir, { recursive: true });
          fs.writeFileSync(
            path.join(cancelDir, "last-cancel.json"),
            JSON.stringify({
              canceledAtMs: Date.now(),
              conversationId: "conv-other",
              cwd: path.resolve(tmp),
              reason: "USER_CANCELED",
            }),
            "utf8"
          );
          await delay(600);
        },
      });
      const res = await runPiWorkerTask(
        {
          task: "Inspect only",
          provider: "mock-prov",
          model: "mock-model",
          read_only: true,
          cwd: tmp,
        },
        {
          extra: { _meta: { conversationId: "conv-mine" } },
          stateRoot,
          logger: silentLogger,
          deps: makeWorkerDeps({ Agent }),
        }
      );
      assert.equal(res.isError, false, res.content?.[0]?.text);
      assert.match(res.content[0].text, /status: 0/);
      assert.equal(capturedAgent?.aborted, false);
    } finally {
      rmDir(stateRoot);
    }
  });

  // Hook must honor PIG_CONFIG_PATH and protect the custom config file itself.
  await withTmp("pig-batch5-hook-", async (tmp) => {
    const customCfg = path.join(tmp, "custom-config.json");
    fs.writeFileSync(
      customCfg,
      JSON.stringify({ antigravityCodeEdit: { mode: "strict" } }, null, 2),
      "utf8"
    );
    const workTarget = path.join(tmp, "src", "a.ts");
    const strict = runHook(
      {
        hookEventName: "PreToolUse",
        toolCall: { name: "edit_file", args: { Path: workTarget } },
      },
      { PIG_CONFIG_PATH: customCfg }
    );
    assert.equal(strict.decision, "deny");
    assert.match(strict.reason, /严格模式拦截/);

    const selfProtected = runHook(
      {
        hookEventName: "PreToolUse",
        toolCall: { name: "write_file", args: { Path: customCfg } },
      },
      { PIG_CONFIG_PATH: customCfg }
    );
    assert.equal(selfProtected.decision, "deny");
    assert.match(selfProtected.reason, /防篡改/);
  });
});

await test("Batch 5: project cleanup, ledger rotation & update regressions", async () => {
  // Corrupt project registry must not trigger deletion of registered project data.
  await withTmp("pig-batch5-projects-", async (tmp) => {
    const stateRoot = path.join(tmp, "state");
    fs.mkdirSync(stateRoot, { recursive: true });
    const projectsDir = path.join(tmp, "projects");
    fs.mkdirSync(projectsDir, { recursive: true });
    const rootA = path.join(tmp, "ProjectA");
    const rootB = path.join(tmp, "ProjectB");
    fs.mkdirSync(rootA, { recursive: true });
    fs.mkdirSync(rootB, { recursive: true });
    const writeProject = (file, id, name, root) =>
      fs.writeFileSync(
        path.join(projectsDir, file),
        JSON.stringify({
          id,
          name,
          projectResources: { resources: [{ folderUri: pathToFileUri(root) }] },
        }),
        "utf8"
      );
    writeProject("a.json", "proj-a", "ProjectA", rootA);
    writeProject("b.json", "proj-b", "ProjectB", rootB);

    const baseline = loadAntigravityProjects(projectsDir);
    assert.equal(baseline.hasParseErrors, false);
    syncKnownProjectsAndCleanupDeleted(stateRoot, baseline);

    const dataB = ensureProjectDataDir(rootB);
    const markerB = path.join(dataB, "usage-ledger.jsonl");
    fs.writeFileSync(markerB, '{"ts":1}\n', "utf8");

    fs.writeFileSync(path.join(projectsDir, "b.json"), "{ broken json", "utf8");
    const corrupted = loadAntigravityProjects(projectsDir);
    assert.equal(corrupted.hasParseErrors, true);
    assert.deepEqual(corrupted.projects.map((p) => p.id), ["proj-a"]);

    const cleanup = syncKnownProjectsAndCleanupDeleted(stateRoot, corrupted);
    assert.deepEqual(cleanup.removedProjectDataDirs, []);
    assert.equal(fs.existsSync(markerB), true, "corrupt registry must not delete project data");
    const known = JSON.parse(
      fs.readFileSync(path.join(stateRoot, "known-projects.json"), "utf8")
    );
    assert.equal(Object.prototype.hasOwnProperty.call(known, "proj-b"), true);
  });

  // Consecutive ledger rotations must merge and preserve recent archive history.
  await withTmp("pig-batch5-rotate-", async (stateRoot) => {
    const now = Date.now();
    const DAY = 24 * 60 * 60 * 1000;
    const ledgerPath = getLedgerPath(stateRoot);
    const archivePath = `${ledgerPath}.1`;
    const rec = (ts, provider, tokens) =>
      JSON.stringify({ ts, provider, model: "m", inputTokens: tokens, status: "0" });

    fs.writeFileSync(ledgerPath, `${rec(now - 10 * DAY, "arch-a", 100)}\n`, "utf8");
    assert.equal(rotateLedgerIfNeeded(stateRoot, now, 10), true);
    assert.match(fs.readFileSync(archivePath, "utf8"), /arch-a/);

    fs.writeFileSync(
      ledgerPath,
      `${rec(now - 5 * DAY, "arch-b", 200)}\n${rec(now - 200 * DAY, "arch-old", 999)}\n`,
      "utf8"
    );
    assert.equal(rotateLedgerIfNeeded(stateRoot, now, 10), true);
    const archived = fs
      .readFileSync(archivePath, "utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    assert.deepEqual(
      archived.map((r) => r.provider),
      ["arch-a", "arch-b"],
      "second rotation must keep first archive record within 180d"
    );
    assert.equal(archived.some((r) => r.provider === "arch-old"), false);
  });

  // Fresh cache with hasUpdate=true + autoUpdate=true must still trigger apply.
  await withTmp("pig-batch5-update-cache-", async (tmp) => {
    const repoDir = path.join(tmp, "repo");
    const pluginRoot = path.join(repoDir, "plugins", "pig-ravity");
    const stateRoot = path.join(tmp, "state");
    fs.mkdirSync(path.join(repoDir, ".git"), { recursive: true });
    fs.mkdirSync(pluginRoot, { recursive: true });
    fs.mkdirSync(stateRoot, { recursive: true });
    fs.writeFileSync(
      path.join(pluginRoot, "plugin.json"),
      JSON.stringify({ name: "pig-ravity", version: "2.0.0" }),
      "utf8"
    );
    fs.writeFileSync(
      path.join(pluginRoot, "install-meta.json"),
      JSON.stringify({ version: "2.0.0", commit: "aaaaaaa" }),
      "utf8"
    );
    const now = Date.now();
    fs.writeFileSync(
      path.join(stateRoot, "update-check.json"),
      JSON.stringify({
        source: "github",
        checkedAtMs: now,
        currentVersion: "2.0.0",
        currentCommit: "aaaaaaa",
        latestVersion: "2.1.0",
        latestCommit: "bbbbbbb",
        hasUpdate: true,
      }),
      "utf8"
    );
    let fetchCalls = 0;
    const fetchImpl = async () => {
      fetchCalls += 1;
      throw new Error("cached auto-update must not fetch metadata");
    };

    const noAuto = await checkForPluginUpdate({
      pluginRoot,
      stateRoot,
      nowMs: now + 60_000,
      autoUpdate: false,
      fetchImpl,
      logger: silentLogger,
    });
    assert.equal(noAuto.cached, true);
    assert.equal(noAuto.autoUpdateSkipped, undefined);
    assert.equal(fetchCalls, 0);

    const auto = await checkForPluginUpdate({
      pluginRoot,
      stateRoot,
      nowMs: now + 120_000,
      autoUpdate: true,
      fetchImpl,
      logger: silentLogger,
    });
    assert.equal(auto.cached, true);
    assert.equal(auto.autoUpdateSkipped, "dev_repo");
    assert.equal(fetchCalls, 0);
  });

  // applyPluginUpdate preserves sourceRepoDir and never falls back to stale commit.
  await withTmp("pig-batch5-update-apply-", async (tmp) => {
    const pluginRoot = path.join(tmp, "installed", "pig-ravity");
    const stateRoot = path.join(pluginRoot, "state");
    fs.mkdirSync(pluginRoot, { recursive: true });
    fs.mkdirSync(stateRoot, { recursive: true });
    fs.writeFileSync(
      path.join(pluginRoot, "plugin.json"),
      JSON.stringify({ name: "pig-ravity", version: "2.0.0" }),
      "utf8"
    );
    fs.writeFileSync(
      path.join(pluginRoot, "install-meta.json"),
      JSON.stringify({
        version: "2.0.0",
        commit: "oldcomm",
        sourceRepoDir: "/original/source/repo",
        installedAt: "2024-01-01T00:00:00.000Z",
      }),
      "utf8"
    );
    const applied = await applyPluginUpdate({
      pluginRoot,
      stateRoot,
      source: GITHUB_UPDATE_SOURCE,
      latestVersion: "2.1.0",
      allowInRepo: true,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        arrayBuffer: async () => Buffer.from("fake-tarball", "utf8"),
      }),
      extractTarImpl: async ({ extractDir }) => {
        const root = path.join(extractDir, "PiG-ravity-main", "plugins", "pig-ravity");
        fs.mkdirSync(root, { recursive: true });
        fs.writeFileSync(
          path.join(root, "plugin.json"),
          JSON.stringify({ name: "pig-ravity", version: "2.1.0" }),
          "utf8"
        );
      },
      logger: silentLogger,
    });
    assert.equal(applied.ok, true, applied.error);
    assert.equal(applied.commit, "");
    const meta = JSON.parse(
      fs.readFileSync(path.join(pluginRoot, "install-meta.json"), "utf8")
    );
    assert.equal(meta.version, "2.1.0");
    assert.equal(meta.commit, "");
    assert.equal(meta.sourceRepoDir, "/original/source/repo");
  });
});

await test("Batch 5: repo map & symbol extraction regressions", async () => {
  // subdir: "." must resolve to scan root rather than EMPTY.
  await withTmp("pig-batch5-map-dot-", async (tmp) => {
    fs.mkdirSync(path.join(tmp, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "src", "a.ts"),
      "export function alpha() {}\n",
      "utf8"
    );
    const generated = await generateRepoMap({ cwd: tmp, subdir: ".", generate: true });
    assert.equal(generated.stats.empty, false);
    assert.equal(generated.stats.totalFiles, 1);
    assert.match(generated.text, /src\/a\.ts \| fn alpha/);
    const cached = await generateRepoMap({ cwd: tmp, subdir: "." });
    assert.equal(cached.stats.empty, false);
    assert.equal(cached.stats.cacheHits, 1);
  });

  // "..foo" directory is a legitimate subdir name, not traversal.
  await withTmp("pig-batch5-map-dotdotfoo-", async (tmp) => {
    fs.mkdirSync(path.join(tmp, "..foo"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "..foo", "file.ts"),
      "export function dotDotFoo() {}\n",
      "utf8"
    );
    const res = await generateRepoMap({ cwd: tmp, subdir: "..foo", generate: true });
    assert.equal(res.stats.totalFiles, 1);
    assert.match(res.text, /\.\.foo\/file\.ts \| fn dotDotFoo/);
  });

  // Shared .pig-ravity cache: subdir scan must not prune main project keys; deleted files prune.
  await withTmp("pig-batch5-map-shared-", async (tmp) => {
    const mainRoot = path.join(tmp, "MainProj");
    const subDir = path.join(mainRoot, "sub");
    const projectsDir = path.join(tmp, "projects");
    fs.mkdirSync(subDir, { recursive: true });
    fs.mkdirSync(projectsDir, { recursive: true });
    initGitRepo(mainRoot);
    fs.writeFileSync(path.join(mainRoot, "root.ts"), "export const root = 1;\n", "utf8");
    fs.writeFileSync(path.join(subDir, "inner.ts"), "export function inner() {}\n", "utf8");
    fs.writeFileSync(path.join(mainRoot, "gone.ts"), "export const gone = 1;\n", "utf8");
    git(mainRoot, ["add", "."]);
    git(mainRoot, ["commit", "-m", "init"]);
    fs.writeFileSync(
      path.join(projectsDir, "main.json"),
      JSON.stringify({
        id: "proj-main",
        name: "MainProj",
        projectResources: { resources: [{ folderUri: pathToFileUri(mainRoot) }] },
      }),
      "utf8"
    );
    const cacheJson = path.join(getProjectDataDir(mainRoot), "repo-map.json");

    await generateRepoMap({
      cwd: mainRoot,
      antigravityProjectsDir: projectsDir,
      generate: true,
    });
    const initialCache = JSON.parse(fs.readFileSync(cacheJson, "utf8"));
    assert.ok(initialCache.files["root.ts"]);
    assert.ok(initialCache.files["sub/inner.ts"]);
    assert.ok(initialCache.files["gone.ts"]);

    await generateRepoMap({
      cwd: subDir,
      antigravityProjectsDir: projectsDir,
      generate: true,
    });
    const afterSub = JSON.parse(fs.readFileSync(cacheJson, "utf8"));
    assert.ok(afterSub.files["root.ts"], "subdir cwd scan must not prune main project cache");
    assert.ok(afterSub.files["sub/inner.ts"]);
    assert.ok(afterSub.files["gone.ts"]);

    fs.rmSync(path.join(mainRoot, "gone.ts"));
    await generateRepoMap({
      cwd: mainRoot,
      antigravityProjectsDir: projectsDir,
      generate: true,
    });
    const afterDelete = JSON.parse(fs.readFileSync(cacheJson, "utf8"));
    assert.equal(
      Object.prototype.hasOwnProperty.call(afterDelete.files, "gone.ts"),
      false,
      "deleted tracked file must be pruned"
    );
    assert.ok(afterDelete.files["root.ts"]);
    assert.ok(afterDelete.files["sub/inner.ts"]);
  });

  // .vue with both <script> and <script setup> extracts symbols from all blocks.
  const vueSource = [
    '<script lang="ts">',
    'export const answer = 42;',
    'export interface Props { a: string }',
    "</script>",
    '<script setup lang="ts">',
    "import { ref } from 'vue';",
    "export function onClick() {}",
    "export class Widget {}",
    "</script>",
  ].join("\n");
  const vueSymbols = extractSymbolsFromSource("Comp.vue", vueSource);
  for (const sym of ["const answer", "interface Props", "fn onClick", "class Widget"]) {
    assert.ok(
      vueSymbols.includes(sym),
      `expected ${sym} in [${vueSymbols.join(", ")}]`
    );
  }

  // Extensionless file named "build" must survive while ignored directories are filtered.
  await withTmp("pig-batch5-map-build-", async (tmp) => {
    fs.writeFileSync(path.join(tmp, "build"), "plain script content\n", "utf8");
    fs.mkdirSync(path.join(tmp, "dist"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "dist", "ignored.js"),
      "export function ignored() {}\n",
      "utf8"
    );
    const res = await generateRepoMap({ cwd: tmp, generate: true });
    assert.match(res.text, /^build$/m, "extensionless file build must be included");
    assert.equal(res.text.includes("dist/ignored.js"), false);
  });
});

// ===========================================================================
// 12. pig_run repo-map gate & skip: true
// ===========================================================================

await test("validateToolArgs enforces pig_repo_map.skip boolean type", () => {
  const bad = validateToolArgs("pig_repo_map", { cwd: ".", skip: "true" });
  assert.ok(bad?.isError, "string skip must be rejected");
  assert.match(bad.content[0].text, /skip must be a boolean/);
  assert.equal(validateToolArgs("pig_repo_map", { cwd: ".", skip: true }), null);
  assert.equal(validateToolArgs("pig_repo_map", { cwd: ".", skip: false }), null);
});

await test("pig_run gate blocks unindexed projects, honors skip: true, generate: true clears skip, and session_id bypasses gate", async () => {
  const tmp = mkTmp("pig-gate-map-");
  const stateRoot = mkTmp("pig-gate-state-");
  try {
    fs.mkdirSync(path.join(tmp, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "src", "index.ts"),
      "export function bootApp() {}\n",
      "utf8"
    );

    let workerCalls = 0;
    const deps = {
      runPiWorkerTask: async () => {
        workerCalls += 1;
        return { content: [{ type: "text", text: "worker-ok" }] };
      },
    };
    const call = (name, args) =>
      executeToolCall(name, args, { stateRoot, logger: silentLogger, deps });

    // a) Unindexed and unskipped: pig_run is blocked before runWorker (<1ms).
    const blocked = await call("pig_run", {
      cwd: tmp,
      task: "read index",
      read_only: true,
    });
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /REPO_MAP_NOT_INITIALIZED/);
    assert.match(blocked.content[0].text, /action_required=ASK_USER_VIA_ASK_QUESTION/);
    assert.match(blocked.content[0].text, /pig_repo_map\(\{ cwd, generate: true \}\)/);
    assert.match(blocked.content[0].text, /pig_repo_map\(\{ cwd, skip: true \}\)/);
    assert.equal(workerCalls, 0);

    // Session continuation (session_id) is never gated.
    const resumed = await call("pig_run", {
      cwd: tmp,
      task: "continue",
      read_only: true,
      session_id: "sess-existing-1",
    });
    assert.equal(resumed.isError, undefined);
    assert.equal(resumed.content[0].text, "worker-ok");
    assert.equal(workerCalls, 1);

    // b) User declines: pig_repo_map({ cwd, skip: true }) records the skip.
    const skipped = await call("pig_repo_map", { cwd: tmp, skip: true });
    assert.match(skipped.content[0].text, /status=SKIPPED/);
    assert.equal(skipped.content[0].text.includes("action_required=ASK_USER_VIA_ASK_QUESTION"), false);
    const statePath = path.join(getProjectDataDir(tmp), "repo-map-state.json");
    assert.equal(fs.existsSync(statePath), true);
    assert.equal(JSON.parse(fs.readFileSync(statePath, "utf8")).skipped, true);

    // Subsequent default repo map call stays SKIPPED without asking again.
    const afterSkipMap = await call("pig_repo_map", { cwd: tmp });
    assert.match(afterSkipMap.content[0].text, /status=SKIPPED/);
    assert.equal(afterSkipMap.content[0].text.includes("action_required=ASK_USER_VIA_ASK_QUESTION"), false);

    // New pig_run now passes the gate and invokes runWorker.
    const allowedAfterSkip = await call("pig_run", {
      cwd: tmp,
      task: "read index",
      read_only: true,
    });
    assert.equal(allowedAfterSkip.isError, undefined);
    assert.equal(allowedAfterSkip.content[0].text, "worker-ok");
    assert.equal(workerCalls, 2);

    // c) User later accepts: generate: true clears the skip marker and builds index.
    const generated = await call("pig_repo_map", { cwd: tmp, generate: true });
    assert.match(generated.content[0].text, /src\/index\.ts/);
    assert.equal(fs.existsSync(statePath), false, "generate: true must clear repo-map-state.json");
    assert.equal(
      fs.existsSync(path.join(getProjectDataDir(tmp), "repo-map.json")),
      true
    );

    // pig_run remains allowed after generation.
    const allowedAfterGenerate = await call("pig_run", {
      cwd: tmp,
      task: "read index again",
      read_only: true,
    });
    assert.equal(allowedAfterGenerate.isError, undefined);
    assert.equal(allowedAfterGenerate.content[0].text, "worker-ok");
    assert.equal(workerCalls, 3);
  } finally {
    rmDir(tmp);
    rmDir(stateRoot);
  }
});

console.log(`\nAll ${passed} PiG-ravity test suites finished (exitCode=${process.exitCode ?? 0}).`);
