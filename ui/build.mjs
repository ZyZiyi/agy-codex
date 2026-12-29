import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const entryFile = path.join(__dirname, "src", "app.ts");
const outDir = path.join(__dirname, "dist");
const outHtml = path.join(outDir, "app.html");

const result = await esbuild.build({
  entryPoints: [entryFile],
  bundle: true,
  write: false,
  format: "iife",
  platform: "browser",
  target: ["es2022"],
  minify: true,
});

const jsCode = result.outputFiles[0].text.replace(/<\/script>/gi, "<\\/script>");

const css = `
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: var(--color-background-primary, #111418);
  color: var(--color-text-primary, #e6edf3);
  font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif);
  font-size: 13px;
  line-height: 1.45;
}
.shell {
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-width: 720px;
  margin: 0 auto;
}
.topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.brand {
  display: flex;
  align-items: center;
  gap: 8px;
}
.brand h1 {
  font-size: 15px;
  font-weight: 600;
  margin: 0;
}
.pool-badge {
  font-size: 10.5px;
  padding: 1px 7px;
  border-radius: 999px;
  background: rgba(56, 189, 248, 0.16);
  color: #38bdf8;
  font-weight: 600;
}
.status-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.pill {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--color-border-primary, rgba(255,255,255,0.14));
  white-space: nowrap;
}
.pill-ok {
  background: var(--color-background-success, rgba(34, 197, 94, 0.14));
  color: var(--color-text-success, #4ade80);
  border-color: var(--color-border-success, rgba(34, 197, 94, 0.35));
}
.pill-warn {
  background: var(--color-background-warning, rgba(245, 158, 11, 0.15));
  color: var(--color-text-warning, #fbbf24);
  border-color: var(--color-border-warning, rgba(245, 158, 11, 0.35));
}
.pill-muted {
  background: var(--color-background-secondary, rgba(255,255,255,0.06));
  color: var(--color-text-secondary, #9ca3af);
}
.cap-banner {
  background: rgba(245, 158, 11, 0.12);
  border: 1px solid rgba(245, 158, 11, 0.35);
  color: #fbbf24;
  border-radius: 8px;
  padding: 8px 10px;
  font-size: 12px;
}
.card {
  background: var(--color-background-secondary, rgba(255,255,255,0.04));
  border: 1px solid var(--color-border-primary, rgba(255,255,255,0.12));
  border-radius: 10px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.section-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--color-text-primary, #e6edf3);
}
.muted-note {
  font-size: 11.5px;
  color: var(--color-text-secondary, #9ca3af);
}
.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.field label {
  font-size: 11.5px;
  color: var(--color-text-secondary, #9ca3af);
}
.row-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
@media (max-width: 480px) {
  .row-2 { grid-template-columns: 1fr; }
}
input[type="text"], textarea, select {
  width: 100%;
  background: var(--color-background-primary, rgba(0,0,0,0.22));
  color: var(--color-text-primary, #e6edf3);
  border: 1px solid var(--color-border-primary, rgba(255,255,255,0.16));
  border-radius: 7px;
  padding: 7px 9px;
  font-size: 12.5px;
  font-family: inherit;
  outline: none;
}
input[type="text"]:focus, textarea:focus, select:focus {
  border-color: #38bdf8;
}
textarea {
  min-height: 54px;
  resize: vertical;
}
.mono {
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
}
.btn-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.btn {
  border: 1px solid transparent;
  border-radius: 7px;
  padding: 7px 12px;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  transition: opacity 0.15s ease, background 0.15s ease;
}
.btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.btn-primary {
  background: #0284c7;
  color: #fff;
}
.btn-primary:hover:not(:disabled) { background: #0369a1; }
.btn-accent {
  background: rgba(56, 189, 248, 0.16);
  color: #38bdf8;
  border-color: rgba(56, 189, 248, 0.4);
}
.btn-accent:hover:not(:disabled) { background: rgba(56, 189, 248, 0.25); }
.btn-danger {
  background: rgba(239, 68, 68, 0.15);
  color: #f87171;
  border-color: rgba(239, 68, 68, 0.35);
}
.btn-danger:hover:not(:disabled) { background: rgba(239, 68, 68, 0.25); }
.btn-ghost {
  background: transparent;
  color: var(--color-text-secondary, #cbd5e1);
  border-color: var(--color-border-primary, rgba(255,255,255,0.16));
}
.btn-ghost:hover:not(:disabled) { background: rgba(255,255,255,0.07); }
.btn-danger-ghost {
  background: transparent;
  color: #f87171;
  border-color: rgba(239, 68, 68, 0.32);
}
.btn-danger-ghost:hover:not(:disabled) { background: rgba(239, 68, 68, 0.14); }
.btn-xs {
  padding: 3px 8px;
  font-size: 11px;
  font-weight: 500;
}
.divider {
  border: none;
  border-top: 1px solid var(--color-border-primary, rgba(255,255,255,0.1));
  margin: 0;
}
.pool-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.pool-card {
  border: 1px dashed var(--color-border-primary, rgba(255,255,255,0.2));
  border-radius: 9px;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--color-background-primary, rgba(0,0,0,0.12));
}
.pool-card-active {
  border-style: solid;
  border-color: var(--color-border-success, rgba(34, 197, 94, 0.35));
  background: rgba(34, 197, 94, 0.04);
}
.pool-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.pool-head-left {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.pool-conv {
  font-size: 11px;
  color: var(--color-text-secondary, #9ca3af);
}
.worker-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.worker-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 9px;
  border-radius: 7px;
  background: var(--color-background-secondary, rgba(255,255,255,0.04));
  border: 1px solid var(--color-border-primary, rgba(255,255,255,0.12));
}
.worker-row-run { border-color: rgba(245, 158, 11, 0.45); }
.worker-row-err { border-color: rgba(239, 68, 68, 0.45); }
.worker-main {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.worker-title-line {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.worker-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--color-text-primary, #e6edf3);
  word-break: break-word;
}
.worker-meta {
  font-size: 11px;
  color: var(--color-text-secondary, #9ca3af);
  word-break: break-all;
}
.worker-summary {
  font-size: 11.5px;
  color: var(--color-text-secondary, #cbd5e1);
}
.badge {
  font-size: 10.5px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  white-space: nowrap;
}
.badge-live { background: rgba(34, 197, 94, 0.18); color: #4ade80; }
.badge-preserved { background: rgba(148, 163, 184, 0.18); color: #cbd5e1; }
.badge-role { background: rgba(167, 139, 250, 0.18); color: #c4b5fd; }
.badge-turn-ok { background: rgba(34, 197, 94, 0.14); color: #4ade80; }
.badge-turn-run { background: rgba(245, 158, 11, 0.18); color: #fbbf24; }
.badge-turn-err { background: rgba(239, 68, 68, 0.18); color: #f87171; }
.badge-queue { background: rgba(56, 189, 248, 0.14); color: #38bdf8; }
.badge-out { background: rgba(56, 189, 248, 0.16); color: #38bdf8; }
.badge-in { background: rgba(167, 139, 250, 0.18); color: #c4b5fd; }
.tag {
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--color-background-secondary, rgba(255,255,255,0.08));
  color: var(--color-text-secondary, #9ca3af);
}
.msg-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 220px;
  overflow-y: auto;
}
.msg-item {
  border: 1px solid var(--color-border-primary, rgba(255,255,255,0.1));
  border-radius: 7px;
  padding: 7px 9px;
  background: var(--color-background-primary, rgba(0,0,0,0.12));
}
.msg-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
  flex-wrap: wrap;
}
.msg-time {
  margin-left: auto;
  font-size: 11px;
  color: var(--color-text-tertiary, #6b7280);
}
.msg-body {
  font-size: 12px;
  color: var(--color-text-primary, #e6edf3);
  word-break: break-word;
}
.toast {
  position: fixed;
  bottom: 12px;
  left: 50%;
  transform: translateX(-50%) translateY(16px);
  opacity: 0;
  pointer-events: none;
  padding: 7px 12px;
  border-radius: 8px;
  font-size: 12px;
  background: #1f2937;
  color: #f9fafb;
  border: 1px solid rgba(255,255,255,0.14);
  transition: opacity 0.18s ease, transform 0.18s ease;
  z-index: 99;
}
.toast.show {
  opacity: 1;
  transform: translateX(-50%) translateY(0);
}
.toast-success { border-color: rgba(34, 197, 94, 0.5); }
.toast-error { border-color: rgba(239, 68, 68, 0.5); }
`;

const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>agy-codex</title>
  <style>${css}</style>
</head>
<body>
  <div class="shell">
    <div class="topbar">
      <div class="brand">
        <h1>agy-codex</h1>
        <span class="pool-badge">工作池</span>
      </div>
      <button id="btn-refresh" class="btn btn-xs btn-ghost">刷新</button>
    </div>

    <div class="status-bar">
      <span id="cli-pill" class="pill">CLI 检测中…</span>
      <span id="desktop-pill" class="pill pill-muted">桌面端检测中…</span>
      <span id="sqlite-pill" class="pill pill-muted">自动回传检测中…</span>
    </div>

    <div id="cap-banner" class="cap-banner" style="display:none">
      当前为全局视图，未绑定到具体对话。请到某个对话里说 <strong>打开 agy-codex</strong> 或点右侧辅助栏 <strong>+ → agy-codex</strong>，即可绑定当前对话。
    </div>

    <div class="card">
      <div class="section-title">
        <span>绑定 Codex 对话到工作池</span>
        <span class="muted-note">选择已有工作池可静默追加</span>
      </div>
      <div class="row-2">
        <div class="field">
          <label for="input-thread">Codex Thread ID</label>
          <input id="input-thread" class="mono" type="text" placeholder="粘贴 Codex 对话 UUID" />
        </div>
        <div class="field">
          <label for="input-role">职责分工（可选，帮助防乱派）</label>
          <input id="input-role" type="text" placeholder="例如：前端页面 / 后端 API / 单测" />
        </div>
      </div>
      <div class="field" id="target-pool-field" style="display:none">
        <label for="select-target-pool">绑定目标</label>
        <select id="select-target-pool"></select>
      </div>
      <div class="field">
        <label for="input-task">首轮任务（可选，留空仅绑定或开启指挥模式）</label>
        <textarea id="input-task" placeholder="如填写任务，点击进入指挥模式后会直接开始拆单派活"></textarea>
      </div>
      <div class="btn-row">
        <button id="btn-bind" class="btn btn-primary">+ 绑定到工作池</button>
        <button id="btn-enter" class="btn btn-accent">当前对话进入指挥模式</button>
        <button id="btn-exit" class="btn btn-danger">退出指挥模式</button>
      </div>
    </div>

    <div class="card">
      <div class="section-title">
        <span>对话工作池（移出后停止新派单）</span>
        <span id="pool-summary" class="muted-note">加载中…</span>
      </div>
      <div id="pool-list" class="pool-list"></div>
    </div>

    <div class="card">
      <div class="section-title">
        <span>所有工作池的最近收发记录</span>
        <button id="btn-clear-history" class="btn btn-xs btn-ghost">清空全部收发记录</button>
      </div>
      <div id="msg-list" class="msg-list"></div>
    </div>
  </div>
  <div id="toast" class="toast"></div>
  <script>${jsCode}</script>
</body>
</html>
`;

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(outHtml, html, "utf8");
console.log(`Built minimal MCP App UI -> ${outHtml} (${Buffer.byteLength(html, "utf8")} bytes)`);
