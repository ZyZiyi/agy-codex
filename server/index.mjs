#!/usr/bin/env node
/**
 * server/index.mjs — MCP Server + MCP App UI host + local zero-polling HTTP bridge
 * for `agy-codex` (per-conversation explicit worker pools, token-minimal).
 */

import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { receiveReply } from "../scripts/reply-http.mjs";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  PLUGIN_ROOT,
  resolveDataDir,
  ensureDir,
  isUuid,
  removeConversationMailbox,
  ensureMailboxDirs,
  readJsonSafe,
  atomicWriteJson,
  nowStamp,
  resolveCodexBin,
  getCodexVersion,
  supportsCodexQueue,
  getStatePaths,
  getConversationMailboxDir,
  appendConversationHistory,
  readRecentAllHistories,
  clearAllConversationHistories,
  loadSessions,
  saveSessions,
  getSessionWorkers,
  addWorkerToConversationPool,
  removeWorkerFromConversationPool,
  isThreadInConversationPool,
  pruneDeletedConversations,
  isCodexDesktopRunning,
  buildWaitCommand,
  sendViaCodexQueue,
} from "../scripts/shared.mjs";
import {
  isAvailable as isCodexSqliteAvailable,
  getThreadInfo,
  getLastTurn,
  getQueuedCount,
} from "../scripts/codex-state.mjs";

const uuid = z.string().trim().refine(isUuid, "Expected a UUID");
const conversationSchema = uuid.describe("Current Antigravity conversation UUID from the agy-codex hook");

const APP_URI = "ui://agy-codex/app.html";
const DEFAULT_HTML_PATH = path.join(PLUGIN_ROOT, "ui", "dist", "app.html");

function parseDataDirArg(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--data-dir=")) {
      return argv[i].slice("--data-dir=".length);
    }
    if (argv[i] === "--data-dir" && argv[i + 1]) {
      return argv[i + 1];
    }
  }
  return "";
}

const DATA_DIR = resolveDataDir(parseDataDirArg(process.argv.slice(2)));
ensureDir(DATA_DIR);

// Host-side zero-polling HTTP push receiver for optional reply CLI channel
const bridgeToken = crypto.randomBytes(16).toString("hex");
let bridgePort = null;
let bridgeServer = null;

function startHttpBridge() {
  return new Promise((resolve) => {
    const { httpBridgePath } = getStatePaths(DATA_DIR);
    bridgeServer = http.createServer((req, res) => {
      receiveReply(req, res, bridgeToken, (msg) => {
        // Treat any client-supplied directory as a routing hint only, never as a write target.
        const matches = Object.values(loadSessions(DATA_DIR)).filter((session) => {
          const id = session?.conversationId;
          if (!session?.active || !isUuid(id)) return false;
          if (msg.conversationId && msg.conversationId !== id) return false;
          if (msg.mailboxDir && path.resolve(msg.mailboxDir) !== path.resolve(getConversationMailboxDir(DATA_DIR, id))) return false;
          return getSessionWorkers(session).some((w) => w.threadId === msg.threadId);
        });
        if (matches.length !== 1) {
          res.writeHead(409).end("No unique active conversation");
          return;
        }
        const conversationId = matches[0].conversationId;
        const mailboxDir = getConversationMailboxDir(DATA_DIR, conversationId);
        const { inboxDir } = ensureMailboxDirs(mailboxDir, msg.threadId);
        const reply = { ...msg, mailboxDir, conversationId, deliveredVia: "http-push-mcp-bridge" };
        atomicWriteJson(path.join(inboxDir, `${nowStamp()}-${msg.id}.json`), reply);
        try {
          appendConversationHistory(DATA_DIR, conversationId, reply);
        } catch {
          // The inbox already received the reply. Retrying here would deliver it twice.
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, bridged: true }));
      });
    });

    bridgeServer.on("error", (err) => {
      console.error(`[agy-codex] HTTP bridge warning: ${err.message}`);
      resolve();
    });

    bridgeServer.listen(0, "127.0.0.1", () => {
      const addr = bridgeServer.address();
      bridgePort = addr && typeof addr === "object" ? addr.port : null;
      if (bridgePort) {
        atomicWriteJson(httpBridgePath, {
          pid: process.pid,
          port: bridgePort,
          token: bridgeToken,
          startedAt: new Date().toISOString(),
        });
      }
      resolve();
    });
  });
}

function cleanupHttpBridge() {
  try {
    const { httpBridgePath } = getStatePaths(DATA_DIR);
    const cur = readJsonSafe(httpBridgePath, null);
    if (cur && cur.pid === process.pid) {
      fs.unlinkSync(httpBridgePath);
    }
  } catch {
    // ignore
  }
  if (bridgeServer) {
    try {
      bridgeServer.close();
    } catch {
      // ignore
    }
  }
}

process.on("SIGINT", () => {
  cleanupHttpBridge();
  process.exit(0);
});
process.on("SIGTERM", () => {
  cleanupHttpBridge();
  process.exit(0);
});
process.on("exit", cleanupHttpBridge);

let cliHealth;
function detectCodexHealth() {
  if (cliHealth && Date.now() < cliHealth.expires) return cliHealth.value;
  try {
    const bin = resolveCodexBin();
    const version = getCodexVersion(bin);
    if (!version || !supportsCodexQueue(bin)) {
      return { available: false, bin, version, error: "无法确认 codex queue 支持，请检查 CODEX_BIN 和 CLI 版本" };
    }
    const value = { available: true, bin, version, error: null };
    cliHealth = { value, expires: Date.now() + 30_000 };
    return value;
  } catch (err) {
    return { available: false, bin: null, version: null, error: err.message };
  }
}

async function buildUiState(statusConversationId = "") {
  const sessionsObj = loadSessions(DATA_DIR);
  const allSessions = Object.values(sessionsObj)
    .filter((s) => isUuid(s?.conversationId) && (!statusConversationId || s.conversationId === statusConversationId))
    .sort((a, b) => {
      if (Boolean(a.active) !== Boolean(b.active)) return a.active ? -1 : 1;
      const ta = Date.parse(a.updatedAt || a.activatedAt || 0) || 0;
      const tb = Date.parse(b.updatedAt || b.activatedAt || 0) || 0;
      return tb - ta;
    });

  const sqliteAvailable = await isCodexSqliteAvailable();
  const desktopRunning = isCodexDesktopRunning();

  const conversationPools = await Promise.all(
    allSessions.map(async (s) => {
      const rawWorkers = getSessionWorkers(s);
      const workers = await Promise.all(
        rawWorkers.map(async (w) => {
          const info = await getThreadInfo(w.threadId);
          const last = sqliteAvailable ? await getLastTurn(w.threadId) : null;
          const queued = await getQueuedCount(w.threadId);
          const displayName = (info?.title || w.title || w.label || w.alias || w.threadId).trim();
          return {
            ...w,
            title: info?.title || w.title || "",
            displayName,
            workdir: w.workdir || info?.cwd || "",
            lastTurn: last
              ? {
                  status: last.status,
                  completedAt: last.completedAt
                    ? new Date(
                        Number(last.completedAt) > 1e12
                          ? Number(last.completedAt)
                          : Number(last.completedAt) * 1000
                      ).toISOString()
                    : null,
                }
              : null,
            queued,
          };
        })
      );
      return {
        conversationId: s.conversationId,
        active: Boolean(s.active),
        activatedAt: s.activatedAt || null,
        exitedAt: s.exitedAt || null,
        updatedAt: s.updatedAt || null,
        workers,
      };
    })
  );

  // Model-visible status never needs message history or CLI paths.
  if (statusConversationId) return { desktopRunning, sqliteAvailable, conversationPools };
  const recentMessages = readRecentAllHistories(DATA_DIR, 14).map((m) => ({
    timestamp: m.timestamp, direction: m.direction, type: m.type, status: m.status,
    threadId: m.threadId, alias: m.alias, deliveredVia: m.deliveredVia,
    body: String(m.body || "").replace(/\s+/g, " ").slice(0, 161),
  }));
  const codex = detectCodexHealth();

  return {
    codex,
    sqliteAvailable,
    desktopRunning,
    httpBridge: bridgePort ? { port: bridgePort, running: true } : { port: null, running: false },
    conversationPools,
    recentMessages,
    updatedAt: new Date().toISOString(),
  };
}

function readAppHtml() {
  const htmlPath = process.env.AGY_CODEX_APP_HTML || DEFAULT_HTML_PATH;
  if (!fs.existsSync(htmlPath)) {
    return `<!doctype html><html><body style="font-family:system-ui;padding:16px"><h3>agy-codex 尚未构建</h3><p>请运行 <code>npm run build:ui</code>。</p></body></html>`;
  }
  return fs.readFileSync(htmlPath, "utf8");
}

const server = new McpServer(
  {
    name: "agy-codex",
    version: "", // MCP requires a string even for an unversioned server.
  },
  {
    capabilities: {
      resources: {},
      tools: {},
    },
  }
);

// 1. UI Resource for MCP App
server.registerResource(
  "agy-codex-app",
  APP_URI,
  {
    title: "agy-codex UI",
    description: "Per-conversation explicit Codex worker pool console",
    mimeType: "text/html;profile=mcp-app",
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => ({
    contents: [
      {
        uri: APP_URI,
        mimeType: "text/html;profile=mcp-app",
        text: readAppHtml(),
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  })
);

// 2. Entrypoint Tool (opens in aux_pane "+" menu and left sidebar global view)
server.registerTool(
  "open_agy_codex",
  {
    title: "agy-codex",
    description:
      "Open the agy-codex panel to bind/remove Codex threads in the current conversation's worker pool and toggle Commander Mode.",
    inputSchema: {
      threadId: uuid.optional().describe("Optional Codex thread ID to prefill"),
    },
    _meta: {
      ui: { resourceUri: APP_URI },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "agy-codex" },
          { type: "global", title: "agy-codex" },
        ],
      },
    },
  },
  async ({ threadId } = {}) => ({
    // The panel fetches private data separately via the app-only app_get_state tool.
    content: [{ type: "text", text: "agy-codex 已打开。" }],
    structuredContent: { prefillThreadId: threadId || "" },
  })
);

// 3. Model Tool: Send message to a single bound Codex Desktop thread
server.registerTool(
  "codex_send",
  {
    title: "向已绑定 Codex 对话派单",
    description:
      "Queue a task/review message into a Codex thread bound in this conversation's worker pool. Rejects unbound or removed threads.",
    inputSchema: {
      threadId: uuid.describe("Bound Codex thread UUID"),
      conversationId: conversationSchema,
      alias: z.string().optional().describe("Optional worker alias"),
      message: z.string().min(1).describe("Task or review instruction"),
      type: z.enum(["task", "review", "approve", "info"]).optional().describe("Message type (default: task)"),
      codexWorkdir: z.string().optional().describe("Optional working directory override"),
      resume: z.boolean().optional().describe("Pass --resume to codex queue (default: true)"),
    },
  },
  async ({ threadId, conversationId = "", alias = "", message, type = "task", codexWorkdir = "", resume = true }) => {
    try {
      const tid = threadId.trim();
      const check = isThreadInConversationPool(DATA_DIR, conversationId, tid);
      if (!check.allowed) {
        const errPayload = { ok: false, error: check.reason, threadId: tid };
        return {
          isError: true,
          content: [{ type: "text", text: JSON.stringify(errPayload) }],
          structuredContent: errPayload,
        };
      }

      const targetConvId = check.conversationId;
      const worker = check.worker;
      const mailboxDir = getConversationMailboxDir(DATA_DIR, targetConvId);
      const effectiveAlias = alias.trim() || worker.title || worker.label || worker.alias || "";
      const effectiveWorkdir = codexWorkdir.trim() || worker.workdir || "";

      const result = await sendViaCodexQueue({
        threadId: tid,
        conversationId: targetConvId,
        alias: effectiveAlias,
        message,
        type,
        resume,
        codexWorkdir: effectiveWorkdir,
        mailboxDir,
        dataDir: DATA_DIR,
      });

      const compact = {
        ok: result.ok,
        id: result.id,
        threadId: result.threadId,
        alias: result.alias,
        ...(result.warnings.length ? { warnings: result.warnings } : {}),
        ...(result.ok ? {} : { stderr: result.stderr, stdout: result.stdout }),
        waitCommand: result.waitCommand,
      };
      return {
        isError: !result.ok,
        content: [{ type: "text", text: JSON.stringify(compact) }],
        structuredContent: compact,
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ ok: false, error: err.message }) }],
      };
    }
  }
);

// 4. Model Tool: Batch-dispatch tasks to multiple bound Codex threads in one call
server.registerTool(
  "codex_dispatch_many",
  {
    title: "并发派单给多个已绑定 Codex 对话",
    description:
      "Queue tasks to multiple Codex threads bound in this conversation's worker pool and return waitAnyCommand / waitAllCommand.",
    inputSchema: {
      tasks: z
        .array(
          z.object({
            threadId: uuid.describe("Bound Codex thread UUID"),
            alias: z.string().optional(),
            message: z.string().min(1),
            type: z.enum(["task", "review", "approve", "info"]).optional(),
            codexWorkdir: z.string().optional(),
            resume: z.boolean().optional(),
          })
        )
        .min(1)
        .max(12),
      conversationId: conversationSchema,
    },
  },
  async ({ tasks, conversationId = "" }) => {
    const targetConvId = conversationId;
    const mailboxDir = targetConvId ? getConversationMailboxDir(DATA_DIR, targetConvId) : "";

    const results = [];
    const okThreads = [];
    const okMsgIds = [];
    const warnings = [];

    let desktopRunning;
    const seen = new Set();
    for (const item of tasks) {
      const tid = item.threadId.trim();
      if (seen.has(tid)) {
        results.push({ ok: false, threadId: tid, error: "同一批次每个线程只能派发一个任务" });
        continue;
      }
      seen.add(tid);
      const check = isThreadInConversationPool(DATA_DIR, targetConvId, tid);
      if (!check.allowed) {
        results.push({ ok: false, threadId: tid, error: check.reason });
        continue;
      }

      const worker = check.worker;
      const effectiveAlias = (item.alias || "").trim() || worker.title || worker.label || worker.alias || "";
      const effectiveWorkdir = (item.codexWorkdir || "").trim() || worker.workdir || "";

      try {
        desktopRunning ??= isCodexDesktopRunning();
        const res = await sendViaCodexQueue({
          desktopRunning,
          threadId: tid,
          conversationId: check.conversationId,
          alias: effectiveAlias,
          message: item.message,
          type: item.type || "task",
          resume: item.resume !== false,
          codexWorkdir: effectiveWorkdir,
          mailboxDir: mailboxDir || getConversationMailboxDir(DATA_DIR, check.conversationId),
          dataDir: DATA_DIR,
        });
        results.push({
          ok: res.ok,
          id: res.id,
          threadId: res.threadId,
          alias: res.alias,
          ...(res.ok ? {} : { error: res.stderr || res.stdout || "codex queue failed" }),
        });
        if (Array.isArray(res.warnings)) {
          for (const w of res.warnings) {
            if (!warnings.includes(w)) warnings.push(w);
          }
        }
        if (res.ok) {
          okThreads.push(res.threadId);
          okMsgIds.push(res.id);
        }
      } catch (err) {
        results.push({ ok: false, threadId: tid, error: err.message });
      }
    }

    const waitMailbox = mailboxDir || (targetConvId ? getConversationMailboxDir(DATA_DIR, targetConvId) : "");
    const waitAnyCommand =
      okThreads.length > 0
        ? buildWaitCommand({
            threadIds: okThreads,
            inReplyToIds: okMsgIds,
            mailboxDir: waitMailbox,
            dataDir: DATA_DIR,
            mode: "any",
          })
        : null;
    const waitAllCommand =
      okThreads.length > 0
        ? buildWaitCommand({
            threadIds: okThreads,
            inReplyToIds: okMsgIds,
            mailboxDir: waitMailbox,
            dataDir: DATA_DIR,
            mode: "all",
          })
        : null;

    const compact = {
      ok: okThreads.length > 0,
      dispatched: okThreads.length,
      failed: results.length - okThreads.length,
      ...(warnings.length ? { warnings } : {}),
      results,
      waitAnyCommand,
      waitAllCommand,
    };

    return {
      isError: okThreads.length === 0,
      content: [{ type: "text", text: JSON.stringify(compact) }],
      structuredContent: compact,
    };
  }
);

// 5. Model Tool: Inspect Commander Status & Bound Pool Health
server.registerTool(
  "codex_status",
  {
    title: "查看 Codex 工作池状态",
    description:
      "Inspect bound worker pool turn status, queued counts, and Codex Desktop running state.",
    inputSchema: {
      conversationId: conversationSchema,
    },
  },
  async ({ conversationId }) => {
    const state = await buildUiState(conversationId);
    const pools = state.conversationPools;

    const compact = {
      desktopRunning: state.desktopRunning,
      sqliteAvailable: state.sqliteAvailable,
      pools: pools.map((p) => ({
        conversationId: p.conversationId,
        active: p.active,
        workers: p.workers.map((w) => ({
          threadId: w.threadId,
          name: w.displayName,
          role: w.role || undefined,
          workdir: w.workdir || undefined,
          lastTurn: w.lastTurn?.status || null,
          queued: w.queued || 0,
        })),
      })),
    };
    return {
      content: [{ type: "text", text: JSON.stringify(compact) }],
      structuredContent: compact,
    };
  }
);

// 6. App-Only Tool: Refresh UI state (auto-prunes deleted Antigravity conversations)
server.registerTool(
  "app_get_state",
  {
    title: "Get agy-codex UI state",
    description: "App-only tool to fetch per-conversation worker pools and recent history.",
    inputSchema: {},
    _meta: { ui: { visibility: ["app"] } },
  },
  async () => {
    try {
      pruneDeletedConversations(DATA_DIR);
    } catch {
      // non-fatal
    }
    const state = await buildUiState();
    return {
      content: [{ type: "text", text: "ok" }],
      structuredContent: state,
    };
  }
);

// 7. App-Only Tool: Bind/append a Codex thread directly into a conversation's worker pool (0 LLM tokens!)
server.registerTool(
  "app_bind_thread",
  {
    title: "Bind Codex thread into conversation worker pool",
    description:
      "App-only tool to append a Codex thread (auto-fetching its Codex title and cwd via single-thread lookup) into a conversation pool with zero token cost.",
    inputSchema: {
      conversationId: conversationSchema,
      threadId: uuid,
      role: z.string().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ conversationId, threadId, role = "" }) => {
    const tid = threadId.trim();
    const info = await getThreadInfo(tid);
    const bound = addWorkerToConversationPool(DATA_DIR, conversationId, {
      threadId: tid,
      title: info?.title || "",
      label: info?.title || "",
      role: role.trim(),
      workdir: info?.cwd || "",
    });
    if (!bound) return { isError: true, content: [{ type: "text", text: "工作池已失效，请刷新" }] };
    const state = await buildUiState();
    return {
      content: [{ type: "text", text: `已绑定 ${info?.title || tid}` }],
      structuredContent: state,
    };
  }
);

// 8. App-Only Tool: Remove a single Codex thread from a conversation's worker pool
server.registerTool(
  "app_remove_worker",
  {
    title: "Remove Codex thread from conversation worker pool",
    description: "App-only tool to remove one Codex thread from a conversation pool (keeps Commander Mode active even if empty).",
    inputSchema: {
      conversationId: conversationSchema,
      threadId: uuid,
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ conversationId, threadId }) => {
    const result = removeWorkerFromConversationPool(DATA_DIR, conversationId, threadId);
    if (!result?.removed) return { isError: true, content: [{ type: "text", text: "线程已移出或工作池已失效" }] };
    const state = await buildUiState();
    return {
      content: [{ type: "text", text: `已移出线程 ${threadId}` }],
      structuredContent: state,
    };
  }
);

// 9. App-Only Tool: Clear an entire conversation pool & its isolated mailbox/history
server.registerTool(
  "app_clear_session",
  {
    title: "Clear conversation worker pool",
    description: "App-only tool to delete a conversation pool record and its isolated mailbox/history.",
    inputSchema: {
      conversationId: conversationSchema,
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ conversationId }) => {
    const convId = conversationId.trim();
    const sessions = loadSessions(DATA_DIR);
    removeConversationMailbox(DATA_DIR, convId);
    delete sessions[convId];
    saveSessions(DATA_DIR, sessions);
    const state = await buildUiState();
    return {
      content: [{ type: "text", text: `已清理对话工作池 ${convId}` }],
      structuredContent: state,
    };
  }
);

// 10. App-Only Tool: Clear all message histories
server.registerTool(
  "app_clear_history",
  {
    title: "Clear message history",
    description: "App-only tool to clear all recent message history files.",
    inputSchema: {},
    _meta: { ui: { visibility: ["app"] } },
  },
  async () => {
    clearAllConversationHistories(DATA_DIR);
    const state = await buildUiState();
    return {
      content: [{ type: "text", text: "已清空收发记录" }],
      structuredContent: state,
    };
  }
);

await startHttpBridge();
const transport = new StdioServerTransport();
server.server.onclose = cleanupHttpBridge;
process.stdin.once("end", () => void server.close());
await server.connect(transport);
console.error(`[agy-codex] MCP server ready`);
