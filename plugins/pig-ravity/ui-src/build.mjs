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
    outArg = argv[i + 1];
    if (!outArg) {
      console.error("--out requires a filepath");
      process.exit(1);
    }
    i += 1;
  } else if (token.startsWith("--out=")) {
    outArg = token.slice("--out=".length);
  }
}
const outFile = outArg
  ? path.resolve(process.cwd(), outArg)
  : path.resolve(__dirname, "..", "server", "dashboard-app.html");

const logoPath = path.resolve(__dirname, "..", "assets", "logo.png");
let logoTile;
if (fs.existsSync(logoPath)) {
  const b64 = fs.readFileSync(logoPath).toString("base64");
  logoTile = `<img class="brand-logo" src="data:image/png;base64,${b64}" alt="" width="22" height="22" />`;
} else {
  logoTile =
    `<svg class="brand-logo" viewBox="0 0 22 22" width="22" height="22" aria-hidden="true">` +
    `<rect x="1" y="1" width="20" height="20" rx="6" fill="var(--bg3)" stroke="var(--border2)" stroke-width="1"/>` +
    `<circle cx="11" cy="9" r="3.1" fill="none" stroke="var(--accent)" stroke-width="1.6"/>` +
    `<path d="M6.2 16.4c1-1.9 2.8-2.9 4.8-2.9s3.8 1 4.8 2.9" fill="none" stroke="var(--accent-2)" stroke-width="1.6" stroke-linecap="round"/>` +
    `</svg>`;
}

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

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>PiG-ravity</title>
<style>
  :root {
    color-scheme: light dark;
    --fb-bg0: #0a0b0d;
    --fb-bg1: #111316;
    --fb-bg2: #181b20;
    --fb-bg3: #1f232a;
    --fb-text1: #f1f3f7;
    --fb-text2: #9aa2b1;
    --fb-text3: #6b7280;
    --fb-border1: #1f232a;
    --fb-border2: #2b3038;
    --fb-accent: #6d8cff;
    --fb-accent-2: #22d3ee;
    --fb-accent-soft: rgba(109, 140, 255, 0.14);
    --fb-ok: #34d399;
    --fb-ok-soft: rgba(52, 211, 153, 0.12);
    --fb-warn: #f5b942;
    --fb-warn-soft: rgba(245, 185, 66, 0.12);
    --fb-err: #f87171;
    --fb-err-soft: rgba(248, 113, 113, 0.12);
    --fb-off: #6b7280;
    --fb-off-soft: rgba(107, 114, 128, 0.14);
  }
  @media (prefers-color-scheme: light) {
    :root {
      --fb-bg0: #f7f7f8;
      --fb-bg1: #ffffff;
      --fb-bg2: #f2f3f5;
      --fb-bg3: #e9ebef;
      --fb-text1: #111318;
      --fb-text2: #5c6370;
      --fb-text3: #8b929e;
      --fb-border1: #e4e6ea;
      --fb-border2: #d5d8de;
      --fb-accent: #3b5bfd;
      --fb-accent-2: #0891b2;
      --fb-accent-soft: rgba(59, 91, 253, 0.1);
      --fb-ok: #16a34a;
      --fb-ok-soft: rgba(22, 163, 74, 0.1);
      --fb-warn: #d97706;
      --fb-warn-soft: rgba(217, 119, 6, 0.1);
      --fb-err: #dc2626;
      --fb-err-soft: rgba(220, 38, 38, 0.1);
      --fb-off: #9ca3af;
      --fb-off-soft: rgba(156, 163, 175, 0.16);
    }
  }
  :root {
    --bg0: var(--color-background-primary, var(--fb-bg0));
    --bg1: var(--color-background-secondary, var(--fb-bg1));
    --bg2: var(--color-background-tertiary, var(--fb-bg2));
    --bg3: var(--fb-bg3);
    --text1: var(--color-text-primary, var(--fb-text1));
    --text2: var(--color-text-secondary, var(--fb-text2));
    --text3: var(--color-text-tertiary, var(--fb-text3));
    --border1: var(--color-border-primary, var(--fb-border1));
    --border2: var(--color-border-secondary, var(--fb-border2));
    --accent: var(--color-text-info, var(--fb-accent));
    --accent-2: var(--fb-accent-2);
    --accent-soft: var(--fb-accent-soft);
    --ok: var(--color-text-success, var(--fb-ok));
    --ok-soft: var(--fb-ok-soft);
    --warn: var(--color-text-warning, var(--fb-warn));
    --warn-soft: var(--fb-warn-soft);
    --err: var(--color-text-danger, var(--fb-err));
    --err-soft: var(--fb-err-soft);
    --off: var(--fb-off);
    --off-soft: var(--fb-off-soft);
    --font: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", "PingFang SC", "Microsoft YaHei", sans-serif);
    --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
  }
  * { box-sizing: border-box; scrollbar-width: thin; scrollbar-color: var(--border2) transparent; }
  *::-webkit-scrollbar { width: 6px; height: 6px; }
  *::-webkit-scrollbar-track { background: transparent; }
  *::-webkit-scrollbar-thumb { background: var(--border2); border-radius: 999px; }
  *::-webkit-scrollbar-thumb:hover { background: var(--text3); }
  html, body { margin: 0; padding: 0; width: 100%; overflow-x: clip; }
  body {
    background: var(--bg0);
    color: var(--text1);
    font-family: var(--font);
    font-size: 12.5px;
    line-height: 1.45;
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
  }
  ::selection { background: var(--accent-soft); }
  button, input, select { font: inherit; color: inherit; }
  button { cursor: pointer; }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  input:focus, select:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent-soft); }

  .topbar {
    position: sticky;
    top: 0;
    z-index: 20;
    background: var(--bg0);
    border-bottom: 1px solid var(--border1);
  }
  .topbar-inner {
    max-width: 1180px;
    margin: 0 auto;
    padding: 9px clamp(10px, 2.5vw, 18px);
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto auto;
    grid-template-areas: "brand model status nav";
    align-items: center;
    gap: 8px 10px;
  }
  .top-brand { grid-area: brand; display: flex; align-items: center; gap: 6px; min-width: 0; }
  .top-model { grid-area: model; display: flex; align-items: center; min-width: 0; }
  .top-status { grid-area: status; display: flex; align-items: center; justify-content: flex-end; min-width: 0; }
  .top-nav { grid-area: nav; display: flex; align-items: center; justify-content: flex-end; gap: 6px; min-width: 0; }
  .brand-logo { width: 22px; height: 22px; border-radius: 6px; object-fit: cover; flex: 0 0 auto; display: block; }
  .brand-name { font-size: 14px; font-weight: 600; letter-spacing: -0.01em; white-space: nowrap; }
  .model-chip {
    display: inline-flex;
    align-items: center;
    flex: 0 1 auto;
    height: 22px;
    padding: 0 8px;
    max-width: 100%;
    min-width: 0;
    overflow: hidden;
    border-radius: 999px;
    border: 1px solid var(--border1);
    background: var(--bg2);
    color: var(--text2);
    font-size: 10.5px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    transition: background 150ms ease, color 150ms ease, border-color 150ms ease;
  }
  .model-chip-text { display: block; min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .model-chip:hover { color: var(--text1); border-color: var(--border2); }
  .status-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 24px;
    padding: 0 8px;
    max-width: 132px;
    min-width: 0;
    border-radius: 999px;
    border: 1px solid var(--border1);
    background: var(--bg1);
    color: var(--text2);
    font-size: 10.5px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .status-pill span { overflow: hidden; text-overflow: ellipsis; }
  .status-pill:empty { display: none; }

  .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--off); display: inline-block; flex: 0 0 auto; }
  .dot-ok { background: var(--ok); }
  .dot-warn { background: var(--warn); }
  .dot-err { background: var(--err); }
  .dot-off { background: var(--off); }
  .dot-live { background: var(--ok); animation: pulse 2s ease-in-out infinite; }
  @keyframes pulse {
    0%, 100% { box-shadow: 0 0 0 0 rgba(52, 211, 153, 0.35); }
    50% { box-shadow: 0 0 0 3px rgba(52, 211, 153, 0); }
  }

  .seg {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 2px;
    background: var(--bg2);
    border: 1px solid var(--border1);
    border-radius: 8px;
  }
  .seg-btn {
    border: none;
    background: transparent;
    color: var(--text2);
    height: 22px;
    padding: 0 9px;
    border-radius: 6px;
    font-size: 11px;
    font-weight: 500;
    white-space: nowrap;
    transition: background 150ms ease, color 150ms ease, box-shadow 150ms ease;
  }
  .seg-btn:hover { color: var(--text1); }
  .seg-btn.active {
    background: var(--bg1);
    color: var(--text1);
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.18), inset 0 0 0 1px var(--border2);
  }
  .icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    padding: 0;
    border-radius: 8px;
    border: 1px solid var(--border1);
    background: var(--bg1);
    color: var(--text2);
    transition: background 150ms ease, color 150ms ease, border-color 150ms ease;
  }
  .icon-btn:hover:not(:disabled) { color: var(--text1); background: var(--bg2); border-color: var(--border2); }
  .icon-btn:disabled { opacity: 0.55; cursor: default; }
  .icon-btn svg { width: 14px; height: 14px; }
  .icon-btn.sm { width: 24px; height: 24px; border-radius: 7px; }
  .icon-btn.is-spinning svg { animation: spin 0.9s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }

  #app-main { max-width: 1180px; margin: 0 auto; padding: 14px clamp(10px, 2.5vw, 18px) 28px; }
  .view { display: flex; flex-direction: column; gap: 12px; }
  .card {
    background: var(--bg1);
    border: 1px solid var(--border1);
    border-radius: 12px;
    padding: 12px 14px;
    min-width: 0;
  }
  .card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 10px;
    min-height: 20px;
  }
  .card-title { font-size: 12px; font-weight: 600; color: var(--text2); letter-spacing: 0.02em; }

  .stats-bar { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 22px;
    padding: 0 8px;
    border-radius: 999px;
    border: 1px solid var(--border1);
    background: var(--bg1);
    color: var(--text2);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .badge.ok { color: var(--ok); background: var(--ok-soft); border-color: transparent; }
  .badge.off { color: var(--text3); background: var(--off-soft); border-color: transparent; }

  .kpi-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
  .kpi {
    background: var(--bg1);
    border: 1px solid var(--border1);
    border-radius: 12px;
    padding: 11px 13px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .kpi-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; min-height: 18px; }
  .kpi-label { font-size: 11px; color: var(--text2); font-weight: 500; }
  .kpi-val {
    font-size: 24px;
    font-weight: 600;
    letter-spacing: -0.02em;
    line-height: 1.15;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .kpi-foot {
    font-size: 10.5px;
    color: var(--text3);
    font-variant-numeric: tabular-nums;
    min-height: 15px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    height: 20px;
    padding: 0 7px;
    border-radius: 999px;
    border: 1px solid var(--border1);
    background: var(--bg2);
    color: var(--text2);
    font-size: 10.5px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .pill.sm { height: 18px; font-size: 10px; padding: 0 6px; }
  .pill.ok { color: var(--ok); background: var(--ok-soft); border-color: transparent; }
  .pill.warn { color: var(--warn); background: var(--warn-soft); border-color: transparent; }
  .pill.err { color: var(--err); background: var(--err-soft); border-color: transparent; }

  .chart-metric {
    font-size: 11px;
    color: var(--text2);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 72%;
    text-align: right;
    min-height: 16px;
  }
  .chart-wrap { padding-top: 2px; }
  .chart-svg { display: block; width: 100%; height: 140px; overflow: visible; }
  .grid-line { stroke: var(--border1); stroke-width: 1; vector-effect: non-scaling-stroke; }
  .bar-in { fill: var(--accent); opacity: 0.82; transition: opacity 150ms ease, filter 150ms ease; }
  .bar-out { fill: var(--accent-2); opacity: 0.95; transition: opacity 150ms ease, filter 150ms ease; }
  .bar-g.hot .bar-in { opacity: 1; filter: brightness(1.22); }
  .bar-g.hot .bar-out { opacity: 1; filter: brightness(1.12); }
  .chart-x { display: flex; justify-content: space-between; margin-top: 4px; font-size: 10.5px; color: var(--text3); font-variant-numeric: tabular-nums; }

  .dist-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
  .dist-list { display: flex; flex-direction: column; gap: 9px; }
  .dist-row { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .dist-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }
  .dist-name { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 12px; color: var(--text1); }
  .name-ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  .tag-prov {
    font-size: 9.5px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text3);
    background: var(--bg2);
    border: 1px solid var(--border1);
    border-radius: 5px;
    padding: 1px 4px;
    flex: 0 0 auto;
    max-width: 74px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dist-val { display: flex; align-items: center; gap: 8px; flex: 0 0 auto; font-size: 11px; color: var(--text2); font-variant-numeric: tabular-nums; }
  .dist-tokens { color: var(--text1); font-weight: 500; }
  .dist-cost { color: var(--text3); min-width: 42px; text-align: right; }
  .bar-track { height: 4px; border-radius: 999px; background: var(--bg2); overflow: hidden; }
  .bar-fill {
    height: 100%;
    border-radius: 999px;
    background: linear-gradient(90deg, var(--accent), var(--accent-2));
    transition: width 250ms ease;
  }
  .bar-fill.alt { background: linear-gradient(90deg, var(--accent-2), var(--accent)); opacity: 0.85; }
  .bar-fill.model { background: linear-gradient(90deg, var(--accent), #8ea6ff); }

  .table-wrap { overflow-x: auto; margin: 0 -2px; }
  .tbl { width: 100%; border-collapse: collapse; font-size: 11.5px; table-layout: fixed; }
  .tbl th {
    text-align: left;
    font-weight: 500;
    color: var(--text3);
    font-size: 10.5px;
    padding: 0 8px 6px;
    border-bottom: 1px solid var(--border1);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .tbl td {
    padding: 6px 8px;
    border-bottom: 1px solid var(--border1);
    color: var(--text2);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .tbl tbody tr:last-child td { border-bottom: none; }
  .tbl .num { text-align: right; }
  .tbl td.cell-strong { color: var(--text1); }
  .tbl td.cell-model { color: var(--text1); font-family: var(--mono); font-size: 10.5px; }
  .tbl .col-dot { width: 20px; padding-right: 0; }
  .tbl .col-time { width: 88px; }
  .tbl .col-steps { width: 52px; }
  .tbl .col-dur { width: 58px; }
  .tbl .col-tok { width: 72px; }
  .tbl .col-cost { width: 72px; }
  .empty-dash { text-align: center; color: var(--text3); padding: 12px 0; }

  .split { display: grid; grid-template-columns: 232px minmax(0, 1fr); gap: 14px; align-items: start; }
  .pane-left { min-width: 0; display: flex; flex-direction: column; gap: 8px; }
  .pane-right { min-width: 0; display: flex; flex-direction: column; gap: 10px; }
  .search-row { display: flex; gap: 6px; align-items: center; }
  .input {
    width: 100%;
    height: 28px;
    padding: 0 8px;
    border-radius: 8px;
    border: 1px solid var(--border1);
    background: var(--bg0);
    color: var(--text1);
    font-size: 11.5px;
    min-width: 0;
    transition: border-color 150ms ease, box-shadow 150ms ease, background 150ms ease;
  }
  .input::placeholder { color: var(--text3); }
  .input:hover { border-color: var(--border2); }
  .input.mono { font-family: var(--mono); font-size: 11px; }
  select.input { padding-right: 4px; }
  .input[type="number"] { -moz-appearance: textfield; appearance: textfield; }
  .input[type="number"]::-webkit-outer-spin-button,
  .input[type="number"]::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }
  .search-input { flex: 1 1 auto; }
  .filters { display: flex; gap: 5px; flex-wrap: wrap; }
  .fchip {
    border: 1px solid var(--border1);
    background: var(--bg1);
    color: var(--text2);
    height: 22px;
    padding: 0 8px;
    border-radius: 999px;
    font-size: 10.5px;
    white-space: nowrap;
    transition: background 150ms ease, color 150ms ease, border-color 150ms ease;
  }
  .fchip:hover { color: var(--text1); border-color: var(--border2); }
  .fchip.active { background: var(--accent-soft); color: var(--accent); border-color: transparent; font-weight: 500; }
  .prov-list {
    display: flex;
    flex-direction: column;
    gap: 1px;
    overflow-y: auto;
    max-height: 460px;
    padding: 4px 2px 0 0;
    border-top: 1px solid var(--border1);
  }
  .prov-item {
    display: flex;
    align-items: center;
    gap: 7px;
    width: 100%;
    text-align: left;
    padding: 6px 8px;
    border-radius: 8px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text2);
    transition: background 150ms ease, color 150ms ease;
  }
  .prov-item:hover { background: var(--bg2); color: var(--text1); }
  .prov-item.sel { background: var(--accent-soft); color: var(--text1); }
  .prov-item .prov-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11.5px; }
  .mini-badge {
    font-size: 9px;
    padding: 1px 4px;
    border-radius: 4px;
    background: var(--accent-soft);
    color: var(--accent);
    flex: 0 0 auto;
    font-weight: 500;
  }
  .prov-count { font-size: 10px; color: var(--text3); flex: 0 0 auto; font-variant-numeric: tabular-nums; }

  .prov-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
  .prov-title-wrap { display: flex; align-items: center; gap: 6px; min-width: 0; flex-wrap: wrap; }
  .prov-title { font-size: 14px; font-weight: 600; letter-spacing: -0.01em; color: var(--text1); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; min-width: 0; }
  .pill-id { font-family: var(--mono); font-size: 10px; height: 19px; color: var(--text3); }
  .head-actions { display: flex; gap: 6px; }
  .key-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .key-input-wrap { position: relative; flex: 1 1 160px; min-width: 0; display: flex; align-items: center; }
  .key-input-wrap .input { padding-right: 30px; }
  .icon-inline {
    position: absolute;
    right: 3px;
    top: 50%;
    transform: translateY(-50%);
    width: 22px;
    height: 22px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: none;
    background: transparent;
    color: var(--text3);
    border-radius: 6px;
    padding: 0;
  }
  .icon-inline:hover { color: var(--text1); background: var(--bg2); }
  .icon-inline svg { width: 13px; height: 13px; }
  .btn {
    height: 28px;
    padding: 0 10px;
    border-radius: 8px;
    border: 1px solid var(--border1);
    background: var(--bg2);
    color: var(--text1);
    font-size: 11.5px;
    font-weight: 500;
    white-space: nowrap;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    transition: background 150ms ease, border-color 150ms ease, color 150ms ease, opacity 150ms ease, filter 150ms ease;
  }
  .btn:hover:not(:disabled) { border-color: var(--border2); background: var(--bg3); }
  .btn:disabled { opacity: 0.5; cursor: default; }
  .btn.sm { height: 24px; padding: 0 8px; font-size: 11px; border-radius: 7px; }
  .btn-ghost { background: transparent; color: var(--text2); }
  .btn-ghost:hover:not(:disabled) { background: var(--bg2); color: var(--text1); }
  .btn-ghost.danger:hover:not(:disabled) { color: var(--err); }
  .btn-primary { background: var(--accent); border-color: transparent; color: #fff; }
  .btn-primary:hover:not(:disabled) { background: var(--accent); border-color: transparent; filter: brightness(1.08); }
  .test-badge {
    display: inline-flex;
    align-items: center;
    height: 22px;
    padding: 0 8px;
    border-radius: 999px;
    font-size: 10.5px;
    font-variant-numeric: tabular-nums;
    max-width: 180px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .test-badge.ok { color: var(--ok); background: var(--ok-soft); }
  .test-badge.err { color: var(--err); background: var(--err-soft); }
  .test-pending { color: var(--text3); font-size: 11px; }

  .models-wrap { display: flex; flex-direction: column; gap: 7px; padding-top: 8px; border-top: 1px solid var(--border1); }
  .models-head { display: flex; align-items: center; gap: 8px; }
  .models-label { font-size: 11px; color: var(--text2); font-weight: 500; flex: 0 0 auto; }
  .model-search { max-width: 220px; }
  .model-list { display: flex; flex-direction: column; gap: 1px; overflow-y: auto; max-height: 300px; padding-right: 2px; }
  .model-row {
    display: flex;
    align-items: center;
    gap: 7px;
    width: 100%;
    text-align: left;
    padding: 6px 8px;
    border-radius: 8px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text2);
    transition: background 150ms ease, color 150ms ease;
  }
  .model-row:hover { background: var(--bg2); color: var(--text1); }
  .model-row.active { background: var(--accent-soft); color: var(--text1); }
  .model-id { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--mono); font-size: 11px; }
  .model-tags { display: flex; align-items: center; gap: 4px; flex: 0 0 auto; }
  .tag {
    display: inline-flex;
    align-items: center;
    height: 18px;
    padding: 0 5px;
    border-radius: 5px;
    background: var(--bg2);
    border: 1px solid var(--border1);
    color: var(--text3);
    font-size: 9.5px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .tag-icon { display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 18px; color: var(--warn); }
  .tag-icon svg { width: 11px; height: 11px; }

  .subcard { background: var(--bg0); border: 1px solid var(--border1); border-radius: 10px; padding: 11px 12px; min-width: 0; }
  .subcard-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
  .card > .subcard { margin-bottom: 10px; }
  .profile-text { width: 100%; height: auto; min-height: 128px; padding: 8px; line-height: 1.5; font-family: var(--mono); font-size: 11px; resize: vertical; overflow: auto; }
  .form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .field-label { font-size: 10px; color: var(--text3); letter-spacing: 0.02em; }
  .form-actions { display: flex; justify-content: flex-end; gap: 6px; flex-wrap: wrap; margin-top: 10px; }

  .setting-row {
    display: grid;
    grid-template-columns: 86px minmax(0, 1fr);
    gap: 10px;
    align-items: center;
    padding: 9px 0;
    border-top: 1px solid var(--border1);
  }
  .setting-row:first-of-type { border-top: none; padding-top: 0; }
  .setting-row:last-child { padding-bottom: 0; }
  .setting-label { font-size: 11.5px; color: var(--text2); }
  .setting-controls { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
  .seg-wrap { flex-wrap: wrap; }
  .limits { display: grid; grid-template-columns: 32px minmax(0, 1fr) minmax(0, 1fr); gap: 6px 8px; align-items: center; width: 100%; max-width: 300px; }
  .limits-head { font-size: 10px; color: var(--text3); }
  .limits-row-label { font-size: 11px; color: var(--text2); }
  .limits .input { height: 26px; padding: 0 7px; text-align: right; font-variant-numeric: tabular-nums; }
  .limits-actions { grid-column: 2 / 4; display: flex; justify-content: flex-start; }
  .switch-row { display: inline-flex; align-items: center; gap: 7px; background: transparent; border: none; padding: 0; color: var(--text2); }
  .switch {
    position: relative;
    width: 30px;
    height: 17px;
    border-radius: 999px;
    background: var(--bg3);
    border: 1px solid var(--border2);
    transition: background 150ms ease, border-color 150ms ease;
    flex: 0 0 auto;
  }
  .switch .knob {
    position: absolute;
    top: 1px;
    left: 1px;
    width: 13px;
    height: 13px;
    border-radius: 50%;
    background: var(--text3);
    transition: transform 150ms ease, background 150ms ease;
  }
  .switch.on { background: var(--accent); border-color: transparent; }
  .switch.on .knob { transform: translateX(13px); background: #fff; }
  .switch-label { font-size: 11.5px; }
  .switch-row:hover .switch-label { color: var(--text1); }
  .dash { color: var(--text3); font-size: 12px; padding: 6px 2px; }

  @media (max-width: 720px) {
    .split { grid-template-columns: minmax(0, 1fr); }
    .prov-list { max-height: 210px; }
    .model-list { max-height: 240px; }
  }
  @media (max-width: 719px) {
    .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
  @media (max-width: 680px) {
    .topbar-inner {
      grid-template-columns: minmax(0, 1fr) auto;
      grid-template-areas:
        "brand nav"
        "model status";
      gap: 6px 8px;
    }
    .top-brand { justify-self: start; }
    .top-model { justify-self: stretch; }
    .top-status { justify-self: end; }
    .top-nav { justify-self: end; }
    .model-chip { font-size: 10px; padding: 0 7px; }
    .model-search { max-width: none; flex: 1 1 120px; }
    .tbl .col-steps, .tbl .col-cost { display: none; }
    .tbl .col-dot { width: 18px; }
    .tbl .col-time { width: 84px; }
    .tbl .col-dur { width: 48px; }
    .tbl .col-tok { width: 60px; }
    .tbl th, .tbl td { padding: 6px 5px; }
  }
  @media (max-width: 679px) {
    .dist-grid { grid-template-columns: minmax(0, 1fr); }
  }
  @media (max-width: 520px) {
    .form-grid { grid-template-columns: 1fr; }
    .setting-row { grid-template-columns: 1fr; gap: 6px; }
  }
  @media (max-width: 480px) {
    .tbl { font-size: 11px; }
    .tbl .col-dur { display: none; }
    .tbl .col-dot { width: 14px; }
    .tbl .col-time { width: 80px; }
    .tbl .col-tok { width: 48px; }
    .tbl th { font-size: 10px; }
    .tbl th, .tbl td { padding: 5px 4px; }
  }
  @media (max-width: 460px) {
    .card { padding: 10px 11px; }
    .brand-name { font-size: 13px; }
    .kpi { padding: 10px 11px; }
    .kpi-val { font-size: 21px; }
    .top-nav { gap: 5px; }
  }
  @media (max-width: 420px) {
    .model-tags .tag-price { display: none; }
  }
  @media (max-width: 339px) {
    .kpi-grid { grid-template-columns: minmax(0, 1fr); }
  }
</style>
</head>
<body>
  <header class="topbar">
    <div class="topbar-inner">
      <div class="top-brand">
        ${logoTile}
        <span class="brand-name">PiG-ravity</span>
      </div>
      <div class="top-model">
        <button id="active-model" class="model-chip" type="button" data-action="open-active" title="—"><span class="model-chip-text">—</span></button>
      </div>
      <div class="top-status"><span id="status-pill" class="status-pill"></span></div>
      <div class="top-nav">
        <div class="seg" id="tab-seg">
          <button type="button" class="seg-btn" data-action="tab" data-tab="stats">统计</button>
          <button type="button" class="seg-btn" data-action="tab" data-tab="config">配置</button>
        </div>
        <button id="btn-refresh" class="icon-btn" type="button" data-action="refresh" aria-label="刷新">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>
        </button>
      </div>
    </div>
  </header>
  <main id="app-main"></main>
  <script>${jsBundle}</script>
</body>
</html>
`;

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, html, "utf8");
console.log("Built", outFile, `(${Buffer.byteLength(html, "utf8")} bytes)`);
