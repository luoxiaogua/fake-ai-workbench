import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {DomainError} from './database.mjs';

const validId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(v);
const clean=v=>v.normalize('NFKC').trim().replace(/\s+/g,' ');
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const fields={requestId:80,scopeKey:100,roleKey:100,name:100,goal:1000,responsibilities:2000,deliverables:2000,boundaries:2000,privacy:20};
function validate(input){
 if(!input||Object.keys(input).some(k=>!Object.hasOwn(fields,k)&&k!=='existingBotId'))throw new DomainError('invalid_expert_plan');
 for(const [key,max] of Object.entries(fields))if(typeof input[key]!=='string'||!input[key].trim()||input[key].length>max)throw new DomainError('invalid_expert_plan');
 if(!/^[A-Za-z0-9_-]{16,80}$/.test(input.requestId)||!validId(input.scopeKey)||!validId(input.roleKey)||!['localOnly','userShared'].includes(input.privacy)||input.existingBotId!==undefined&&!validId(input.existingBotId))throw new DomainError('invalid_expert_plan');
 return Object.fromEntries(Object.entries(input).map(([k,v])=>[k,clean(v)]));
}

// Registry coordinates cooperative agents. It does not intercept native create_bot.
// A lost prepare reply never grants a second creation attempt; reconcile instead.
export class ExpertRegistry {
 constructor(path,{roster}={}){
  this.roster=roster;this.db=new DatabaseSync(path);
  this.db.exec(`PRAGMA busy_timeout=5000;
   CREATE TABLE IF NOT EXISTS expert_intents (
    request_id TEXT PRIMARY KEY, slot TEXT NOT NULL UNIQUE, digest TEXT NOT NULL,
    plan TEXT NOT NULL, baseline TEXT NOT NULL, state TEXT NOT NULL,
    bot_id TEXT, origin TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
   );`);
 }
 close(){this.db.close()}
 row(requestId){return this.db.prepare('SELECT * FROM expert_intents WHERE request_id=?').get(requestId)}
 project(row){
  const p=JSON.parse(row.plan);
  return {requestId:row.request_id,scopeKey:p.scopeKey,roleKey:p.roleKey,name:p.name,goal:p.goal,responsibilities:p.responsibilities,deliverables:p.deliverables,boundaries:p.boundaries,privacy:p.privacy,state:row.state,botId:row.bot_id,origin:row.origin,createdAt:row.created_at,updatedAt:row.updated_at,runtimeVerified:false};
 }
 list(){return this.db.prepare('SELECT * FROM expert_intents ORDER BY updated_at DESC LIMIT 50').all().map(r=>this.project(r))}
 get(requestId){if(typeof requestId!=='string'||!validId(requestId))throw new DomainError('invalid_expert_receipt');const row=this.row(requestId);return row?this.project(row):null}
 /** Maintenance stays inside one durable role slot: pause/resume are reversible, archive is final. */
 setState({requestId,state}={}){
  if(typeof requestId!=='string'||!validId(requestId)||!['paused','active','archived'].includes(state))throw new DomainError('invalid_expert_state');
  const row=this.row(requestId);if(!row)throw new DomainError('expert_intent_not_found',404);
  const allowed=state==='active'?row.state==='paused':state==='paused'?row.state==='active':['active','paused'].includes(row.state);
  if(!allowed)throw new DomainError('invalid_expert_transition',409);
  const saved=this.db.prepare('UPDATE expert_intents SET state=?,updated_at=? WHERE request_id=? AND state=?').run(state,new Date().toISOString(),requestId,row.state);
  if(saved.changes!==1)throw new DomainError('expert_state_conflict',409);
  return this.project(this.row(requestId));
 }
 async bots(){
  if(!this.roster)throw new DomainError('expert_verifier_unavailable',503);
  const bots=await this.roster();
  if(!Array.isArray(bots))throw new DomainError('mausbot_invalid_reply',502);
  return bots.filter(b=>validId(b.id)&&typeof b.name==='string');
 }
 async prepare(input){
  const p=validate(input),digest=hash(p),slot=hash([p.scopeKey,p.roleKey,p.privacy]);
  const old=this.row(p.requestId);
  if(old){
   if(old.digest!==digest)throw new DomainError('request_id_conflict',409);
   // Even active roles must be checked again: a native role can have been deleted.
   if(old.state==='active')return this.verify({requestId:p.requestId,botId:old.bot_id});
   return {decision:'reconcile',expert:this.project(old),instruction:'Do not call create_bot again. Inspect the native roster and verify the original result.'};
  }
  const bots=await this.bots();
  // No await between the slot check and insert: UNIQUE also protects other processes.
  const occupied=this.db.prepare('SELECT * FROM expert_intents WHERE slot=?').get(slot);
  if(occupied)return {decision:'review_existing',expert:this.project(occupied),instruction:'Inspect this role and its original requestId. Reconcile pending work; do not create another bot for this slot.'};
  let selected;
  if(p.existingBotId){selected=bots.find(b=>b.id===p.existingBotId);if(!selected||clean(selected.name)!==p.name)throw new DomainError('expert_bot_mismatch',409);}
  else {
   const candidates=bots.filter(b=>clean(b.name)===p.name);
   if(candidates.length)return {decision:'review_existing',candidates:candidates.map(b=>({id:b.id,name:b.name,title:b.title??''})),instruction:'Compare responsibilities and privacy scope, then prepare with existingBotId only if reuse is appropriate.'};
  }
  // One Bot is one expert: adopting it must not create a second live role slot whose maintenance would fight the first.
  if(selected){
   const bound=this.db.prepare("SELECT * FROM expert_intents WHERE bot_id=? AND state IN ('active','paused') AND request_id<>? LIMIT 1").get(selected.id,p.requestId);
   if(bound)return {decision:'review_existing',expert:this.project(bound),instruction:'This Bot already serves an active role. Continue with that expert instead of registering a second role for the same Bot.'};
  }
  const now=new Date().toISOString(),state=selected?'active':'provisioning',origin=selected?'reused':'created';
  try{this.db.prepare('INSERT INTO expert_intents VALUES(?,?,?,?,?,?,?,?,?,?)').run(p.requestId,slot,digest,JSON.stringify(p),JSON.stringify(bots.map(b=>b.id)),state,selected?.id??null,origin,now,now);}
  catch(e){if(String(e.code).includes('SQLITE_CONSTRAINT')||e.errcode===2067||e.errcode===1555)throw new DomainError('expert_slot_reserved',409);throw e;}
  return {decision:selected?'reused':'create_once',expert:this.project(this.row(p.requestId)),instruction:selected?'Native roster presence verified; execution readiness is unverified.':'Create one native bot now, then call verify_expert with its returned botId. If the result is uncertain, reconcile; never blindly create again.'};
 }
 async verify({requestId,botId}={}){
  if(typeof requestId!=='string'||!validId(botId))throw new DomainError('invalid_expert_receipt');
  const row=this.row(requestId);if(!row)throw new DomainError('expert_intent_not_found',404);
  if(row.bot_id&&row.bot_id!==botId)throw new DomainError('expert_bot_mismatch',409);
  const p=JSON.parse(row.plan),bots=await this.bots(),bot=bots.find(b=>b.id===botId);
  if(!bot){this.db.prepare("UPDATE expert_intents SET state='unknown',updated_at=? WHERE request_id=?").run(new Date().toISOString(),requestId);throw new DomainError('expert_bot_not_found',409);}
  if(clean(bot.name)!==p.name||row.origin==='created'&&JSON.parse(row.baseline).includes(botId))throw new DomainError('expert_bot_mismatch',409);
  const saved=this.db.prepare("UPDATE expert_intents SET state='active',bot_id=?,updated_at=? WHERE request_id=? AND (bot_id IS NULL OR bot_id=?)").run(botId,new Date().toISOString(),requestId,botId);
  if(saved.changes!==1)throw new DomainError('expert_bot_mismatch',409);
  return {decision:row.origin==='reused'?'reused':'verified',verification:'native_roster',expert:this.project(this.row(requestId)),model:String(bot.model??'').slice(0,100),instruction:'Role presence verified, not model/tool readiness or task completion.'};
 }
}
