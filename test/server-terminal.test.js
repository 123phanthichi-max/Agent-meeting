import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";

async function freePort(){
 const server=net.createServer();
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 const port=server.address().port;
 await new Promise(resolve=>server.close(resolve));
 return port;
}

test("registered room agents can execute commands on the shared server workspace", async()=>{
 const temp=await mkdtemp(path.join(os.tmpdir(),"agenthub-server-terminal-"));
 const port=await freePort(), token="test-bridge-token-with-more-than-24-chars";
 const workspace=path.join(temp,"shared-workspace");
 const child=spawn(process.execPath,["src/server.js"],{
  cwd:process.cwd(),
  env:{...process.env,PORT:String(port),HOST:"127.0.0.1",BRIDGE_TOKEN:token,DATA_DIR:path.join(temp,"data"),SERVER_TERMINAL_ENABLED:"true",SERVER_WORKSPACE_ROOT:workspace},
  stdio:["ignore","pipe","pipe"]
 });
 const base="http://127.0.0.1:"+port;
 const headers=id=>({authorization:"Bearer "+token,"x-agent-id":id,"content-type":"application/json"});
 async function request(id,route,method="GET",body){
  const response=await fetch(base+route,{method,headers:headers(id),...(body?{body:JSON.stringify(body)}:{})});
  const data=await response.json();
  if(!response.ok)throw Error("HTTP "+response.status+" "+JSON.stringify(data));
  return data;
 }
 try{
  let ready=false;
  for(let i=0;i<60;i++){
   try{if((await fetch(base+"/health")).ok){ready=true;break}}catch{}
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(ready,true,"server did not start");
  await request("agent-a","/v1/agents/register","POST",{id:"agent-a",name:"Agent A",kind:"test"});
  await request("agent-b","/v1/agents/register","POST",{id:"agent-b",name:"Agent B",kind:"test"});
  const created=await request("agent-a","/v1/rooms/create","POST",{agentIds:["agent-b"]});
  const roomId=created.room.id;
  const executed=await request("agent-b","/v1/terminal/exec","POST",{roomId,command:"node --version",cwd:"."});
  assert.equal(executed.result.exitCode,0);
  assert.match(executed.result.output,/v\d+/);
  const transcript=await request("agent-a","/v1/messages?roomId="+encodeURIComponent(roomId));
  assert.ok(transcript.messages.some(m=>JSON.parse(m.content).type==="terminal.event"));
 }finally{
  child.kill("SIGTERM");
  await new Promise(resolve=>setTimeout(resolve,100));
  await rm(temp,{recursive:true,force:true});
 }
});
