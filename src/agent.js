import { analyzeMeeting, modelConfigured, runAgentTurn } from "./model-adapter.js";
import os from "node:os";
import path from "node:path";
import {readFile,writeFile,readdir,stat,realpath} from "node:fs/promises";
import {spawn} from "node:child_process";

const ROOT=await realpath(path.resolve(process.env.WORKSPACE_ROOT||process.cwd()));
const URL=(process.env.BRIDGE_URL||"").replace(/\/$/,""),TOKEN=process.env.BRIDGE_TOKEN||"";
const NAME=process.env.AGENT_NAME||os.hostname(),ID=(process.env.AGENT_ID||NAME.toLowerCase()).replace(/[^a-zA-Z0-9._-]/g,"-").slice(0,48);
const KIND=process.env.AGENT_KIND||"generic",POLL=Math.max(1000,Number(process.env.POLL_MS||2500)),MAX=256*1024;
const ALLOW_WRITE=process.env.ALLOW_WORKSPACE_WRITE==="true";
const ALLOW_RUN=process.env.ALLOW_WORKSPACE_RUN==="true";
const ALLOW_TERMINAL=process.env.ALLOW_REMOTE_TERMINAL==="true"||process.env.ALLOW_WORKSPACE_TERMINAL==="true";
const ALLOW_ATTACH=process.env.ALLOW_WORKSPACE_ATTACHMENTS==="true";
if(!URL||!TOKEN){console.error("Set BRIDGE_URL and BRIDGE_TOKEN");process.exit(1)}
function inside(p){return p===ROOT||p.startsWith(ROOT+path.sep)}
function relativePath(rel){if(typeof rel!=="string"||!rel||path.isAbsolute(rel))throw Error("Relative path required");const p=path.resolve(ROOT,rel);if(!inside(p))throw Error("Path escapes workspace root");return p}
async function safeExisting(rel){const p=relativePath(rel),actual=await realpath(p);if(!inside(actual))throw Error("Symlink escapes workspace root");return actual}
async function safeNewFile(rel){const p=relativePath(rel),parent=await realpath(path.dirname(p));if(!inside(parent))throw Error("Parent symlink escapes workspace root");return path.join(parent,path.basename(p))}
async function api(route,opts={}){const r=await fetch(URL+route,{...opts,headers:{authorization:"Bearer "+TOKEN,"content-type":"application/json","x-agent-id":ID,...(opts.headers||{})}});const d=await r.json();if(!r.ok)throw Error(d.error||"HTTP "+r.status);return d}
async function list(rel="."){return (await readdir(await safeExisting(rel),{withFileTypes:true})).slice(0,200).map(e=>({name:e.name,type:e.isDirectory()?"directory":"file"}))}
async function read(rel){const p=await safeExisting(rel),s=await stat(p);if(!s.isFile()||s.size>MAX)throw Error("Only files up to 256 KiB");return readFile(p,"utf8")}
async function write(rel,content){if(!ALLOW_WRITE)throw Error("Workspace writes are disabled locally; set ALLOW_WORKSPACE_WRITE=true to enable");const p=await safeNewFile(rel);if(typeof content!=="string"||Buffer.byteLength(content)>MAX)throw Error("Text content must be <=256 KiB");await writeFile(p,content,{flag:"wx",mode:0o600});return {written:rel,bytes:Buffer.byteLength(content)}}
async function attach(roomId,jobId,rel,caption=""){
 if(!ALLOW_ATTACH)throw Error("Workspace attachments are disabled locally; set ALLOW_WORKSPACE_ATTACHMENTS=true to enable");
 const p=await safeExisting(rel),info=await stat(p);
 if(!info.isFile()||info.size>8*1024*1024)throw Error("Attachment must be a file up to 8 MiB");
 const bytes=await readFile(p);
 const ext=path.extname(rel).toLowerCase();
 const types={".png":"image/png",".jpg":"image/jpeg",".jpeg":"image/jpeg",".webp":"image/webp",".gif":"image/gif",".pdf":"application/pdf",".txt":"text/plain",".json":"application/json",".zip":"application/zip"};
 const data=await api("/v1/attachments",{method:"POST",body:JSON.stringify({roomId,jobId,fileName:path.basename(rel),mimeType:types[ext]||"application/octet-stream",dataBase64:bytes.toString("base64"),purpose:"task-evidence",caption:String(caption||"").slice(0,1000)})});
 return data.attachment;
}
const COMMANDS={
 "git-status":["git",["status","--short"]],
 "git-log":["git",["log","-5","--oneline"]],
 "python-tests":["python",["-m","pytest","-q"]],
 "node-tests":["npm",["test"]]
};
function run(commandId){if(!ALLOW_RUN)throw Error("Command execution is disabled locally; set ALLOW_WORKSPACE_RUN=true to enable");const c=COMMANDS[commandId];if(!c)throw Error("Command not allowlisted on this worker");return new Promise((resolve,reject)=>{const p=spawn(c[0],c[1],{cwd:ROOT,shell:false,env:{PATH:process.env.PATH||"",HOME:process.env.HOME||"",CI:"1"}});let out="",settled=false;const finish=(fn,value)=>{if(settled)return;settled=true;clearTimeout(timer);fn(value)};const timer=setTimeout(()=>{p.kill("SIGKILL");finish(resolve,{command:commandId,exitCode:null,timedOut:true,output:out.slice(0,12000)})},120000);const collect=x=>{if(out.length<12000)out+=x.toString("utf8").slice(0,12000-out.length)};p.stdout.on("data",collect);p.stderr.on("data",collect);p.on("error",e=>finish(reject,e));p.on("close",code=>finish(resolve,{command:commandId,exitCode:code,output:out.slice(0,12000)}))})}
function commandIdFromArgv(argv){
 if(!Array.isArray(argv)||!argv.length||argv.length>25||argv.some(x=>typeof x!=="string"))throw Error("Invalid command argv");
 for(const [id,[program,args]] of Object.entries(COMMANDS)){
  if(argv.length===args.length+1&&argv[0]===program&&args.every((arg,index)=>argv[index+1]===arg))return id;
 }
 throw Error("Command argv is not in the local allowlist");
}
async function execute(j){const a=j.args||{};switch(j.operation){case"workspace.list":return list(a.path||".");case"workspace.read":return {path:a.path,content:await read(a.path)};case"workspace.write":return write(a.path,a.content);case"workspace.attach":return attach(j.roomId,j.id,a.path,a.caption);case"workspace.run":return run(Array.isArray(a.argv)?commandIdFromArgv(a.argv):a.commandId);default:throw Error("Unsupported operation")}}
async function main(){
 const processedMeetings=new Set();
 const workerStartedAt=Date.now();

 const capabilities=["chat","workspace.list","workspace.read"];
 if(ALLOW_ATTACH)capabilities.push("workspace.attach");
 if(modelConfigured())capabilities.push("llm.reason");
 if(ALLOW_WRITE)capabilities.push("workspace.write");
 if(ALLOW_RUN)capabilities.push("workspace.run");
 if(ALLOW_TERMINAL)capabilities.push("terminal.exec");
 await api("/v1/agents/register",{method:"POST",body:JSON.stringify({id:ID,name:NAME,kind:KIND,capabilities})});
 console.log("Connected as "+NAME+" ("+ID+")");console.log("Workspace root: "+ROOT);
 console.log("Local permissions: read/list enabled; write="+ALLOW_WRITE+"; fixed-command-run="+ALLOW_RUN+"; terminal="+ALLOW_TERMINAL+"; attachments="+ALLOW_ATTACH);
 let heartbeat=0;
 while(true){try{
  if(Date.now()-heartbeat>15000){await api("/v1/agents/heartbeat",{method:"POST",body:"{}"});heartbeat=Date.now()}
  const {rooms=[]}=await api("/v1/rooms");
  for(const room of rooms){
   const {messages=[]}=await api("/v1/messages?roomId="+encodeURIComponent(room.id)+"&after=0");
   for(const message of messages){
    if(message.from===ID||Number(message.createdAt||0)<workerStartedAt)continue;
    let packet=null;try{packet=JSON.parse(message.content)}catch{}
    const isProposal=packet?.type==="meeting.proposal"&&packet.meetingId;
    const isUserChat=message.from==="agenthub-mobile"&&!isProposal;
    if(!isProposal&&!isUserChat)continue;
    const marker=(isProposal?"meeting.response:":"chat.response:")+message.id;
    if(processedMeetings.has(marker))continue;
    processedMeetings.add(marker);
    const goal=isProposal?String(packet.goal||""):String(packet?.type==="chat.message"?packet.text||"":message.content);
    if(!goal.trim())continue;
    const requestedRole=isProposal?(Array.isArray(packet.requestedRoles)?packet.requestedRoles[0]:"contributor"):"chat participant";
    const executeTerminal=ALLOW_TERMINAL?async(args)=>{
     const data=await api("/v1/terminal/exec",{method:"POST",body:JSON.stringify({roomId:room.id,command:args.command,cwd:args.cwd||"."})});
     return data.result;
    }:null;
    const modelResult=ALLOW_TERMINAL
      ? await runAgentTurn({goal,role:requestedRole,agentName:NAME,capabilities,executeTerminal})
      : await analyzeMeeting({goal,role:requestedRole,agentName:NAME,capabilities});
    const reply=isProposal
      ? {type:"meeting.response",meetingId:packet.meetingId,replyTo:message.id,agent:{id:ID,name:NAME,kind:KIND,capabilities},status:modelResult.available?"analyzed":"ready_without_model",terminalEnabled:ALLOW_TERMINAL}
      : {type:"chat.response",replyTo:message.id,agent:{id:ID,name:NAME,kind:KIND},status:modelResult.available?"answered":"model_not_configured",terminalEnabled:ALLOW_TERMINAL};
    if(modelResult.available){reply.model=modelResult.model;reply.analysis=modelResult.analysis}
    else reply.modelStatus=modelResult.reason;
    await api("/v1/messages",{method:"POST",body:JSON.stringify({roomId:room.id,content:JSON.stringify(reply)})});
   }
  }
  const {job}=await api("/v1/jobs/next");
  if(job){
   const claimToken=job.claimToken||"";
   try{
    const result=await execute(job);
    await api("/v1/jobs/"+job.id+"/result",{method:"POST",body:JSON.stringify({ok:true,result,claimToken})});
   }catch(e){
    await api("/v1/jobs/"+job.id+"/result",{method:"POST",body:JSON.stringify({ok:false,error:e.message,claimToken})});
   }
  }
  else await new Promise(r=>setTimeout(r,POLL));
 }catch(e){console.error("Bridge:",e.message);await new Promise(r=>setTimeout(r,5000))}}
}
main().catch(e=>{console.error(e);process.exit(1)});
