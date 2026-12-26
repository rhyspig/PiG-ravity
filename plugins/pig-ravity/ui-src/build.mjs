import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const outFile = path.resolve(__dirname, "..", "server", "usage-app.html");

const res = await build({
  entryPoints: [path.join(__dirname, "app.js")],
  bundle: true,
  minify: true,
  format: "iife",
  write: false,
  target: ["es2020"],
});

const jsBundle = res.outputFiles[0].text.replaceAll("</script>", "<\\/script>");

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>OpenCode Go 用量</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 16px;
    background: var(--color-background-primary, #141414);
    color: var(--color-text-primary, #ececec);
    font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
    font-size: 13px;
    line-height: 1.5;
  }
  .header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 14px;
    flex-wrap: wrap;
  }
  .title-wrap h1 { margin: 0; font-size: 16px; font-weight: 600; }
  .subtitle { font-size: 12px; color: var(--color-text-secondary, #9a9a9a); margin-top: 2px; }
  .actions { display: flex; align-items: center; gap: 8px; }
  .head-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .tabs {
    display: inline-flex;
    background: var(--color-background-primary, #141414);
    border: 1px solid var(--color-border-primary, #2e2e2e);
    border-radius: 7px;
    padding: 2px;
  }
  .tab {
    border: none;
    background: transparent;
    color: var(--color-text-secondary, #9a9a9a);
    padding: 3px 10px;
    border-radius: 5px;
    cursor: pointer;
    font-size: 11px;
    font-weight: 500;
  }
  .tab.active {
    background: var(--color-background-tertiary, #2d2d2d);
    color: var(--color-text-primary, #ffffff);
  }
  .btn {
    border: 1px solid var(--color-border-primary, #333);
    background: var(--color-background-secondary, #222);
    color: var(--color-text-primary, #eee);
    padding: 5px 12px;
    border-radius: 6px;
    cursor: pointer;
    font-size: 12px;
  }
  .btn:hover:not(:disabled) { background: var(--color-background-tertiary, #2f2f2f); }
  .btn:disabled { opacity: 0.55; cursor: default; }
  .card {
    background: var(--color-background-secondary, #1b1b1b);
    border: 1px solid var(--color-border-primary, #2c2c2c);
    border-radius: 10px;
    padding: 14px 16px;
    margin-bottom: 12px;
  }
  .card.warn { border-color: var(--color-border-warning, #7a5c1d); }
  .card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 12px;
    flex-wrap: wrap;
  }
  .card-title { font-size: 14px; font-weight: 600; }
  .muted { color: var(--color-text-secondary, #9a9a9a); font-size: 12px; }
  .badge {
    font-size: 11px;
    padding: 2px 8px;
    border-radius: 999px;
    border: 1px solid var(--color-border-primary, #333);
    background: var(--color-background-tertiary, #262626);
  }
  .badge.ok { color: var(--color-text-success, #4ade80); border-color: var(--color-border-success, #1f5132); }
  .badge.warn { color: var(--color-text-warning, #fbbf24); border-color: var(--color-border-warning, #6b4e16); }
  .diag {
    margin-bottom: 10px;
    padding: 8px 10px;
    border-radius: 6px;
    font-size: 12px;
    background: var(--color-background-tertiary, #262010);
    border: 1px solid var(--color-border-warning, #6b4e16);
    color: var(--color-text-warning, #fbbf24);
  }
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 10px;
  }
  .kpi {
    background: var(--color-background-primary, #141414);
    border: 1px solid var(--color-border-primary, #2a2a2a);
    border-radius: 8px;
    padding: 10px 12px;
  }
  .kpi-label { font-size: 11px; color: var(--color-text-secondary, #9a9a9a); }
  .kpi-val { font-size: 17px; font-weight: 600; margin-top: 3px; font-variant-numeric: tabular-nums; }
  .kpi-val .unit { font-size: 12px; font-weight: 400; color: var(--color-text-secondary, #9a9a9a); }
  .kpi-sub { font-size: 11px; color: var(--color-text-secondary, #8e8e8e); margin-top: 4px; font-variant-numeric: tabular-nums; }
  .window-list { display: flex; flex-direction: column; gap: 12px; }
  .window-row {
    display: grid;
    grid-template-columns: minmax(150px, 1.2fr) minmax(100px, 2fr) auto;
    align-items: center;
    gap: 12px;
  }
  .window-name { font-weight: 500; font-size: 13px; }
  .window-sub { font-size: 11px; color: var(--color-text-secondary, #9a9a9a); }
  .bar-track {
    height: 7px;
    border-radius: 999px;
    background: var(--color-background-tertiary, #2e2e2e);
    overflow: hidden;
  }
  .bar-fill {
    height: 100%;
    border-radius: 999px;
    background: var(--color-text-info, #60a5fa);
    transition: width 0.25s ease;
  }
  .bar-fill.accent { background: var(--color-text-success, #34d399); }
  .window-val {
    font-variant-numeric: tabular-nums;
    font-size: 12px;
    color: var(--color-text-secondary, #ccc);
    min-width: 68px;
    text-align: right;
  }
  .subhead { font-size: 12px; font-weight: 600; color: var(--color-text-secondary, #aaa); margin: 14px 0 8px; }
  .empty { text-align: center; padding: 20px 12px; color: var(--color-text-secondary, #9a9a9a); }
  .tbl { width: 100%; border-collapse: collapse; font-size: 12px; }
  .tbl th, .tbl td { padding: 6px 8px; border-bottom: 1px solid var(--color-border-primary, #282828); text-align: left; }
  .tbl th.num, .tbl td.num { text-align: right; font-variant-numeric: tabular-nums; }
  code { background: var(--color-background-tertiary, #2a2a2a); padding: 1px 5px; border-radius: 4px; font-size: 11px; }
</style>
</head>
<body>
  <div class="header">
    <div class="title-wrap">
      <h1>OpenCode Go 用量面板</h1>
      <div id="subtitle" class="subtitle">等待数据...</div>
    </div>
    <div class="actions">
      <button id="btn-refresh" class="btn">刷新</button>
      <button id="btn-console" class="btn">控制台 ↗</button>
    </div>
  </div>
  <div id="content"><div class="empty">正在等待用量数据...</div></div>
  <script>${jsBundle}</script>
</body>
</html>
`;

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, html, "utf8");
console.log("Built", outFile, `(${Buffer.byteLength(html, "utf8")} bytes)`);
