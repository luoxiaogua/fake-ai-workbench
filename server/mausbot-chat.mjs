import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {DomainError} from './database.mjs';
import {CloudAi} from './cloud-ai.mjs';

const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(v);
const model=b=>({instanceId:String(b.modelSelection?.instanceId??''),model:String(b.modelSelection?.model??'')});
/** Native messages carry epoch milliseconds; the wire format and cloud rows use ISO strings. */
function nativeAt(value){
 if(typeof value==='number'&&Number.isFinite(value))return new Date(value).toISOString();
 if(typeof value==='string'&&value)return /^\d+$/.test(value)?new Date(Number(value)).toISOString():value;
 return '';
}
/** Native and cloud-fallback turns in one timeline; native wins ties so a reply never jumps above its question. */
function mergeHistory(native,cloud){
 const all=[...native.map(m=>({m,order:0})),...cloud.map(m=>({m,order:1}))];
 all.sort((a,b)=>(Date.parse(a.m.at)||0)-(Date.parse(b.m.at)||0)||a.order-b.order);
 return all.map(({m})=>m);
}
export class MausbotChat {
 constructor(connection,path,cloudAi=null){
  this.connection=connection;this.inflight=new Map();this.db=new DatabaseSync(path);this.cloudAi=cloudAi;
  this.cloudRevision = cloudAi ? (cloudAi.read()?.revision ?? null) : null;
  this.db.exec('CREATE TABLE IF NOT EXISTS sends(id TEXT PRIMARY KEY,digest TEXT NOT NULL,receipt TEXT)');
  this.db.exec('CREATE TABLE IF NOT EXISTS execution_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,bot_id TEXT NOT NULL,thread_id TEXT NOT NULL,version TEXT NOT NULL,payload TEXT NOT NULL,UNIQUE(bot_id,thread_id,version))');
  // Cloud fallback history: used when the native MausBot has no engine instance.
  this.db.exec('CREATE TABLE IF NOT EXISTS cloud_messages(seq INTEGER PRIMARY KEY AUTOINCREMENT,bot_id TEXT NOT NULL,thread_id TEXT NOT NULL,role TEXT NOT NULL,text TEXT NOT NULL,at TEXT NOT NULL)');
 }
 close(){this.db.close();}
 async call(name,args){try{return await this.connection.call(name,args)}catch(error){if(error.message==='mausbot_pairing_required')throw new DomainError('mausbot_pairing_required',403);throw new DomainError('mausbot_unavailable',503)}}
 async bots(){
  const result=await this.call('list_bots',{});
  if(!Array.isArray(result.bots))throw new DomainError('mausbot_invalid_reply',502);
  let pausedBots=[];
  try{pausedBots=await this.connection.pausedState?.()??[];}catch{/* pause state is optional */}
  const paused=new Set(pausedBots);
  return result.bots.filter(b=>id(b.id)).map(b=>({id:b.id,name:String(b.name??'Bot').slice(0,100),title:String(b.title??'').slice(0,200),chief:b.chiefOfStaff===true,busy:b.busy===true,paused:paused.has(b.id),hidden:b.hidden===true,waitingForTeammates:b.waitingForTeammates===true,taskId:id(b.activeTaskId)?b.activeTaskId:null,...model(b)}));
 }
 async conversation(botId){
  if(!id(botId))throw new DomainError('invalid_bot');
  const result=await this.call('get_bot_messages',{bot_id:botId,limit:40});
  if(!Array.isArray(result.messages)||!id(result.taskId))throw new DomainError('mausbot_invalid_reply',502);
  let execution;
  if(this.connection.supportsJobs){try{execution=await this.execution(botId,result.taskId);}catch{execution={available:false,state:'unknown'};}}
  const nativeMessages=result.messages.filter(m=>['user','assistant','bot'].includes(m.role)&&(m.kind===undefined||m.kind==='text')&&typeof m.text==='string'&&m.text.trim()).map(m=>({id:String(m.id??''),role:m.role==='bot'?'assistant':m.role,text:m.text.slice(0,24000),at:nativeAt(m.at)}));
  // get_bot_messages returns text turns only; question cards and tool activity live on the raw thread route.
  let rawMessages=[];
  try{ rawMessages=await this.connection.threadMessages(result.taskId); }catch{ rawMessages=[]; }
  const cardSource=rawMessages.length?rawMessages:result.messages;
  const pendingMessage=[...cardSource].reverse().find(m=>m?.role==='bot'&&m?.kind==='options'&&m?.card?.requestId&&m.card.answered===undefined&&m.card.dismissed!==true);
  const pendingCard=pendingMessage?{requestId:String(pendingMessage.card.requestId),requestType:String(pendingMessage.card.requestType??'question'),tool:String(pendingMessage.card.tool??'').slice(0,80),title:String(pendingMessage.card.title??'').slice(0,200),subtitle:String(pendingMessage.card.subtitle??'').slice(0,600),reason:String(pendingMessage.card.teamSetupRequest?.reason??'').slice(0,600),options:(Array.isArray(pendingMessage.card.options)?pendingMessage.card.options:[]).map(option=>String(option)).slice(0,10),questions:(pendingMessage.card.questionRequest?.questions??[]).slice(0,5).map(question=>({question:String(question.question??'').slice(0,1000),header:String(question.header??'').slice(0,100),options:(question.options??[]).slice(0,10).map(option=>String(option.label??option))})),at:nativeAt(pendingMessage.at)}:null;
  const lastActivity=[...cardSource].reverse().find(m=>m?.role==='bot'&&m?.kind==='activity'&&m?.tool);
  const activity=lastActivity?{name:String(lastActivity.tool.name??'').slice(0,80),spoken:String(lastActivity.tool.spoken??'').slice(0,200),ok:lastActivity.tool.ok===true,at:nativeAt(lastActivity.at)}:null;
  // Cloud fallback turns are real conversation history too: merge both sources by time so restoring an
  // engine never hides what was already said.
  const cloudMessages=this.db.prepare('SELECT seq,role,text,at FROM cloud_messages WHERE bot_id=? AND thread_id=? ORDER BY seq').all(botId,result.taskId).map(row=>({id:'cloud-'+row.seq,role:row.role,text:row.text,at:row.at}));
  return {botId,taskId:result.taskId,threadId:result.taskId,...execution?{execution}:{},busy:result.bot?.busy===true,hasMore:result.hasMore===true,messages:mergeHistory(nativeMessages,cloudMessages),pendingCard,activity};
 }
 /** The last turns already stored locally, oldest first, so a cloud reply can continue the same conversation. */
 cloudHistory(botId,threadId){
  return this.db.prepare('SELECT role,text FROM cloud_messages WHERE bot_id=? AND thread_id=? ORDER BY seq DESC LIMIT 20').all(botId,threadId).reverse().map(row=>({role:row.role,content:row.text}));
 }
 /** Context budget and compaction state for one bot thread. Read-only. */
 async context(botId){
  if(!id(botId))throw new DomainError('invalid_bot');
  const result=await this.call('get_bot_messages',{bot_id:botId,limit:40});
  if(!id(result.taskId))throw new DomainError('mausbot_invalid_reply',502);
  let raw=[];
  try{ raw=await this.connection.threadMessages(result.taskId); }catch{ raw=[]; }
  const compactions=raw.filter(message=>message?.kind==='compaction'&&message?.compaction).map(message=>({
   at:nativeAt(message.at),
   summary:String(message.compaction.summary??'').slice(0,2000),
   tokensBefore:Number.isFinite(Number(message.compaction.tokensBefore))?Number(message.compaction.tokensBefore):null,
  }));
  let config=null;
  try{ config=await this.connection.config(); }catch{ config=null; }
  const window=128_000;
  const compactAt=Number.isFinite(Number(config?.context?.compactAt))&&Number(config.context.compactAt)>0?Number(config.context.compactAt):Math.floor(window*0.8);
  return {
   botId,taskId:result.taskId,
   window,compactAt,autoCompact:config?.context?.autoCompact!==false,
   messages:raw.filter(message=>['user','bot'].includes(message?.role)&&(message.kind===undefined||message.kind==='text')).length,
   compactions,lastCompactionAt:compactions.at(-1)?.at??null,lastCompactionSummary:compactions.at(-1)?.summary??null,
   source:'mausbot_thread',
  };
 }
 async setContextConfig({compactAt,autoCompact}={}){
  const context={};
  if(compactAt!==undefined){const value=Number(compactAt);if(!Number.isFinite(value)||value<1000||value>10_000_000)throw new DomainError('invalid_compact_at');context.compactAt=Math.floor(value);}
  if(autoCompact!==undefined){if(typeof autoCompact!=='boolean')throw new DomainError('invalid_auto_compact');context.autoCompact=autoCompact;}
  if(!Object.keys(context).length)throw new DomainError('empty_context_patch');
  await this.connection.patchConfig({context});
  let botId=null;
  try{const bots=await this.call('list_bots',{});botId=(bots.bots??[]).find(bot=>bot.chiefOfStaff)?.id??(bots.bots??[])[0]?.id??null;}catch{}
  return botId?this.context(botId).catch(()=>null):null;
 }
 async execution(botId,threadId){  if(!id(botId)||!id(threadId))throw new DomainError('invalid_bot');
  const result=await this.call('wait_for_conversation',{target_type:'bot',target_id:botId,task_id:threadId,timeout_seconds:1,scope:'turn'});
  const job=result.job;
  if(result.targetId!==botId||result.taskId!==threadId||job?.threadId!==threadId||!id(job.version)||!['idle','running','completed','failed','stalled','needs-input'].includes(job.state)||!Array.isArray(job.nodes))throw new DomainError('mausbot_invalid_reply',502);
  // Native job node IDs are preserved as job IDs; they are not fabricated Run IDs.
  const nativeState=['failed','stalled','needs-input'].includes(result.state)?result.state:job.state;
  const execution={available:true,source:'mausbot_job',state:nativeState,version:job.version,threadId,runId:null,runIdSupported:false,jobs:job.nodes.filter(n=>id(n.id)&&n.botId===botId&&n.threadId===threadId).slice(-100).map(n=>({id:n.id,status:String(n.status??'unknown').slice(0,40),...typeof n.outcome==='string'?{outcome:n.outcome.slice(0,80)}:{}}))};
  if(this.connection.runtimeEvents){
   try{
    const events=await this.connection.runtimeEvents(threadId);
    execution.runId=events.findLast(e=>id(e.turnId))?.turnId??null;
    execution.runIdSupported=true;execution.runIdSource='native_turnId';
    // A fresh wait after completion reports idle; recover only the latest turn's explicit outcome.
    const terminal=events.findLast(e=>e.turnId===execution.runId&&e.type==='turn.completed');
    if(execution.state==='idle'&&terminal&&typeof terminal.ok==='boolean')execution.state=terminal.ok?'completed':'failed';
    for(const event of events)this.db.prepare('INSERT OR IGNORE INTO execution_events(bot_id,thread_id,version,payload) VALUES(?,?,?,?)').run(botId,threadId,'runtime:'+event.eventId,JSON.stringify({source:'mausbot_runtime',botId,threadId,runId:event.turnId??null,...event}));
   }catch{execution.runtimeEventsAvailable=false;}
  }
  this.db.prepare('INSERT OR IGNORE INTO execution_events(bot_id,thread_id,version,payload) VALUES(?,?,?,?)').run(botId,threadId,job.version+':'+execution.state+':'+(execution.runId??''),JSON.stringify(execution));
  return execution;
 }
 events(botId,threadId,after=0){
  if(!id(botId)||!id(threadId)||!Number.isSafeInteger(after)||after<0)throw new DomainError('invalid_event_cursor');
  return this.db.prepare('SELECT seq,payload FROM execution_events WHERE bot_id=? AND thread_id=? AND seq>? ORDER BY seq LIMIT 100').all(botId,threadId,after).map(row=>({seq:row.seq,...JSON.parse(row.payload)}));
 }
 /** Answer a pending question/options card without sending a normal chat message. */
 async respond({botId,taskId,requestId,behavior='answer',message='',confirm}={}){
  if(confirm!==true)throw new DomainError('confirmation_required');
  if(!id(botId)||!id(taskId)||typeof requestId!=='string'||!requestId||requestId.length>120)throw new DomainError('invalid_card_answer');
  if(!['answer','allow','deny'].includes(behavior))throw new DomainError('invalid_card_behavior');
  const result=await this.connection.respond(taskId,{requestId,behavior,message:String(message??'').slice(0,4000)});
  return {accepted:true,answered:true,requestId,outcome:result?.outcome??'answered'};
 }
 send(input){
  if(input?.confirm!==true)throw new DomainError('confirmation_required');
  const {botId,taskId,requestId}=input;
  if(!id(botId)||!id(taskId)||typeof requestId!=='string'||!/^[A-Za-z0-9_-]{16,80}$/.test(requestId)||typeof input.text!=='string'||!input.text.trim()||input.text.length>8000)throw new DomainError('invalid_message');
  const text=input.text.trim(),digest=createHash('sha256').update(JSON.stringify({botId,taskId,text})).digest('hex');
  const old=this.db.prepare('SELECT digest,receipt FROM sends WHERE id=?').get(requestId);
  if(old?.digest&&old.digest!==digest)throw new DomainError('request_id_conflict',409);
  if(old?.receipt)return Promise.resolve(JSON.parse(old.receipt));
  if(this.inflight.has(requestId))return this.inflight.get(requestId);
  if(!old)this.db.prepare('INSERT INTO sends VALUES(?,?,NULL)').run(requestId,digest);
  const operation=(async()=>{
   // A pending question card must be answered, not bypassed: plain text while waiting would queue and look stuck.
   try{
    const messages=await this.connection.threadMessages(taskId);
    const pending=[...messages].reverse().find(m=>m?.role==='bot'&&m?.kind==='options'&&m?.card?.requestId&&m.card.answered===undefined&&m.card.dismissed!==true);
    if(pending?.card?.requestId){
     await this.connection.respond(taskId,{requestId:pending.card.requestId,behavior:'answer',message:text});
     const receipt={accepted:true,answered:true,botId,taskId,threadId:taskId,requestId,cardRequestId:String(pending.card.requestId),queued:false,steered:false,executionVerified:false};
     this.db.prepare('UPDATE sends SET receipt=? WHERE id=?').run(JSON.stringify(receipt),requestId);
     return receipt;
    }
   }catch{/* fall back to a normal send; a broken card must not block the message */}
   const result=await this.call('send_bot_message',{bot_id:botId,task_id:taskId,text,send_id:requestId});
   if(result.success!==true||result.botId!==botId||result.taskId!==taskId)throw new DomainError('mausbot_invalid_reply',502);
   const receipt={accepted:true,botId,taskId,threadId:taskId,requestId,executionVerified:false,...id(result.messageId)?{messageId:result.messageId}:{},queued:result.queued===true,steered:result.steered===true};
   this.db.prepare('UPDATE sends SET receipt=? WHERE id=?').run(JSON.stringify(receipt),requestId);
   return receipt;
  })().catch(async(error)=>{
    if(error.message==='mausbot_pairing_required')throw error;
    if(!this.cloudAi)throw error;
    try{const cfg=this.cloudAi.read();if(!cfg)throw error;this.cloudRevision=cfg.revision;}
    catch{throw error;}
    const reply=await this.cloudAi.chat({message:text,context:{},history:this.cloudHistory(botId,taskId),allowCloud:true,configRevision:this.cloudRevision||undefined});
    const messageId=`cloud-${createHash('sha256').update(text+Date.now()).digest('hex').slice(0,16)}`;
    const at=new Date().toISOString();
    // Persist both turns so a page reload restores the conversation.
    this.db.prepare('INSERT INTO cloud_messages(bot_id,thread_id,role,text,at) VALUES(?,?,?,?,?)').run(botId,taskId,'user',text,at);
    this.db.prepare('INSERT INTO cloud_messages(bot_id,thread_id,role,text,at) VALUES(?,?,?,?,?)').run(botId,taskId,'assistant',String(reply.reply).slice(0,24000),new Date().toISOString());
    const receipt={accepted:true,botId,taskId,threadId:taskId,requestId,executionVerified:false,messageId,queued:false,steered:false,source:'cloud',reply:reply.reply};
    this.db.prepare('UPDATE sends SET receipt=? WHERE id=?').run(JSON.stringify(receipt),requestId);
    return receipt;
  }).finally(()=>this.inflight.delete(requestId));
  this.inflight.set(requestId,operation);return operation;
 }
}
