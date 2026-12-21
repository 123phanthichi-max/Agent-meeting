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
