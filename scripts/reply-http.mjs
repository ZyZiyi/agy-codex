import { makeMessageId, sanitizeSlot } from "./shared.mjs";

const MAX_BYTES = 1024 * 1024;

// Used by both the MCP bridge and the short-lived wait listener.
export function receiveReply(req, res, token, onMessage) {
  if (req.method !== "POST" || req.url !== "/reply") {
    res.writeHead(404).end();
    return;
  }
  if (req.headers["x-bridge-token"] !== token) {
    res.writeHead(403).end();
    return;
  }
  const chunks = [];
  let bytes = 0;
  req.on("data", (chunk) => {
    if (res.writableEnded) return;
    bytes += chunk.length;
    if (bytes > MAX_BYTES) {
      res.writeHead(413, { Connection: "close" }).end();
      return;
    }
    chunks.push(chunk);
  });
  req.on("end", () => {
    if (res.writableEnded) return;
    try {
      const msg = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (typeof msg?.threadId !== "string" || !msg.threadId || typeof msg.body !== "string") {
        res.writeHead(400).end();
        return;
      }
      sanitizeSlot(msg.threadId);
      msg.id = sanitizeSlot(msg.id || makeMessageId("codex"));
      if (msg.inReplyTo) sanitizeSlot(msg.inReplyTo);
      onMessage(msg);
    } catch {
      if (!res.headersSent) res.writeHead(400).end("Invalid reply");
    }
  });
}
