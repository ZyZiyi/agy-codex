#!/usr/bin/env node
/**
 * commander-hook.mjs — PreInvocation lifecycle hook for persistent,
 * per-conversation explicit Codex worker pools with minimal token overhead.
 *
 * - Bindings append to the conversation's isolated worker pool.
 * - Normal turns & same-turn tool steps inject 0 tokens.
 * - Pool additions/removals from the UI panel inject a 1-2 line delta on the next turn.
 * - Cleanup requires a readable list of conversation databases.
 */

import fs from "node:fs";
import crypto from "node:crypto";
import {
  resolveDataDir,
  isUuid,
  loadSessions,
  saveSessions,
  normalizeWorkersList,
  getSessionWorkers,
  getConversationMailboxDir,
  computePoolFingerprint,
  pruneDeletedConversations,
} from "./shared.mjs";
import { getThreadInfo } from "./codex-state.mjs";

const UUID_LIST_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:,[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})*$/i;

const ANCHOR_EVERY_N_TURNS = 14;

function parseKeyValuePairs(str) {
  const result = {};
  const re = /(\w+)=(?:"([^"]*)"|'([^']*)'|([^\s\]]+))/g;
  let m;
  while ((m = re.exec(str)) !== null) {
    result[m[1]] = m[2] ?? m[3] ?? m[4] ?? "";
  }
  return result;
}

function decodeBase64UrlJson(encoded) {
  try {
    const normalized = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
    const jsonStr = Buffer.from(normalized + pad, "base64").toString("utf8");
    return JSON.parse(jsonStr);
  } catch {
    return null;
  }
}

function isExitCommand(text, isActive) {
  if (!text) return false;
  if (/^\s*\[AGY_CODEX:EXIT\]/i.test(text)) return true;
  if (!isActive) return false;
  const trimmed = text.trim();
  const exitPatterns = [
    /^(请)?(退出|结束|关闭|停止|解除)\s*(codex\s*)?(多兵团)?(指挥|commander)(模式)?[。！!.\s]*$/i,
    /^(请)?(退出|结束|关闭|解除)\s*(codex\s*)?(多兵团)?指挥模式[，,并]/i,
    /^(please\s+)?(exit|stop|leave|disable)\s+(codex\s+)?commander\s*mode\b/i,
  ];
  return exitPatterns.some((re) => re.test(trimmed));
}

function parseEnterCommand(text) {
  if (!text) return null;

  // 1. Multi-worker marker (backward compatible)
  const multiMatch = text.match(/^\s*\[AGY_CODEX:ENTER_MULTI\s+([^\]]+)\]/i);
  if (multiMatch) {
    const kv = parseKeyValuePairs(multiMatch[1]);
    if (kv.workers) {
      const parsed = decodeBase64UrlJson(kv.workers);
      const workers = normalizeWorkersList(parsed);
      if (!workers.length) return null;
      return { workers, append: true, source: "ui-multi" };
    }
  }

  // 2. Single-thread bind/enter marker OR bare enter marker
  const markerMatch = text.match(/^\s*\[AGY_CODEX:(?:ENTER|BIND)(?:\s+([^\]]+))?\]/i);
  if (markerMatch) {
    const kv = markerMatch[1] ? parseKeyValuePairs(markerMatch[1]) : {};
    if (kv.thread) {
      if (!isUuid(kv.thread)) return null;
      const workers = normalizeWorkersList([
        {
          threadId: kv.thread.trim(),
          label: (kv.label || "").trim(),
          title: (kv.title || "").trim(),
          role: (kv.role || "").trim(),
          workdir: (kv.workdir || "").trim(),
        },
      ]);
      return { workers, append: true, source: "ui-bind" };
    }
    return { workers: [], append: true, resume: true, source: "ui-enter" };
  }

  // 3. Slash shortcut: `/codex-bridge <uuid[,uuid2,...]>` OR bare/task resume `/codex-bridge [任务文本]`
  const trimmed = text.trim();
  if (/^\/codex-bridge(?:\s|$)/i.test(trimmed)) {
    const rest = trimmed.replace(/^\/codex-bridge\s*/i, "");
    const firstToken = rest.split(/\s+/)[0] || "";
    if (firstToken && UUID_LIST_RE.test(firstToken)) {
      const ids = firstToken
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const workers = normalizeWorkersList(ids);
      return { workers, append: true, source: "slash-uuids" };
    }
    return { workers: [], append: true, resume: true, source: "slash-resume" };
  }

  return null;
}

function formatWorkerLine(w, idx) {
  const displayName = w.title || w.label || w.alias || w.threadId.slice(0, 8);
  const meta = [
    w.role ? `职责:${w.role}` : "",
    w.workdir ? `目录:${w.workdir}` : "",
    w.lastSummary ? `近期:${w.lastSummary}` : "",
  ]
    .filter(Boolean)
    .join(" | ");
  return `  ${idx + 1}. 「${displayName}」 id=${w.threadId}${meta ? ` (${meta})` : ""}`;
}

function buildCompactDirective(session, mode = "active") {
  const workers = getSessionWorkers(session);
  const convId = session.conversationId || "";
  const isEmpty = workers.length === 0;

  const header =
    mode === "enter"
      ? `[Codex 指挥模式已激活]`
      : `[Codex 指挥模式生效中]`;

  const poolLines = isEmpty
    ? [`- 工作池为空：请提醒用户在右侧「agy-codex」绑定 Codex 对话后再派单（当前保持指挥模式，勿代写业务代码）。`]
    : [
        `- 工作池（仅可向池内已绑定线程派单，按名称/目录/职责精准分配，勿乱派）：`,
        ...workers.map(formatWorkerLine),
      ];

  return [
    `${header} conversationId=${convId}`,
    ...poolLines,
    `- 分工：你负责拆单/审查/验收，Codex 负责改代码与执行命令；未退出前勿越权代写业务代码。多任务改同一仓库时必须写清独占文件边界。`,
    `- 派单与自动回传：用 \`codex_send\` 或 \`codex_dispatch_many\`（传 \`conversationId\`），随后立即用 \`run_command\`（\`WaitMsBeforeAsync:500\`, \`NotificationTimeoutSeconds:600\`）启动返回的 \`waitCommand\` 并结束本轮等待唤醒。600s 提醒时勿杀进程，用 \`codex_status\` 检查是否在等桌面端审批。`,
  ].join("\n");
}

function buildPoolDeltaDirective(session, removedNotices = []) {
  const workers = getSessionWorkers(session);
  const parts = [];
  if (removedNotices.length > 0) {
    const names = removedNotices.map((r) => `「${r.name}」(${r.threadId.slice(0, 8)})`).join("、");
    parts.push(`已移出：${names}（禁止再派单）`);
  }
  if (workers.length === 0) {
    parts.push(`当前工作池为空，请提醒用户先在 agy-codex 绑定对话。`);
  } else {
    const list = workers
      .map((w) => {
        const name = w.title || w.label || w.alias || w.threadId.slice(0, 8);
        const extra = [w.role, w.workdir].filter(Boolean).join("|");
        return `「${name}」(${w.threadId}${extra ? `, ${extra}` : ""})`;
      })
      .join("；");
    parts.push(`当前可用工作池：${list}`);
  }
  return `[Codex 工作池已更新] ${parts.join("｜")}`;
}

function buildShortAnchorDirective(session) {
  const workers = getSessionWorkers(session);
  const summary = workers.length
    ? workers
        .map((w) => `「${w.title || w.label || w.alias}」(${w.threadId.slice(0, 8)}${w.role ? `/${w.role}` : ""})`)
        .join("、")
    : "空工作池（待用户绑定）";
  return `[Codex 指挥模式] conv=${session.conversationId || ""}｜池：${summary}｜继续由 Codex 执行、你负责拆单与验收。`;
}

async function mergeWorkersWithDesktopInfo(existingWorkers, incomingWorkers) {
  const merged = [...existingWorkers];
  for (const raw of incomingWorkers) {
    const tid = raw.threadId;
    if (!tid) continue;
    let info = null;
    try {
      info = await getThreadInfo(tid);
    } catch {
      info = null;
    }
    const idx = merged.findIndex((w) => w.threadId === tid);
    const prev = idx >= 0 ? merged[idx] : {};
    const title = (info?.title || raw.title || prev.title || "").trim();
    const label = (raw.label || prev.label || "").trim();
    const workdir = (raw.workdir || info?.cwd || prev.workdir || "").trim();
    const role = (raw.role || prev.role || "").trim();
    const alias = (label || title || raw.alias || prev.alias || `worker-${merged.length + 1}`).trim();
    const entry = {
      threadId: tid,
      alias,
      label,
      title,
      role,
      workdir,
      lastSummary: prev.lastSummary || "",
    };
    if (idx >= 0) {
      merged[idx] = entry;
    } else {
      merged.push(entry);
    }
  }
  return merged;
}

async function main() {
  const raw = fs.readFileSync(0, "utf8").trim();
  if (!raw) {
    process.stdout.write("{}");
    return;
  }
  const input = JSON.parse(raw);
  const conversationId = input.conversationId;
  if (!isUuid(conversationId) || conversationId !== conversationId.trim()) {
    process.stdout.write("{}");
    return;
  }

  const dataDir = resolveDataDir();
  try {
    pruneDeletedConversations(dataDir, { protectConversationId: conversationId });
  } catch {
    // non-fatal
  }

  const sessions = loadSessions(dataDir);
  const existing = sessions[conversationId] || null;
  const lastUserInput = String(input.lastUserInput || "");
  const defaultMailboxDir = getConversationMailboxDir(dataDir, conversationId);

  const curSteps =
    typeof input.initialNumSteps === "number" && Number.isFinite(input.initialNumSteps)
      ? input.initialNumSteps
      : null;
  const turnHash = crypto.createHash("sha1").update(lastUserInput).digest("hex").slice(0, 12);
  const prevSteps =
    typeof existing?.lastInitialNumSteps === "number" ? existing.lastInitialNumSteps : null;
  const compacted = prevSteps !== null && curSteps !== null && curSteps < prevSteps;

  // 1. Check EXIT (preserve worker pool; deduplicate within same user turn)
  if (isExitCommand(lastUserInput, Boolean(existing && existing.active))) {
    if (existing && !existing.active && existing.lastExitedInputHash === turnHash) {
      process.stdout.write("{}");
      return;
    }
    if (existing && existing.active) {
      sessions[conversationId] = {
        ...existing,
        active: false,
        conversationId,
        lastExitedInputHash: turnHash,
        lastEnterInputHash: null,
        lastUserInputHash: turnHash,
        lastInitialNumSteps: curSteps,
        exitedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      saveSessions(dataDir, sessions);
    }
    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage:
                "[Codex 指挥模式已退出] 当前对话已解除锁定（工作池已保留），恢复普通模式。请简短确认。",
            },
          },
        ],
      })
    );
    return;
  }

  // 2. Check ENTER / BIND / slash command (always append to existing pool)
  const enter = parseEnterCommand(lastUserInput);
  if (enter) {
    if (existing && existing.active && !compacted && existing.lastEnterInputHash === turnHash) {
      if (prevSteps !== curSteps) {
        existing.lastInitialNumSteps = curSteps;
        saveSessions(dataDir, sessions);
      }
      process.stdout.write("{}");
      return;
    }

    const prevWorkers = existing ? getSessionWorkers(existing) : [];
    const resolvedWorkers = await mergeWorkersWithDesktopInfo(prevWorkers, enter.workers || []);
    const fp = computePoolFingerprint(resolvedWorkers);
    const first = resolvedWorkers[0] || null;
    const now = new Date().toISOString();

    const nextSession = {
      ...(existing || {}),
      active: true,
      conversationId,
      workers: resolvedWorkers,
      codexThreadId: first ? first.threadId : "",
      codexWorkdir: first ? first.workdir || "" : "",
      label: first ? first.label || first.title || "" : "",
      mailboxDir: defaultMailboxDir,
      activatedAt: existing?.activatedAt || now,
      updatedAt: now,
      lastEnterInputHash: turnHash,
      lastExitedInputHash: null,
      lastUserInputHash: turnHash,
      lastInitialNumSteps: curSteps,
      lastInjectedPoolFingerprint: fp,
      pendingRemovedNotices: [],
      turnsSinceAnyInject: 0,
    };
    sessions[conversationId] = nextSession;
    saveSessions(dataDir, sessions);

    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: buildCompactDirective(nextSession, "enter"),
            },
          },
        ],
      })
    );
    return;
  }

  // 3. Persistent lock on subsequent turns (0 tokens on same-turn tool steps & unchanged turns)
  if (existing && existing.active) {
    existing.lastEnterInputHash = null;
    existing.lastExitedInputHash = null;
    existing.mailboxDir = defaultMailboxDir;

    const currentWorkers = getSessionWorkers(existing);
    const currentFp = computePoolFingerprint(currentWorkers);
    const pendingRemoved = Array.isArray(existing.pendingRemovedNotices)
      ? existing.pendingRemovedNotices
      : [];
    const poolChanged =
      pendingRemoved.length > 0 ||
      (existing.lastInjectedPoolFingerprint && existing.lastInjectedPoolFingerprint !== currentFp);

    // Context was compacted (/compact): re-inject compact directive once
    if (compacted) {
      existing.lastUserInputHash = turnHash;
      existing.lastInitialNumSteps = curSteps;
      existing.lastInjectedPoolFingerprint = currentFp;
      existing.pendingRemovedNotices = [];
      existing.turnsSinceAnyInject = 0;
      sessions[conversationId] = existing;
      saveSessions(dataDir, sessions);
      process.stdout.write(
        JSON.stringify({
          injectSteps: [
            {
              systemMessage: {
                systemMessage: buildCompactDirective(existing, "active"),
              },
            },
          ],
        })
      );
      return;
    }

    // Same user turn (tool call steps / background wakeups): 0 tokens unless pool was edited mid-turn
    if (existing.lastUserInputHash === turnHash && !poolChanged) {
      if (prevSteps !== curSteps) {
        existing.lastInitialNumSteps = curSteps;
        saveSessions(dataDir, sessions);
      }
      process.stdout.write("{}");
      return;
    }

    existing.lastUserInputHash = turnHash;
    existing.lastInitialNumSteps = curSteps;

    // Pool changed via UI panel (added/removed worker): inject 1-line delta only
    if (poolChanged) {
      existing.lastInjectedPoolFingerprint = currentFp;
      existing.pendingRemovedNotices = [];
      existing.turnsSinceAnyInject = 0;
      sessions[conversationId] = existing;
      saveSessions(dataDir, sessions);
      process.stdout.write(
        JSON.stringify({
          injectSteps: [
            {
              systemMessage: {
                systemMessage: buildPoolDeltaDirective(existing, pendingRemoved),
              },
            },
          ],
        })
      );
      return;
    }

    const turnsSince = (Number(existing.turnsSinceAnyInject) || 0) + 1;
    if (turnsSince >= ANCHOR_EVERY_N_TURNS) {
      existing.turnsSinceAnyInject = 0;
      sessions[conversationId] = existing;
      saveSessions(dataDir, sessions);
      process.stdout.write(
        JSON.stringify({
          injectSteps: [
            {
              systemMessage: {
                systemMessage: buildShortAnchorDirective(existing),
              },
            },
          ],
        })
      );
      return;
    }

    // Normal subsequent turn: 0 extra tokens
    existing.turnsSinceAnyInject = turnsSince;
    sessions[conversationId] = existing;
    saveSessions(dataDir, sessions);
    process.stdout.write("{}");
    return;
  }

  // 4. Normal conversation
  process.stdout.write("{}");
}

main().catch(() => {
  process.stdout.write("{}");
});
