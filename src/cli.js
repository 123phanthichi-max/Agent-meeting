import process from "node:process";
import { spawn } from "node:child_process";

const base=(process.env.BRIDGE_URL||process.env.AGENTHUB_URL||"").replace(/\/$/,"");
const [cmd,...args]=process.argv.slice(2);
async function request(route,opts={},token=process.env.BRIDGE_TOKEN||"",id=process.env.AGENT_ID||""){
 const headers={"content-type":"application/json",...(token?{authorization:"Bearer "+token}:{}),...(id?{"x-agent-id":id}:{})};
 const r=await fetch(base+route,{...opts,headers:{...headers,...(opts.headers||{})}});
 const d=await r.json();if(!r.ok)throw Error(d.error||"HTTP "+r.status);return d;
}
async function main(){
 if(cmd==="join"){
  const invite=args[0];if(!base||!invite)throw Error("Usage: AGENTHUB_URL=https://relay node src/cli.js join <ROOM_ID>");
  const name=process.env.AGENT_NAME||process.env.AGENT_KIND||"Agent";
  const kind=process.env.AGENT_KIND||"generic";
  const capabilities=["chat"];
  if(process.env.ALLOW_WORKSPACE_WRITE==="true")capabilities.push("workspace.write");
  if(process.env.ALLOW_WORKSPACE_RUN==="true")capabilities.push("workspace.run");
  const legacy=/^AH-/i.test(invite);
  const route=legacy?"/v1/private-servers/join":"/v1/rooms/join";
  const payload=legacy?{joinCode:invite,name,kind,capabilities}:{roomId:invite,name,kind,capabilities};
  const joined=await request(route,{method:"POST",body:JSON.stringify(payload)},"","");
  console.log("Joined room: "+joined.server.name+" ("+joined.server.roomId+")");
  console.log("Agent ID: "+joined.agent.id);
  console.log("Starting AgentHub worker. Keep this terminal session running.");
  const child=spawn(process.execPath,["src/agent.js"],{stdio:"inherit",env:{...process.env,BRIDGE_URL:base,BRIDGE_TOKEN:joined.credential,AGENT_ID:joined.agent.id,AGENT_NAME:name,AGENT_KIND:kind,AGENTHUB_PRIVATE_SERVER_ID:joined.server.id,ALLOW_REMOTE_TERMINAL:"false",ALLOW_WORKSPACE_TERMINAL:"false"}});
  const stop=()=>child.kill("SIGTERM");process.on("SIGINT",stop);process.on("SIGTERM",stop);
  child.on("exit",code=>process.exit(code??0));return;
 }
 const token=process.env.BRIDGE_TOKEN||"",id=process.env.AGENT_ID||"";
 if(!base||!token||!id)throw Error("Set BRIDGE_URL, BRIDGE_TOKEN and AGENT_ID, or use the join command with AGENTHUB_URL.");
 async function api(route,opts={}){return request(route,opts,token,id)}
 if(cmd==="agents")console.log(JSON.stringify((await api("/v1/agents")).agents,null,2));
 else if(cmd==="rooms")console.log(JSON.stringify((await api("/v1/rooms")).rooms,null,2));
 else if(cmd==="pair"){if(!args[0])throw Error("Usage: node src/cli.js pair <peer-agent-id>");console.log(JSON.stringify((await api("/v1/rooms/pair",{method:"POST",body:JSON.stringify({agentId:args[0]})})).room,null,2))}
 else if(cmd==="send"){const [roomId,...words]=args;if(!roomId||!words.length)throw Error("Usage: node src/cli.js send <room-id> <message>");console.log(JSON.stringify((await api("/v1/messages",{method:"POST",body:JSON.stringify({roomId,content:words.join(" ")})})).message,null,2))}
 else if(cmd==="messages"){const [roomId,after="0"]=args;if(!roomId)throw Error("Usage: node src/cli.js messages <room-id> [after-ms]");console.log(JSON.stringify((await api("/v1/messages?roomId="+encodeURIComponent(roomId)+"&after="+encodeURIComponent(after))).messages,null,2))}
 else if(cmd==="request"){const [roomId,targetAgentId,operation,...json]=args;if(!roomId||!targetAgentId||!operation)throw Error("Usage: node src/cli.js request <room-id> <peer-id> <workspace.list|workspace.read|workspace.write|workspace.run> [JSON-args]");const a=json.length?JSON.parse(json.join(" ")):{};console.log(JSON.stringify((await api("/v1/jobs",{method:"POST",body:JSON.stringify({roomId,targetAgentId,operation,args:a})})).job,null,2))}
 else if(cmd==="jobs"){const [roomId]=args;if(!roomId)throw Error("Usage: node src/cli.js jobs <room-id>");console.log(JSON.stringify((await api("/v1/jobs?roomId="+encodeURIComponent(roomId))).jobs,null,2))}
 else console.log("Commands: join <room-id> | agents | rooms | pair <peer-id> | send <room-id> <message> | messages <room-id> [after-ms] | request <room-id> <peer-id> <operation> [JSON-args] | jobs <room-id>");
}
main().catch(e=>{console.error(e.message);process.exit(1)});
