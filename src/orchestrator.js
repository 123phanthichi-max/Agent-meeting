import process from "node:process";
import { randomUUID } from "node:crypto";

const BASE=(process.env.BRIDGE_URL||"").replace(/\/$/,"");
const TOKEN=process.env.BRIDGE_TOKEN||"";
const ID=(process.env.AGENT_ID||"agenthub-coordinator").replace(/[^a-zA-Z0-9._-]/g,"-").slice(0,48);
const NAME=process.env.AGENT_NAME||"AgentHub Coordinator";
const GOAL=process.argv.slice(2).join(" ").trim();
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

if(!BASE||!TOKEN||TOKEN.length<24||!GOAL){
 console.error('Usage: BRIDGE_URL=... BRIDGE_TOKEN=... node src/orchestrator.js "Describe the task"');
 process.exit(1);
}

async function api(route,opts={}){
 const response=await fetch(BASE+route,{...opts,headers:{
  authorization:"Bearer "+TOKEN,
  "content-type":"application/json",
  "x-agent-id":ID,
  ...(opts.headers||{})
 }});
 const data=await response.json();
 if(!response.ok)throw Error(data.error||"HTTP "+response.status);
 return data;
}

async function main(){
 await api("/v1/agents/register",{method:"POST",body:JSON.stringify({
  id:ID,name:NAME,kind:"coordinator",
  capabilities:["meeting.create","agent.discovery","task.coordination","chat"]
 })});
 const {agents=[]}=await api("/v1/agents");
 const peers=agents
  .filter(agent=>agent.id!==ID&&agent.online&&agent.kind!=="mobile-controller"&&Array.isArray(agent.capabilities)&&agent.capabilities.includes("chat"))
  .sort((a,b)=>a.id.localeCompare(b.id))
  .slice(0,2);
 if(peers.length<1)throw Error("No online chat-capable agents found. Start at least one worker first.");

 const {room}=await api("/v1/rooms/create",{method:"POST",body:JSON.stringify({agentIds:peers.map(p=>p.id)})});
 const meetingId=randomUUID();
 const proposal={
  type:"meeting.proposal",meetingId,goal:GOAL,
  coordinator:{id:ID,name:NAME},
  requestedRoles:["independent reviewer","implementation partner"],
  replyInstruction:"Reply with a JSON meeting.response packet describing your capabilities and readiness. Do not run commands or modify files based on this proposal."
 };
 await api("/v1/messages",{method:"POST",body:JSON.stringify({roomId:room.id,content:JSON.stringify(proposal)})});
 console.log("MEETING CREATED");
 console.log("Room:",room.id);
 console.log("Goal:",GOAL);
 console.log("Invited:",peers.map(p=>p.name+" ("+p.id+")").join(", "));
 console.log("Waiting up to 45 seconds for worker analyses and acknowledgements...");
 const received=new Set();
 const deadline=Date.now()+45000;
 while(Date.now()<deadline&&received.size<peers.length){
  const {messages=[]}=await api("/v1/messages?roomId="+encodeURIComponent(room.id)+"&after=0");
  for(const message of messages){
   if(message.from===ID)continue;
   try{
    const packet=JSON.parse(message.content);
    if(packet.type==="meeting.response"&&packet.meetingId===meetingId&&!received.has(packet.agent?.id)){
     received.add(packet.agent?.id);
     console.log("\nAGENT READY:",packet.agent?.name||message.from);
     console.log("Kind:",packet.agent?.kind||"unknown");
     console.log("Capabilities:",(packet.agent?.capabilities||[]).join(", ")||"not supplied");
     console.log("Status:",packet.status);
     if(packet.model)console.log("Model:",packet.model);
     if(packet.analysis)console.log("Analysis:\n"+packet.analysis);
     if(packet.modelStatus)console.log("Model status:",packet.modelStatus);
    }
   }catch{}
  }
  if(received.size<peers.length)await sleep(1500);
 }
 console.log("\nACKNOWLEDGED:",received.size+"/"+peers.length);
 console.log("Note: this is a transport-level handshake. It does not prove that an agent's LLM has reasoned about the task or completed work.");
 console.log("Room ID:",room.id);
}
main().catch(error=>{console.error("Orchestrator:",error.message);process.exit(1)});
