import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");
const buildScript = path.join(repoRoot, "plugins", "pig-ravity", "ui-src", "build.mjs");
const committedHtml = path.join(
  repoRoot,
  "plugins",
  "pig-ravity",
  "server",
  "dashboard-app.html"
);

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pig-verify-ui-"));
const tmpOut = path.join(tmpDir, "dashboard-app.html");

try {
  execFileSync(process.execPath, [buildScript, "--out", tmpOut], {
    cwd: repoRoot,
    stdio: ["ignore", "inherit", "inherit"],
  });

  const built = fs.readFileSync(tmpOut);
  const committed = fs.readFileSync(committedHtml);
  const norm = (b) => b.toString("utf8").replace(/\r\n/g, "\n");

  if (built.includes("\r\n")) {
    console.error(
      "UI bundle build output contains CRLF line endings; expected LF-only output."
    );
    console.error(
      "Please ensure plugins/pig-ravity/ui-src/build.mjs writes LF line endings."
    );
    process.exitCode = 1;
  } else if (norm(built) === norm(committed)) {
    console.log("UI bundle verified OK");
  } else {
    console.error(
      "UI bundle mismatch: plugins/pig-ravity/server/dashboard-app.html does not match a fresh build."
    );
    console.error("Please run `npm run build:ui` to regenerate it, then re-run this check.");
    process.exitCode = 1;
  }
} catch (err) {
  console.error(`UI bundle verification failed: ${err.message}`);
  process.exitCode = 1;
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
