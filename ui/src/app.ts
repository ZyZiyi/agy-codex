import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps/app-with-deps";

interface LastTurnInfo {
  status?: string | null;
  completedAt?: string | null;
}

interface WorkerItem {
  threadId: string;
  alias: string;
  label?: string;
  title?: string;
  displayName?: string;
  role?: string;
  workdir?: string;
  lastSummary?: string;
  lastTurn?: LastTurnInfo | null;
  queued?: number;
}

interface PoolItem {
  conversationId: string;
  active: boolean;
  activatedAt?: string | null;
  exitedAt?: string | null;
  updatedAt?: string | null;
  workers: WorkerItem[];
}

interface MessageItem {
  id?: string;
  timestamp?: string;
  direction?: string;
  type?: string;
  status?: string;
  threadId?: string;
  alias?: string | null;
  body?: string;
  deliveredVia?: string;
}

interface UiState {
  codex?: {
    available: boolean;
    bin?: string | null;
    version?: string | null;
    error?: string | null;
  };
  sqliteAvailable?: boolean;
  desktopRunning?: boolean;
  conversationPools?: PoolItem[];
  recentMessages?: MessageItem[];
  prefillThreadId?: string;
  updatedAt?: string;
}

const app = new App({ name: "agy-codex", version: "" }, {});

let state: UiState = {
  conversationPools: [],
  recentMessages: [],
};
let canMessage = false;
let busy = false;
let toastTimer: number | undefined;

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function showToast(text: string, kind: "info" | "success" | "error" = "info") {
  const box = el<HTMLDivElement>("toast");
  box.textContent = text;
  box.className = `toast toast-${kind} show`;
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    box.classList.remove("show");
  }, 3600);
}

function escapeHtml(input: string): string {
  return String(input || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatTime(iso?: string | null): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } catch {
    return iso;
  }
}

function shortId(id: string): string {
  if (!id) return "";
  return id.length > 20 ? `${id.slice(0, 8)}…${id.slice(-6)}` : id;
}

function sanitizeAttr(v: string): string {
  return v.replace(/[\r\n"\]]+/g, " ").trim();
}

function renderTurnBadge(status?: string | null): string {
  if (!status) return "";
  const norm = String(status).toLowerCase();
  if (norm === "inprogress" || norm === "in_progress" || norm === "running") {
    return `<span class="badge badge-turn-run" title="回合进行中（如卡住请检查 Codex Desktop 审批）">⏳ 进行中</span>`;
  }
  if (norm === "completed" || norm === "done") {
    return `<span class="badge badge-turn-ok">✓ 已完成</span>`;
  }
  if (norm === "failed") {
    return `<span class="badge badge-turn-err">✕ 失败</span>`;
  }
  if (norm === "interrupted" || norm === "cancelled") {
    return `<span class="badge badge-turn-err">⏹ 中断</span>`;
  }
  return `<span class="tag">${escapeHtml(status)}</span>`;
}

function renderQueueBadge(queued?: number): string {
  if (!queued || queued <= 0) return "";
  return `<span class="badge badge-queue">排队 ${queued}</span>`;
}

function formatDeliveredVia(via?: string): string {
  if (!via) return "";
  if (via.includes("sqlite") || via === "codex-turn-watcher") return "自动回传";
  if (via.includes("http")) return "HTTP推送";
  if (via.includes("inbox") || via === "fs-event-mailbox") return "收件箱";
  return via;
}

function setBusy(next: boolean) {
  busy = next;
  const hasActivePool = (state.conversationPools || []).some((p) => p.active);
  el<HTMLButtonElement>("btn-bind").disabled = next || (!canMessage && !hasActivePool);
  el<HTMLButtonElement>("btn-enter").disabled = next || !canMessage;
  el<HTMLButtonElement>("btn-exit").disabled = next || !canMessage;
}

function renderStatusBar() {
  const cliPill = el<HTMLSpanElement>("cli-pill");
  if (state.codex?.available) {
    cliPill.textContent = `● CLI 就绪 (${state.codex.version || "codex"})`;
    cliPill.className = "pill pill-ok";
    cliPill.title = state.codex.bin || "";
  } else {
    cliPill.textContent = state.codex?.bin ? "⚠ 请检查 codex queue 支持" : "● 未检测到 codex CLI";
    cliPill.className = "pill pill-warn";
    cliPill.title = state.codex?.error || "";
  }

  const desktopPill = el<HTMLSpanElement>("desktop-pill");
  if (state.desktopRunning === true) {
    desktopPill.textContent = "● Codex Desktop 运行中";
    desktopPill.className = "pill pill-ok";
  } else if (state.desktopRunning === false) {
    desktopPill.textContent = "⚠ Codex Desktop 未运行";
    desktopPill.className = "pill pill-warn";
  } else {
    desktopPill.textContent = "● 桌面端检测中…";
    desktopPill.className = "pill pill-muted";
  }

  const sqlitePill = el<HTMLSpanElement>("sqlite-pill");
  if (state.sqliteAvailable === true) {
    sqlitePill.textContent = "● 自动回传就绪";
    sqlitePill.className = "pill pill-ok";
  } else if (state.sqliteAvailable === false) {
    sqlitePill.textContent = "● 回退邮箱/HTTP回传";
    sqlitePill.className = "pill pill-warn";
  } else {
    sqlitePill.textContent = "● 自动回传检测中…";
    sqlitePill.className = "pill pill-muted";
  }
}

function renderTargetPoolSelector() {
  const pools = state.conversationPools || [];
  const wrap = el<HTMLDivElement>("target-pool-field");
  const select = el<HTMLSelectElement>("select-target-pool");
  if (pools.length === 0) {
    wrap.style.display = "none";
    select.innerHTML = "";
    return;
  }
  const prevVal = select.value;
  wrap.style.display = "flex";
  const placeholder = canMessage ? "当前对话（绑定并进入指挥模式）" : "请选择要追加的工作池";
  select.innerHTML = `<option value="">${placeholder}</option>` + pools
    .map((p) => {
      const status = p.active ? "🟢 指挥中" : "⏸ 已暂停";
      return `<option value="${escapeHtml(p.conversationId)}">${status} · 对话 ${escapeHtml(shortId(p.conversationId))} (${p.workers.length} 个 Codex)</option>`;
    })
    .join("");
  if (prevVal && pools.some((p) => p.conversationId === prevVal)) {
    select.value = prevVal;
  }
}

function renderPools() {
  const pools = state.conversationPools || [];
  const activeCount = pools.filter((p) => p.active).length;
  const totalWorkers = pools.reduce((acc, p) => acc + p.workers.length, 0);
  el<HTMLSpanElement>("pool-summary").textContent = `${activeCount} 个指挥中 · 共 ${totalWorkers} 个 Codex 对话`;

  const box = el<HTMLDivElement>("pool-list");
  if (pools.length === 0) {
    box.innerHTML = `<div class="muted-note">当前还没有任何对话工作池。在上方填入 Codex Thread ID 点击「+ 绑定到工作池」，或点击「进入指挥模式」即可开始。</div>`;
    return;
  }

  box.innerHTML = pools
    .map((p) => {
      const statusBadge = p.active
        ? `<span class="badge badge-live">🟢 指挥中 (${p.workers.length})</span>`
        : `<span class="badge badge-preserved">⏸ 已暂停保留 (${p.workers.length})</span>`;
      const workerHtml =
        p.workers.length === 0
          ? `<div class="muted-note">工作池为空。请在上方输入 Codex Thread ID 绑定新对话。</div>`
          : p.workers
              .map((w) => {
                const st = String(w.lastTurn?.status || "").toLowerCase();
                const rowExtra =
                  st === "inprogress" || st === "in_progress"
                    ? " worker-row-run"
                    : st === "failed" || st === "interrupted"
                      ? " worker-row-err"
                      : "";
                const name = w.displayName || w.title || w.label || w.alias || shortId(w.threadId);
                return `
                  <div class="worker-row${rowExtra}">
                    <div class="worker-main">
                      <div class="worker-title-line">
                        <span class="worker-name">${escapeHtml(name)}</span>
                        ${w.role ? `<span class="badge badge-role">${escapeHtml(w.role)}</span>` : ""}
                        ${renderTurnBadge(w.lastTurn?.status)}
                        ${renderQueueBadge(w.queued)}
                      </div>
                      <div class="worker-meta mono">${escapeHtml(shortId(w.threadId))}${w.workdir ? ` · ${escapeHtml(w.workdir)}` : ""}</div>
                      ${w.lastSummary ? `<div class="worker-summary">${escapeHtml(w.lastSummary)}</div>` : ""}
                    </div>
                    <button class="btn btn-xs btn-danger-ghost" title="移出工作池（移出后禁止再派单）" data-remove-worker="${escapeHtml(w.threadId)}" data-conv-id="${escapeHtml(p.conversationId)}">× 移出</button>
                  </div>
                `;
              })
              .join("");

      return `
        <div class="pool-card${p.active ? " pool-card-active" : ""}">
          <div class="pool-head">
            <div class="pool-head-left">
              ${statusBadge}
              <span class="pool-conv mono">对话 ${escapeHtml(shortId(p.conversationId))}</span>
            </div>
            <button class="btn btn-xs btn-danger-ghost" data-clear-session="${escapeHtml(p.conversationId)}">清空此工作池</button>
          </div>
          <div class="worker-list">${workerHtml}</div>
        </div>
      `;
    })
    .join("");
}

function renderMessages() {
  const msgList = el<HTMLDivElement>("msg-list");
  const msgs = state.recentMessages || [];
  if (msgs.length === 0) {
    msgList.innerHTML = `<div class="muted-note">暂无收发记录。</div>`;
    return;
  }
  msgList.innerHTML = msgs
    .slice(0, 14)
    .map((m) => {
      const isOut = m.direction === "agy->codex";
      const dirBadge = isOut
        ? `<span class="badge badge-out">AGY → CODEX</span>`
        : `<span class="badge badge-in">CODEX → AGY</span>`;
      const tag = m.type || m.status || "";
      const workerTag = m.alias || (m.threadId ? shortId(m.threadId) : "");
      const viaLabel = !isOut ? formatDeliveredVia(m.deliveredVia) : "";
      const preview = String(m.body || "").replace(/\s+/g, " ").slice(0, 160);
      return `
        <div class="msg-item">
          <div class="msg-head">
            ${dirBadge}
            ${workerTag ? `<span class="tag">${escapeHtml(workerTag)}</span>` : ""}
            ${tag ? `<span class="tag">${escapeHtml(tag)}</span>` : ""}
            ${viaLabel ? `<span class="tag">${escapeHtml(viaLabel)}</span>` : ""}
            <span class="msg-time">${escapeHtml(formatTime(m.timestamp))}</span>
          </div>
          <div class="msg-body">${escapeHtml(preview)}${(m.body || "").length > 160 ? "…" : ""}</div>
        </div>
      `;
    })
    .join("");
}

function render() {
  renderStatusBar();
  el<HTMLDivElement>("cap-banner").style.display = canMessage ? "none" : "block";
  renderTargetPoolSelector();
  renderPools();
  renderMessages();
  setBusy(busy);
}

function applyIncomingState(next?: UiState) {
  if (!next || typeof next !== "object") return;
  state = { ...state, ...next };
  if (next.prefillThreadId && !el<HTMLInputElement>("input-thread").value.trim()) {
    el<HTMLInputElement>("input-thread").value = next.prefillThreadId;
  }
  render();
}

async function refreshState() {
  try {
    const res = await app.callServerTool({ name: "app_get_state", arguments: {} });
    if (!res.isError && res.structuredContent) {
      applyIncomingState(res.structuredContent as UiState);
    }
  } catch (err) {
    showToast(`刷新失败: ${(err as Error).message}`, "error");
  }
}

function getSelectedTargetPoolId(): string {
  const pools = state.conversationPools || [];
  if (pools.length === 0) return "";
  return el<HTMLSelectElement>("select-target-pool").value;
}

async function handleBindThread(currentOnly = false) {
  const threadId = el<HTMLInputElement>("input-thread").value.trim();
  const role = el<HTMLInputElement>("input-role").value.trim();
  const taskText = el<HTMLTextAreaElement>("input-task").value.trim();
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(threadId)) {
    showToast("请输入完整的 Codex Thread UUID", "error");
    el<HTMLInputElement>("input-thread").focus();
    return;
  }

  const pools = state.conversationPools || [];
  const targetPoolId = currentOnly ? "" : getSelectedTargetPoolId();
  const targetPool = pools.find((p) => p.conversationId === targetPoolId);

  if (targetPool && taskText) {
    showToast("首轮任务只能发送到当前对话。请切换绑定目标或清空任务。", "error");
    return;
  }
  // Only append silently when the user explicitly chose a pool.
  if (targetPool) {
    setBusy(true);
    try {
      const res = await app.callServerTool({
        name: "app_bind_thread",
        arguments: { conversationId: targetPool.conversationId, threadId, role },
      });
      if (!res.isError && res.structuredContent) {
        el<HTMLInputElement>("input-thread").value = "";
        el<HTMLInputElement>("input-role").value = "";
        applyIncomingState(res.structuredContent as UiState);
        showToast("已追加到选定的工作池", "success");
      } else {
        showToast("绑定失败，请重试", "error");
      }
    } catch (err) {
      showToast(`绑定出错: ${(err as Error).message}`, "error");
    } finally {
      setBusy(false);
    }
    return;
  }

  // First-time bind or bind with immediate task: send compact enter/bind message to current conversation
  if (!canMessage) {
    showToast("请从具体对话右侧 `+` 面板打开以首次绑定当前对话", "error");
    return;
  }

  const attrs = [`thread="${sanitizeAttr(threadId)}"`];
  if (role) attrs.push(`role="${sanitizeAttr(role)}"`);
  const lines = [
    `[AGY_CODEX:BIND ${attrs.join(" ")}]`,
    taskText
      ? `已将 Codex 对话 \`${threadId}\`${role ? `（职责：${role}）` : ""} 加入本对话工作池并进入指挥模式。任务：${taskText}`
      : `已将 Codex 对话 \`${threadId}\`${role ? `（职责：${role}）` : ""} 加入本对话工作池并进入指挥模式。简短确认即可，等我下达具体任务。`,
  ];

  setBusy(true);
  try {
    const sendRes = await app.sendMessage({
      role: "user",
      content: [{ type: "text", text: lines.join("\n") }],
    });
    if (sendRes?.isError) {
      showToast("宿主拒绝发送绑定消息，请重试", "error");
    } else {
      el<HTMLInputElement>("input-thread").value = "";
      el<HTMLInputElement>("input-role").value = "";
      el<HTMLTextAreaElement>("input-task").value = "";
      showToast("已绑定到当前对话工作池并进入指挥模式！", "success");
      window.setTimeout(refreshState, 900);
    }
  } catch (err) {
    showToast(`绑定失败: ${(err as Error).message}`, "error");
  } finally {
    setBusy(false);
  }
}

async function handleEnterCommander() {
  if (!canMessage) {
    showToast("请从具体对话右侧 `+` 面板打开以开启当前对话指挥模式", "error");
    return;
  }
  const threadId = el<HTMLInputElement>("input-thread").value.trim();
  if (threadId) {
    await handleBindThread(true);
    return;
  }
  const taskText = el<HTMLTextAreaElement>("input-task").value.trim();
  const lines = [
    `[AGY_CODEX:ENTER]`,
    taskText ? `进入 Codex 指挥模式。任务：${taskText}` : `进入 Codex 指挥模式，简短确认当前工作池即可。`,
  ];
  setBusy(true);
  try {
    const sendRes = await app.sendMessage({
      role: "user",
      content: [{ type: "text", text: lines.join("\n") }],
    });
    if (sendRes?.isError) {
      showToast("宿主拒绝发送启动消息，请重试", "error");
    } else {
      el<HTMLTextAreaElement>("input-task").value = "";
      showToast("已开启 Codex 指挥模式！", "success");
      window.setTimeout(refreshState, 900);
    }
  } catch (err) {
    showToast(`启动失败: ${(err as Error).message}`, "error");
  } finally {
    setBusy(false);
  }
}

async function handleExitCommander() {
  if (!canMessage) {
    showToast("当前视图没有绑定对话，无法发送退出消息", "error");
    return;
  }
  setBusy(true);
  try {
    const sendRes = await app.sendMessage({
      role: "user",
      content: [{ type: "text", text: "[AGY_CODEX:EXIT]\n退出指挥模式。" }],
    });
    if (sendRes?.isError) {
      showToast("退出消息被拒绝", "error");
    } else {
      showToast("已退出指挥模式（工作池已保留）", "success");
      window.setTimeout(refreshState, 900);
    }
  } catch (err) {
    showToast(`退出失败: ${(err as Error).message}`, "error");
  } finally {
    setBusy(false);
  }
}

function confirmClear(button: HTMLButtonElement) {
  if (button.dataset.confirm === "yes") {
    delete button.dataset.confirm;
    return true;
  }
  const original = button.textContent;
  button.dataset.confirm = "yes";
  button.textContent = "再次点击确认删除";
  window.setTimeout(() => {
    delete button.dataset.confirm;
    button.textContent = original;
  }, 4000);
  return false;
}

function wireEvents() {
  el<HTMLButtonElement>("btn-bind").addEventListener("click", () => handleBindThread());
  el<HTMLButtonElement>("btn-enter").addEventListener("click", handleEnterCommander);
  el<HTMLButtonElement>("btn-exit").addEventListener("click", handleExitCommander);
  el<HTMLButtonElement>("btn-refresh").addEventListener("click", refreshState);

  el<HTMLButtonElement>("btn-clear-history").addEventListener("click", async () => {
    if (!confirmClear(el<HTMLButtonElement>("btn-clear-history"))) return;
    try {
      const res = await app.callServerTool({ name: "app_clear_history", arguments: {} });
      if (!res.isError && res.structuredContent) {
        applyIncomingState(res.structuredContent as UiState);
        showToast("已清空收发记录", "info");
      } else {
        showToast("记录清空未完成，请刷新并检查文件权限", "error");
      }
    } catch (err) {
      showToast(`清空失败: ${(err as Error).message}`, "error");
    }
  });

  document.body.addEventListener("click", async (evt) => {
    const target = evt.target as HTMLElement | null;
    if (!target) return;

    const removeBtn = target.closest<HTMLButtonElement>("[data-remove-worker]");
    if (removeBtn && removeBtn.dataset.removeWorker && removeBtn.dataset.convId) {
      try {
        const res = await app.callServerTool({
          name: "app_remove_worker",
          arguments: {
            conversationId: removeBtn.dataset.convId,
            threadId: removeBtn.dataset.removeWorker,
          },
        });
        if (!res.isError && res.structuredContent) {
          applyIncomingState(res.structuredContent as UiState);
          showToast("已移出工作池，停止向该线程派发新任务", "info");
        } else {
          showToast("工作池已变化，请刷新后重试", "error");
        }
      } catch (err) {
        showToast(`移出失败: ${(err as Error).message}`, "error");
      }
      return;
    }

    const clearBtn = target.closest<HTMLButtonElement>("[data-clear-session]");
    if (clearBtn && clearBtn.dataset.clearSession) {
      if (!confirmClear(clearBtn)) return;
      try {
        const res = await app.callServerTool({
          name: "app_clear_session",
          arguments: { conversationId: clearBtn.dataset.clearSession },
        });
        if (!res.isError && res.structuredContent) {
          applyIncomingState(res.structuredContent as UiState);
          showToast("已清理该对话工作池及本地邮箱", "info");
        } else {
          showToast("清理未完成，请刷新并检查文件权限", "error");
        }
      } catch (err) {
        showToast(`清理失败: ${(err as Error).message}`, "error");
      }
    }
  });
}

app.ontoolinput = ({ arguments: args }) => {
  if (args && typeof args === "object" && "threadId" in args && typeof args.threadId === "string") {
    el<HTMLInputElement>("input-thread").value = args.threadId;
  }
};

app.ontoolresult = (result) => {
  if (result && result.structuredContent) {
    applyIncomingState(result.structuredContent as UiState);
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function bootstrap() {
  wireEvents();
  await app.connect();

  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

  const caps = app.getHostCapabilities();
  canMessage = Boolean(caps?.message);
  render();
  await refreshState();
}

bootstrap().catch((err) => {
  console.error("agy-codex UI init error:", err);
  showToast(`初始化失败: ${err.message}`, "error");
});
