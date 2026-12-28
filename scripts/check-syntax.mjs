import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

const SCAN_DIRS = [
  "scripts",
  "plugins/pig-ravity/hooks",
  "plugins/pig-ravity/server",
  "plugins/pig-ravity/ui-src",
  "plugins/pig-ravity/tests",
];
const SKIP_DIRS = new Set(["node_modules", ".git"]);

function collectJsFiles(dir, out) {
  if (!fs.existsSync(dir)) {
    throw new Error(`scan directory does not exist: ${dir}`);
  }
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      collectJsFiles(fullPath, out);
    } else if (entry.isFile() && /\.(mjs|js)$/.test(entry.name)) {
      out.push(fullPath);
    }
  }
}

const files = [];
for (const rel of SCAN_DIRS) {
  collectJsFiles(path.join(repoRoot, rel), files);
}
files.sort();

const failures = [];
for (const file of files) {
  const res = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
  if (res.status !== 0) {
    failures.push({ file, stderr: res.stderr.trim() });
  }
}

if (failures.length > 0) {
  for (const { file, stderr } of failures) {
    console.error(`Syntax error in ${path.relative(repoRoot, file)}`);
    if (stderr) console.error(stderr);
  }
  console.error(`Syntax check failed for ${failures.length} file(s) out of ${files.length}.`);
  process.exit(1);
}

console.log(`Syntax check passed for ${files.length} file(s).`);
