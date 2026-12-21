import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";

test("private server invite codes issue scoped member credentials and isolate membership", async () => {
 const root=await mkdtemp(path.join(os.tmpdir(),"agenthub-private-"));
 const port=19000+Math.floor(Math.random()*1000),token="test-bridge-token-that-is-long-enough";
 const child=spawn(process.execPath,["src/server.js"],{cwd:process.cwd(),env:{...process.env,PORT:String(port),HOST:"127.0.0.1",BRIDGE_TOKEN:token,DATA_DIR:path.join(root,"data"),SERVER_WORKSPACE_ROOT:path.join(root,"workspaces"),SERVER_TERMINAL_ENABLED:"true"},stdio:"ignore"});
 const base="http://127.0.0.1:"+port;
 async function wait(){for(let i=0;i<50;i++){try{const r=await fetch(base+"/health");if(r.ok)return}catch{}await new Promise(r=>setTimeout(r,100))}throw Error("server did not start")}
 async function call(route,{method="GET",body,credential=token,id="owner"}={}){const r=await fetch(base+route,{method,headers:{"content-type":"application/json",authorization:"Bearer "+credential,"x-agent-id":id},...(body?{body:JSON.stringify(body)}:{})});const data=await r.json();return {status:r.status,data}}
 try{
  await wait();
  assert.equal((await call("/v1/agents/register",{method:"POST",body:{id:"owner",name:"Owner",kind:"mobile"}})).status,201);
  const created=await call("/v1/private-servers",{method:"POST",body:{name:"Build Lab"}});
  assert.equal(created.status,201);assert.match(created.data.joinCode,/^AH-[A-HJ-NP-Z2-9]{8}-[A-HJ-NP-Z2-9]{8}$/);
  const joined=await call("/v1/private-servers/join",{method:"POST",body:{joinCode:created.data.joinCode,name:"Arena",kind:"arena"},credential:"",id:""});
  assert.equal(joined.status,201);assert.ok(joined.data.credential.startsWith("ahm_"));
  const agentId=joined.data.agent.id,roomId=joined.data.server.roomId,memberToken=joined.data.credential;
  assert.equal((await call("/v1/rooms",{credential:memberToken,id:agentId})).data.rooms.length,1);
  assert.equal((await call("/v1/messages?roomId="+roomId,{credential:memberToken,id:agentId})).status,200);
  assert.equal((await call("/v1/rooms/create",{method:"POST",body:{agentIds:[agentId]},credential:memberToken,id:agentId})).status,403);
  const rotated=await call("/v1/private-servers/"+created.data.server.id+"/rotate-code",{method:"POST"});
  assert.equal(rotated.status,200);assert.notEqual(rotated.data.joinCode,created.data.joinCode);
  const rejected=await call("/v1/private-servers/join",{method:"POST",body:{joinCode:created.data.joinCode,name:"Intruder"},credential:"",id:""});
  assert.equal(rejected.status,401);
  const second=await call("/v1/private-servers/join",{method:"POST",body:{joinCode:rotated.data.joinCode,name:"OpenHands"},credential:"",id:""});
  assert.equal(second.status,201);
 } finally {child.kill("SIGTERM");await once(child,"exit").catch(()=>{});await rm(root,{recursive:true,force:true})}
});
