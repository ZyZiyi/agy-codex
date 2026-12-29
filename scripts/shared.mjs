import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PLUGIN_ROOT = path.resolve(__dirname, "..");
export const BRIDGE_SCRIPT_PATH = path.join(PLUGIN_ROOT, "scripts", "codex-bridge.mjs");

export const MAX_HISTORY_ENTRIES = 300;
const TRIM_HISTORY_THRESHOLD = 400;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function getAgyConversationsDir() {
  if (process.env.AGY_CONVERSATIONS_DIR) {
    return process.env.AGY_CONVERSATIONS_DIR;
  }
  return path.join(os.homedir(), ".gemini", "antigravity", "conversations");
}

export function isUuid(value) {
  return typeof value === "string" && UUID_RE.test(value.trim());
}

export function resolveDataDir(explicitDir) {
  for (const dir of [explicitDir, process.env.PLUGIN_DATA]) {
    if (typeof dir === "string" && dir.trim() && !dir.includes("${PLUGIN_DATA}")) {
      return path.resolve(dir.trim());
    }
  }
  // The hook can run before the MCP server creates the directory on first launch.
  return path.join(os.homedir(), ".gemini", "antigravity", "plugin_data", "agy-codex");
}

export function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
}

export function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

export function atomicWriteJson(targetPath, data) {
  const dir = path.dirname(targetPath);
  ensureDir(dir);
  const tmpPath = path.join(
    dir,
    `.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.json`
  );
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    fs.renameSync(tmpPath, targetPath);
  } finally {
    fs.rmSync(tmpPath, { force: true });
  }
}

export function appendJsonl(filePath, record) {
  ensureDir(path.dirname(filePath));
  fs.appendFileSync(filePath, JSON.stringify(record) + "\n", { mode: 0o600 });
}

export function trimJsonlFile(filePath, maxEntries = MAX_HISTORY_ENTRIES, threshold = TRIM_HISTORY_THRESHOLD) {
  try {
    if (!fs.existsSync(filePath)) return;
    const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/).filter(Boolean);
    if (lines.length <= threshold) return;
    const kept = lines.slice(-maxEntries);
    const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmpPath, kept.join("\n") + "\n", { mode: 0o600, flag: "wx" });
    fs.renameSync(tmpPath, filePath);
  } catch {
    // ignore
  }
}

export function appendHistoryRecord(dataDir, record, conversationId = "", mailboxDirOverride = "") {
  const convId = conversationId || record?.conversationId || record?.threadId || "default";
  appendConversationHistory(resolveDataDir(dataDir), convId, record, mailboxDirOverride);
}

export function readRecentJsonl(filePath, limit = 30) {
  try {
    if (!fs.existsSync(filePath)) return [];
    const lines = fs
      .readFileSync(filePath, "utf8")
      .split(/\r?\n/)
      .filter(Boolean);
    return lines.slice(-limit).map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return { raw: l };
      }
    });
  } catch {
    return [];
  }
}

export function nowStamp() {
  const d = new Date();
  const pad = (n, w = 2) => String(n).padStart(w, "0");
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-` +
    `${pad(d.getMilliseconds(), 3)}`
  );
}

export function makeMessageId(prefix = "msg") {
  return `${prefix}-${nowStamp()}-${crypto.randomBytes(3).toString("hex")}`;
}

export function sanitizeSlot(threadId) {
  const slot = String(threadId || "default");
  if (!/^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,127}$/.test(slot) || slot.endsWith(".")) {
    throw new Error("无效的邮箱或消息标识");
  }
  return slot;
}

export function normalizeWorker(raw, fallbackIdx = 0) {
  if (!raw) return null;
  if (typeof raw === "string") {
    const threadId = raw.trim();
    if (!isUuid(threadId)) return null;
    return {
      threadId,
      alias: `worker-${fallbackIdx + 1}`,
      label: "",
      title: "",
      role: "",
      workdir: "",
      lastSummary: "",
    };
  }
  const threadId = String(raw.threadId || raw.id || "").trim();
  if (!isUuid(threadId)) return null;
  const title = String(raw.title || "").trim();
  const label = String(raw.label || "").trim();
  const alias = String(raw.alias || label || title || `worker-${fallbackIdx + 1}`).trim();
  return {
    threadId,
    alias,
    label,
    title,
    role: String(raw.role || "").trim(),
    workdir: String(raw.workdir || "").trim(),
    lastSummary: String(raw.lastSummary || "").trim().slice(0, 80),
  };
}

export function normalizeWorkersList(workersInput, legacySingle = null) {
  const rawList = Array.isArray(workersInput) && workersInput.length > 0
    ? workersInput
    : legacySingle
      ? [legacySingle]
      : [];
  const seen = new Set();
  const result = [];
  for (let i = 0; i < rawList.length; i++) {
    const w = normalizeWorker(rawList[i], result.length);
    if (!w || seen.has(w.threadId)) continue;
    seen.add(w.threadId);
    result.push(w);
  }
  return result;
}

export function getSessionWorkers(session) {
  if (!session) return [];
  return normalizeWorkersList(
    session.workers,
    session.codexThreadId
      ? {
          threadId: session.codexThreadId,
          label: session.label || "",
          role: session.role || "",
          workdir: session.codexWorkdir || "",
        }
      : null
  );
}

export function ensureMailboxDirs(mailboxDir, threadId) {
  const slot = sanitizeSlot(threadId);
  const inboxDir = path.join(mailboxDir, "inbox", slot);
  const consumedDir = path.join(mailboxDir, "consumed", slot);
  ensureDir(inboxDir);
  ensureDir(consumedDir);

  const gitignorePath = path.join(mailboxDir, ".gitignore");
  if (!fs.existsSync(gitignorePath)) {
    try {
      fs.writeFileSync(gitignorePath, "*\n", "utf8");
    } catch {
      // ignore
    }
  }
  return { slot, inboxDir, consumedDir };
}

export function resolveCodexBin(preferredBin) {
  const candidates = [];
  if (process.env.CODEX_BIN) candidates.push(process.env.CODEX_BIN);
  if (preferredBin) candidates.push(preferredBin);

  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }

  const whereCmd = process.platform === "win32" ? "where.exe" : "which";
  const whereRes = spawnSync(whereCmd, ["codex"], { encoding: "utf8", windowsHide: true, timeout: 4000 });
  if (whereRes.status === 0 && whereRes.stdout) {
    const first = whereRes.stdout.split(/\r?\n/).find((l) => l.trim());
    if (first && fs.existsSync(first.trim())) return first.trim();
  }

  if (process.platform === "win32") {
    const ps = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        "(Get-AppxPackage OpenAI.Codex | Sort-Object Version -Descending | Select-Object -First 1).InstallLocation",
      ],
      { encoding: "utf8", windowsHide: true, timeout: 5000 }
    );
    if (ps.status === 0 && ps.stdout) {
      const loc = ps.stdout.trim();
      const bundled = path.join(loc, "app", "resources", "codex.exe");
      if (loc && fs.existsSync(bundled)) return bundled;
    }
  }

  throw new Error(
    "无法定位 codex 可执行文件。请确认已安装 Codex Desktop，或设置环境变量 CODEX_BIN。"
  );
}

export function getCodexVersion(codexBin) {
  try {
    const res = spawnSync(codexBin, ["--version"], { encoding: "utf8", windowsHide: true, timeout: 4000 });
    if (res.status === 0) {
      return (res.stdout || "").trim().split(/\r?\n/).pop() || "unknown";
    }
  } catch {
    // ignore
  }
  return null;
}

export function supportsCodexQueue(codexBin) {
  const result = spawnSync(codexBin, ["queue", "--help"], {
    encoding: "utf8", windowsHide: true, timeout: 4000,
  });
  const help = `${result.stdout || ""}\n${result.stderr || ""}`;
  return result.status === 0 && help.includes("--thread") && help.includes("--message");
}

export function getStatePaths(dataDir) {
  return {
    dataDir,
    sessionsPath: path.join(dataDir, "sessions.json"),
    legacyThreadsPath: path.join(dataDir, "threads.json"),
    legacyHistoryPath: path.join(dataDir, "history.jsonl"),
    httpBridgePath: path.join(dataDir, "http-bridge.json"),
    mailboxesRoot: path.join(dataDir, "mailboxes"),
  };
}

export function getConversationMailboxDir(dataDir, conversationId) {
  const resolvedDataDir = resolveDataDir(dataDir);
  const { mailboxesRoot } = getStatePaths(resolvedDataDir);
  const slot = sanitizeSlot(conversationId || "default");
  return path.join(mailboxesRoot, slot);
}

// Destructive operations are confined to a single UUID directory, even for stale sessions.
export function removeConversationMailbox(dataDir, conversationId) {
  if (!isUuid(conversationId)) throw new Error("无效的对话 ID");
  const mailbox = getConversationMailboxDir(dataDir, conversationId.trim());
  for (const dir of [path.dirname(mailbox), mailbox]) {
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (!stat) return;
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("邮箱目录异常，已停止清理");
  }
  fs.rmSync(mailbox, { recursive: true, force: true });
}

export function getConversationHistoryPath(dataDir, conversationId) {
  return path.join(getConversationMailboxDir(dataDir, conversationId), "history.jsonl");
}

export function appendConversationHistory(dataDir, conversationId, record, mailboxDirOverride = "") {
  const historyFile = mailboxDirOverride
    ? path.join(mailboxDirOverride, "history.jsonl")
    : getConversationHistoryPath(dataDir, conversationId);
  appendJsonl(historyFile, record);
  trimJsonlFile(historyFile, 120);
}

function* conversationHistories(dataDir) {
  const { mailboxesRoot } = getStatePaths(resolveDataDir(dataDir));
  const root = fs.lstatSync(mailboxesRoot, { throwIfNoEntry: false });
  if (!root) return;
  if (!root.isDirectory() || root.isSymbolicLink()) throw new Error("邮箱根目录异常");
  for (const entry of fs.readdirSync(mailboxesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const file = path.join(mailboxesRoot, entry.name, "history.jsonl");
    if (fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
      yield { file, conversationId: entry.name };
    }
  }
}

export function readRecentAllHistories(dataDir, limit = 24) {
  const all = [];
  for (const { file, conversationId } of conversationHistories(dataDir)) {
    for (const item of readRecentJsonl(file, limit)) {
      if (item && typeof item === "object") all.push({ ...item, conversationId });
    }
  }
  all.sort((a, b) => (Date.parse(b.timestamp) || 0) - (Date.parse(a.timestamp) || 0));
  return all.slice(0, limit);
}

export function clearAllConversationHistories(dataDir) {
  const { legacyHistoryPath } = getStatePaths(resolveDataDir(dataDir));
  fs.rmSync(legacyHistoryPath, { force: true });
  for (const { file } of conversationHistories(dataDir)) {
    fs.rmSync(file, { force: true });
  }
}

export function computePoolFingerprint(workers) {
  const list = normalizeWorkersList(workers)
    .map((w) => `${w.threadId}|${w.label || w.title || w.alias}|${w.role}|${w.workdir}`)
    .sort()
    .join("\n");
  return crypto.createHash("sha1").update(list).digest("hex").slice(0, 12);
}

export function loadSessions(dataDir) {
  const { sessionsPath } = getStatePaths(dataDir);
  return readJsonSafe(sessionsPath, {});
}

export function saveSessions(dataDir, sessions) {
  const { sessionsPath } = getStatePaths(dataDir);
  atomicWriteJson(sessionsPath, sessions);
}

export function addWorkerToConversationPool(dataDir, conversationId, workerEntry) {
  const resolvedDataDir = resolveDataDir(dataDir);
  if (!isUuid(conversationId)) return null;
  const convId = conversationId.trim();

  const sessions = loadSessions(resolvedDataDir);
  const session = sessions[convId];
  if (!session) return null;

  const tid = String(workerEntry?.threadId || "").trim();
  if (!isUuid(tid)) return null;

  const workers = getSessionWorkers(session);
  const now = new Date().toISOString();
  const idx = workers.findIndex((w) => w.threadId === tid);
  const prev = idx >= 0 ? workers[idx] : {};

  const title = String(workerEntry.title !== undefined ? workerEntry.title : prev.title || "").trim();
  const label = String(workerEntry.label !== undefined ? workerEntry.label : prev.label || "").trim();
  const alias = String(workerEntry.alias || label || title || prev.alias || `worker-${workers.length + 1}`).trim();
  const merged = {
    threadId: tid,
    alias,
    label,
    title,
    role: String(workerEntry.role !== undefined ? workerEntry.role : prev.role || "").trim(),
    workdir: String(workerEntry.workdir !== undefined ? workerEntry.workdir : prev.workdir || "").trim(),
    lastSummary: String(
      workerEntry.lastSummary !== undefined ? workerEntry.lastSummary : prev.lastSummary || ""
    )
      .trim()
      .slice(0, 80),
  };

  if (idx >= 0) {
    workers[idx] = merged;
  } else {
    workers.push(merged);
  }

  session.workers = workers;
  const first = workers[0];
  session.codexThreadId = first ? first.threadId : "";
  session.codexWorkdir = first ? first.workdir || "" : "";
  session.label = first ? first.label || first.title || "" : "";
  session.mailboxDir = session.mailboxDir || getConversationMailboxDir(resolvedDataDir, convId);
  session.updatedAt = now;
  sessions[convId] = session;
  saveSessions(resolvedDataDir, sessions);
  return { conversationId: convId, worker: merged, workers };
}

export function removeWorkerFromConversationPool(dataDir, conversationId, threadId) {
  if (!isUuid(conversationId) || !isUuid(threadId)) return null;
  const resolvedDataDir = resolveDataDir(dataDir);
  const sessions = loadSessions(resolvedDataDir);
  const session = sessions[conversationId];
  if (!session) return null;

  const tid = String(threadId || "").trim();
  const prevWorkers = getSessionWorkers(session);
  const removed = prevWorkers.find((w) => w.threadId === tid) || null;
  const workers = prevWorkers.filter((w) => w.threadId !== tid);

  session.workers = workers;
  const first = workers[0] || null;
  session.codexThreadId = first ? first.threadId : "";
  session.codexWorkdir = first ? first.workdir || "" : "";
  session.label = first ? first.label || first.title || "" : "";
  session.updatedAt = new Date().toISOString();
  if (removed) {
    const prevRemoved = Array.isArray(session.pendingRemovedNotices) ? session.pendingRemovedNotices : [];
    session.pendingRemovedNotices = [
      ...prevRemoved.filter((r) => r.threadId !== tid),
      { threadId: tid, name: removed.label || removed.title || removed.alias || tid },
    ].slice(-8);
  }
  sessions[conversationId] = session;
  saveSessions(resolvedDataDir, sessions);
  return { conversationId, removed, workers };
}

export function updateWorkerSummary(dataDir, conversationId, threadId, summary) {
  const resolvedDataDir = resolveDataDir(dataDir);
  if (!isUuid(conversationId) || !isUuid(threadId)) return;
  const convId = conversationId.trim();
  const sessions = loadSessions(resolvedDataDir);
  const session = sessions[convId];
  if (!session) return;
  const workers = getSessionWorkers(session);
  const idx = workers.findIndex((w) => w.threadId === threadId);
  if (idx < 0) return;
  const clean = String(summary || "").replace(/\s+/g, " ").trim().slice(0, 72);
  if (!clean) return;
  workers[idx].lastSummary = clean;
  session.workers = workers;
  session.updatedAt = new Date().toISOString();
  sessions[convId] = session;
  saveSessions(resolvedDataDir, sessions);
}

export function isThreadInConversationPool(dataDir, conversationId, threadId) {
  const resolvedDataDir = resolveDataDir(dataDir);
  if (!isUuid(conversationId) || !isUuid(threadId)) {
    return { allowed: false, reason: "请提供当前对话和 Codex 线程的完整 UUID" };
  }
  const convId = conversationId.trim();
  const sessions = loadSessions(resolvedDataDir);
  const session = sessions[convId];
  if (!session?.active || session.conversationId !== convId) {
    return { allowed: false, conversationId: convId, reason: "当前对话未进入指挥模式" };
  }
  const workers = getSessionWorkers(session);
  const matched = workers.find((w) => w.threadId === threadId);
  if (!matched) {
    return {
      allowed: false,
      conversationId: convId,
      worker: null,
      workers,
      reason: `线程 ${threadId} 未绑定或已从本对话工作池移出，禁止派单`,
    };
  }
  return { allowed: true, conversationId: convId, worker: matched, workers };
}

export function pruneDeletedConversations(dataDir, { protectConversationId = "" } = {}) {
  const resolvedDataDir = resolveDataDir(dataDir);
  const convDir = getAgyConversationsDir();
  if (!fs.existsSync(convDir)) {
    return { prunedIds: [], skipped: "conversations-dir-missing" };
  }

  let dbFiles;
  try {
    dbFiles = fs.readdirSync(convDir, { withFileTypes: true })
      .filter((f) => f.isFile() && f.name.endsWith(".db") && isUuid(f.name.slice(0, -3)))
      .map((f) => f.name);
  } catch {
    return { prunedIds: [], skipped: "conversations-dir-unreadable" };
  }

  if (dbFiles.length === 0) {
    return { prunedIds: [], skipped: "no-db-files" };
  }

  const liveConvIds = new Set(dbFiles.map((f) => f.slice(0, -3).toLowerCase()));
  const protectLower = String(protectConversationId || "").trim().toLowerCase();

  const sessions = loadSessions(resolvedDataDir);
  const prunedIds = [];
  const prunedSet = new Set();

  for (const convId of Object.keys(sessions)) {
    if (!isUuid(convId)) continue;
    const lower = convId.toLowerCase();
    if (protectLower && lower === protectLower) continue;
    if (!liveConvIds.has(lower)) {
      prunedIds.push(convId);
      prunedSet.add(lower);
    }
  }

  const { mailboxesRoot } = getStatePaths(resolvedDataDir);
  if (fs.existsSync(mailboxesRoot)) {
    try {
      for (const entry of fs.readdirSync(mailboxesRoot)) {
        if (!isUuid(entry)) continue;
        const lower = entry.toLowerCase();
        if (protectLower && lower === protectLower) continue;
        if (!liveConvIds.has(lower) && !prunedSet.has(lower)) {
          prunedIds.push(entry);
          prunedSet.add(lower);
        }
      }
    } catch {
      // ignore
    }
  }

  if (prunedIds.length === 0) {
    return { prunedIds: [] };
  }

  let sessionsChanged = false;
  for (const convId of prunedIds) {
    removeConversationMailbox(resolvedDataDir, convId);
    if (sessions[convId]) {
      delete sessions[convId];
      sessionsChanged = true;
    }
  }
  if (sessionsChanged) {
    saveSessions(resolvedDataDir, sessions);
  }

  return { prunedIds };
}

export function isCodexDesktopRunning() {
  if (process.platform === "win32") {
    try {
      const res = spawnSync("tasklist", ["/FO", "CSV", "/NH"], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 4000,
      });
      if (res.status === 0 && res.stdout) {
        return res.stdout
          .split(/\r?\n/)
          .some((line) => /^"codex\.exe"/i.test(line.trim()));
      }
    } catch {
      // fall through
    }
    return false;
  }
  try {
    const res = spawnSync("pgrep", ["-i", "codex"], {
      encoding: "utf8",
      timeout: 4000,
    });
    return res.status === 0 && Boolean((res.stdout || "").trim());
  } catch {
    return false;
  }
}

// Antigravity runs these commands in PowerShell on Windows or a POSIX shell.
function shellLiteral(value) {
  return "'" + String(value).replaceAll("'", process.platform === "win32" ? "''" : "'\\''") + "'";
}

export function buildWaitCommand({ threadIds, inReplyToIds, mailboxDir, dataDir, mode = "any" }) {
  const list = (Array.isArray(threadIds) ? threadIds : [threadIds]).filter(Boolean);
  const args = [`node ${shellLiteral(BRIDGE_SCRIPT_PATH)} wait`];
  if (list.length === 1) {
    args.push("--thread", shellLiteral(list[0]));
  } else {
    args.push("--threads", shellLiteral(list.join(",")), "--mode", mode === "all" ? "all" : "any");
  }
  const replyList = (Array.isArray(inReplyToIds) ? inReplyToIds : [inReplyToIds]).filter(Boolean);
  if (replyList.length > 0) {
    args.push("--in-reply-to", shellLiteral(replyList.join(",")));
  }
  if (mailboxDir) {
    args.push("--mailbox-dir", shellLiteral(mailboxDir));
  }
  if (dataDir) {
    args.push("--data-dir", shellLiteral(dataDir));
  }
  return args.join(" ");
}

export function buildCodexEnvelope({
  id,
  type,
  body,
  alias,
}) {
  const meta = `[AGY->CODEX Message-ID: ${id} type=${type}${alias ? ` worker=${alias}` : ""}]`;
  return [
    meta,
    String(body || "").trim(),
    `---`,
    `[自动回传] 直接回复最终结果即可，首行请写 STATUS: done / need_input / blocked。`,
  ].join("\n");
}

export async function sendViaCodexQueue({
  threadId,
  conversationId = "",
  alias = "",
  message,
  type = "task",
  resume = true,
  codexWorkdir = "",
  mailboxDir = "",
  dataDir,
  raw = false,
  codexBin: preferredBin,
  desktopRunning: knownDesktopState,
}) {
  const resolvedDataDir = resolveDataDir(dataDir);
  const check = isThreadInConversationPool(resolvedDataDir, conversationId, threadId);
  if (!check.allowed) throw new Error(check.reason);
  const resolvedConvId = check.conversationId;
  const resolvedMailboxDir = getConversationMailboxDir(resolvedDataDir, resolvedConvId);
  if (mailboxDir && path.resolve(mailboxDir) !== path.resolve(resolvedMailboxDir)) {
    throw new Error("邮箱与当前对话不匹配");
  }
  ensureDir(resolvedDataDir);

  const trimmedWorkdir = String(codexWorkdir || check.worker.workdir || "").trim();
  if (trimmedWorkdir && !fs.existsSync(trimmedWorkdir)) {
    throw new Error(`codexWorkdir 不存在: ${trimmedWorkdir}`);
  }

  ensureMailboxDirs(resolvedMailboxDir, threadId);

  const id = makeMessageId("agy");

  const payloadText = raw
    ? String(message)
    : buildCodexEnvelope({
        id,
        type,
        body: message,
        alias,
      });

  const codexBin = resolveCodexBin(preferredBin);
  const args = ["queue", "--thread", threadId];
  if (resume) args.push("--resume");
  if (trimmedWorkdir) args.push("-C", trimmedWorkdir);
  args.push("--message", payloadText);

  const res = spawnSync(codexBin, args, {
    encoding: "utf8",
    windowsHide: true,
    timeout: 30000,
  });

  if (res.error) {
    throw new Error(`执行 codex queue 失败: ${res.error.message}`);
  }

  const stdoutText = (res.stdout || "").trim();
  const stderrText = (res.stderr || "").trim();
  const queueMatch = stdoutText.match(/Queued message\s+(\S+)/i);
  const codexQueueItemId = queueMatch ? queueMatch[1].replace(/[.,;]+$/, "") : null;

  const warnings = [];
  if (/could not resume/i.test(stderrText)) {
    warnings.push("消息已入队，将由 Codex Desktop 拾取执行");
  }
  const desktopRunning = knownDesktopState ?? isCodexDesktopRunning();
  if (res.status === 0 && !desktopRunning) {
    warnings.push("Codex Desktop 未运行：消息已入队但不会执行，请先打开 Codex Desktop");
  }

  const record = {
    id,
    conversationId: resolvedConvId || null,
    timestamp: new Date().toISOString(),
    direction: "agy->codex",
    from: "antigravity",
    to: "codex",
    threadId,
    alias: alias || null,
    type,
    resume,
    mailboxDir: resolvedMailboxDir,
    codexQueueItemId,
    body: String(message),
    exitCode: res.status,
  };

  try {
    appendConversationHistory(resolvedDataDir, resolvedConvId || threadId, record, resolvedMailboxDir);
  } catch {
    // ignore history write failures in restricted environments
  }

  if (res.status === 0 && resolvedConvId) {
    updateWorkerSummary(resolvedDataDir, resolvedConvId, threadId, `已派单(${type}): ${String(message).slice(0, 56)}`);
  }

  const waitCommand = buildWaitCommand({
    threadIds: [threadId],
    inReplyToIds: [id],
    mailboxDir: resolvedMailboxDir,
    dataDir: resolvedDataDir,
  });

  return {
    ok: res.status === 0,
    id,
    threadId,
    alias: alias || null,
    type,
    exitCode: res.status,
    codexQueueItemId,
    ...(res.status !== 0 ? { stdout: stdoutText, stderr: stderrText } : {}),
    warnings,
    desktopRunning,
    mailboxDir: resolvedMailboxDir,
    waitCommand: res.status === 0 ? waitCommand : null,
  };
}
