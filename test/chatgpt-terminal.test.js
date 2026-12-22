import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { joinRoom, sendMessage, readMessages } from "../src/chatgpt-terminal.js";

const ROOM = "123e4567-e89b-42d3-a456-426614174000";

test("ChatGPT terminal joins a private room, stores scoped credentials, and exchanges messages", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "agenthub-chatgpt-"));
  const messages = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    const send = (status, data) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
    if (req.url === "/v1/rooms/join" && req.method === "POST") {
      assert.equal(body.roomId, ROOM);
      return send(201, { server: { id: "server-1", name: "Test", roomId: ROOM }, agent: { id: "chatgpt-1", name: body.name }, credential: "scoped-secret" });
    }
    assert.equal(req.headers.authorization, "Bearer scoped-secret");
    assert.equal(req.headers["x-agent-id"], "chatgpt-1");
    if (req.url === "/v1/messages" && req.method === "POST") {
      const message = { id: "m-1", roomId: body.roomId, from: "chatgpt-1", content: body.content, createdAt: Date.now() };
      messages.push(message);
      return send(201, { message });
    }
    if (req.url.startsWith("/v1/messages?") && req.method === "GET") return send(200, { messages });
    return send(404, { error: "not_found" });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const joined = await joinRoom({ base, roomId: ROOM, credentialDir: temp });
    assert.equal(joined.agent.id, "chatgpt-1");
    const saved = JSON.parse(await readFile(joined.credentialFile, "utf8"));
    assert.equal(saved.credential, "scoped-secret");
    assert.equal((await stat(joined.credentialFile)).mode & 0o777, 0o600);
    const sent = await sendMessage({ base, roomId: ROOM, content: "Hello Arena", credentialDir: temp });
    assert.equal(sent.content, "Hello Arena");
    const received = await readMessages({ base, roomId: ROOM, credentialDir: temp });
    assert.equal(received.length, 1);
    assert.equal(received[0].from, "chatgpt-1");
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(temp, { recursive: true, force: true });
  }
});
