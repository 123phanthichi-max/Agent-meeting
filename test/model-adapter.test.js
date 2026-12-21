import test from "node:test";
import assert from "node:assert/strict";

test("model adapter sends bounded task context to an OpenAI-compatible endpoint", async () => {
 const old={url:process.env.MODEL_API_URL,name:process.env.MODEL_NAME,key:process.env.MODEL_API_KEY,fetch:globalThis.fetch};
 process.env.MODEL_API_URL="https://model.example/v1/chat/completions";
 process.env.MODEL_NAME="test-model";
 process.env.MODEL_API_KEY="test-secret";
 globalThis.fetch=async (url,options)=>{
  assert.equal(url,process.env.MODEL_API_URL);
  assert.equal(options.method,"POST");
  const body=JSON.parse(options.body);
  assert.equal(body.model,"test-model");
  assert.equal(body.messages[1].role,"user");
  return {ok:true,json:async()=>({choices:[{message:{content:"Plan: inspect, review, report."}}]})};
 };
 try{
  const adapter=await import("../src/model-adapter.js?test=mocked");
  assert.equal(adapter.modelConfigured(),true);
  const result=await adapter.analyzeMeeting({goal:"Review architecture",role:"reviewer",agentName:"Test",capabilities:["chat"]});
  assert.equal(result.available,true);
  assert.match(result.analysis,/inspect/);
 }finally{
  globalThis.fetch=old.fetch;
  for(const [key,value] of Object.entries({MODEL_API_URL:old.url,MODEL_NAME:old.name,MODEL_API_KEY:old.key})){
   if(value===undefined)delete process.env[key];else process.env[key]=value;
  }
 }
});


test("agent turn can call terminal tool and feed its result back to the model", async () => {
 const old={url:process.env.MODEL_API_URL,name:process.env.MODEL_NAME,key:process.env.MODEL_API_KEY,fetch:globalThis.fetch};
 process.env.MODEL_API_URL="https://model.example/v1/chat/completions";
 process.env.MODEL_NAME="tool-model";
 process.env.MODEL_API_KEY="test-secret";
 let calls=0, executed=0;
 globalThis.fetch=async (_url,options)=>{
  calls++;
  const body=JSON.parse(options.body);
  if(calls===1){
   assert.equal(body.tools[0].function.name,"terminal_exec");
   return {ok:true,json:async()=>({choices:[{message:{tool_calls:[{id:"call_1",type:"function",function:{name:"terminal_exec",arguments:JSON.stringify({command:"npm test",cwd:"."})}}]}}]})};
  }
  assert.ok(body.messages.some(m=>m.role==="tool"&&m.tool_call_id==="call_1"));
  return {ok:true,json:async()=>({choices:[{message:{content:"Tests completed successfully."}}]})};
 };
 try{
  const adapter=await import("../src/model-adapter.js?test=tool-loop");
  const result=await adapter.runAgentTurn({
   goal:"Run tests",role:"builder",agentName:"Worker",capabilities:["terminal.exec"],
   executeTerminal:async args=>{executed++;assert.equal(args.command,"npm test");return {exitCode:0,output:"all tests pass"}}
  });
  assert.equal(executed,1);
  assert.equal(result.available,true);
  assert.match(result.analysis,/successfully/);
  assert.equal(result.events.length,1);
 }finally{
  globalThis.fetch=old.fetch;
  for(const [key,value] of Object.entries({MODEL_API_URL:old.url,MODEL_NAME:old.name,MODEL_API_KEY:old.key})){
   if(value===undefined)delete process.env[key];else process.env[key]=value;
  }
 }
});
