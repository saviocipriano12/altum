if(process.env.FIREBASE_PROJECT_ID!=='demo-altum-qa-lab'||process.env.FIRESTORE_EMULATOR_HOST!=='127.0.0.1:8080')throw new Error('Demo-only admission test boundary');
import Module from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const original=Module._load,ctx={after:[],events:[]};globalThis.__outboundAudit=ctx;globalThis.__l16Inbound=ctx;
function record(kind,args){const event={at:new Date().toISOString(),kind,args};ctx.events.push(event);fs.appendFileSync(path.join(process.env.L01_EVIDENCE,'lab','l19-boundary-events.jsonl'),JSON.stringify(event)+'\n');}
Module._load=function(request,parent,...rest){const actual=original.call(this,request,parent,...rest);let file;try{file=Module._resolveFilename(request,parent).replace(/\\/g,'/');}catch{return actual;}
  if(file.includes('/next/server.'))return new Proxy(actual,{get(target,key){if(key==='after')return callback=>{record('after_deferred',{});ctx.after.push(callback);};return Reflect.get(target,key);}});
  if(file.endsWith('/crm/conversation-observation-queue.ts'))return new Proxy(actual,{get(target,key){if(key==='processConversationCommercialObservationJobs')return async input=>{record('crm_processing_boundary',input);return{processed:0,results:[]};};return Reflect.get(target,key);}});
  if(file.endsWith('/crm/conversation-intelligence.ts'))return new Proxy(actual,{get(target,key){if(key==='observeConversationCommercialState')return async input=>{record('crm_processing_boundary',input);return{};};return Reflect.get(target,key);}});
  if(file.endsWith('/ai/queue.ts'))return new Proxy(actual,{get(target,key){if(key==='enqueueIncomingMessageJob')return async(...args)=>{await globalThis.__l19BeforeEnqueue?.(args[0]);const result=await Reflect.apply(Reflect.get(target,key),target,args);await globalThis.__l19AfterEnqueue?.(args[0],result);return result;};if(['triggerAiQueueWorker','processAiJobAfterSettle'].includes(key))return async input=>{record('ai_worker_deferred',{input});return {processed:0,results:[]};};return Reflect.get(target,key);}});
  if(file.endsWith('/automations.ts'))return new Proxy(actual,{get(target,key){if(key==='runLeadAutomations')return async(...args)=>{record('automation_original_called',args[0]||{});return Reflect.apply(Reflect.get(target,key),target,args);};return Reflect.get(target,key);}});
  if(file.endsWith('/messaging/inbound-chat-projection.ts'))return new Proxy(actual,{get(target,key){if(key==='projectInboundChat')return async(...args)=>{await globalThis.__l16BeforeChatProjection?.(args[0]);return Reflect.apply(Reflect.get(target,key),target,args);};return Reflect.get(target,key);}});
  return actual;
};
