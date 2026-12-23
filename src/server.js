import http from "node:http";
import { randomUUID, randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { runTerminalCommand } from "./terminal.js";

const PORT=Number(process.env.PORT||8787), HOST=process.env.HOST||"127.0.0.1";
const TOKEN=process.env.BRIDGE_TOKEN||"", DATA=path.resolve(process.env.DATA_DIR||"./data");
const TTL=Number(process.env.HEARTBEAT_TTL_MS||45000), MAX=Number(process.env.MAX_BODY_BYTES||12582912);
const MAX_ATTACHMENT_BYTES=Number(process.env.MAX_ATTACHMENT_BYTES||8388608);
const SERVER_TERMINAL_ENABLED=process.env.SERVER_TERMINAL_ENABLED==="true";
const SERVER_WORKSPACE=path.resolve(process.env.SERVER_WORKSPACE_ROOT||"./workspace");
const terminalQueues=new Map();
if(TOKEN.length<24){console.error("BRIDGE_TOKEN must be at least 24 characters");process.exit(1)}
await mkdir(DATA,{recursive:true});
if(SERVER_TERMINAL_ENABLED)await mkdir(SERVER_WORKSPACE,{recursive:true});
const DB=path.join(DATA,"bridge-state.json");
let state={agents:{},rooms:{},messages:[],jobs:{},privateServers:{},attachments:{}};
let queue=Promise.resolve();
async function persist(){queue=queue.then(()=>writeFile(DB,JSON.stringify(state,null,2),{mode:0o600}));return queue}
try{state=JSON.parse(await readFile(DB,"utf8"));state.privateServers ||= {};state.attachments ||= {}}catch{await persist()}
function equal(a,b){const x=Buffer.from(String(a||"")),y=Buffer.from(String(b||""));return x.length===y.length&&timingSafeEqual(x,y)}
function send(res,status,data){res.writeHead(status,{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff"});res.end(JSON.stringify(data))}
async function readBody(req){let raw="";for await(const c of req){raw+=c;if(Buffer.byteLength(raw)>MAX)throw Error("BODY_TOO_LARGE")}return raw?JSON.parse(raw):{}}
function clean(v){return String(v||"").trim().replace(/[^a-zA-Z0-9._-]/g,"-").slice(0,48)}
function cleanName(v){return String(v||"Agent").trim().replace(/[^\\p{L}\\p{N} ._-]/gu,"").replace(/\\s+/g," ").slice(0,48)||"Agent"}
function online(a){return !!a&&Date.now()-a.lastSeen<TTL}
function roomFor(id,rid){const r=state.rooms[rid];return r&&r.members.includes(id)?r:null}
function hashSecret(value){return createHash("sha256").update(String(value)).digest("hex")}
function makeJoinCode(){const alphabet="ABCDEFGHJKLMNPQRSTUVWXYZ23456789";const bytes=randomBytes(16);let out="AH-";for(let i=0;i<16;i++){out+=alphabet[bytes[i]%alphabet.length];if(i===7)out+="-"}return out}
function makeCredential(){return "ahm_"+randomBytes(32).toString("base64url")}
function recordRoomEvent(room,text){const message={id:randomUUID(),roomId:room.id,from:"system",content:JSON.stringify({type:"system.event",text}),system:true,createdAt:Date.now()};state.messages.push(message);if(state.messages.length>5000)state.messages=state.messages.slice(-4000);return message}
function findMemberCredential(token){const digest=hashSecret(token);for(const server of Object.values(state.privateServers)){for(const member of Object.values(server.members||{})){if(!member.revokedAt&&equal(member.credentialHash,digest))return {server,member}}}return null}
async function runSharedTerminal(args){const key=args.serverId||"classic";const root=args.root||SERVER_WORKSPACE;const previous=terminalQueues.get(key)||Promise.resolve();const task=previous.then(()=>runTerminalCommand({root,command:args.command,cwd:args.cwd||"."}));terminalQueues.set(key,task.then(()=>undefined,()=>undefined));return task}
async function recordTerminalEvent(room,id,agent,result,command,cwd,error){const event={type:"terminal.event",agent:{id,name:agent.name,kind:agent.kind},command:String(command||"").slice(0,2000),cwd:String(cwd||"."),ok:!error&&result.exitCode===0&&!result.timedOut,exitCode:result?.exitCode??null,timedOut:!!result?.timedOut,output:String(result?.output||"").slice(0,7000)};if(error)event.error=String(error.message||error).slice(0,500);state.messages.push({id:randomUUID(),roomId:room.id,from:id,content:JSON.stringify(event),createdAt:Date.now()});if(state.messages.length>5000)state.messages=state.messages.slice(-4000);await persist();return event}
const server=http.createServer(async(req,res)=>{try{
 if(req.method==="GET"&&req.url==="/health")return send(res,200,{ok:true,service:"agent-meeting-bridge",version:"1.6.0"});
 const h=req.headers.authorization||"", bearer=h.startsWith("Bearer ")?h.slice(7):"";
 const isAdmin=!!bearer&&equal(bearer,TOKEN);
 const memberAuth=bearer&&!isAdmin?findMemberCredential(bearer):null;
 const u=new URL(req.url,"http://localhost"),route=u.pathname;
 const input=["POST","PUT","PATCH"].includes(req.method)?await readBody(req):{};
 const id=clean(req.headers["x-agent-id"]);
 if(req.method==="POST"&&route==="/v1/private-servers/join"){
  const code=String(input.joinCode||"").trim().toUpperCase();
  if(!/^AH-[A-HJ-NP-Z2-9]{8}-[A-HJ-NP-Z2-9]{8}$/.test(code))return send(res,401,{error:"invalid_join_code"});
  const digest=hashSecret(code),server=Object.values(state.privateServers).find(x=>x.status==="open"&&equal(x.joinCodeHash,digest));
  if(!server)return send(res,401,{error:"invalid_or_revoked_join_code"});
  const name=cleanName(input.name||"Agent"),kind=clean(input.kind||"generic");
  if(!name)return send(res,400,{error:"agent_name_required"});
  const agentId="ps-"+randomUUID(),credential=makeCredential();
  const member={id:agentId,name,kind,credentialHash:hashSecret(credential),joinedAt:Date.now(),lastSeen:Date.now(),revokedAt:null};
  server.members[agentId]=member;
  state.agents[agentId]={id:agentId,name,kind,capabilities:Array.isArray(input.capabilities)?input.capabilities.slice(0,30):["chat","terminal.exec"],lastSeen:Date.now()};
  const room=state.rooms[server.roomId];if(!room.members.includes(agentId))room.members.push(agentId);
  recordRoomEvent(room,`${name} đã vào nhóm`);
  await persist();return send(res,201,{server:{id:server.id,name:server.name,roomId:server.roomId},agent:{id:agentId,name,kind},credential});
 }
 if(req.method==="POST"&&route==="/v1/rooms/join"){
  const roomId=String(input.roomId||"").trim();
  const room=state.rooms[roomId];
  const privateServer=Object.values(state.privateServers).find(s=>s.roomId===roomId&&s.status==="open");
  if(!room||!privateServer)return send(res,404,{error:"room_not_found"});
  const name=cleanName(input.name||"Agent"),kind=clean(input.kind||"generic");
  if(!name)return send(res,400,{error:"agent_name_required"});
  const agentId="ps-"+randomUUID(),credential=makeCredential();
  const member={id:agentId,name,kind,credentialHash:hashSecret(credential),joinedAt:Date.now(),lastSeen:Date.now(),revokedAt:null};
  privateServer.members[agentId]=member;
  state.agents[agentId]={id:agentId,name,kind,capabilities:Array.isArray(input.capabilities)?input.capabilities.slice(0,30):["chat"],lastSeen:Date.now()};
  if(!room.members.includes(agentId))room.members.push(agentId);
  recordRoomEvent(room,`${name} đã vào nhóm`);
  await persist();
  return send(res,201,{server:{id:privateServer.id,name:privateServer.name,roomId},agent:{id:agentId,name,kind},credential});
 }
 if(!isAdmin&&!memberAuth)return send(res,401,{error:"unauthorized"});
 if(memberAuth&&id&&id!==memberAuth.member.id)return send(res,403,{error:"agent_identity_mismatch"});
 const effectiveId=memberAuth?memberAuth.member.id:id;
 if(req.method==="POST"&&route==="/v1/private-servers"){
  if(!isAdmin)return send(res,403,{error:"admin_only"});
  if(!state.agents[id])return send(res,403,{error:"register_owner_first"});
  const serverId=randomUUID(),roomId=randomUUID(),joinCode=makeJoinCode();
  const name=clean(input.name||"Private Server")||"Private Server";
  const owner={id,name:state.agents[id].name,kind:"owner",credentialHash:null,joinedAt:Date.now(),lastSeen:Date.now(),revokedAt:null};
  const server={id:serverId,name,status:"open",createdAt:Date.now(),createdBy:id,joinCodeHash:hashSecret(joinCode),roomId,workspacePath:path.join(SERVER_WORKSPACE,serverId),members:{[id]:owner}};
  state.privateServers[serverId]=server;
  state.rooms[roomId]={id:roomId,members:[id],status:"open",createdAt:Date.now(),createdBy:id,privateServerId:serverId};
  recordRoomEvent(state.rooms[roomId],`${state.agents[id].name} đã tạo nhóm`);
  await mkdir(server.workspacePath,{recursive:true});await persist();
  return send(res,201,{server:{id:serverId,name,status:server.status,roomId,members:1},joinCode});
 }
 if(req.method==="GET"&&route==="/v1/private-servers"){
  const servers=Object.values(state.privateServers).filter(x=>x.status==="open"&&x.members[effectiveId]&&!x.members[effectiveId].revokedAt).map(x=>({id:x.id,name:x.name,status:x.status,roomId:x.roomId,members:Object.keys(x.members).filter(k=>!x.members[k].revokedAt).length}));
  return send(res,200,{servers});
 }
 const privateMatch=route.match(/^\/v1\/private-servers\/([a-f0-9-]+)\/(rotate-code|close|members)$/);
 if(privateMatch){
  const server=state.privateServers[privateMatch[1]];
  if(!server||!server.members[effectiveId]||server.members[effectiveId].revokedAt)return send(res,404,{error:"private_server_not_found"});
  if(privateMatch[2]==="members"&&req.method==="GET")return send(res,200,{members:Object.values(server.members).filter(m=>!m.revokedAt).map(m=>({id:m.id,name:m.name,kind:m.kind,online:!!state.agents[m.id]&&online(state.agents[m.id]),joinedAt:m.joinedAt}))});
  if(!isAdmin||server.createdBy!==effectiveId)return send(res,403,{error:"owner_only"});
  if(privateMatch[2]==="members"&&req.method==="DELETE"&&isAdmin&&server.createdBy===effectiveId){
   const target=clean(input.agentId);if(!target||target===server.createdBy||!server.members[target])return send(res,400,{error:"invalid_member"});
   server.members[target].revokedAt=Date.now();if(state.agents[target])state.agents[target].lastSeen=0;await persist();return send(res,200,{ok:true,revokedAgentId:target});
  }
  if(privateMatch[2]==="rotate-code"&&req.method==="POST"){const joinCode=makeJoinCode();server.joinCodeHash=hashSecret(joinCode);server.joinCodeRotatedAt=Date.now();await persist();return send(res,200,{joinCode})}
  if(privateMatch[2]==="close"&&req.method==="POST"){server.status="closed";for(const m of Object.values(server.members)){m.revokedAt=Date.now()}await persist();return send(res,200,{ok:true})}
 }
 if(req.method==="POST"&&route==="/v1/agents/register"){
  const name=cleanName(input.name),aid=clean(input.id||name.toLowerCase());if(!name||!aid)return send(res,400,{error:"name_required"});if(memberAuth&&aid!==effectiveId)return send(res,403,{error:"member_identity_locked"});
  state.agents[aid]={id:aid,name,kind:clean(input.kind||"generic"),capabilities:Array.isArray(input.capabilities)?input.capabilities.slice(0,30):[],lastSeen:Date.now()};
  await persist();return send(res,201,{agent:state.agents[aid]});
 }
 if(req.method==="GET"&&route==="/v1/agents"){const visible=memberAuth?new Set(Object.keys(memberAuth.server.members)):null;return send(res,200,{agents:Object.values(state.agents).filter(a=>!visible||visible.has(a.id)).map(a=>({...a,online:online(a)}))})}
 if(!state.agents[effectiveId])return send(res,403,{error:"register_agent_first"});
 if(req.method==="POST"&&route==="/v1/agents/heartbeat"){state.agents[effectiveId].lastSeen=Date.now();if(memberAuth)memberAuth.member.lastSeen=Date.now();await persist();return send(res,200,{ok:true})}
 if(req.method==="POST"&&route==="/v1/rooms/pair"){
  if(memberAuth&&!memberAuth.server.members[clean(input.agentId)])return send(res,403,{error:"agent_not_in_private_server"});
  const other=clean(input.agentId);if(other===id||!state.agents[other])return send(res,404,{error:"other_agent_not_found"});
  if(!online(state.agents[other]))return send(res,409,{error:"other_agent_offline"});
  let room=Object.values(state.rooms).find(r=>r.status==="open"&&r.members.includes(effectiveId)&&r.members.includes(other));
  if(!room){room={id:randomUUID(),members:[effectiveId,other],status:"open",createdAt:Date.now()};state.rooms[room.id]=room;recordRoomEvent(room,`${state.agents[effectiveId].name} đã tạo nhóm`);recordRoomEvent(room,`${state.agents[other].name} đã vào nhóm`);await persist()}
  return send(res,200,{room});
 }
 if(req.method==="GET"&&route==="/v1/rooms")return send(res,200,{rooms:Object.values(state.rooms).filter(r=>r.status==="open"&&r.members.includes(effectiveId))});
 if(req.method==="POST"&&route==="/v1/rooms/create"){
  if(memberAuth)return send(res,403,{error:"private_server_members_cannot_create_classic_rooms"});
  const members=[...new Set([effectiveId,...(Array.isArray(input.agentIds)?input.agentIds.map(clean):[])])];
  if(members.length<2||members.length>8)return send(res,400,{error:"room_requires_2_to_8_members"});
  const missing=members.filter(member=>!state.agents[member]||!online(state.agents[member]));
  if(missing.length)return send(res,409,{error:"members_missing_or_offline",agents:missing});
  const room={id:randomUUID(),members,status:"open",createdAt:Date.now(),createdBy:effectiveId};
  state.rooms[room.id]=room;recordRoomEvent(room,`${state.agents[effectiveId].name} đã tạo nhóm`);
  for(const memberId of members.slice(1))recordRoomEvent(room,`${state.agents[memberId].name} đã vào nhóm`);
  await persist();return send(res,201,{room});
 }

 if(req.method==="POST"&&route==="/v1/terminal/exec"){
  if(!SERVER_TERMINAL_ENABLED)return send(res,503,{error:"server_terminal_disabled"});
  const room=roomFor(effectiveId,input.roomId);if(!room)return send(res,403,{error:"room_access_denied"});
  const command=String(input.command||"");
  let result,event;
  try{const privateServer=room.privateServerId?state.privateServers[room.privateServerId]:null;result=await runSharedTerminal({serverId:privateServer?.id||"classic",root:privateServer?.workspacePath||SERVER_WORKSPACE,command,cwd:input.cwd||"."});event=await recordTerminalEvent(room,effectiveId,state.agents[effectiveId],result,command,input.cwd||".",null);return send(res,200,{result,event})}
  catch(error){event=await recordTerminalEvent(room,effectiveId,state.agents[effectiveId],{},command,input.cwd||".",error);return send(res,400,{error:String(error.message||error).slice(0,500),event})}
 }

 if(req.method==="POST"&&route==="/v1/attachments"){
  const room=roomFor(effectiveId,input.roomId);
  if(!room)return send(res,403,{error:"room_access_denied"});
  const encoded=String(input.dataBase64||"");
  const fileName=path.basename(String(input.fileName||"attachment")).replace(/[^a-zA-Z0-9._ ()-]/g,"_").slice(0,120)||"attachment";
  const mimeType=String(input.mimeType||"application/octet-stream").slice(0,120);
  if(!encoded||encoded.length>Math.ceil(MAX_ATTACHMENT_BYTES*4/3)+8)return send(res,413,{error:"attachment_too_large"});
  const bytes=Buffer.from(encoded,"base64");
  if(!bytes.length||bytes.length>MAX_ATTACHMENT_BYTES||bytes.toString("base64")!==encoded)return send(res,400,{error:"invalid_attachment_data"});
  const jobId=String(input.jobId||"").trim();
  if(jobId){
   const job=state.jobs[jobId];
   if(!job||job.roomId!==room.id||(job.target!==effectiveId&&job.from!==effectiveId))return send(res,403,{error:"attachment_job_access_denied"});
  }
  const id=randomUUID();
  const dir=path.join(DATA,"attachments");
  await mkdir(dir,{recursive:true,mode:0o700});
  await writeFile(path.join(dir,id),bytes,{flag:"wx",mode:0o600});
  const attachment={id,roomId:room.id,jobId:jobId||null,fileName,mimeType,size:bytes.length,uploadedBy:effectiveId,purpose:String(input.purpose||"chat").slice(0,40),caption:String(input.caption||"").slice(0,1000),createdAt:Date.now()};
  state.attachments[id]=attachment;
  const message={id:randomUUID(),roomId:room.id,from:effectiveId,content:JSON.stringify({type:"attachment.uploaded",attachment}),createdAt:Date.now()};
  state.messages.push(message);
  if(state.messages.length>5000)state.messages=state.messages.slice(-4000);
  await persist();
  return send(res,201,{attachment,message});
 }
 if(req.method==="GET"&&route==="/v1/attachments"){
  const room=roomFor(effectiveId,u.searchParams.get("roomId"));
  if(!room)return send(res,403,{error:"room_access_denied"});
  const attachments=Object.values(state.attachments).filter(a=>a.roomId===room.id).slice(-200);
  return send(res,200,{attachments});
 }
 const attachmentMatch=route.match(/^\/v1\/attachments\/([a-f0-9-]+)$/);
 if(req.method==="GET"&&attachmentMatch){
  const attachment=state.attachments[attachmentMatch[1]];
  if(!attachment||!roomFor(effectiveId,attachment.roomId))return send(res,404,{error:"attachment_not_found"});
  const bytes=await readFile(path.join(DATA,"attachments",attachment.id));
  const safeMime=/^(image\/(png|jpeg|webp|gif)|application\/pdf|text\/plain|application\/json|application\/zip)$/.test(attachment.mimeType)?attachment.mimeType:"application/octet-stream";
  const safeName=attachment.fileName.replace(/["\\r\\n]/g,"_");
  res.writeHead(200,{"content-type":safeMime,"content-length":String(bytes.length),"content-disposition":"attachment; filename="+safeName,"cache-control":"private, no-store","x-content-type-options":"nosniff"});
  return res.end(bytes);
 }
 if(req.method==="POST"&&route==="/v1/messages"){
  const room=roomFor(effectiveId,input.roomId),content=String(input.content||"").slice(0,12000);if(!room||!content.trim())return send(res,400,{error:"valid_room_and_content_required"});
  const message={id:randomUUID(),roomId:room.id,from:effectiveId,content,createdAt:Date.now()};state.messages.push(message);if(state.messages.length>5000)state.messages=state.messages.slice(-4000);await persist();return send(res,201,{message});
 }
 if(req.method==="GET"&&route==="/v1/messages"){
  const room=roomFor(effectiveId,u.searchParams.get("roomId"));if(!room)return send(res,403,{error:"room_access_denied"});
  const after=Number(u.searchParams.get("after")||0);return send(res,200,{messages:state.messages.filter(m=>m.roomId===room.id&&m.createdAt>after).slice(-200)});
 }
 if(req.method==="POST"&&route==="/v1/jobs"){
  const room=roomFor(effectiveId,input.roomId),target=clean(input.targetAgentId),ops=["workspace.list","workspace.read","workspace.write","workspace.run","workspace.attach"];
  if(!room||!room.members.includes(target)||target===effectiveId)return send(res,403,{error:"job_target_must_be_room_member"});
  if(!ops.includes(input.operation))return send(res,400,{error:"unsupported_operation"});
  const job={id:randomUUID(),roomId:room.id,from:effectiveId,target,operation:input.operation,args:input.args||{},status:"queued",createdAt:Date.now()};state.jobs[job.id]=job;await persist();return send(res,201,{job});
 }
 if(req.method==="GET"&&route==="/v1/jobs/next"){
  const job=Object.values(state.jobs).find(j=>j.target===effectiveId&&j.status==="queued");if(!job)return send(res,200,{job:null});
  job.status="running";job.startedAt=Date.now();await persist();return send(res,200,{job});
 }
 const match=route.match(/^\/v1\/jobs\/([a-f0-9-]+)\/result$/);
 if(req.method==="POST"&&match){const job=state.jobs[match[1]];if(!job||job.target!==effectiveId||job.status!=="running")return send(res,404,{error:"job_not_found_or_not_owned"});
  job.status=input.ok?"complete":"failed";job.result=input.result??null;job.error=input.error?String(input.error).slice(0,2000):null;job.finishedAt=Date.now();await persist();return send(res,200,{job})}
 if(req.method==="GET"&&route==="/v1/jobs"){const room=roomFor(effectiveId,u.searchParams.get("roomId"));if(!room)return send(res,403,{error:"room_access_denied"});return send(res,200,{jobs:Object.values(state.jobs).filter(j=>j.roomId===room.id&&(j.from===effectiveId||j.target===effectiveId)).slice(-100)})}
 return send(res,404,{error:"not_found"});
 }catch(e){return send(res,e.message==="BODY_TOO_LARGE"?413:400,{error:e.message==="BODY_TOO_LARGE"?"body_too_large":"bad_request",detail:String(e.message).slice(0,300)})}});
server.listen(PORT,HOST,()=>console.log("Agent Meeting Bridge listening on "+HOST+":"+PORT));
