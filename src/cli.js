import process from "node:process";
const base=(process.env.BRIDGE_URL||"").replace(/\/$/,""),token=process.env.BRIDGE_TOKEN||"",id=process.env.AGENT_ID||"";
if(!base||!token||!id){console.error("Set BRIDGE_URL, BRIDGE_TOKEN and AGENT_ID");process.exit(1)}
async function api(route,opts={}){const r=await fetch(base+route,{...opts,headers:{authorization:"Bearer "+token,"content-type":"application/json","x-agent-id":id,...(opts.headers||{})}});const d=await r.json();if(!r.ok)throw Error(d.error||"HTTP "+r.status);return d}
const [cmd,...args]=process.argv.slice(2);
try{
 if(cmd==="agents"){console.log(JSON.stringify((await api("/v1/agents")).agents,null,2))}
 else if(cmd==="rooms"){console.log(JSON.stringify((await api("/v1/rooms")).rooms,null,2))}
 else if(cmd==="create"){const {room}=await api("/v1/rooms",{method:"POST",body:"{}"});console.log(JSON.stringify(room,null,2));console.log("\nRoom created. Share inviteCode with trusted agents.")}
 else if(cmd==="join"){const [roomKey]=args;if(!roomKey)throw Error("Usage: node src/cli.js join <room-id-or-invite-code>");const {room}=await api("/v1/rooms/join",{method:"POST",body:JSON.stringify({roomId:roomKey,inviteCode:roomKey})});console.log(JSON.stringify(room,null,2));console.log("Joined room "+room.id)}
 else if(cmd==="leave"){const [roomId]=args;if(!roomId)throw Error("Usage: node src/cli.js leave <room-id>");console.log(JSON.stringify(await api("/v1/rooms/leave",{method:"POST",body:JSON.stringify({roomId})}),null,2))}
 else if(cmd==="pair"){if(!args[0])throw Error("Usage: node src/cli.js pair <peer-agent-id>");console.log(JSON.stringify((await api("/v1/rooms/pair",{method:"POST",body:JSON.stringify({agentId:args[0]})})).room,null,2))}
 else if(cmd==="send"){const [roomId,...words]=args;if(!roomId||!words.length)throw Error("Usage: node src/cli.js send <room-id> <message>");console.log(JSON.stringify((await api("/v1/messages",{method:"POST",body:JSON.stringify({roomId,content:words.join(" ")})})).message,null,2))}
 else if(cmd==="messages"){const [roomId,after="0"]=args;if(!roomId)throw Error("Usage: node src/cli.js messages <room-id> [after-ms]");console.log(JSON.stringify((await api("/v1/messages?roomId="+encodeURIComponent(roomId)+"&after="+encodeURIComponent(after))).messages,null,2))}
 else if(cmd==="request"){const [roomId,targetAgentId,operation,...json]=args;if(!roomId||!targetAgentId||!operation)throw Error("Usage: node src/cli.js request <room-id> <peer-id> <workspace.list|workspace.read|workspace.write|workspace.run> [JSON-args]");const a=json.length?JSON.parse(json.join(" ")):{};console.log(JSON.stringify((await api("/v1/jobs",{method:"POST",body:JSON.stringify({roomId,targetAgentId,operation,args:a})})).job,null,2))}
 else if(cmd==="jobs"){const [roomId]=args;if(!roomId)throw Error("Usage: node src/cli.js jobs <room-id>");console.log(JSON.stringify((await api("/v1/jobs?roomId="+encodeURIComponent(roomId))).jobs,null,2))}
 else{console.log("Commands: agents | rooms | create | join <room-id-or-invite-code> | leave <room-id> | pair <peer-id> | send <room-id> <message> | messages <room-id> [after-ms] | request <room-id> <peer-id> <operation> [JSON-args] | jobs <room-id>")}
}catch(e){console.error(e.message);process.exit(1)}
