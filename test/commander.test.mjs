import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  PLUGIN_ROOT, BRIDGE_SCRIPT_PATH, getConversationMailboxDir, isThreadInConversationPool,
  loadSessions, saveSessions, removeConversationMailbox, removeWorkerFromConversationPool,
  addWorkerToConversationPool, appendConversationHistory, readRecentAllHistories,
} from "../scripts/shared.mjs";

// Never use a real queue, home directory, or Antigravity conversation database.
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agy-codex-test-"));
  const data = path.join(root, "data");
  const env = {
    CODEX_BIN: process.execPath, CODEX_HOME: root, PLUGIN_DATA: data,
    AGY_CONVERSATIONS_DIR: path.join(root, "conversations"),
  };
  fs.mkdirSync(env.AGY_CONVERSATIONS_DIR);
  fs.writeFileSync(path.join(root, "queue"),
    'console.log(process.argv.includes("--help") ? "queue --thread --message" : "Queued message simulated")');
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const conversationId = randomUUID();
  const threadId = randomUUID();
  const other = randomUUID();
  function run(args, input = "") {
    const res = spawnSync(process.execPath, args, {
      input, cwd: root, env: { ...process.env, ...env }, encoding: "utf8", timeout: 12000,
    });
    assert.equal(res.status, 0, res.error?.message || res.stderr);
    return JSON.parse(res.stdout);
  }
  function hook(lastUserInput, id = conversationId) {
    return run([path.join(PLUGIN_ROOT, "scripts", "commander-hook.mjs")],
      JSON.stringify({ lastUserInput, conversationId: id, workspacePaths: [root] }));
  }
  function cli(...args) {
    return run([BRIDGE_SCRIPT_PATH, ...args, "--thread", threadId, "--conversation-id", conversationId]);
  }
  return { root, data, env, conversationId, threadId, other, hook, cli, run };
}

async function connect(f) {
  const transport = new StdioClientTransport({
    command: process.execPath, args: [path.join(PLUGIN_ROOT, "server", "index.mjs")],
    env: f.env, cwd: f.root, stderr: "pipe",
  });
  const client = new Client({ name: "agy-codex-test", version: "1.0.0" });
  await client.connect(transport);
  return client;
}

test("agy-codex uses the same default directory before and after first launch", (t) => {
  const { root, env } = fixture(t);
  const defaultDir = path.join(root, ".gemini", "antigravity", "plugin_data", "agy-codex");
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import fs from "node:fs";
    import { resolveDataDir } from "./scripts/shared.mjs";
    const before = resolveDataDir();
    if (before !== process.env.EXPECTED_DATA_DIR) throw new Error("Unexpected data directory");
    fs.mkdirSync(before, { recursive: true });
    console.log(JSON.stringify([before, resolveDataDir()]));
  `], {
    cwd: PLUGIN_ROOT, encoding: "utf8",
    env: { ...process.env, ...env, HOME: root, USERPROFILE: root, PLUGIN_DATA: "${PLUGIN_DATA}", EXPECTED_DATA_DIR: defaultDir },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [defaultDir, defaultDir]);
});

test("panel markers bind, exit and resume a single pool", (t) => {
  const { data, hook, conversationId, threadId } = fixture(t);
  hook(`[AGY_CODEX:BIND thread="${threadId}" role="UI"]`);
  assert.equal(loadSessions(data)[conversationId].workers[0].role, "UI");
  hook("[AGY_CODEX:EXIT]");
  assert.equal(loadSessions(data)[conversationId].active, false);
  hook("[AGY_CODEX:ENTER]");
  assert.ok(isThreadInConversationPool(data, conversationId, threadId).allowed);
});

test("hook ignores quoted markers and refuses invalid thread or conversation IDs", (t) => {
  const { data, hook, threadId } = fixture(t);
  assert.deepEqual(hook(`写文档 [AGY_CODEX:BIND thread="${threadId}"]`), {});
  assert.deepEqual(hook('[AGY_CODEX:BIND thread="bad-id"]'), {});
  assert.deepEqual(hook("/codex-bridge", "invalid"), {});
  assert.deepEqual(loadSessions(data), {});
});

test("bind, deduplicate, exit, resume and remove a worker in one conversation", (t) => {
  const { data, hook, conversationId, threadId, other } = fixture(t);
  const command = `/codex-bridge ${threadId}`;
  assert.ok(hook(command).injectSteps);
  assert.deepEqual(hook(command), {});
  assert.equal(loadSessions(data)[conversationId].workspaceDir, undefined);
  const allowed = (id) => isThreadInConversationPool(data, id, threadId).allowed;
  assert.equal(allowed(conversationId), true);
  assert.equal(allowed(other), false);
  assert.equal(allowed(""), false);
  assert.equal(addWorkerToConversationPool(data, other, { threadId }), null);
  hook("不要退出指挥模式");
  assert.equal(allowed(conversationId), true);
  hook("退出指挥模式");
  assert.equal(allowed(conversationId), false);
  hook("/codex-bridge");
  assert.equal(allowed(conversationId), true);
  removeWorkerFromConversationPool(data, conversationId, threadId);
  assert.equal(allowed(conversationId), false);
  assert.match(JSON.stringify(hook("继续")), /已移出/);
});

test("cleanup only touches a validated single conversation and ignores unrelated DBs", (t) => {
  const { data, env, hook, conversationId, threadId, other } = fixture(t);
  for (const id of [conversationId, other]) appendConversationHistory(data, id, { threadId });
  fs.writeFileSync(path.join(env.AGY_CONVERSATIONS_DIR, "index.db"), "");
  hook("hello");
  assert.equal(readRecentAllHistories(data).length, 2);
  assert.throws(() => removeConversationMailbox(data, ".."));
  assert.throws(() => getConversationMailboxDir(data, "."));
  fs.writeFileSync(path.join(env.AGY_CONVERSATIONS_DIR, conversationId + ".db"), "");
  hook("hello");
  assert.deepEqual(readRecentAllHistories(data).map((r) => r.conversationId), [conversationId]);
});

test("CLI routes replies to the requested data directory and matches only the requested message", (t) => {
  const { root, cli, data, conversationId } = fixture(t);
  const alternate = path.join(root, "alternate");
  const opts = ["--data-dir", alternate, "--force-mailbox"];
  cli("reply", "--message", "unrelated", ...opts);
  cli("reply", "--message", "wrong", "--in-reply-to", "different", ...opts);
  cli("reply", "--message", "expected result", "--in-reply-to", "expected", ...opts);
  const reply = cli("wait", "--in-reply-to", "expected", "--data-dir", alternate,
    "--timeout-sec", "3", "--max-inline-chars", "4");
  assert.equal(reply.message.inReplyTo, "expected");
  assert.equal(fs.readFileSync(reply.message.fullReplyPath, "utf8"), "expected result");
  assert.equal(path.dirname(reply.message.fullReplyPath), path.join(getConversationMailboxDir(alternate, conversationId), "replies"));
  assert.equal(fs.existsSync(data), false);
});

test("multi-thread waits keep replies paired with their original thread and skip progress", (t) => {
  const { data, cli, conversationId, threadId, other, run } = fixture(t);
  for (const [id, tid] of [["first", threadId], ["second", other]]) {
    appendConversationHistory(data, conversationId, { id, threadId: tid, direction: "agy->codex" });
  }
  cli("reply", "--force-mailbox", "--message", "mismatched", "--in-reply-to", "second");
  cli("reply", "--force-mailbox", "--message", "working", "--in-reply-to", "first", "--status", "progress");
  cli("reply", "--force-mailbox", "--message", "one", "--in-reply-to", "first");
  run([BRIDGE_SCRIPT_PATH, "reply", "--force-mailbox", "--message", "two",
    "--thread", other, "--conversation-id", conversationId, "--in-reply-to", "second"]);
  const result = cli("wait", "--threads", [threadId, other].join(","), "--in-reply-to", "first,second",
    "--mode", "all", "--timeout-sec", "3");
  assert.deepEqual(result.received.map((item) => item.message.body), ["one", "two"]);
  assert.equal(result.progressUpdates[0].message.body, "working");
  assert.deepEqual(result.remainingThreads, []);
});

test("MCP limits model-visible data and dispatches only into active pools", async (t) => {
  const f = fixture(t);
  const { threadId, conversationId, other, data } = f;
  f.hook(`/codex-bridge ${threadId}`);
  f.hook(`/codex-bridge ${randomUUID()}`, other);
  appendConversationHistory(data, other, { body: "private-preview" + "x".repeat(300), timestamp: new Date().toISOString() });
  const client = await connect(f);
  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  try {
    const tools = (await client.listTools()).tools;
    const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, "plugin.json"), "utf8"));
    assert.equal(manifest.name, "agy-codex");
    assert.equal(manifest.displayName, manifest.name);
    assert.equal(client.getServerVersion().name, manifest.name);
    const entry = tools.find((tool) => tool.name === "open_agy_codex");
    assert.equal(entry.title, manifest.displayName);
    const uri = entry._meta.ui.resourceUri;
    assert.equal(uri, "ui://agy-codex/app.html");
    if (fs.existsSync(path.join(PLUGIN_ROOT, "ui", "dist", "app.html"))) {
      const panel = await client.readResource({ uri });
      assert.match(panel.contents[0].text, /<h1>agy-codex<\/h1>/);
    }
    assert.equal(tools.filter((tool) => tool._meta?.ui?.visibility?.includes("app")).length, 5);
    const open = await call("open_agy_codex");
    assert.deepEqual(open.structuredContent, { prefillThreadId: "" });
    assert.doesNotMatch(JSON.stringify(open), /private-preview/);
    const state = await call("app_get_state");
    assert.equal(state.structuredContent.codex.available, true);
    assert.equal(state.structuredContent.recentMessages[0].body.length, 161);
    const status = await call("codex_status", { conversationId });
    assert.equal(status.structuredContent.pools.length, 1);
    assert.ok(!JSON.stringify(status).includes(other));
    assert.ok((await call("codex_status")).isError);
    const task = { threadId, message: "simulated task" };
    assert.ok((await call("codex_send", task)).isError);
    assert.ok((await call("codex_send", { ...task, conversationId: other })).isError);
    const sent = await call("codex_send", { ...task, conversationId });
    assert.equal(sent.structuredContent.ok, true, JSON.stringify(sent));
    assert.ok(sent.structuredContent.waitCommand.includes(sent.structuredContent.id));
    const batch = await call("codex_dispatch_many", { conversationId, tasks: [task, task] });
    assert.equal(batch.structuredContent.dispatched, 1);
    assert.equal(batch.structuredContent.failed, 1);
    f.hook("退出指挥模式");
    assert.ok((await call("codex_send", { ...task, conversationId })).isError);
    assert.ok((await call("app_clear_session", { conversationId: "invalid" })).isError);
    const cleared = await call("app_clear_session", { conversationId });
    assert.ok(!cleared.isError);
    assert.equal(fs.existsSync(getConversationMailboxDir(data, conversationId)), false);
    assert.equal(loadSessions(data)[conversationId], undefined);
    assert.equal(readRecentAllHistories(data).length, 1);
    assert.ok(loadSessions(data)[other]);
  } finally {
    await client.close();
  }
  assert.equal(fs.existsSync(path.join(data, "http-bridge.json")), false);
});

test("a CLI with a version but no queue command is not marked ready", async (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.root, "queue"), "process.exitCode = 1");
  const client = await connect(f);
  try {
    const state = await client.callTool({ name: "app_get_state", arguments: {} });
    assert.equal(state.structuredContent.codex.available, false);
    assert.match(state.structuredContent.codex.error, /codex queue/);
  } finally {
    await client.close();
  }
});

test("local bridge routes by explicit conversation when a thread belongs to multiple pools", async (t) => {
  const f = fixture(t);
  const { threadId, conversationId, other, data } = f;
  saveSessions(data, Object.fromEntries([conversationId, other].map((id) =>
    [id, { active: true, conversationId: id, workers: [{ threadId }] }])));
  const client = await connect(f);
  try {
    const { token, port } = JSON.parse(fs.readFileSync(path.join(data, "http-bridge.json")));
    const post = (msg, auth = token) => fetch(`http://127.0.0.1:${port}/reply`, {
      method: "POST", headers: { "x-bridge-token": auth }, body: JSON.stringify(msg),
    }).then((res) => res.status);
    const msg = { threadId, body: "example" };
    assert.equal(await post(msg, "invalid"), 403);
    assert.equal(await post(msg), 409);
    assert.equal(await post({ ...msg, conversationId, mailboxDir: f.root }), 409);
    const reply = f.cli("reply", "--message", "local test", "--in-reply-to", "sample");
    assert.equal(reply.deliveredVia, "http-push-mcp-bridge");
    assert.equal(readRecentAllHistories(data).length, 1);
    assert.equal(readRecentAllHistories(data)[0].conversationId, conversationId);
  } finally {
    await client.close();
  }
});

test("automatic turn capture reads only the matching SQLite row, even without duration_ms", (t) => {
  const { root, cli, threadId } = fixture(t);
  const file = path.join(root, "thread_history_1.sqlite");
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE thread_turns(thread_id,turn_id,rollout_ordinal,status,error_json,started_at,completed_at,final_agent_item_id);
    CREATE TABLE thread_items(thread_id,turn_id,item_id,rollout_ordinal,item_json,item_type);`);
  db.prepare("INSERT INTO thread_turns VALUES (?, 'turn', 1, 'completed', NULL, 1, 2, 'answer')").run(threadId);
  const item = db.prepare("INSERT INTO thread_items VALUES (?, 'turn', ?, ?, ?, ?)");
  item.run(threadId, "request", 1, JSON.stringify({ text: "Message-ID: request1 type=task" }), "userMessage");
  item.run(threadId, "answer", 2, JSON.stringify({ text: "STATUS: done\nok" }), "agentMessage");
  db.close();
  const before = fs.readFileSync(file);
  const result = cli("wait", "--in-reply-to", "request1", "--timeout-sec", "6");
  assert.equal(result.transport, "codex-turn-watcher");
  assert.equal(result.message.body, "STATUS: done\nok");
  assert.deepEqual(fs.readFileSync(file), before);
});
