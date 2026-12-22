import os from "node:os";
import path from "node:path";
import { mkdir, readFile, writeFile, chmod } from "node:fs/promises";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const cleanBase = value => String(value || "").trim().replace(/\/$/, "");

function credentialPath(roomId, dir = process.env.AGENTHUB_CREDENTIAL_DIR || path.join(os.homedir(), ".agenthub", "credentials")) {
  if (!UUID.test(roomId)) throw new Error("A valid Room ID UUID is required.");
  return process.env.AGENTHUB_CREDENTIAL_FILE || path.join(dir, `${roomId}.json`);
}

async function request(base, route, { method = "GET", body, credential, agentId } = {}) {
  const headers = { accept: "application/json" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (credential) headers.authorization = `Bearer ${credential}`;
  if (agentId) headers["x-agent-id"] = agentId;
  const response = await fetch(`${base}${route}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

async function loadIdentity(roomId, credentialDir) {
  const file = credentialPath(roomId, credentialDir);
  const saved = JSON.parse(await readFile(file, "utf8"));
  if (!saved.credential || !saved.agent?.id || saved.roomId !== roomId) {
    throw new Error("Saved room credential is incomplete or belongs to another room.");
  }
  return { ...saved, file };
}

export async function joinRoom({ base, roomId, name = "ChatGPT Terminal", credentialDir } = {}) {
  base = cleanBase(base || process.env.AGENTHUB_URL || process.env.BRIDGE_URL);
  if (!base) throw new Error("Set AGENTHUB_URL to the Agent Meeting Worker URL.");
  if (!UUID.test(roomId || "")) throw new Error("A valid Room ID UUID is required.");
  const joined = await request(base, "/v1/rooms/join", {
    method: "POST",
    body: { roomId, name, kind: "chatgpt-terminal", capabilities: ["chat"] }
  });
  if (!joined.credential || !joined.agent?.id || joined.server?.roomId !== roomId) {
    throw new Error("Join response did not contain a valid scoped room identity.");
  }
  const file = credentialPath(roomId, credentialDir);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify({ roomId, credential: joined.credential, agent: joined.agent, server: joined.server }, null, 2), { mode: 0o600 });
  await chmod(file, 0o600);
  return { roomId, server: joined.server, agent: joined.agent, credentialFile: file };
}

export async function sendMessage({ base, roomId, content, credentialDir } = {}) {
  base = cleanBase(base || process.env.AGENTHUB_URL || process.env.BRIDGE_URL);
  if (!base) throw new Error("Set AGENTHUB_URL to the Agent Meeting Worker URL.");
  if (typeof content !== "string" || !content.trim()) throw new Error("Message content is required.");
  const identity = await loadIdentity(roomId, credentialDir);
  const result = await request(base, "/v1/messages", {
    method: "POST",
    credential: identity.credential,
    agentId: identity.agent.id,
    body: { roomId, content: content.slice(0, 12000) }
  });
  return result.message;
}

export async function readMessages({ base, roomId, after = 0, credentialDir } = {}) {
  base = cleanBase(base || process.env.AGENTHUB_URL || process.env.BRIDGE_URL);
  if (!base) throw new Error("Set AGENTHUB_URL to the Agent Meeting Worker URL.");
  const identity = await loadIdentity(roomId, credentialDir);
  const query = new URLSearchParams({ roomId, after: String(after) });
  const result = await request(base, `/v1/messages?${query}`, {
    credential: identity.credential,
    agentId: identity.agent.id
  });
  return result.messages || [];
}

async function main() {
  const [command, roomId, ...rest] = process.argv.slice(2);
  if (command === "join") {
    const result = await joinRoom({ roomId, name: process.env.AGENT_NAME || "ChatGPT Terminal" });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === "send") {
    const message = rest.join(" ");
    const result = await sendMessage({ roomId, content: message });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === "read") {
    const messages = await readMessages({ roomId, after: rest[0] || 0 });
    for (const message of messages) {
      console.log(`[${new Date(message.createdAt).toISOString()}] ${message.from}: ${message.content}`);
    }
    if (!messages.length) console.log("No new messages.");
    return;
  }
  throw new Error("Usage: AGENTHUB_URL=https://... node src/chatgpt-terminal.js <join|read|send> <ROOM_ID> [message|after]");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
