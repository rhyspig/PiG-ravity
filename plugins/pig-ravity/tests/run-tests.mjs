import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  getDefaultMaxStepsForEffort,
  getDefaultTimeoutForEffort,
  loadPluginConfig,
  normalizeReasoningEffort,
} from "../server/config.mjs";
import { createLogger, pruneOldFiles, redactSecrets } from "../server/logger.mjs";
import { extractSymbolsFromSource, generateRepoMap } from "../server/repo-map.mjs";
import {
  acquireLockWithStaleRecovery,
  captureRepoSnapshot,
  enforceScopeAndRollback,
  isForbiddenBashCommand,
  isToolWritePathAllowed,
} from "../server/scope-guard.mjs";
import {
  aggregateGlobalUsageLedger,
  appendUsageLedger,
  parseOpenCodeUsageCsv,
} from "../server/usage.mjs";
import {
  evaluateWriteDecision,
  isAllowedWriteTarget,
} from "../hooks/block-code-writes.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const HOOK_SCRIPT = path.resolve(__dirname, "..", "hooks", "block-code-writes.mjs");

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

function runHook(payload, extraEnv = {}) {
  const res = spawnSync(process.execPath, [HOOK_SCRIPT], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, ...extraEnv },
  });
  assert.equal(res.status, 0, `hook exited with ${res.status}: ${res.stderr}`);
  return JSON.parse(res.stdout.trim());
}

function git(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

// 1. Hook tests
await test("Hook returns ask, remembers approval within same turn, and resets on new turn", () => {
  const tmpArt = fs.mkdtempSync(path.join(os.tmpdir(), "pig-hook-art-"));
  try {
    const basePayload = {
      conversationId: "conv-1",
      lastUserInput: "帮我改一下文件",
      artifactDirectoryPath: tmpArt,
      toolCall: { name: "edit_file", args: { Path: "D:/repo/src/a.ts" } },
    };
    assert.equal(runHook({ ...basePayload, hookEventName: "PreToolUse" }).decision, "ask");
    runHook({ ...basePayload, hookEventName: "PostToolUse" });
    assert.equal(
      runHook({
        ...basePayload,
        hookEventName: "PreToolUse",
        toolCall: { name: "edit_file", args: { Path: "D:/repo/src/b.ts" } },
      }).decision,
      "allow"
    );
    assert.equal(
      runHook({
        ...basePayload,
        hookEventName: "PreToolUse",
        lastUserInput: "再改别的",
        toolCall: { name: "edit_file", args: { Path: "D:/repo/src/c.ts" } },
      }).decision,
      "ask"
    );
  } finally {
    fs.rmSync(tmpArt, { recursive: true, force: true });
  }
});

await test("Hook denies strict mode & installed pig-ravity dir, allows artifacts & docs/plans", () => {
  assert.equal(
    evaluateWriteDecision(
      { toolCall: { name: "edit_file", args: { Path: "D:/repo/src/a.ts" } } },
      { mode: "strict" }
    ).decision,
    "deny"
  );

  const pluginCfg = path.join(os.homedir(), ".gemini", "config", "plugins", "pig-ravity", "config.json");
  assert.equal(
    runHook({
      hookEventName: "PreToolUse",
      toolCall: { name: "write_file", args: { Path: pluginCfg } },
    }).decision,
    "deny"
  );

  const artDir = path.join(os.tmpdir(), "pig-art-ok");
  assert.equal(
    isAllowedWriteTarget(path.join(artDir, "scratch", "x.md"), { artifactDirectoryPath: artDir }),
    true
  );
  assert.equal(
    isAllowedWriteTarget("D:/repo/docs/plans/001.md", { artifactDirectoryPath: artDir }),
    true
  );
});

await test("Stop Hook writes cancel signal file on USER_CANCELED", () => {
  const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), "pig-stop-state-"));
  try {
    runHook(
      {
        hookEventName: "Stop",
        conversationId: "conv-stop",
        cwd: "D:/repo/demo",
        terminationReason: "USER_CANCELED",
      },
      { PIG_STATE_DIR: tmpState }
    );
    const sigFile = path.join(tmpState, "cancel", "last-cancel.json");
    assert.equal(fs.existsSync(sigFile), true);
    const sig = JSON.parse(fs.readFileSync(sigFile, "utf8"));
    assert.equal(sig.reason, "USER_CANCELED");
    assert.equal(sig.cwd, "D:/repo/demo");
    assert.equal(typeof sig.canceledAtMs, "number");
  } finally {
    fs.rmSync(tmpState, { recursive: true, force: true });
  }
});

// 2. Scope guard (proactive tool check + forbidden commands + post-run Git rollback)
await test("Proactive tool path guard blocks out-of-scope, ../ escape, and git commit/push", () => {
  const cwd = "D:/repo";
  const snap = { isGitRepo: false, repoRoot: null, cwdPrefix: "" };

  assert.equal(isToolWritePathAllowed("src/a.ts", cwd, snap, ["src/a.ts"]).allowed, true);
  assert.equal(isToolWritePathAllowed("src/sub/x.ts", cwd, snap, ["src/"]).allowed, true);
  assert.equal(isToolWritePathAllowed("src/b.ts", cwd, snap, ["src/a.ts"]).allowed, false);
  assert.equal(isToolWritePathAllowed("../outside.txt", cwd, snap, ["src/"], true).allowed, false);

  assert.equal(isForbiddenBashCommand("git commit -m 'hi'").forbidden, true);
  assert.equal(isForbiddenBashCommand("git -C . push origin main").forbidden, true);
  assert.equal(isForbiddenBashCommand("git diff --stat").forbidden, false);
});

await test("Post-run Git scope guard rolls back out-of-scope edits, untracked files, rename escape, and detects dirty tampering", () => {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "pig-guard-test-"));
  try {
    git(tmpRepo, ["init"]);
    git(tmpRepo, ["config", "core.autocrlf", "false"]);
    git(tmpRepo, ["config", "user.email", "test@example.com"]);
    git(tmpRepo, ["config", "user.name", "Test"]);
    fs.writeFileSync(path.join(tmpRepo, "allowed.txt"), "v1\n");
    fs.writeFileSync(path.join(tmpRepo, "outside.txt"), "orig\n");
    fs.writeFileSync(path.join(tmpRepo, "predirty-untouched.txt"), "base\n");
    fs.writeFileSync(path.join(tmpRepo, "predirty-tampered.txt"), "base\n");
    fs.writeFileSync(path.join(tmpRepo, "rename-src.txt"), "secret\n");
    git(tmpRepo, ["add", "."]);
    git(tmpRepo, ["commit", "-m", "init"]);

    fs.writeFileSync(path.join(tmpRepo, "predirty-untouched.txt"), "user-edit\n");
    fs.writeFileSync(path.join(tmpRepo, "predirty-tampered.txt"), "user-edit\n");

    const snap = captureRepoSnapshot(tmpRepo);
    fs.writeFileSync(path.join(tmpRepo, "allowed.txt"), "v2\n");
    fs.writeFileSync(path.join(tmpRepo, "outside.txt"), "bad\n");
    fs.writeFileSync(path.join(tmpRepo, "sneaky.txt"), "untracked\n");
    fs.writeFileSync(path.join(tmpRepo, "predirty-tampered.txt"), "tampered\n");
    git(tmpRepo, ["mv", "rename-src.txt", "allowed-renamed.txt"]);

    const res = enforceScopeAndRollback(snap, ["allowed.txt", "allowed-renamed.txt"], false);
    assert.equal(res.checked, true);
    assert.deepEqual(res.keptAllowed, ["allowed.txt"]);
    assert.equal(fs.readFileSync(path.join(tmpRepo, "outside.txt"), "utf8"), "orig\n");
    assert.equal(fs.existsSync(path.join(tmpRepo, "sneaky.txt")), false);
    assert.equal(fs.existsSync(path.join(tmpRepo, "rename-src.txt")), true);
    assert.equal(fs.existsSync(path.join(tmpRepo, "allowed-renamed.txt")), false);
    assert.equal(res.modifiedPreExisting.some((x) => x.includes("predirty-tampered.txt")), true);
    assert.equal(res.modifiedPreExisting.some((x) => x.includes("predirty-untouched.txt")), false);
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

await test("Lock recovers stale dead PID and rejects live PID", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pig-lock-test-"));
  const lockPath = path.join(tmpDir, "lock");
  try {
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999, startedAt: new Date().toISOString() }));
    const r1 = acquireLockWithStaleRecovery(lockPath);
    assert.equal(r1.acquired, true);
    assert.equal(r1.recoveredStale, true);
    const r2 = acquireLockWithStaleRecovery(lockPath);
    assert.equal(r2.acquired, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// 3. Logger rolling cap & secret redaction
await test("Logger rotates under size cap, redacts secrets, and prunes old files", () => {
  const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), "pig-log-test-"));
  try {
    assert.equal(redactSecrets("Bearer oc_sk_1234567890abcdef").includes("oc_sk_"), false);
    assert.equal(redactSecrets("Bearer some_secret_token_value_123").includes("some_secret"), false);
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
    fs.rmSync(tmpState, { recursive: true, force: true });
  }
});

// 4. Repo map (lightweight AOCI-CODE alternative)
await test("Repo map extracts multi-language symbols, respects .gitignore, and uses incremental mtime cache", () => {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "pig-map-test-"));
  const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), "pig-map-state-"));
  try {
    fs.writeFileSync(path.join(tmpRepo, ".gitignore"), "ignored_dir/\n*.secret.ts\n");
    fs.mkdirSync(path.join(tmpRepo, "src"));
    fs.mkdirSync(path.join(tmpRepo, "ignored_dir"));
    fs.writeFileSync(
      path.join(tmpRepo, "src", "auth.ts"),
      "export interface User { id: string }\nexport async function login(u: User) {}\nexport class AuthService {}\n"
    );
    fs.writeFileSync(path.join(tmpRepo, "src", "worker.py"), "class Runner:\n  pass\ndef run_task():\n  pass\n");
    fs.writeFileSync(path.join(tmpRepo, "ignored_dir", "skip.ts"), "export function shouldNotAppear() {}\n");
    fs.writeFileSync(path.join(tmpRepo, "src", "keys.secret.ts"), "export const secret = 1;\n");

    const first = generateRepoMap({ cwd: tmpRepo, stateRoot: tmpState });
    assert.match(first.text, /src\/auth\.ts \| interface User, fn login, class AuthService/);
    assert.match(first.text, /src\/worker\.py \| class Runner, def run_task/);
    assert.equal(first.text.includes("shouldNotAppear"), false);
    assert.equal(first.text.includes("keys.secret.ts"), false);
    assert.equal(first.stats.cacheHits, 0);

    // Second call should hit incremental cache
    const second = generateRepoMap({ cwd: tmpRepo, stateRoot: tmpState });
    assert.equal(second.stats.parsedCount, 0);
    assert.ok(second.stats.cacheHits >= 2);
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
    fs.rmSync(tmpState, { recursive: true, force: true });
  }
});

// 5. Usage ledger & CSV parser
await test("Usage ledger aggregates 5h/7d/30d and CSV parser handles cache_write_5m/1h", () => {
  const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), "pig-ledger-test-"));
  const now = Date.now();
  try {
    appendUsageLedger(tmpState, { ts: now - 1000 * 60 * 10, inputTokens: 100, outputTokens: 20 });
    appendUsageLedger(tmpState, { ts: now - 1000 * 60 * 60 * 24 * 3, inputTokens: 300, outputTokens: 40 });
    const agg = aggregateGlobalUsageLedger(tmpState, now);
    assert.equal(agg.h5.runs, 1);
    assert.equal(agg.d7.runs, 2);
    assert.equal(agg.d30.inputTokens, 400);

    const parsed = parseOpenCodeUsageCsv(
      "day,provider,model,requests,input_tokens,output_tokens,cache_read_tokens,cache_write_5m_tokens,cache_write_1h_tokens,cost_usd\n2026-12-26,opencode-go,deepseek-v4.1-flash,2,500,100,50,20,10,0.002\n"
    );
    assert.equal(parsed.totals.totalTokens, 680);
    assert.equal(parsed.zeroParsedWarning, false);
  } finally {
    fs.rmSync(tmpState, { recursive: true, force: true });
  }
});

// 6. Config defaults & adaptive effort helpers
await test("Config defaults to opencode-go / deepseek-v4.1-flash / low with adaptive steps & timeouts", () => {
  const cfg = loadPluginConfig();
  assert.equal(cfg.defaultProvider, "opencode-go");
  assert.equal(cfg.defaultModel, "deepseek-v4.1-flash");
  assert.equal(cfg.reasoningEffort, "low");
  assert.equal(normalizeReasoningEffort("medium"), "high");
  assert.equal(normalizeReasoningEffort("ultra"), "max");
  assert.equal(getDefaultMaxStepsForEffort("low", cfg), 12);
  assert.equal(getDefaultMaxStepsForEffort("high", cfg), 20);
  assert.equal(getDefaultMaxStepsForEffort("max", cfg), 30);
  assert.equal(getDefaultTimeoutForEffort("low", cfg), 300);
  assert.equal(getDefaultTimeoutForEffort("high", cfg), 600);
  assert.equal(getDefaultTimeoutForEffort("max", cfg), 900);
});

console.log(`\nAll ${passed} PiG-ravity test suites finished (exitCode=${process.exitCode ?? 0}).`);
