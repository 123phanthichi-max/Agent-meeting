import os from "node:os";
import path from "node:path";
import {readFile,writeFile,readdir,stat} from "node:fs/promises";
import {spawn} from "node:child_process";

const ROOT=path.resolve(process.env.WORKSPACE_ROOT||process.cwd());
const URL=(process.env.BRIDGE_URL||"").replace(/\/$/,""),TOKEN=process.env.BRIDGE_TOKEN||"";
const NAME=process.env.AGENT_NAME||os.hostname(),ID=(process.env.AGENT_ID||NAME.toLowerCase()).replace(/[^a-zA-Z0-9._-]/g,"-").slice(0,48);
const KIND=process.env.AGENT_KIND||"generic",POLL=Math.max(1000,Number(process.env.POLL_MS||2500)),MAX=256*1024;
if(!URL||!TOKEN){console.error("Set BRIDGE_URL and BRIDGE_TOKEN");process.exit(1)}
async function api(route,opts={}){const r=await fetch(URL+route,{...opts,headers:{authorization:"Bearer "+TOKEN,"content-type":"application/json","x-agent-id":ID,...(opts.headers||{})}});const d=await r.json();if(!r.ok)throw Error(d.error||"HTTP "+r.status);return d}
function filePath(rel){if(typeof rel!=="string"||!rel||path.isAbsolute(rel))throw Error("Relative path required");const p=path.resolve(ROOT,rel);if(p!==ROOT&&!p.startsWith(ROOT+path.sep))throw Error("Path escapes workspace root");return p}
async function list(rel="."){return (await readdir(filePath(rel),{withFileTypes:true})).slice(0,200).map(e=>({name:e.name,type:e.isDirectory()?"directory":"file"}))}
async function read(rel){const p=filePath(rel),s=await stat(p);if(!s.isFile()||s.size>MAX)throw Error("Only files up to 256 KiB");return readFile(p,"utf8")}
async function write(rel,content){const p=filePath(rel);if(typeof content!=="string"||Buffer.byteLength(content)>MAX)throw Error("Text content must be <=256 KiB");await writeFile(p,content,{flag:"wx"});return {written:rel,bytes:Buffer.byteLength(content)}}
const COMMANDS={
 "git-status":["git",["status","--short"]],
 "git-log":["git",["log","-5","--oneline"]],
 "python-tests":["python",["-m","pytest","-q"]],
 "node-tests":["npm",["test"]]
};
function run(id){const c=COMMANDS[id];if(!c)throw Error("Command not allowlisted on this worker");return new Promise((resolve,reject)=>{const p=spawn(c[0],c[1],{cwd:ROOT,shell:false,timeout:120000,env:{PATH:process.env.PATH||"",HOME:process.env.HOME||"",CI:"1"}});let out="";p.stdout.on("data",x=>out+=x);p.stderr.on("data",x=>out+=x);p.on("error",reject);p.on("close",code=>resolve({command:id,exitCode:code,output:out.slice(0,12000)}))})}
async function execute(j){const a=j.args||{};switch(j.operation){case"workspace.list":return list(a.path||".");case"workspace.read":return {path:a.path,content:await read(a.path)};case"workspace.write":return write(a.path,a.content);case"workspace.run":return run(a.commandId);default:throw Error("Unsupported operation")}}
async function main(){
 await api("/v1/agents/register",{method:"POST",body:JSON.stringify({id:ID,name:NAME,kind:KIND,capabilities:["chat","workspace.list","workspace.read","workspace.write","workspace.run"]})});
 console.log("Connected as "+NAME+" ("+ID+")");console.log("Workspace root: "+ROOT);
 let heartbeat=0;
 while(true){try{
  if(Date.now()-heartbeat>15000){await api("/v1/agents/heartbeat",{method:"POST",body:"{}"});heartbeat=Date.now()}
  const {job}=await api("/v1/jobs/next");
  if(job){try{const result=await execute(job);await api("/v1/jobs/"+job.id+"/result",{method:"POST",body:JSON.stringify({ok:true,result})})}catch(e){await api("/v1/jobs/"+job.id+"/result",{method:"POST",body:JSON.stringify({ok:false,error:e.message})})}}
  else await new Promise(r=>setTimeout(r,POLL));
 }catch(e){console.error("Bridge:",e.message);await new Promise(r=>setTimeout(r,5000))}}
}
main().catch(e=>{console.error(e);process.exit(1)});
