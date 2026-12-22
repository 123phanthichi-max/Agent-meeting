import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";

test("room members can upload and download task evidence attachments", async () => {
 const root=await mkdtemp(path.join(os.tmpdir(),"agenthub-attachments-"));
 const port=20000+Math.floor(Math.random()*1000);
 const token="test-bridge-token-that-is-long-enough";
 const dataDir=path.join(root,"data");
 const child=spawn(process.execPath,["src/server.js"],{
  cwd:process.cwd(),
  env:{...process.env,PORT:String(port),HOST:"127.0.0.1",BRIDGE_TOKEN:token,DATA_DIR:dataDir},
  stdio:"ignore"
 });
 const base="http://127.0.0.1:"+port;
 async function call(route,{method="GET",body,credential=token,id="owner"}={}){
  const response=await fetch(base+route,{method,headers:{"content-type":"application/json",authorization:"Bearer "+credential,"x-agent-id":id},...(body?{body:JSON.stringify(body)}:{})});
  return {response,data:response.headers.get("content-type")?.startsWith("application/json")?await response.json():null};
 }
 try{
  let ready=false;
  for(let i=0;i<60;i++){try{if((await fetch(base+"/health")).ok){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,100))}
  assert.equal(ready,true,"server did not start");
  await call("/v1/agents/register",{method:"POST",body:{id:"owner",name:"Owner",kind:"mobile"}});
  const created=await call("/v1/private-servers",{method:"POST",body:{name:"Evidence Lab"}});
  const joined=await call("/v1/private-servers/join",{method:"POST",body:{joinCode:created.data.joinCode,name:"Arena",kind:"agent"},credential:"",id:""});
  const roomId=joined.data.server.roomId, agentId=joined.data.agent.id, memberToken=joined.data.credential;
  const job=await call("/v1/jobs",{method:"POST",body:{roomId,targetAgentId:agentId,operation:"workspace.attach",args:{path:"proof.png"}}});
  assert.equal(job.response.status,201);
  const bytes=Buffer.from([137,80,78,71,13,10,26,10,0,1,2,3]);
  const upload=await call("/v1/attachments",{method:"POST",credential:memberToken,id:agentId,body:{
   roomId,jobId:job.data.job.id,fileName:"proof.png",mimeType:"image/png",purpose:"task-evidence",caption:"Build proof",dataBase64:bytes.toString("base64")
  }});
  assert.equal(upload.response.status,201,JSON.stringify(upload.data));
  assert.equal(upload.data.attachment.jobId,job.data.job.id);
  assert.equal(upload.data.attachment.uploadedBy,agentId);
  const download=await fetch(base+"/v1/attachments/"+upload.data.attachment.id,{headers:{authorization:"Bearer "+token,"x-agent-id":"owner"}});
  assert.equal(download.status,200);
  assert.equal(download.headers.get("content-type"),"image/png");
  assert.deepEqual(Buffer.from(await download.arrayBuffer()),bytes);
  const listing=await call("/v1/attachments?roomId="+encodeURIComponent(roomId),{credential:memberToken,id:agentId});
  assert.equal(listing.data.attachments.length,1);
  const denied=await call("/v1/attachments/"+upload.data.attachment.id,{credential:token,id:"outsider"});
  assert.equal(denied.response.status,403);
 } finally {
  child.kill("SIGTERM");
  await new Promise(r=>setTimeout(r,100));
  await rm(root,{recursive:true,force:true});
 }
});
