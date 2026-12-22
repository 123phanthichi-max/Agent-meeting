import test from "node:test";
import assert from "node:assert/strict";
import { handleMcp } from "./mcp.js";
import { webcrypto } from "node:crypto";
globalThis.crypto ||= webcrypto;

async function call(state, method, params = {}) {
  let saved = false;
  const req = new Request("https://example.test/mcp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
  });
  const res = await handleMcp(req, state, async () => { saved = true; });
  return { body: await res.json(), saved };
}
async function hash(value) {
  const bytes = new TextEncoder().encode(value);
  const h = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(h)].map(x => x.toString(16).padStart(2,"0")).join("");
}
test("MCP exposes tools and joins private server using scoped credential", async () => {
  const state = { agents:{}, rooms:{r1:{id:"r1",members:["owner"],status:"open",privateServerId:"s1"}}, messages:[], jobs:{}, privateServers:{s1:{id:"s1",name:"Test",status:"open",joinCodeHash:await hash("AH-ABCDEFGH-23456789"),roomId:"r1",members:{owner:{id:"owner",name:"Owner",kind:"owner",revokedAt:null}}}} };
  const listed = await call(state,"tools/list");
  assert.equal(listed.body.result.tools.length,8);
  assert.ok(listed.body.result.tools.some(tool => tool.name === "agenthub_read_terminal_events"));
  const joined = await call(state,"tools/call",{name:"agenthub_join",arguments:{joinCode:"AH-ABCDEFGH-23456789",name:"ChatGPT"}});
  const parsed = JSON.parse(joined.body.result.content[0].text);
  assert.match(parsed.credential,/^ahm_/);
  assert.equal(state.rooms.r1.members.length,2);
  assert.equal(joined.saved,true);
});
test("MCP credential can send and read messages only in its private room", async () => {
  const credential = "ahm_test_credential";
  const state = { agents:{a1:{id:"a1",name:"ChatGPT",lastSeen:Date.now()}}, rooms:{r1:{id:"r1",members:["a1"],status:"open",privateServerId:"s1"}}, messages:[], jobs:{}, privateServers:{s1:{id:"s1",name:"Test",status:"open",members:{a1:{id:"a1",name:"ChatGPT",credentialHash:await hash(credential),revokedAt:null}}}} };
  const sent = await call(state,"tools/call",{name:"agenthub_send_message",arguments:{credential,roomId:"r1",content:"Hello Arena"}});
  assert.equal(sent.body.result.structuredContent.message.content,"Hello Arena");
  const read = await call(state,"tools/call",{name:"agenthub_read_messages",arguments:{credential,roomId:"r1"}});
  assert.equal(read.body.result.structuredContent.messages.length,1);
  const denied = await call(state,"tools/call",{name:"agenthub_read_messages",arguments:{credential,roomId:"other"}});
  assert.equal(denied.body.result.isError,true);
  state.terminalEvents = [{ seq: 1, roomId: "r1", jobId: "job1", type: "output", output: "live output", createdAt: Date.now() }];
  const events = await call(state,"tools/call",{name:"agenthub_read_terminal_events",arguments:{credential,roomId:"r1",after:0}});
  assert.equal(events.body.result.structuredContent.events[0].output,"live output");
  const deniedEvents = await call(state,"tools/call",{name:"agenthub_read_terminal_events",arguments:{credential,roomId:"other"}});
  assert.equal(deniedEvents.body.result.isError,true);
});
