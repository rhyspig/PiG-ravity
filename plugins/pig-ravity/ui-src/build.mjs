import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const argv = process.argv.slice(2);
let outArg = null;
for (let i = 0; i < argv.length; i += 1) {
  const token = argv[i];
  if (token === "--out") {
    const next = argv[i + 1];
    if (next === undefined || next === "" || next.startsWith("-")) {
      console.error("Error: --out requires a non-empty path value (got missing or invalid value).");
      process.exit(1);
    }
    outArg = next;
    i += 1;
  } else if (token.startsWith("--out=")) {
    const val = token.slice("--out=".length);
    if (!val || val.startsWith("-")) {
      console.error("Error: --out= requires a non-empty path value (got empty or invalid value).");
      process.exit(1);
    }
    outArg = val;
  }
}
const outFile = outArg
  ? path.resolve(process.cwd(), outArg)
  : path.resolve(__dirname, "..", "server", "dashboard-app.html");

const logoPath = path.resolve(__dirname, "..", "assets", "logo.png");
const logoTile = fs.existsSync(logoPath)
  ? `<img class="brand-logo" src="data:image/png;base64,${fs.readFileSync(logoPath).toString("base64")}" alt="" width="24" height="24" />`
  : `<svg class="brand-logo" viewBox="0 0 22 22" width="24" height="24" aria-hidden="true"><rect x="1" y="1" width="20" height="20" rx="6" fill="var(--bg3)" stroke="var(--border2)" stroke-width="1"/><circle cx="11" cy="9" r="3.1" fill="none" stroke="var(--accent)" stroke-width="1.6"/><path d="M6.2 16.4c1-1.9 2.8-2.9 4.8-2.9s3.8 1 4.8 2.9" fill="none" stroke="var(--accent-2)" stroke-width="1.6" stroke-linecap="round"/></svg>`;

const res = await build({
  entryPoints: [path.join(__dirname, "app.js")],
  bundle: true,
  minify: true,
  format: "iife",
  write: false,
  target: ["es2020"],
  charset: "utf8",
  legalComments: "none",
});

const jsBundle = res.outputFiles[0].text.replaceAll("</script>", "<\\/script>");
const css = fs.readFileSync(new URL("./app.css", import.meta.url), "utf8");

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>PiG-ravity</title>
<style>
${css}</style>
</head>
<body>
  <header class="topbar">
    <div class="topbar-inner">
      <div class="top-brand">
        ${logoTile}
        <span class="brand-name">PiG-ravity</span>
      </div>
      <div class="top-model">
        <button id="active-model" class="model-chip" type="button" data-action="open-active" title="—">
          <i class="dot dot-off" id="active-model-dot"></i>
          <span class="model-chip-text">—</span>
        </button>
      </div>
      <div class="top-nav">
        <button id="update-badge" class="update-badge" type="button" data-action="toggle-update-bar" hidden></button>
        <button id="btn-check-update" class="icon-btn" type="button" data-action="check-update" aria-label="检查更新">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4"/><path d="m7.5 8.5 4.5-4.5 4.5 4.5"/><path d="M4.5 15v3a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-3"/></svg>
        </button>
        <div class="seg" id="tab-seg">
          <button type="button" class="seg-btn" data-action="tab" data-tab="stats">统计</button>
          <button type="button" class="seg-btn" data-action="tab" data-tab="config">配置</button>
        </div>
        <button id="btn-refresh" class="icon-btn" type="button" data-action="refresh" aria-label="刷新">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>
        </button>
        <span id="status-pill" class="status-pill"></span>
      </div>
    </div>
    <div id="update-bar" class="update-bar"></div>
  </header>
  <div id="runs-bar" class="runs-bar"></div>
  <main id="app-main"></main>
  <script>${jsBundle}</script>
</body>
</html>
`;

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, html, "utf8");
console.log("Built", outFile, `(${Buffer.byteLength(html, "utf8")} bytes)`);
