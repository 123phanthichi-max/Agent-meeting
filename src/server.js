import http from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { runTerminalCommand } from "./terminal.js";

const PORT=Number(process.env.PORT||8787), HOST=process.env.HOST||"127.0.0.1";
const TOKEN=process.env.BRIDGE_TOKEN||"", DATA=path.resolve(process.env.DATA_DIR||"./data");
const TTL=Number(process.env.HEARTBEAT_TTL_MS||45000), MAX=Number(process.env.MAX_BODY_BYTES||1048576);
const SERVER_TERMINAL_ENABLED=process.env.SERVER_TERMINAL_ENABLED==="true";
const SERVER_WORKSPACE=path.resolve(process.env.SERVER_WORKSPACE_ROOT||"./workspace");
let terminalQueue=Promise.resolve();
if(TOKEN.length<24){console.error("BRIDGE_TOKEN must be at least 24 characters");process.exit(1)}
await mkdir(DATA,{recursive:true});
if(SERVER_TERMINAL_ENABLED)await mkdir(SERVER_WORKSPACE,{recursive:true});
const DB=path.join(DATA,"bridge-state.json");
let state={agents:{},rooms:{},messages:[],jobs:{}};
let queue=Promise.resolve();
async function persist(){queue=queue.then(()=>writeFile(DB,JSON.stringify(state,null,2),{mode:0o600}));return queue}
try{state=JSON.parse(await readFile(DB,"utf8"))}catch{await persist()}
function equal(a,b){const x=Buffer.from(String(a||"")),y=Buffer.from(String(b||""));return x.length===y.length&&timingSafeEqual(x,y)}
function send(res,status,data){res.writeHead(status,{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff"});res.end(JSON.stringify(data))}
async function readBody(req){let raw="";for await(const c of req){raw+=c;if(Buffer.byteLength(raw)>MAX)throw Error("BODY_TOO_LARGE")}return raw?JSON.parse(raw):{}}
function clean(v){return String(v||"").trim().replace(/[^a-zA-Z0-9._-]/g,"-").slice(0,48)}
function online(a){return !!a&&Date.now()-a.lastSeen<TTL}
function roomFor(id,rid){const r=state.rooms[rid];return r&&r.members.includes(id)?r:null}
async function runSharedTerminal(args){const task=terminalQueue.then(()=>runTerminalCommand({root:SERVER_WORKSPACE,command:args.command,cwd:args.cwd||"."}));terminalQueue=task.then(()=>undefined,()=>undefined);return task}
async function recordTerminalEvent(room,id,agent,result,command,cwd,error){const event={type:"terminal.event",agent:{id,name:agent.name,kind:agent.kind},command:String(command||"").slice(0,2000),cwd:String(cwd||"."),ok:!error&&result.exitCode===0&&!result.timedOut,exitCode:result?.exitCode??null,timedOut:!!result?.timedOut,output:String(result?.output||"").slice(0,7000)};if(error)event.error=String(error.message||error).slice(0,500);state.messages.push({id:randomUUID(),roomId:room.id,from:id,content:JSON.stringify(event),createdAt:Date.now()});if(state.messages.length>5000)state.messages=state.messages.slice(-4000);await persist();return event}
const server=http.createServer(async(req,res)=>{try{
 if(req.method==="GET"&&req.url==="/health")return send(res,200,{ok:true,service:"agent-meeting-bridge",version:"0.1.0"});
 const h=req.headers.authorization||"";if(!h.startsWith("Bearer ")||!equal(h.slice(7),TOKEN))return send(res,401,{error:"unauthorized"});
 const u=new URL(req.url,"http://localhost"),route=u.pathname;
 const input=["POST","PUT","PATCH"].includes(req.method)?await readBody(req):{};
 const id=clean(req.headers["x-agent-id"]);
 if(req.method==="POST"&&route==="/v1/agents/register"){
  const name=clean(input.name),aid=clean(input.id||name.toLowerCase());if(!name||!aid)return send(res,400,{error:"name_required"});
  state.agents[aid]={id:aid,name,kind:clean(input.kind||"generic"),capabilities:Array.isArray(input.capabilities)?input.capabilities.slice(0,30):[],lastSeen:Date.now()};
  await persist();return send(res,201,{agent:state.agents[aid]});
 }
 if(req.method==="GET"&&route==="/v1/agents")return send(res,200,{agents:Object.values(state.agents).map(a=>({...a,online:online(a)}))});
 if(!state.agents[id])return send(res,403,{error:"register_agent_first"});
 if(req.method==="POST"&&route==="/v1/agents/heartbeat"){state.agents[id].lastSeen=Date.now();await persist();return send(res,200,{ok:true})}
 if(req.method==="POST"&&route==="/v1/rooms/pair"){
  const other=clean(input.agentId);if(other===id||!state.agents[other])return send(res,404,{error:"other_agent_not_found"});
  if(!online(state.agents[other]))return send(res,409,{error:"other_agent_offline"});
  let room=Object.values(state.rooms).find(r=>r.status==="open"&&r.members.includes(id)&&r.members.includes(other));
  if(!room){room={id:randomUUID(),members:[id,other],status:"open",createdAt:Date.now()};state.rooms[room.id]=room;await persist()}
  return send(res,200,{room});
 }
 if(req.method==="GET"&&route==="/v1/rooms")return send(res,200,{rooms:Object.values(state.rooms).filter(r=>r.status==="open"&&r.members.includes(id))});
 if(req.method==="POST"&&route==="/v1/rooms/create"){
  const members=[...new Set([id,...(Array.isArray(input.agentIds)?input.agentIds.map(clean):[])])];
  if(members.length<2||members.length>8)return send(res,400,{error:"room_requires_2_to_8_members"});
  const missing=members.filter(member=>!state.agents[member]||!online(state.agents[member]));
  if(missing.length)return send(res,409,{error:"members_missing_or_offline",agents:missing});
  const room={id:randomUUID(),members,status:"open",createdAt:Date.now(),createdBy:id};
  state.rooms[room.id]=room;await persist();return send(res,201,{room});
 }

 if(req.method==="POST"&&route==="/v1/terminal/exec"){
  if(!SERVER_TERMINAL_ENABLED)return send(res,503,{error:"server_terminal_disabled"});
  const room=roomFor(id,input.roomId);if(!room)return send(res,403,{error:"room_access_denied"});
  const command=String(input.command||"");
  let result,event;
  try{result=await runSharedTerminal({command,cwd:input.cwd||"."});event=await recordTerminalEvent(room,id,state.agents[id],result,command,input.cwd||".",null);return send(res,200,{result,event})}
  catch(error){event=await recordTerminalEvent(room,id,state.agents[id],{},command,input.cwd||".",error);return send(res,400,{error:String(error.message||error).slice(0,500),event})}
 }
 if(req.method==="POST"&&route==="/v1/messages"){
  const room=roomFor(id,input.roomId),content=String(input.content||"").slice(0,12000);if(!room||!content.trim())return send(res,400,{error:"valid_room_and_content_required"});
  const message={id:randomUUID(),roomId:room.id,from:id,content,createdAt:Date.now()};state.messages.push(message);if(state.messages.length>5000)state.messages=state.messages.slice(-4000);await persist();return send(res,201,{message});
 }
 if(req.method==="GET"&&route==="/v1/messages"){
  const room=roomFor(id,u.searchParams.get("roomId"));if(!room)return send(res,403,{error:"room_access_denied"});
  const after=Number(u.searchParams.get("after")||0);return send(res,200,{messages:state.messages.filter(m=>m.roomId===room.id&&m.createdAt>after).slice(-200)});
 }
 if(req.method==="POST"&&route==="/v1/jobs"){
  const room=roomFor(id,input.roomId),target=clean(input.targetAgentId),ops=["workspace.list","workspace.read","workspace.write","workspace.run"];
  if(!room||!room.members.includes(target)||target===id)return send(res,403,{error:"job_target_must_be_room_member"});
  if(!ops.includes(input.operation))return send(res,400,{error:"unsupported_operation"});
  const job={id:randomUUID(),roomId:room.id,from:id,target,operation:input.operation,args:input.args||{},status:"queued",createdAt:Date.now()};state.jobs[job.id]=job;await persist();return send(res,201,{job});
 }
 if(req.method==="GET"&&route==="/v1/jobs/next"){
  const job=Object.values(state.jobs).find(j=>j.target===id&&j.status==="queued");if(!job)return send(res,200,{job:null});
  job.status="running";job.startedAt=Date.now();await persist();return send(res,200,{job});
 }
 const match=route.match(/^\/v1\/jobs\/([a-f0-9-]+)\/result$/);
 if(req.method==="POST"&&match){const job=state.jobs[match[1]];if(!job||job.target!==id||job.status!=="running")return send(res,404,{error:"job_not_found_or_not_owned"});
  job.status=input.ok?"complete":"failed";job.result=input.result??null;job.error=input.error?String(input.error).slice(0,2000):null;job.finishedAt=Date.now();await persist();return send(res,200,{job})}
 if(req.method==="GET"&&route==="/v1/jobs"){const room=roomFor(id,u.searchParams.get("roomId"));if(!room)return send(res,403,{error:"room_access_denied"});return send(res,200,{jobs:Object.values(state.jobs).filter(j=>j.roomId===room.id&&(j.from===id||j.target===id)).slice(-100)})}
 return send(res,404,{error:"not_found"});
 }catch(e){return send(res,e.message==="BODY_TOO_LARGE"?413:400,{error:e.message==="BODY_TOO_LARGE"?"body_too_large":"bad_request",detail:String(e.message).slice(0,300)})}});
server.listen(PORT,HOST,()=>console.log("Agent Meeting Bridge listening on "+HOST+":"+PORT));
