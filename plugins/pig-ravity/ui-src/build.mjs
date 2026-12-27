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
  logoTile = `<img class="brand-logo" src="data:image/png;base64,${b64}" alt="" width="24" height="24" />`;
} else {
  logoTile =
    `<svg class="brand-logo" viewBox="0 0 22 22" width="24" height="24" aria-hidden="true">` +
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
    --fb-bg0: #0b0d12;
    --fb-bg1: #13161f;
    --fb-bg2: #1b202c;
    --fb-bg3: #242b3a;
    --fb-text1: #f4f6fb;
    --fb-text2: #a3aec2;
    --fb-text3: #717d95;
    --fb-border1: rgba(255, 255, 255, 0.08);
    --fb-border2: rgba(255, 255, 255, 0.14);
    --fb-card-shadow: 0 1px 2px rgba(0, 0, 0, 0.24), 0 10px 26px -18px rgba(0, 0, 0, 0.55);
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
      --fb-bg0: #f5f6f8;
      --fb-bg1: #ffffff;
      --fb-bg2: #eef0f4;
      --fb-bg3: #e5e8ef;
      --fb-text1: #0f172a;
      --fb-text2: #475569;
      --fb-text3: #64748b;
      --fb-border1: #e2e6ee;
      --fb-border2: #cfd6e2;
      --fb-card-shadow: 0 1px 2px rgba(15, 23, 42, 0.06), 0 10px 24px -18px rgba(15, 23, 42, 0.28);
      --fb-accent: #4b63ff;
      --fb-accent-2: #0891b2;
      --fb-accent-soft: rgba(75, 99, 255, 0.1);
      --fb-ok: #16a34a;
      --fb-ok-soft: rgba(22, 163, 74, 0.1);
      --fb-warn: #d97706;
      --fb-warn-soft: rgba(217, 119, 6, 0.1);
      --fb-err: #dc2626;
      --fb-err-soft: rgba(220, 38, 38, 0.1);
      --fb-off: #94a3b8;
      --fb-off-soft: rgba(148, 163, 184, 0.16);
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
    --card-shadow: var(--fb-card-shadow);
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
    font-size: 13px;
    line-height: 1.5;
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
  }
  ::selection { background: var(--accent-soft); }
  button, input, select, textarea { font: inherit; color: inherit; }
  button { cursor: pointer; }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  input:focus, select:focus, textarea:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent-soft); }

  .topbar {
    position: sticky;
    top: 0;
    z-index: 30;
    background: var(--bg0);
    background: color-mix(in srgb, var(--bg0) 82%, transparent);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
    border-bottom: 1px solid var(--border1);
  }
  .topbar-inner {
    max-width: 1180px;
    margin: 0 auto;
    padding: 10px clamp(10px, 2.5vw, 20px);
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    grid-template-areas: "brand model nav";
    align-items: center;
    gap: 10px;
  }
  .top-brand { grid-area: brand; display: flex; align-items: center; gap: 8px; min-width: 0; }
  .top-model { grid-area: model; display: flex; align-items: center; min-width: 0; }
  .top-nav { grid-area: nav; display: flex; align-items: center; justify-content: flex-end; gap: 8px; min-width: 0; flex-wrap: wrap; }
  .brand-logo { width: 24px; height: 24px; border-radius: 7px; object-fit: cover; flex: 0 0 auto; display: block; }
  .brand-name { font-size: 15px; font-weight: 600; letter-spacing: -0.01em; white-space: nowrap; }
  .model-chip {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    flex: 0 1 auto;
    height: 32px;
    padding: 0 11px;
    max-width: 100%;
    min-width: 0;
    overflow: hidden;
    border-radius: 999px;
    border: 1px solid var(--border1);
    background: var(--bg1);
    color: var(--text2);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    transition: background 150ms ease, color 150ms ease, border-color 150ms ease;
  }
  .model-chip-text { display: block; min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .model-chip:hover { color: var(--text1); border-color: var(--border2); background: var(--bg2); }
  .status-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 10px;
    max-width: 132px;
    min-width: 0;
    border-radius: 999px;
    border: 1px solid var(--border1);
    background: var(--bg1);
    color: var(--text2);
    font-size: 11.5px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .status-pill span { overflow: hidden; text-overflow: ellipsis; }
  .status-pill:empty { display: none; }

  .update-badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 28px;
    padding: 0 10px;
    border-radius: 999px;
    border: 1px solid transparent;
    background: linear-gradient(135deg, var(--accent), #7c9bff);
    color: #fff;
    font-size: 11.5px;
    font-weight: 600;
    white-space: nowrap;
    box-shadow: 0 2px 10px -4px var(--accent);
    transition: filter 150ms ease;
  }
  .update-badge:hover { filter: brightness(1.08); }
  .update-badge.open { box-shadow: 0 0 0 2px var(--accent-soft), 0 2px 10px -4px var(--accent); }
  .update-badge[hidden] { display: none; }
  .update-bar {
    display: none;
    border-top: 1px solid var(--border1);
    background: var(--bg1);
    background: color-mix(in srgb, var(--bg1) 80%, transparent);
  }
  .update-bar.open { display: block; }
  .update-bar-inner {
    max-width: 1180px;
    margin: 0 auto;
    padding: 8px clamp(10px, 2.5vw, 20px);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }
  .update-range { font-size: 12px; color: var(--text2); font-family: var(--mono); font-variant-numeric: tabular-nums; }
  .update-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }

  .runs-bar { display: none; }
  .runs-bar.has-runs { display: block; border-bottom: 1px solid var(--border1); background: linear-gradient(180deg, var(--accent-soft), transparent); }
  .runs-inner { max-width: 1180px; margin: 0 auto; padding: 8px clamp(10px, 2.5vw, 20px); display: flex; flex-direction: column; gap: 6px; }
  .run-pill {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    min-width: 0;
    padding: 6px 12px;
    border-radius: 999px;
    background: var(--bg1);
    border: 1px solid var(--border1);
    box-shadow: 0 4px 14px -10px rgba(0, 0, 0, 0.5);
    font-size: 12px;
    color: var(--text2);
  }
  .run-state { color: var(--ok); font-weight: 600; flex: 0 0 auto; }
  .run-summary { color: var(--text1); font-weight: 500; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 320px; }
  .run-project { display: inline-flex; align-items: center; height: 22px; padding: 0 8px; border-radius: 999px; background: var(--bg2); border: 1px solid var(--border1); color: var(--text2); font-size: 11px; flex: 0 0 auto; }
  .run-steps { font-variant-numeric: tabular-nums; color: var(--text2); flex: 0 0 auto; }
  .run-action { color: var(--text2); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 260px; }
  .run-elapsed { margin-left: auto; font-variant-numeric: tabular-nums; font-weight: 600; color: var(--text1); flex: 0 0 auto; }

  .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--off); display: inline-block; flex: 0 0 auto; }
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
    border-radius: 10px;
    height: 34px;
  }
  .seg-btn {
    border: none;
    background: transparent;
    color: var(--text2);
    height: 28px;
    padding: 0 12px;
    border-radius: 8px;
    font-size: 12px;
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
  .seg.seg-32 { height: 32px; }
  .seg.seg-32 .seg-btn { height: 26px; }
  .seg.seg-wrap { flex-wrap: wrap; height: auto; }
  .top-nav .seg { height: 30px; padding: 2px; border-radius: 9px; }
  .top-nav .seg-btn { height: 24px; padding: 0 11px; }

  .icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 34px;
    height: 34px;
    padding: 0;
    border-radius: 9px;
    border: 1px solid var(--border1);
    background: var(--bg1);
    color: var(--text2);
    transition: background 150ms ease, color 150ms ease, border-color 150ms ease;
  }
  .icon-btn:hover:not(:disabled) { color: var(--text1); background: var(--bg2); border-color: var(--border2); }
  .icon-btn:disabled { opacity: 0.55; cursor: default; }
  .icon-btn svg { width: 16px; height: 16px; }
  .icon-btn.sm { width: 32px; height: 32px; border-radius: 8px; }
  .top-nav .icon-btn { width: 30px; height: 30px; border-radius: 8px; }
  .top-nav .icon-btn svg { width: 15px; height: 15px; }
  .icon-btn.is-spinning svg { animation: spin 0.9s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }

  #app-main { max-width: 1180px; margin: 0 auto; padding: 16px clamp(10px, 2.5vw, 20px) 32px; }
  .view { display: flex; flex-direction: column; gap: 16px; }
  .card {
    background: var(--bg1);
    border: 1px solid var(--border1);
    border-radius: 14px;
    padding: 16px 18px;
    min-width: 0;
    box-shadow: var(--card-shadow);
  }
  .card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 14px;
    min-height: 24px;
  }
  .card-title { font-size: 13px; font-weight: 600; color: var(--text1); letter-spacing: -0.005em; }

  .stats-bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
  .live-pill {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    height: 30px;
    padding: 0 12px;
    border-radius: 999px;
    border: 1px solid var(--border1);
    background: var(--bg1);
    color: var(--text2);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
  }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 26px;
    padding: 0 10px;
    border-radius: 999px;
    border: 1px solid var(--border1);
    background: var(--bg2);
    color: var(--text2);
    font-size: 11.5px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .badge.ok { color: var(--ok); background: var(--ok-soft); border-color: transparent; }
  .badge.off { color: var(--text3); background: var(--off-soft); border-color: transparent; }

  .kpi-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; }
  .kpi {
    position: relative;
    overflow: hidden;
    background: var(--bg1);
    border: 1px solid var(--border1);
    border-radius: 14px;
    padding: 16px 18px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    box-shadow: var(--card-shadow);
  }
  .kpi::before { content: ""; position: absolute; left: 0; right: 0; top: 0; height: 2px; background: var(--kpi-color, var(--accent)); }
  .kpi-token { --kpi-color: #6366f1; }
  .kpi-runs { --kpi-color: #10b981; }
  .kpi-cost { --kpi-color: #f59e0b; }
  .kpi-dur { --kpi-color: #06b6d4; }
  .kpi-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 22px; }
  .kpi-label { font-size: 12px; color: var(--text2); font-weight: 500; }
  .kpi-badge {
    display: inline-flex;
    align-items: center;
    height: 22px;
    padding: 0 8px;
    border-radius: 999px;
    background: var(--bg2);
    border: 1px solid var(--border1);
    color: var(--text3);
    font-size: 10.5px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .kpi-badge.ok { color: var(--ok); background: var(--ok-soft); border-color: transparent; }
  .kpi-badge.warn { color: var(--warn); background: var(--warn-soft); border-color: transparent; }
  .kpi-badge.err { color: var(--err); background: var(--err-soft); border-color: transparent; }
  .kpi-val {
    font-size: 28px;
    font-weight: 600;
    letter-spacing: -0.02em;
    line-height: 1.15;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--text1);
  }
  .kpi-foot {
    font-size: 12px;
    color: var(--text2);
    font-variant-numeric: tabular-nums;
    min-height: 18px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .pill {
    display: inline-flex;
    align-items: center;
    height: 22px;
    padding: 0 8px;
    border-radius: 999px;
    border: 1px solid var(--border1);
    background: var(--bg2);
    color: var(--text2);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .pill.sm { height: 20px; font-size: 10.5px; padding: 0 7px; }
  .pill.ok { color: var(--ok); background: var(--ok-soft); border-color: transparent; }
  .pill.warn { color: var(--warn); background: var(--warn-soft); border-color: transparent; }
  .pill.err { color: var(--err); background: var(--err-soft); border-color: transparent; }

  .chart-legend { display: flex; align-items: center; gap: 12px; font-size: 11.5px; color: var(--text2); }
  .lg { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
  .lg-dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; }
  .lg-in { background: var(--accent); }
  .lg-out { background: var(--accent-2); }
  .chart-wrap { position: relative; }
  .chart-host { min-width: 0; }
  .chart-svg { display: block; width: 100%; height: 180px; overflow: visible; }
  .chart-svg text { fill: var(--text3); font-size: 11px; font-family: var(--font); font-variant-numeric: tabular-nums; }
  .grid-line { stroke: var(--border1); stroke-width: 1; stroke-dasharray: 3 4; }
  .chart-guide { stroke: var(--text3); stroke-width: 1; stroke-dasharray: 3 3; opacity: 0; pointer-events: none; transition: opacity 120ms ease; }
  .chart-guide.visible { opacity: 0.55; }
  .bar-in { fill: var(--accent); opacity: 0.9; transition: opacity 150ms ease, filter 150ms ease; }
  .bar-out { fill: var(--accent-2); opacity: 0.95; transition: opacity 150ms ease, filter 150ms ease; }
  .bar-g { cursor: crosshair; }
  .bar-g.hot .bar-in { opacity: 1; filter: brightness(1.12); }
  .bar-g.hot .bar-out { opacity: 1; filter: brightness(1.1); }
  .chart-tip {
    position: absolute;
    display: none;
    pointer-events: none;
    z-index: 6;
    min-width: 132px;
    padding: 10px 12px;
    border-radius: 10px;
    border: 1px solid var(--border2);
    background: var(--bg1);
    background: color-mix(in srgb, var(--bg1) 88%, transparent);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    box-shadow: 0 8px 24px -10px rgba(0, 0, 0, 0.45), 0 2px 6px rgba(0, 0, 0, 0.18);
    font-size: 12px;
    color: var(--text2);
  }
  .tt-title { font-size: 11.5px; color: var(--text3); margin-bottom: 6px; font-variant-numeric: tabular-nums; }
  .tt-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; line-height: 1.6; font-variant-numeric: tabular-nums; }
  .tt-row b { color: var(--text1); font-weight: 600; }
  .tt-total { padding-bottom: 4px; margin-bottom: 4px; border-bottom: 1px solid var(--border1); }
  .chart-x { display: flex; justify-content: space-between; margin-top: 8px; font-size: 11px; color: var(--text3); font-variant-numeric: tabular-nums; }

  .dist-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
  .dist-list { display: flex; flex-direction: column; gap: 12px; }
  .dist-row { display: flex; flex-direction: column; gap: 6px; min-width: 0; --bh: 228; }
  .dist-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-width: 0; }
  .dist-name { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 13px; color: var(--text1); }
  .avatar {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    border-radius: 7px;
    flex: 0 0 auto;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.02em;
    color: #fff;
    background: linear-gradient(135deg, hsl(var(--bh, 228) 68% 56%), hsl(calc(var(--bh, 228) + 24) 68% 44%));
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.18);
  }
  .avatar.lg { width: 32px; height: 32px; border-radius: 9px; font-size: 12px; }
  .name-ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  .dist-val { display: flex; align-items: center; gap: 10px; flex: 0 0 auto; font-size: 12px; color: var(--text2); font-variant-numeric: tabular-nums; }
  .dist-tokens { color: var(--text1); font-weight: 600; }
  .dist-cost { color: var(--text3); min-width: 46px; text-align: right; }
  .bar-track { height: 6px; border-radius: 999px; background: var(--bg2); overflow: hidden; }
  .bar-fill {
    height: 100%;
    border-radius: 999px;
    background: linear-gradient(90deg, hsl(var(--bh, 228) 68% 58%), hsl(calc(var(--bh, 228) + 26) 70% 50%));
    transition: width 250ms ease;
  }

  .table-wrap { overflow-x: clip; margin: 0 -2px; }
  .tbl { width: 100%; border-collapse: collapse; font-size: 12.5px; table-layout: fixed; }
  .tbl th {
    text-align: left;
    font-weight: 500;
    color: var(--text3);
    font-size: 11.5px;
    padding: 0 10px 10px;
    border-bottom: 1px solid var(--border1);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .tbl td {
    padding: 10px 10px;
    border-bottom: 1px solid var(--border1);
    color: var(--text2);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .tbl tbody tr:last-child td { border-bottom: none; }
  .tbl tbody tr:hover td { background: color-mix(in srgb, var(--bg2) 60%, transparent); }
  .tbl .num { text-align: right; }
  .tbl td.cell-strong { color: var(--text1); }
  .tbl td.cell-model { color: var(--text1); font-family: var(--mono); font-size: 11.5px; }
  .tbl .col-status { width: 68px; }
  .tbl .col-time { width: 92px; }
  .tbl .col-model { width: 26%; }
  .tbl .col-steps { width: 54px; }
  .tbl .col-dur { width: 62px; }
  .tbl .col-tok { width: 74px; }
  .tbl .col-cost { width: 74px; }
  .st-pill { display: inline-flex; align-items: center; height: 22px; padding: 0 8px; border-radius: 999px; font-size: 11px; font-weight: 500; white-space: nowrap; }
  .st-pill.ok { color: var(--ok); background: var(--ok-soft); }
  .st-pill.warn { color: var(--warn); background: var(--warn-soft); }
  .st-pill.err { color: var(--err); background: var(--err-soft); }
  .empty-dash { text-align: center; color: var(--text3); padding: 16px 0; }

  .split { display: grid; grid-template-columns: 260px minmax(0, 1fr); gap: 18px; align-items: start; }
  .pane-left { min-width: 0; display: flex; flex-direction: column; gap: 10px; }
  .pane-right { min-width: 0; display: flex; flex-direction: column; gap: 12px; }
  .search-row { display: flex; gap: 8px; align-items: center; }
  .input {
    width: 100%;
    height: 34px;
    padding: 0 11px;
    border-radius: 9px;
    border: 1px solid var(--border1);
    background: var(--bg2);
    color: var(--text1);
    font-size: 13px;
    min-width: 0;
    transition: border-color 150ms ease, box-shadow 150ms ease, background 150ms ease;
  }
  .input::placeholder { color: var(--text3); }
  .input:hover { border-color: var(--border2); }
  .input.mono { font-family: var(--mono); font-size: 12px; }
  select.input { padding-right: 6px; }
  .input[type="number"] { -moz-appearance: textfield; appearance: textfield; }
  .input[type="number"]::-webkit-outer-spin-button,
  .input[type="number"]::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }
  .search-input { flex: 1 1 auto; }
  .filters { display: flex; gap: 6px; flex-wrap: wrap; }
  .fchip {
    border: 1px solid var(--border1);
    background: var(--bg1);
    color: var(--text2);
    height: 32px;
    padding: 0 12px;
    border-radius: 999px;
    font-size: 12px;
    white-space: nowrap;
    transition: background 150ms ease, color 150ms ease, border-color 150ms ease;
  }
  .fchip:hover { color: var(--text1); border-color: var(--border2); }
  .fchip.active { background: var(--accent-soft); color: var(--accent); border-color: transparent; font-weight: 600; }
  .prov-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
    overflow-y: auto;
    max-height: 520px;
    padding: 6px 4px 0 0;
    border-top: 1px solid var(--border1);
  }
  .prov-group { display: flex; flex-direction: column; gap: 2px; }
  .group-label { font-size: 11px; font-weight: 500; color: var(--text3); letter-spacing: 0.04em; padding: 8px 6px 4px; }
  .prov-group .group-label:first-child { padding-top: 2px; }
  .prov-item {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-height: 38px;
    text-align: left;
    padding: 6px 8px;
    border-radius: 9px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text2);
    transition: background 150ms ease, color 150ms ease, border-color 150ms ease;
  }
  .prov-item:hover { background: var(--bg2); color: var(--text1); }
  .prov-item.sel { background: var(--accent-soft); color: var(--text1); border-color: color-mix(in srgb, var(--accent) 28%, transparent); }
  .prov-item .prov-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
  .mini-badge { font-size: 10px; padding: 2px 6px; border-radius: 999px; background: var(--accent-soft); color: var(--accent); flex: 0 0 auto; font-weight: 600; }
  .prov-count { font-size: 11px; color: var(--text3); flex: 0 0 auto; font-variant-numeric: tabular-nums; }

  .prov-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
  .prov-title-wrap { display: flex; align-items: center; gap: 9px; min-width: 0; flex-wrap: wrap; }
  .prov-title { font-size: 16px; font-weight: 600; letter-spacing: -0.01em; color: var(--text1); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; min-width: 0; }
  .pill-id { font-family: var(--mono); font-size: 11px; color: var(--text3); }
  .head-actions { display: flex; gap: 6px; }
  .key-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .key-input-wrap { position: relative; flex: 1 1 200px; min-width: 0; display: flex; align-items: center; }
  .key-input-wrap .input { padding-right: 36px; }
  .icon-inline {
    position: absolute;
    right: 4px;
    top: 50%;
    transform: translateY(-50%);
    width: 26px;
    height: 26px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: none;
    background: transparent;
    color: var(--text3);
    border-radius: 6px;
    padding: 0;
  }
  .icon-inline:hover { color: var(--text1); background: var(--bg3); }
  .icon-inline svg { width: 15px; height: 15px; }
  .btn {
    height: 34px;
    padding: 0 14px;
    border-radius: 9px;
    border: 1px solid var(--border1);
    background: var(--bg2);
    color: var(--text1);
    font-size: 12.5px;
    font-weight: 500;
    white-space: nowrap;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    transition: background 150ms ease, border-color 150ms ease, color 150ms ease, opacity 150ms ease, filter 150ms ease;
  }
  .btn:hover:not(:disabled) { border-color: var(--border2); background: var(--bg3); }
  .btn:disabled { opacity: 0.5; cursor: default; }
  .btn.sm { height: 32px; padding: 0 11px; font-size: 12px; border-radius: 8px; }
  .btn-ghost { background: transparent; color: var(--text2); }
  .btn-ghost:hover:not(:disabled) { background: var(--bg2); color: var(--text1); }
  .btn-ghost.danger:hover:not(:disabled) { color: var(--err); }
  .btn-primary { background: var(--accent); border-color: transparent; color: #fff; }
  .btn-primary:hover:not(:disabled) { background: var(--accent); border-color: transparent; filter: brightness(1.08); }
  .test-badge {
    display: inline-flex;
    align-items: center;
    height: 26px;
    padding: 0 10px;
    border-radius: 999px;
    font-size: 11.5px;
    font-variant-numeric: tabular-nums;
    max-width: 180px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .test-badge.ok { color: var(--ok); background: var(--ok-soft); }
  .test-badge.err { color: var(--err); background: var(--err-soft); }
  .test-pending { color: var(--text3); font-size: 12px; }

  .models-wrap { display: flex; flex-direction: column; gap: 10px; padding-top: 12px; border-top: 1px solid var(--border1); }
  .models-head { display: flex; align-items: center; gap: 10px; }
  .models-label { font-size: 12px; color: var(--text2); font-weight: 500; flex: 0 0 auto; }
  .model-search { max-width: 240px; }
  .model-list { display: flex; flex-direction: column; gap: 3px; overflow-y: auto; max-height: 360px; padding-right: 2px; }
  .model-row {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    min-height: 40px;
    text-align: left;
    padding: 6px 10px;
    border-radius: 10px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text2);
    transition: background 150ms ease, color 150ms ease, border-color 150ms ease;
  }
  .model-row:hover { background: var(--bg2); color: var(--text1); }
  .model-row.active { background: var(--accent-soft); color: var(--text1); border-color: color-mix(in srgb, var(--accent) 26%, transparent); }
  .model-check {
    width: 18px;
    height: 18px;
    border-radius: 50%;
    border: 1.5px solid var(--border2);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    color: #fff;
    background: transparent;
    transition: background 150ms ease, border-color 150ms ease;
  }
  .model-row.active .model-check { background: var(--accent); border-color: var(--accent); }
  .model-check svg { width: 11px; height: 11px; }
  .model-id { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--mono); font-size: 12px; color: var(--text1); }
  .model-tags { display: flex; align-items: center; gap: 5px; flex: 0 0 auto; }
  .tag {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 20px;
    padding: 0 7px;
    border-radius: 6px;
    background: var(--bg2);
    border: 1px solid var(--border1);
    color: var(--text2);
    font-size: 10.5px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .tag-zap { color: var(--warn); background: var(--warn-soft); border-color: transparent; padding: 0 6px; }
  .tag-zap svg { width: 11px; height: 11px; }

  .subcard { background: var(--bg2); border: 1px solid var(--border1); border-radius: 12px; padding: 14px 16px; min-width: 0; }
  .subcard-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
  .card > .subcard { margin-bottom: 14px; }
  .profile-text { width: 100%; height: auto; min-height: 140px; padding: 10px 12px; line-height: 1.5; font-family: var(--mono); font-size: 12px; resize: vertical; overflow: auto; }
  .form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
  .field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
  .field-label { font-size: 11.5px; color: var(--text3); letter-spacing: 0.02em; }
  .form-actions { display: flex; justify-content: flex-end; gap: 8px; flex-wrap: wrap; margin-top: 12px; }

  .setting-row {
    display: grid;
    grid-template-columns: 96px minmax(0, 1fr);
    gap: 12px 16px;
    align-items: center;
    padding: 14px 0;
    border-top: 1px solid var(--border1);
  }
  .setting-row:first-of-type { border-top: none; padding-top: 0; }
  .setting-row:last-child { padding-bottom: 0; }
  .setting-label { font-size: 13px; color: var(--text2); font-weight: 500; }
  .setting-controls { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; min-width: 0; }
  .setting-row-block { align-items: start; }
  .setting-row-block .setting-label { padding-top: 7px; }
  .limits-cards { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; width: 100%; }
  .limit-card { background: var(--bg2); border: 1px solid var(--border1); border-radius: 10px; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; min-width: 0; }
  .limit-title { font-size: 12px; font-weight: 600; color: var(--text2); }
  .limit-field { display: block; min-width: 0; }
  .limit-input-wrap { position: relative; display: flex; align-items: center; min-width: 0; }
  .limit-input-wrap .input { height: 32px; padding: 0 28px 0 10px; text-align: right; font-variant-numeric: tabular-nums; }
  .limit-unit { position: absolute; right: 10px; top: 50%; transform: translateY(-50%); font-size: 11.5px; color: var(--text3); pointer-events: none; }
  .switch-row { display: inline-flex; align-items: center; gap: 9px; background: transparent; border: none; padding: 0; color: var(--text2); }
  .switch {
    position: relative;
    width: 38px;
    height: 22px;
    border-radius: 999px;
    background: var(--bg3);
    border: 1px solid var(--border2);
    transition: background 150ms ease, border-color 150ms ease;
    flex: 0 0 auto;
  }
  .switch .knob {
    position: absolute;
    top: 2px;
    left: 2px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--text2);
    transition: transform 150ms ease, background 150ms ease;
  }
  .switch.on { background: var(--accent); border-color: transparent; }
  .switch.on .knob { transform: translateX(16px); background: #fff; }
  .switch-label { font-size: 12.5px; }
  .switch-row:hover .switch-label { color: var(--text1); }
  .dash { color: var(--text3); font-size: 13px; padding: 8px 4px; text-align: center; }

  @media (max-width: 760px) {
    .split { grid-template-columns: minmax(0, 1fr); }
    .prov-list { max-height: 260px; }
    .model-list { max-height: 280px; }
  }
  @media (max-width: 760px) and (min-width: 681px) {
    .limits-cards { grid-template-columns: minmax(0, 1fr); }
  }
  @media (max-width: 720px) {
    .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .limits-cards { grid-template-columns: minmax(0, 1fr); }
  }
  @media (max-width: 680px) {
    .topbar-inner {
      grid-template-columns: minmax(0, 1fr) auto;
      grid-template-areas:
        "brand nav"
        "model model";
      gap: 8px 10px;
    }
    .top-brand { justify-self: start; }
    .top-model { justify-self: stretch; }
    .top-nav { justify-self: end; gap: 6px; }
    .model-chip { width: 100%; max-width: none; height: 34px; padding: 0 12px; font-size: 12.5px; justify-content: flex-start; }
    .top-nav .seg-btn { padding: 0 9px; }
    .model-search { max-width: none; flex: 1 1 140px; }
    .tbl .col-steps, .tbl .col-cost { display: none; }
    .tbl .col-status { width: 58px; }
    .tbl .col-time { width: 84px; }
    .tbl .col-dur { width: 56px; }
    .tbl .col-tok { width: 64px; }
    .tbl th, .tbl td { padding: 8px 6px; }
  }
  @media (max-width: 679px) {
    .dist-grid { grid-template-columns: minmax(0, 1fr); }
  }
  @media (max-width: 560px) {
    .tbl .col-model, .tbl .col-dur { display: none; }
    .tbl .col-status { width: 54px; }
    .tbl .col-time { width: 80px; }
    .tbl .col-tok { width: 56px; }
  }
  @media (max-width: 520px) {
    .form-grid { grid-template-columns: 1fr; }
    .setting-row { grid-template-columns: 1fr; gap: 8px; }
    .setting-row-block .setting-label { padding-top: 0; }
  }
  @media (max-width: 480px) {
    .card { padding: 14px 14px; }
    .brand-name { font-size: 14px; }
    .kpi { padding: 14px 14px; }
    .kpi-val { font-size: 24px; }
    .top-nav { gap: 4px; }
    .status-pill { max-width: 96px; padding: 0 8px; }
    .tbl { font-size: 12px; }
    .tbl th { font-size: 11px; }
    .tbl th, .tbl td { padding: 8px 5px; }
  }
  @media (max-width: 420px) {
    .model-tags .tag-price { display: none; }
    .run-summary, .run-action { max-width: 180px; }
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
