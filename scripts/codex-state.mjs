/**
 * codex-state.mjs — Read-only access to Codex Desktop local SQLite state.
 *
 * All connections are opened with { readOnly: true } and closed immediately.
 * Never writes to ~/.codex. Degrades gracefully if node:sqlite is unavailable,
 * databases are missing/locked, or schemas change in future Codex versions.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let sqlitePromise = null;
let cachedDbPaths = null;
let cachedSchemaState = null;

export function getCodexHome() {
  if (process.env.CODEX_HOME && process.env.CODEX_HOME.trim()) {
    return path.resolve(process.env.CODEX_HOME.trim());
  }
  return path.join(os.homedir(), ".codex");
}

function findHighestVersionedFile(dir, prefix, suffix = ".sqlite") {
  try {
    if (!fs.existsSync(dir)) return null;
    const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const escapedSuffix = suffix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`^${escapedPrefix}(\\d+)${escapedSuffix}$`, "i");
    let best = null;
    for (const name of fs.readdirSync(dir)) {
      const m = name.match(re);
      if (!m) continue;
      const num = Number(m[1]);
      if (!Number.isFinite(num)) continue;
      if (!best || num > best.num) {
        best = { num, file: path.join(dir, name), name };
      }
    }
    return best ? best.file : null;
  } catch {
    return null;
  }
}

export function resolveCodexDbPaths() {
  const home = getCodexHome();
  // Refresh periodically so a new versioned database can be found without a restart.
  if (cachedDbPaths?.home === home && Date.now() - cachedDbPaths.checkedAt < 2000) {
    return cachedDbPaths;
  }
  cachedDbPaths = {
    checkedAt: Date.now(),
    home,
    threadHistory: findHighestVersionedFile(home, "thread_history_"),
    state: findHighestVersionedFile(home, "state_"),
    queue: findHighestVersionedFile(home, "queue_"),
  };
  return cachedDbPaths;
}

export function getThreadHistoryDbName() {
  const { threadHistory } = resolveCodexDbPaths();
  return threadHistory ? path.basename(threadHistory) : "thread_history_1.sqlite";
}

async function loadSqlite() {
  sqlitePromise ??= import("node:sqlite").catch(() => null);
  return sqlitePromise;
}

export async function isAvailable() {
  return (await checkSchema()).threadHistoryOk;
}

async function withReadOnlyDb(dbPath, fn) {
  if (!dbPath || !fs.existsSync(dbPath)) return null;
  const mod = await loadSqlite();
  if (!mod) return null;
  let db = null;
  try {
    db = new mod.DatabaseSync(dbPath, { readOnly: true });
    return fn(db);
  } catch {
    return null;
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }
}

function hasTableColumns(db, tableName, requiredColumns) {
  try {
    const rows = db.prepare(`PRAGMA table_info("${tableName}")`).all();
    if (!Array.isArray(rows) || rows.length === 0) return false;
    const cols = new Set(rows.map((r) => String(r.name || "").toLowerCase()));
    return requiredColumns.every((c) => cols.has(c.toLowerCase()));
  } catch {
    return false;
  }
}

export async function checkSchema() {
  const paths = resolveCodexDbPaths();
  if (
    cachedSchemaState && Date.now() - cachedSchemaState.checkedAt < 10000 &&
    cachedSchemaState.threadHistory === paths.threadHistory &&
    cachedSchemaState.state === paths.state &&
    cachedSchemaState.queue === paths.queue
  ) {
    return cachedSchemaState;
  }

  const mod = await loadSqlite();
  if (!mod) {
    cachedSchemaState = {
      checkedAt: Date.now(),
      sqliteLoaded: false,
      threadHistoryOk: false,
      stateOk: false,
      queueOk: false,
      threadHistory: paths.threadHistory,
      state: paths.state,
      queue: paths.queue,
      reason: "node:sqlite unavailable",
    };
    return cachedSchemaState;
  }

  let threadHistoryOk = false;
  if (paths.threadHistory && fs.existsSync(paths.threadHistory)) {
    const res = await withReadOnlyDb(paths.threadHistory, (db) => {
      return (
        hasTableColumns(db, "thread_turns", [
          "thread_id",
          "turn_id",
          "rollout_ordinal",
          "status",
          "error_json",
          "started_at",
          "completed_at",
          "final_agent_item_id",
        ]) &&
        hasTableColumns(db, "thread_items", [
          "thread_id",
          "turn_id",
          "item_id",
          "rollout_ordinal",
          "item_json",
          "item_type",
        ])
      );
    });
    threadHistoryOk = Boolean(res);
  }

  let stateOk = false;
  if (paths.state && fs.existsSync(paths.state)) {
    const res = await withReadOnlyDb(paths.state, (db) => {
      return hasTableColumns(db, "threads", [
        "id",
        "cwd",
        "title",
      ]);
    });
    stateOk = Boolean(res);
  }

  let queueOk = false;
  if (paths.queue && fs.existsSync(paths.queue)) {
    const res = await withReadOnlyDb(paths.queue, (db) => {
      return hasTableColumns(db, "queued_items", ["id", "thread_id"]);
    });
    queueOk = Boolean(res);
  }

  cachedSchemaState = {
    checkedAt: Date.now(),
    sqliteLoaded: true,
    threadHistoryOk,
    stateOk,
    queueOk,
    threadHistory: paths.threadHistory,
    state: paths.state,
    queue: paths.queue,
    reason: !threadHistoryOk ? "thread_history schema missing or incompatible" : null,
  };
  return cachedSchemaState;
}

export function stripWinExtendedPrefix(p) {
  if (!p || typeof p !== "string") return "";
  if (p.startsWith("\\\\?\\UNC\\")) {
    return "\\\\" + p.slice(8);
  }
  if (p.startsWith("\\\\?\\")) {
    return p.slice(4);
  }
  return p;
}

export function isTerminalStatus(status) {
  return status === "completed" || status === "failed" || status === "interrupted";
}

export async function findTurnForMessage(threadId, msgId) {
  try {
    if (!threadId || !msgId) return null;
    const schema = await checkSchema();
    if (!schema.sqliteLoaded || !schema.threadHistoryOk) return null;
    const needle1 = `Message-ID: ${msgId}`;
    const needle2 = `id=${msgId}`;
    return await withReadOnlyDb(schema.threadHistory, (db) => {
      const hit = db
        .prepare(
          `SELECT turn_id FROM thread_items
           WHERE thread_id = ? AND item_type = 'userMessage'
             AND (instr(item_json, ?) > 0 OR instr(item_json, ?) > 0)
           ORDER BY rollout_ordinal DESC LIMIT 1`
        )
        .get(threadId, needle1, needle2);
      if (!hit || !hit.turn_id) return null;
      const turn = db
        .prepare(
          `SELECT turn_id, status, error_json, started_at, completed_at, final_agent_item_id
           FROM thread_turns
           WHERE thread_id = ? AND turn_id = ? LIMIT 1`
        )
        .get(threadId, hit.turn_id);
      if (!turn) return null;
      return {
        turnId: turn.turn_id,
        status: turn.status,
        errorJson: turn.error_json || null,
        startedAt: turn.started_at ?? null,
        completedAt: turn.completed_at ?? null,
        finalAgentItemId: turn.final_agent_item_id || null,
      };
    });
  } catch {
    return null;
  }
}

function extractAgentText(itemJson) {
  if (!itemJson || typeof itemJson !== "string") return "";
  try {
    const parsed = JSON.parse(itemJson);
    if (typeof parsed?.text === "string") return parsed.text;
    if (Array.isArray(parsed?.content)) {
      return parsed.content
        .map((part) => (typeof part?.text === "string" ? part.text : ""))
        .filter(Boolean)
        .join("\n");
    }
    return "";
  } catch {
    return "";
  }
}

export async function getFinalAgentText(threadId, turnId, finalAgentItemId = null) {
  try {
    if (!threadId || !turnId) return "";
    const schema = await checkSchema();
    if (!schema.sqliteLoaded || !schema.threadHistoryOk) return "";
    const text = await withReadOnlyDb(schema.threadHistory, (db) => {
      if (finalAgentItemId) {
        const row = db
          .prepare(
            `SELECT item_json FROM thread_items
             WHERE thread_id = ? AND turn_id = ? AND item_id = ? LIMIT 1`
          )
          .get(threadId, turnId, finalAgentItemId);
        if (row?.item_json) {
          return extractAgentText(row.item_json);
        }
      }
      const fallback = db
        .prepare(
          `SELECT item_json FROM thread_items
           WHERE thread_id = ? AND turn_id = ? AND item_type = 'agentMessage'
           ORDER BY rollout_ordinal DESC LIMIT 1`
        )
        .get(threadId, turnId);
      if (fallback?.item_json) {
        return extractAgentText(fallback.item_json);
      }
      return "";
    });
    return typeof text === "string" ? text : "";
  } catch {
    return "";
  }
}

export async function getLastTurn(threadId) {
  try {
    if (!threadId) return null;
    const schema = await checkSchema();
    if (!schema.sqliteLoaded || !schema.threadHistoryOk) return null;
    return await withReadOnlyDb(schema.threadHistory, (db) => {
      const row = db
        .prepare(
          `SELECT turn_id, status, error_json, started_at, completed_at, final_agent_item_id
           FROM thread_turns
           WHERE thread_id = ?
           ORDER BY rollout_ordinal DESC LIMIT 1`
        )
        .get(threadId);
      if (!row) return null;
      return {
        turnId: row.turn_id,
        status: row.status,
        errorJson: row.error_json || null,
        startedAt: row.started_at ?? null,
        completedAt: row.completed_at ?? null,
        finalAgentItemId: row.final_agent_item_id || null,
      };
    });
  } catch {
    return null;
  }
}

export async function getQueuedCount(threadId) {
  try {
    if (!threadId) return 0;
    const schema = await checkSchema();
    if (!schema.sqliteLoaded || !schema.queueOk) return 0;
    const count = await withReadOnlyDb(schema.queue, (db) => {
      const row = db
        .prepare(`SELECT COUNT(*) AS c FROM queued_items WHERE thread_id = ?`)
        .get(threadId);
      return Number(row?.c || 0);
    });
    return Number.isFinite(count) ? count : 0;
  } catch {
    return 0;
  }
}

export async function getThreadInfo(threadId) {
  try {
    if (!threadId) return null;
    const schema = await checkSchema();
    if (!schema.sqliteLoaded || !schema.stateOk) return null;
    return await withReadOnlyDb(schema.state, (db) => {
      const row = db
        .prepare(
          `SELECT id, title, cwd
           FROM threads WHERE id = ? LIMIT 1`
        )
        .get(threadId);
      if (!row) return null;
      return {
        threadId: row.id,
        title: row.title || "",
        cwd: stripWinExtendedPrefix(row.cwd || ""),
      };
    });
  } catch {
    return null;
  }
}
