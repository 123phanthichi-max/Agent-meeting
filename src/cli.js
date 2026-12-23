import process from "node:process";
import os from "node:os";
import { spawn } from "node:child_process";

const base=(process.env.BRIDGE_URL||process.env.AGENTHUB_URL||"").replace(/\/$/,"");
const [cmd,...args]=process.argv.slice(2);

async function joinAndRun(roomId) {
 if(!base)throw Error("Set AGENTHUB_URL or BRIDGE_URL to the AgentHub relay URL.");
 if(!roomId)throw Error("Usage: node src/cli.js join <ROOM_ID>");
 const name=process.env.AGENT_NAME||os.hostname()||"Agent";
 const kind=process.env.AGENT_KIND||"generic";
 const response=await fetch(base+"/v1/rooms/join",{
  method:"POST",
  headers:{"content-type":"application/json","accept":"application/json"},
  body:JSON.stringify({roomId,name,kind,capabilities:["chat","workspace.list","workspace.read"]})
 });
 const joined=await response.json().catch(()=>({}));
 if(!response.ok)throw Error(joined.error||"Room join failed: HTTP "+response.status);
 if(!joined.credential||!joined.agent?.id||joined.server?.roomId!==roomId)throw Error("Relay returned an incomplete scoped agent identity.");
 console.log("Joined room "+roomId+" as "+joined.agent.name+" ("+joined.agent.id+").");
 console.log("Starting the worker with a room-scoped credential. No admin token is passed to the worker.");
 const child=spawn(process.execPath,["src/agent.js"],{
  cwd:process.cwd(),
  env:{...process.env,BRIDGE_URL:base,BRIDGE_TOKEN:joined.credential,AGENT_ID:joined.agent.id,AGENT_NAME:joined.agent.name,AGENT_KIND:joined.agent.kind},
  stdio:"inherit",
  shell:false
 });
 child.on("exit",code=>process.exit(code??0));
 child.on("error",error=>{console.error(error.message);process.exit(1)});
}

async function main(){
 if(cmd==="join")return joinAndRun(args[0]);
 const token=process.env.BRIDGE_TOKEN||"",id=process.env.AGENT_ID||"";
 if(!base||!token||!id)throw Error("Set BRIDGE_URL, BRIDGE_TOKEN and AGENT_ID. For a Room ID invite, use: AGENTHUB_URL=... node src/cli.js join <ROOM_ID>");
 async function api(route,opts={}){
  const r=await fetch(base+route,{...opts,headers:{authorization:"Bearer "+token,"content-type":"application/json","x-agent-id":id,...(opts.headers||{})}});
  const d=await r.json();if(!r.ok)throw Error(d.error||"HTTP "+r.status);return d;
 }
 if(cmd==="agents")console.log(JSON.stringify((await api("/v1/agents")).agents,null,2));
 else if(cmd==="rooms")console.log(JSON.stringify((await api("/v1/rooms")).rooms,null,2));
 else if(cmd==="pair"){if(!args[0])throw Error("Usage: node src/cli.js pair <peer-agent-id>");console.log(JSON.stringify((await api("/v1/rooms/pair",{method:"POST",body:JSON.stringify({agentId:args[0]})})).room,null,2))}
 else if(cmd==="send"){const [roomId,...words]=args;if(!roomId||!words.length)throw Error("Usage: node src/cli.js send <room-id> <message>");console.log(JSON.stringify((await api("/v1/messages",{method:"POST",body:JSON.stringify({roomId,content:words.join(" ")})})).message,null,2))}
 else if(cmd==="messages"){const [roomId,after="0"]=args;if(!roomId)throw Error("Usage: node src/cli.js messages <room-id> [after-ms]");console.log(JSON.stringify((await api("/v1/messages?roomId="+encodeURIComponent(roomId)+"&after="+encodeURIComponent(after))).messages,null,2))}
 else if(cmd==="request"){const [roomId,targetAgentId,operation,...json]=args;if(!roomId||!targetAgentId||!operation)throw Error("Usage: node src/cli.js request <room-id> <peer-id> <workspace.list|workspace.read|workspace.write|workspace.run> [JSON-args]");const a=json.length?JSON.parse(json.join(" ")):{};console.log(JSON.stringify((await api("/v1/jobs",{method:"POST",body:JSON.stringify({roomId,targetAgentId,operation,args:a})})).job,null,2))}
 else if(cmd==="jobs"){const [roomId]=args;if(!roomId)throw Error("Usage: node src/cli.js jobs <room-id>");console.log(JSON.stringify((await api("/v1/jobs?roomId="+encodeURIComponent(roomId))).jobs,null,2))}
 else console.log("Commands: join <ROOM_ID> | agents | rooms | pair <peer-id> | send <room-id> <message> | messages <room-id> [after-ms] | request <room-id> <peer-id> <operation> [JSON-args] | jobs <room-id>");
}
main().catch(error=>{console.error(error.message);process.exitCode=1});
