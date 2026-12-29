#!/usr/bin/env node
/**
 * codex-bridge.mjs — Reusable, event-driven bidirectional bridge CLI
 * supporting both single-thread and multi-thread (1-to-N) Codex Desktop orchestration.
 *
 * EVENT-DRIVEN + LOW-FREQUENCY LOCAL SAFETY NET:
 *   - No busy polling or sleep loops.
 *   - `wait` listens simultaneously on:
 *       1) Direct local HTTP push (http.createServer on 127.0.0.1:0)
 *       2) OS filesystem change notifications (N x fs.watch on inbox dirs)
 *       3) Read-only Codex Desktop turn-state watcher (fs.watch on ~/.codex
 *          thread_history DB + startup reconcile + low-frequency local safety-net
 *          timer, default 15s, 0 disables — process-internal, zero token cost)
 *   - Multi-thread modes:
 *       --mode any (default): wake immediately as soon as ANY watched thread replies
 *       --mode all: wait passively until EVERY watched thread replies
 */

import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { receiveReply } from "./reply-http.mjs";
import {
  resolveDataDir,
  buildWaitCommand,
  isUuid,
  readJsonSafe,
  atomicWriteJson,
  appendJsonl,
  trimJsonlFile,
  readRecentJsonl,
  readRecentAllHistories,
  nowStamp,
  makeMessageId,
  sanitizeSlot,
  ensureMailboxDirs,
  resolveCodexBin,
  getCodexVersion,
  getStatePaths,
  getConversationMailboxDir,
  loadSessions,
  sendViaCodexQueue,
  updateWorkerSummary,
} from "./shared.mjs";
import {
  getCodexHome,
  getThreadHistoryDbName,
  checkSchema,
  findTurnForMessage,
  getFinalAgentText,
  getLastTurn,
  getQueuedCount,
  isTerminalStatus,
} from "./codex-state.mjs";

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function readMessageBody(flags) {
  if (typeof flags.file === "string") {
    return fs.readFileSync(flags.file, "utf8");
  }
  if (flags.stdin === true) {
    return fs.readFileSync(0, "utf8");
  }
  if (typeof flags.message === "string") {
    return flags.message;
  }
  if (typeof flags.m === "string") {
    return flags.m;
  }
  throw new Error("缺少消息内容：请传入 --message <文本>、--file <路径> 或 --stdin。");
}

function resolveMailboxDir(flags, dataDir) {
  if (typeof flags["mailbox-dir"] === "string" && flags["mailbox-dir"].trim()) {
    return path.resolve(flags["mailbox-dir"].trim());
  }
  return getConversationMailboxDir(dataDir, flags["conversation-id"] || flags.thread || "default");
}

function parseCsvList(value) {
  if (typeof value !== "string" || !value.trim()) return [];
  return Array.from(
    new Set(
      value
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    )
  );
}

function getListenerFilePath(mailboxDir, threadId) {
  return path.join(mailboxDir, `listener-${sanitizeSlot(threadId)}.json`);
}

function httpPostUrl(urlStr, token, payload, timeoutMs = 400) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(urlStr);
      if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1" || !parsed.port ||
          parsed.username || parsed.password || parsed.pathname !== "/reply") {
        throw new Error("仅允许推送至本机 127.0.0.1 的回复接口");
      }
    } catch (err) {
      reject(err);
      return;
    }
    const bodyStr = JSON.stringify(payload);
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method: "POST",
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": Buffer.byteLength(bodyStr),
          "x-bridge-token": token || "",
        },
        timeout: timeoutMs,
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve({ statusCode: res.statusCode, body: data });
          } else {
            reject(new Error(`HTTP ${res.statusCode}: ${data}`));
          }
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error("HTTP push timeout")));
    req.on("error", reject);
    req.write(bodyStr);
    req.end();
  });
}

async function cmdSend(flags) {
  const threadId = typeof flags.thread === "string" ? flags.thread.trim() : "";
  if (!threadId) throw new Error("send 命令必须指定 --thread <THREAD_ID>");
  const conversationId = flags["conversation-id"];
  if (!isUuid(conversationId)) throw new Error("send 必须指定 --conversation-id <UUID>");
  const body = readMessageBody(flags);
  const mailboxDir = typeof flags["mailbox-dir"] === "string" && flags["mailbox-dir"].trim()
    ? path.resolve(flags["mailbox-dir"].trim())
    : "";
  const dataDir = resolveDataDir(flags["data-dir"]);
  const result = await sendViaCodexQueue({
    threadId,
    conversationId,
    alias: typeof flags.alias === "string" ? flags.alias.trim() : "",
    message: body,
    type: typeof flags.type === "string" ? flags.type : "task",
    resume: !flags["no-resume"],
    codexWorkdir: typeof flags["codex-cwd"] === "string" ? flags["codex-cwd"] : "",
    mailboxDir,
    dataDir,
    raw: flags.raw === true,
  });
  if (!result.ok) {
    console.error(JSON.stringify(result, null, 2));
    process.exit(result.exitCode || 1);
  }
  console.log(JSON.stringify(result, null, 2));
}

async function cmdReply(flags) {
  const threadId = typeof flags.thread === "string" ? flags.thread.trim() : "default";
  const alias = typeof flags.alias === "string" ? flags.alias.trim() : null;
  const body = readMessageBody(flags);
  const dataDir = resolveDataDir(flags["data-dir"]);
  const mailboxDir = resolveMailboxDir(flags, dataDir);
  const status = typeof flags.status === "string" ? flags.status : "done";
  const inReplyTo = typeof flags["in-reply-to"] === "string" ? flags["in-reply-to"] : null;
  const forceMailbox = flags["force-mailbox"] === true;
  const id = makeMessageId("codex");

  const message = {
    id,
    timestamp: new Date().toISOString(),
    direction: "codex->agy",
    from: "codex",
    to: "antigravity",
    threadId,
    alias,
    status,
    inReplyTo,
    ...(isUuid(flags["conversation-id"]) ? { conversationId: flags["conversation-id"] } : {}),
    mailboxDir,
    body,
  };

  let deliveredVia = null;
  const errors = [];

  // Transport 1: Direct HTTP push to active `wait` listener
  if (!forceMailbox) {
    const listenerPath = getListenerFilePath(mailboxDir, threadId);
    const listener = readJsonSafe(listenerPath, null);
    if (listener && listener.port && listener.token) {
      try {
        await httpPostUrl(`http://127.0.0.1:${listener.port}/reply`, listener.token, message, 350);
        deliveredVia = "http-push-wait";
      } catch (err) {
        errors.push(`wait-http: ${err.message}`);
      }
    }
  }

  // Transport 2: Direct HTTP push to MCP Server host bridge
  if (!deliveredVia && !forceMailbox) {
    const explicitUrl = typeof flags["http-url"] === "string" ? flags["http-url"] : "";
    const explicitToken = typeof flags["http-token"] === "string" ? flags["http-token"] : "";
    const candidates = [];
    if (explicitUrl && explicitToken) {
      candidates.push({ url: explicitUrl, token: explicitToken, label: "mcp-http-explicit" });
    }
    const { httpBridgePath } = getStatePaths(dataDir);
    const bridge = readJsonSafe(httpBridgePath, null);
    if (bridge && bridge.port && bridge.token) {
      const discoveredUrl = `http://127.0.0.1:${bridge.port}/reply`;
      if (!candidates.some((c) => c.url === discoveredUrl && c.token === bridge.token)) {
        candidates.push({ url: discoveredUrl, token: bridge.token, label: "mcp-http-bridge" });
      }
    }
    for (const c of candidates) {
      try {
        await httpPostUrl(c.url, c.token, message, 400);
        deliveredVia = "http-push-mcp-bridge";
        break;
      } catch (err) {
        errors.push(`${c.label}: ${err.message}`);
      }
    }
  }

  // Transport 3: Atomic file drop into mailbox (triggers OS kernel ReadDirectoryChangesW)
  if (!deliveredVia) {
    const { inboxDir } = ensureMailboxDirs(mailboxDir, threadId);
    const fileName = `${nowStamp()}-${id}.json`;
    atomicWriteJson(path.join(inboxDir, fileName), message);
    deliveredVia = "fs-event-mailbox";
  }

  // The HTTP receiver already records successful deliveries.
  if (deliveredVia === "fs-event-mailbox") {
    try {
      const historyFile = path.join(mailboxDir, "history.jsonl");
      appendJsonl(historyFile, { ...message, deliveredVia });
      trimJsonlFile(historyFile, 120);
    } catch {
      // The message was delivered even if history is unavailable.
    }
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        id,
        threadId,
        alias,
        inReplyTo,
        status,
        deliveredVia,
        ...(errors.length ? { fallbackReasons: errors } : {}),
      },
      null,
      2
    )
  );
}

function matchesReplyFilter(msg, replySet) {
  if (!replySet) return true;
  if (!msg?.inReplyTo) return false;
  return replySet.has(msg.inReplyTo);
}

function tryConsumeMatchingFile(inboxDir, consumedDir, replySet) {
  if (!fs.existsSync(inboxDir)) return null;
  const files = fs
    .readdirSync(inboxDir)
    .filter((f) => f.endsWith(".json") && !f.startsWith(".tmp-"))
    .sort();

  for (const file of files) {
    const fullPath = path.join(inboxDir, file);
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(fullPath, "utf8"));
    } catch {
      continue;
    }
    if (parsed?.threadId !== path.basename(inboxDir) || !matchesReplyFilter(parsed, replySet)) {
      continue;
    }
    const dest = path.join(consumedDir, file);
    try {
      fs.renameSync(fullPath, dest);
    } catch {
      continue;
    }
    return { message: parsed, transport: "fs-event-mailbox", archivedPath: dest };
  }
  return null;
}

function parseStatusFromText(text, turnStatus) {
  if (turnStatus === "failed" || turnStatus === "interrupted") return turnStatus;
  if (typeof text === "string" && text.trim()) {
    const head = text.split(/\r?\n/).slice(0, 6).join("\n");
    const m = head.match(/^\s*STATUS:\s*(done|need_input|blocked|progress)\b/im);
    if (m) {
      return m[1].toLowerCase();
    }
  }
  return "done";
}

function formatErrorBody(errorJson, fallbackText = "") {
  if (fallbackText && fallbackText.trim()) return fallbackText;
  if (!errorJson) return "(Codex 回合已结束但没有最终回复)";
  try {
    const parsed = JSON.parse(errorJson);
    if (typeof parsed?.message === "string" && parsed.message.trim()) {
      const code = parsed.codex_error_info || parsed.code || "";
      return code ? `[${code}] ${parsed.message}` : parsed.message;
    }
  } catch {
    // ignore
  }
  return String(errorJson);
}

function truncateLongReply(msg, mailboxDir, maxInlineChars) {
  if (!msg || typeof msg.body !== "string") return msg;
  if (!maxInlineChars || maxInlineChars <= 0 || msg.body.length <= maxInlineChars) return msg;
  const baseName = makeMessageId("reply");
  const repliesDir = path.join(mailboxDir, "replies");
  fs.mkdirSync(repliesDir, { recursive: true, mode: 0o700 });
  const fullReplyPath = path.join(repliesDir, `${baseName}.md`);
  try {
    fs.writeFileSync(fullReplyPath, msg.body, { mode: 0o600, flag: "wx" });
  } catch {
    return msg;
  }
  const truncatedBody = `${msg.body.slice(0, maxInlineChars)}\n…[已截断，完整内容见 fullReplyPath]`;
  return {
    ...msg,
    body: truncatedBody,
    fullReplyPath,
    originalLength: msg.body.length,
  };
}

function consumeLateRepliesForIds(inboxDir, consumedDir, handledIds) {
  if (!handledIds || handledIds.size === 0) return;
  let files = [];
  try {
    files = fs
      .readdirSync(inboxDir)
      .filter((f) => f.endsWith(".json") && !f.startsWith(".tmp-"));
  } catch {
    return;
  }
  for (const file of files) {
    const fullPath = path.join(inboxDir, file);
    try {
      const parsed = JSON.parse(fs.readFileSync(fullPath, "utf8"));
      if (parsed?.inReplyTo && handledIds.has(parsed.inReplyTo)) {
        fs.renameSync(fullPath, path.join(consumedDir, file));
      }
    } catch {
      // ignore
    }
  }
}

function cmdWait(flags) {
  const multiThreads = parseCsvList(flags.threads);
  const singleThread = typeof flags.thread === "string" ? flags.thread.trim() : "";
  const threadIds =
    multiThreads.length > 0 ? multiThreads : [singleThread || "default"];
  const isMulti = multiThreads.length > 1 || flags.mode === "all" || flags.mode === "any";
  const mode = flags.mode === "all" ? "all" : "any";
  const explicitDataDir = typeof flags["data-dir"] === "string" && flags["data-dir"].trim()
    ? flags["data-dir"].trim()
    : "";
  const dataDir = resolveDataDir(explicitDataDir);
  const mailboxDir = resolveMailboxDir(flags, dataDir);
  const replySet = new Set(parseCsvList(flags["in-reply-to"]));
  const timeoutSec = flags["timeout-sec"] ? Number(flags["timeout-sec"]) : 0;
  const reconcileSec =
    flags["reconcile-sec"] !== undefined && flags["reconcile-sec"] !== true
      ? Number(flags["reconcile-sec"])
      : 15;
  const maxInlineChars =
    flags["max-inline-chars"] !== undefined && flags["max-inline-chars"] !== true
      ? Number(flags["max-inline-chars"])
      : 3000;

  const slotInfoByThread = new Map();
  for (const tid of threadIds) {
    const dirs = ensureMailboxDirs(mailboxDir, tid);
    const listenerPath = getListenerFilePath(mailboxDir, tid);
    slotInfoByThread.set(tid, { threadId: tid, ...dirs, listenerPath });
  }

  const receivedByThread = new Map();
  const receivedList = [];
  const progressUpdates = [];
  const handledInReplyTo = new Set();
  const synthScheduled = new Set();
  const synthTimers = new Set();
  const token = crypto.randomBytes(16).toString("hex");
  let settled = false;
  const watchers = [];
  let codexWatcher = null;
  let codexDebounceTimer = null;
  let reconcileTimer = null;
  let reconcileInFlight = false;
  let reconcilePendingRerun = false;
  let sqliteWarned = false;
  let startupDiagDone = false;
  let server = null;
  let expiryTimer = null;

  // Build history lookup for alias & default pending msgId mapping (scoped to conversation mailbox)
  const historyPath = path.join(mailboxDir, "history.jsonl");
  const convIdFromMailbox = path.basename(mailboxDir);
  const recentHistory = readRecentJsonl(historyPath, 150);
  const dispatchById = new Map();
  const latestDispatchByThread = new Map();
  for (const rec of recentHistory) {
    if (!rec || rec.direction !== "agy->codex" || (rec.exitCode != null && rec.exitCode !== 0)) continue;
    if (rec.id) dispatchById.set(rec.id, rec);
    if (rec.threadId) latestDispatchByThread.set(rec.threadId, rec);
  }

  for (const [tid, info] of slotInfoByThread) {
    info.replySet = replySet.size === 0 ? null : new Set([...replySet].filter((id) =>
      !dispatchById.has(id) || dispatchById.get(id).threadId === tid
    ));
  }

  // Pending map: threadId -> string[] msgIds (populated at startup reconcile)
  const pendingByThread = new Map();
  for (const tid of threadIds) {
    pendingByThread.set(tid, []);
  }
  let pendingMapReady = false;

  async function ensurePendingMap() {
    if (pendingMapReady) return;
    pendingMapReady = true;
    if (replySet.size > 0) {
      for (const msgId of replySet) {
        const rec = dispatchById.get(msgId);
        if (rec && rec.threadId && pendingByThread.has(rec.threadId)) {
          pendingByThread.get(rec.threadId).push(msgId);
          continue;
        }
        // Probe each watched thread via read-only sqlite
        let matched = false;
        for (const tid of threadIds) {
          const hit = await findTurnForMessage(tid, msgId);
          if (hit) {
            pendingByThread.get(tid).push(msgId);
            matched = true;
            break;
          }
        }
        if (!matched && threadIds.length === 1) {
          pendingByThread.get(threadIds[0]).push(msgId);
        }
      }
    } else {
      for (const tid of threadIds) {
        const latest = latestDispatchByThread.get(tid);
        if (latest && latest.id) {
          pendingByThread.get(tid).push(latest.id);
        }
      }
    }
  }

  function remainingThreads() {
    return threadIds.filter((tid) => !receivedByThread.has(tid));
  }

  function remainingInReplyToIds() {
    if (replySet.size === 0) return [];
    return Array.from(replySet).filter((id) => !handledInReplyTo.has(id));
  }

  function isDone() {
    if (mode === "all") {
      return receivedByThread.size >= threadIds.length;
    }
    return receivedList.length >= 1;
  }

  function cleanupListeners() {
    for (const info of slotInfoByThread.values()) {
      try {
        const cur = readJsonSafe(info.listenerPath, null);
        if (cur && cur.pid === process.pid) {
          fs.unlinkSync(info.listenerPath);
        }
      } catch {
        // ignore
      }
    }
  }

  function writeBackHistory(items) {
    try {
      const existing = readRecentJsonl(historyPath, 150);
      const existingIds = new Set(
        existing.map((r) => (r && r.id ? String(r.id) : "")).filter(Boolean)
      );
      let wrote = false;
      for (const item of items) {
        const msg = item.message;
        if (!msg || !msg.id || existingIds.has(msg.id)) continue;
        appendJsonl(historyPath, {
          ...msg,
          conversationId: convIdFromMailbox,
          deliveredVia: item.transport,
          recordedBy: "wait",
        });
        existingIds.add(msg.id);
        wrote = true;
        if (msg.threadId && msg.body) {
          updateWorkerSummary(
            dataDir,
            convIdFromMailbox,
            msg.threadId,
            `[${msg.status || "done"}] ${String(msg.body).replace(/\s+/g, " ").slice(0, 56)}`
          );
        }
      }
      if (wrote) {
        trimJsonlFile(historyPath, 120);
      }
    } catch {
      // ignore history write failures
    }
  }

  function finish(exitCode = 0) {
    if (settled) return;
    settled = true;
    if (expiryTimer) clearTimeout(expiryTimer);
    if (codexDebounceTimer) clearTimeout(codexDebounceTimer);
    if (reconcileTimer) clearInterval(reconcileTimer);
    for (const t of synthTimers) clearTimeout(t);
    synthTimers.clear();
    for (const w of watchers) {
      try {
        w.close();
      } catch {}
    }
    if (codexWatcher) {
      try {
        codexWatcher.close();
      } catch {}
    }
    cleanupListeners();
    if (server) {
      try {
        server.close();
      } catch {}
    }
    if (exitCode === 0 && receivedList.length > 0) {
      // Write full replies to history.jsonl before inline truncation
      writeBackHistory(receivedList);

      const formattedList = receivedList.map((item) => ({
        ...item,
        message: truncateLongReply(item.message, mailboxDir, maxInlineChars),
      }));

      if (!isMulti && threadIds.length === 1) {
        const first = formattedList[0];
        console.log(
          JSON.stringify(
            {
              ok: true,
              transport: first.transport,
              archivedPath: first.archivedPath,
              message: first.message,
              ...(first.codexTurn ? { codexTurn: first.codexTurn } : {}),
              ...(progressUpdates.length > 0 ? { progressUpdates } : {}),
            },
            null,
            2
          )
        );
      } else {
        const rem = remainingThreads();
        const remIds = remainingInReplyToIds();
        const nextWaitCommand = rem.length ? buildWaitCommand({
          threadIds: rem, inReplyToIds: remIds, mode, mailboxDir, dataDir,
        }) : null;
        console.log(
          JSON.stringify(
            {
              ok: true,
              mode,
              watchedThreads: threadIds,
              receivedCount: formattedList.length,
              remainingThreads: rem,
              received: formattedList,
              ...(progressUpdates.length > 0 ? { progressUpdates } : {}),
              ...(nextWaitCommand ? { nextWaitCommand } : {}),
            },
            null,
            2
          )
        );
      }
    }
    process.exit(exitCode);
  }

  function recordItem(tid, item) {
    if (settled) return false;
    const msg = item?.message;
    if (msg?.status === "progress" && !isTerminalStatus(msg.turnStatus)) {
      progressUpdates.push(item);
      console.error("[codex-bridge] Progress received");
      return false;
    }
    if (msg?.inReplyTo && handledInReplyTo.has(msg.inReplyTo)) {
      const info = slotInfoByThread.get(tid);
      if (info) consumeLateRepliesForIds(info.inboxDir, info.consumedDir, handledInReplyTo);
      return false;
    }
    if (mode === "all" && receivedByThread.has(tid)) {
      return false;
    }
    if (msg?.inReplyTo) {
      handledInReplyTo.add(msg.inReplyTo);
    }
    receivedByThread.set(tid, item);
    receivedList.push(item);
    return isDone();
  }

  function scanOnceForPending() {
    for (const [tid, info] of slotInfoByThread.entries()) {
      if (mode === "all" && receivedByThread.has(tid)) continue;
      while (true) {
        const hit = tryConsumeMatchingFile(info.inboxDir, info.consumedDir, info.replySet);
        if (!hit) break;
        if (recordItem(tid, hit)) {
          return true;
        }
        // If it was non-terminal progress or already-handled late reply, keep draining
        if (hit.message?.status !== "progress" && !handledInReplyTo.has(hit.message?.inReplyTo)) {
          break;
        }
      }
    }
    return false;
  }

  function scheduleSynthesizedDelivery(tid, info, msgId, turn) {
    const key = `${tid}:${msgId}`;
    if (synthScheduled.has(key) || handledInReplyTo.has(msgId) || settled) return;
    synthScheduled.add(key);

    const timer = setTimeout(async () => {
      synthTimers.delete(timer);
      if (settled || handledInReplyTo.has(msgId)) return;
      if (mode === "all" && receivedByThread.has(tid)) return;

      // Re-scan inbox once more in case explicit reply arrived during grace window
      const exactHit = tryConsumeMatchingFile(info.inboxDir, info.consumedDir, new Set([msgId]));
      if (exactHit && exactHit.message?.status !== "progress") {
        exactHit.codexTurn = { turnId: turn.turnId, status: turn.status };
        if (recordItem(tid, exactHit)) {
          finish(0);
        }
        return;
      }
      if (exactHit && exactHit.message?.status === "progress") {
        recordItem(tid, exactHit);
      }

      const rawText = await getFinalAgentText(tid, turn.turnId, turn.finalAgentItemId);
      const status = parseStatusFromText(rawText, turn.status);
      const body =
        turn.status === "failed"
          ? formatErrorBody(turn.errorJson, rawText)
          : rawText && rawText.trim()
            ? rawText
            : turn.status === "interrupted"
              ? "(Codex 回合被中断，未产生最终回复)"
              : "(Codex 回合已结束但没有最终回复)";
      const dispatch = dispatchById.get(msgId) || latestDispatchByThread.get(tid) || null;
      const completedAtIso = turn.completedAt
        ? new Date(Number(turn.completedAt) > 1e12 ? Number(turn.completedAt) : Number(turn.completedAt) * 1000).toISOString()
        : null;

      const synthMsg = {
        id: makeMessageId("codex-auto"),
        timestamp: new Date().toISOString(),
        direction: "codex->agy",
        from: "codex",
        to: "antigravity",
        threadId: tid,
        alias: dispatch?.alias || null,
        inReplyTo: msgId,
        status,
        body,
        source: "codex-turn-watcher",
        turnId: turn.turnId,
        turnStatus: turn.status,
        completedAt: completedAtIso,
      };

      const archivedPath = path.join(info.consumedDir, `${nowStamp()}-${synthMsg.id}.json`);
      atomicWriteJson(archivedPath, synthMsg);

      if (
        recordItem(tid, {
          message: synthMsg,
          transport: "codex-turn-watcher",
          archivedPath,
          codexTurn: { turnId: turn.turnId, status: turn.status },
        })
      ) {
        finish(0);
      }
    }, 1500);
    synthTimers.add(timer);
  }

  async function reconcileTurns({ isStartup = false } = {}) {
    if (settled) return;
    if (reconcileInFlight) {
      reconcilePendingRerun = true;
      return;
    }
    reconcileInFlight = true;
    try {
      const schema = await checkSchema();
      if (!schema.sqliteLoaded || !schema.threadHistoryOk) {
        if (!sqliteWarned) {
          sqliteWarned = true;
          console.error(
            `[codex-bridge] WARNING: Codex sqlite watcher unavailable (${schema.reason || "missing DB"}); falling back to HTTP push + inbox fs.watch only.`
          );
        }
        return;
      }

      await ensurePendingMap();

      const runDiag = isStartup && !startupDiagDone;
      if (runDiag) startupDiagDone = true;

      for (const tid of threadIds) {
        if (settled) return;
        if (mode === "all" && receivedByThread.has(tid)) continue;
        const info = slotInfoByThread.get(tid);
        const msgIds = pendingByThread.get(tid) || [];

        let foundAnyTurn = false;
        for (const msgId of msgIds) {
          if (settled || handledInReplyTo.has(msgId)) continue;
          const turn = await findTurnForMessage(tid, msgId);
          if (!turn) continue;
          foundAnyTurn = true;
          if (!isTerminalStatus(turn.status)) {
            if (runDiag && turn.status === "inProgress") {
              console.error(
                `[codex-bridge] Thread ${tid} is currently inProgress (if stuck for a long time, check Codex Desktop for pending approval prompts).`
              );
            }
            continue;
          }
          // Turn finished — first check for an explicit reply matching msgId
          const exactHit = tryConsumeMatchingFile(info.inboxDir, info.consumedDir, new Set([msgId]));
          if (exactHit && exactHit.message?.status !== "progress") {
            exactHit.codexTurn = { turnId: turn.turnId, status: turn.status };
            if (recordItem(tid, exactHit)) {
              finish(0);
              return;
            }
            continue;
          }
          if (exactHit && exactHit.message?.status === "progress") {
            recordItem(tid, exactHit);
          }
          scheduleSynthesizedDelivery(tid, info, msgId, turn);
        }

        if (runDiag && msgIds.length > 0 && !foundAnyTurn) {
          const queued = await getQueuedCount(tid);
          if (queued > 0) {
            console.error(
              `[codex-bridge] Thread ${tid}: 消息仍在 Codex 队列中（Codex Desktop 未运行或线程忙）(queued=${queued})`
            );
          } else {
            const lastTurn = await getLastTurn(tid);
            if (lastTurn?.status === "inProgress") {
              console.error(
                `[codex-bridge] Thread ${tid} is currently inProgress (may be waiting for approval in Codex Desktop).`
              );
            }
          }
        }
      }
    } catch {
      // non-fatal; will retry on next fs event or safety-net tick
    } finally {
      reconcileInFlight = false;
      if (reconcilePendingRerun && !settled) {
        reconcilePendingRerun = false;
        void reconcileTurns();
      }
    }
  }

  // Single startup pass (zero loop) in case reply arrived before `wait` started
  if (scanOnceForPending()) {
    finish(0);
    return;
  }

  process.on("SIGINT", () => finish(130));
  process.on("SIGTERM", () => finish(143));

  // Event Listener A: Direct local HTTP push (serves all watched threads on one port)
  server = http.createServer((req, res) => {
    receiveReply(req, res, token, (msg) => {
      const tid = msg.threadId;
      const info = slotInfoByThread.get(tid);
      if (!info || (msg.conversationId && msg.conversationId !== convIdFromMailbox)) {
        res.writeHead(409).end("Unknown thread or conversation");
        return;
      }
      if (
        !matchesReplyFilter(msg, info.replySet) ||
        (msg.inReplyTo && handledInReplyTo.has(msg.inReplyTo)) ||
        (mode === "all" && receivedByThread.has(info.threadId))
      ) {
        if (msg.inReplyTo && handledInReplyTo.has(msg.inReplyTo)) {
          const archivedPath = path.join(
            info.consumedDir,
            `${nowStamp()}-${msg.id}.json`
          );
          atomicWriteJson(archivedPath, msg);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, deduplicated: true }));
          return;
        }
        const fileName = `${nowStamp()}-${msg.id}.json`;
        atomicWriteJson(path.join(info.inboxDir, fileName), msg);
        res.writeHead(202, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, queued: true }));
        return;
      }
      const archivedPath = path.join(
        info.consumedDir,
        `${nowStamp()}-${msg.id}.json`
      );
      atomicWriteJson(archivedPath, msg);
      const doneNow = recordItem(info.threadId, {
        message: msg,
        transport: "http-push",
        archivedPath,
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          received: true,
          ...(msg.status === "progress" ? { progress: true } : {}),
        }),
        () => {
          if (doneNow) finish(0);
        }
      );
    });
  });

  // Event Listener B: N x OS Kernel ReadDirectoryChangesW via fs.watch (ZERO polling)
  for (const [tid, info] of slotInfoByThread.entries()) {
    const w = fs.watch(info.inboxDir, { persistent: true }, (_eventType, filename) => {
      if (settled) return;
      if (filename && filename.startsWith(".tmp-")) return;
      if (mode === "all" && receivedByThread.has(tid)) return;
      if (!fs.existsSync(info.inboxDir)) return finish(1);
      if (scanOnceForPending()) finish(0);
    });
    w.on("error", () => finish(1));
    watchers.push(w);
  }

  server.listen(0, "127.0.0.1", () => {
    const addr = server.address();
    for (const [tid, info] of slotInfoByThread.entries()) {
      atomicWriteJson(info.listenerPath, {
        pid: process.pid,
        port: addr.port,
        token,
        threadId: tid,
        mode,
        watchedThreads: threadIds,
        startedAt: new Date().toISOString(),
      });
    }
    if (scanOnceForPending()) {
      finish(0);
      return;
    }

    // Event Listener C: Read-only watch on ~/.codex thread_history DB (debounced 400ms)
    const codexHome = getCodexHome();
    const historyDbBase = getThreadHistoryDbName();
    if (fs.existsSync(codexHome)) {
      try {
        codexWatcher = fs.watch(codexHome, { persistent: true }, (_eventType, filename) => {
          if (settled) return;
          if (filename && !String(filename).startsWith(historyDbBase)) return;
          if (codexDebounceTimer) clearTimeout(codexDebounceTimer);
          codexDebounceTimer = setTimeout(() => {
            codexDebounceTimer = null;
            void reconcileTurns();
          }, 400);
        });
        codexWatcher.on("error", () => {
          // safety-net timer or inbox watchers remain active
        });
      } catch {
        // non-fatal
      }
    }

    // Low-frequency local safety-net reconcile (0 disables)
    if (Number.isFinite(reconcileSec) && reconcileSec > 0) {
      reconcileTimer = setInterval(() => {
        if (!settled) void reconcileTurns();
      }, reconcileSec * 1000);
    }

    // Startup reconcile (= 断点续监 / missed-reply recovery)
    void reconcileTurns({ isStartup: true });

    console.error(
      `[codex-bridge] Event-driven wait active (mode=${mode}, threads=${threadIds.length}, reconcile=${reconcileSec}s): http://127.0.0.1:${addr.port}/reply + ${watchers.length}x inbox fs.watch + codex-turn-watcher`
    );
  });

  if (timeoutSec > 0) {
    expiryTimer = setTimeout(() => {
      console.error(`[codex-bridge] Wait timed out after ${timeoutSec}s.`);
      finish(124);
    }, timeoutSec * 1000);
  }
}

function cmdStatus(flags) {
  const threadIds = parseCsvList(flags.threads);
  const single = typeof flags.thread === "string" ? flags.thread.trim() : "";
  const list = threadIds.length > 0 ? threadIds : [single || "default"];
  const dataDir = resolveDataDir(flags["data-dir"]);
  const mailboxDir = resolveMailboxDir(flags, dataDir);
  let codexBin = null;
  let codexVersion = null;
  let codexError = null;
  try {
    codexBin = resolveCodexBin();
    codexVersion = getCodexVersion(codexBin);
  } catch (err) {
    codexError = err.message;
  }
  const pendingByThread = {};
  for (const tid of list) {
    const { inboxDir } = ensureMailboxDirs(mailboxDir, tid);
    pendingByThread[tid] = fs
      .readdirSync(inboxDir)
      .filter((f) => f.endsWith(".json") && !f.startsWith(".tmp-"));
  }

  console.log(
    JSON.stringify(
      {
        threads: list,
        mailboxDir,
        dataDir,
        codexBin,
        codexVersion,
        codexError,
        activeSessions: loadSessions(dataDir),
        pendingByThread,
      },
      null,
      2
    )
  );
}

function cmdHistory(flags) {
  const dataDir = resolveDataDir(flags["data-dir"]);
  const limit = flags.limit ? Number(flags.limit) : 20;
  console.log(JSON.stringify(readRecentAllHistories(dataDir, limit), null, 2));
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { flags } = parseArgs(rest);
  switch (command) {
    case "send":
      await cmdSend(flags);
      break;
    case "wait":
      cmdWait(flags);
      break;
    case "reply":
      await cmdReply(flags);
      break;
    case "status":
      cmdStatus(flags);
      break;
    case "history":
      cmdHistory(flags);
      break;
    default:
      console.log(`codex-bridge.mjs (agy-codex plugin — 1-to-N event-driven bridge with auto turn capture)
Commands:
  send    --conversation-id <UUID> --thread <id> [--alias <name>] --message <text>|--file <path>|--stdin [--type task|review|handshake|approve] [--mailbox-dir <dir>] [--codex-cwd <dir>] [--data-dir <dir>]
  wait    --thread <id> | --threads <id1,id2,...> [--mode any|all] [--mailbox-dir <dir>] [--in-reply-to <msgId1,msgId2>] [--data-dir <dir>] [--timeout-sec <n>] [--reconcile-sec <n, default 15, 0=off>] [--max-inline-chars <n, default 3000>]
  reply   [--conversation-id <UUID>] --thread <id> [--alias <name>] --message <text>|--file <path>|--stdin [--status done|need_input|blocked|progress] [--in-reply-to <msgId>] [--mailbox-dir <dir>] [--data-dir <dir>]
  status  [--thread <id> | --threads <id1,id2>] [--mailbox-dir <dir>] [--data-dir <dir>]
  history [--limit <n>] [--data-dir <dir>]`);
      process.exit(command ? 1 : 0);
  }
}

main().catch((err) => {
  console.error(`[codex-bridge] ERROR: ${err.message}`);
  process.exit(1);
});
