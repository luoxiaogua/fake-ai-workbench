import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {normalize} from '../src/data.js';
import {DomainError} from './database.mjs';

const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const now=()=>new Date().toISOString();
const text=(v,max,required=true)=>{
  if(typeof v!=='string'||v.length>max||(required&&!v.trim()))throw new DomainError('invalid_text');
  return v.trim();
};
export class BridgeStore {
  constructor(path,{sourcePort=4185}={}){
    if(!Number.isInteger(sourcePort)||sourcePort<1024||sourcePort>65535)throw Error('invalid_source_port');
    this.sourceOrigins=[`http://127.0.0.1:${sourcePort}`,`http://localhost:${sourcePort}`];
    this.db=new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS bridge_context(id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS bridge_drafts(id TEXT PRIMARY KEY, request_id TEXT UNIQUE NOT NULL, digest TEXT NOT NULL, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS bridge_orders(id TEXT PRIMARY KEY, request_id TEXT UNIQUE NOT NULL, digest TEXT NOT NULL, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS bridge_events(id INTEGER PRIMARY KEY, at TEXT NOT NULL, kind TEXT NOT NULL, subject TEXT NOT NULL);`);
  }
  close(){this.db.close();}
  event(kind,id){this.db.prepare('INSERT INTO bridge_events(at,kind,subject) VALUES(?,?,?)').run(now(),kind,id);}
  status(){const s=this.context(false);return {source:'explicit_browser_snapshot',authoritative:false,shared:!!s,contextDigest:s?.digest??null,sourceOrigin:s?.sourceOrigin??null,capturedAt:s?.capturedAt??null,projectCount:s?.projects.length??0,taskCount:s?.tasks.length??0,pendingDrafts:this.db.prepare("SELECT COUNT(*) AS n FROM bridge_drafts WHERE json_extract(payload,'$.status')='pending'").get().n};}
  publish({projects,tasks,sourceOrigin}){
    if(!this.sourceOrigins.includes(sourceOrigin))throw new DomainError('invalid_source_origin');
    const clean=normalize({schemaVersion:4,projects,tasks,items:[]});
    // Deliberately omit ledger, journals, inbox and resource URLs, even if supplied.
    const data={projects:clean.projects,tasks:clean.tasks};
    const snapshot={...data,digest:hash(data),sourceOrigin,capturedAt:now(),authoritative:false};
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.db.prepare('INSERT INTO bridge_context VALUES(1,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(JSON.stringify(snapshot));
      this.event('context.shared',snapshot.digest);this.db.exec('COMMIT');
    }catch(e){this.db.exec('ROLLBACK');throw e;}
    return this.status();
  }
  context(required=true){const row=this.db.prepare('SELECT payload FROM bridge_context WHERE id=1').get();if(!row&&required)throw new DomainError('workspace_not_shared',409);return row?JSON.parse(row.payload):null;}
  clear(){this.db.exec('BEGIN IMMEDIATE');try{this.db.exec('DELETE FROM bridge_context');this.event('context.revoked','personal');this.db.exec('COMMIT');}catch(e){this.db.exec('ROLLBACK');throw e;}return this.status();}
  list(kind,{offset=0,limit=25,projectId}={}){
    if(!['projects','tasks'].includes(kind)||!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>50)throw new DomainError('invalid_page');
    if(projectId!==undefined&&typeof projectId!=='string')throw new DomainError('invalid_project');
    const s=this.context(),rows=s[kind].filter(v=>kind!=='tasks'||!projectId||v.projectId===projectId);
    return {source:'explicit_browser_snapshot',authoritative:false,contextDigest:s.digest,capturedAt:s.capturedAt,total:rows.length,rows:rows.slice(offset,offset+limit),nextOffset:offset+limit<rows.length?offset+limit:null};
  }
  propose(input){
    if(!input||typeof input!=='object'||Array.isArray(input))throw new DomainError('invalid_draft');
    const {requestId,contextDigest,title,note='',projectId='',producer='mausbot'}=input;
    if(typeof requestId!=='string'||!/^[A-Za-z0-9_-]{16,80}$/.test(requestId))throw new DomainError('invalid_request_id');
    const clean={requestId,contextDigest:text(contextDigest,64),title:text(title,200),note:text(note,8000,false),projectId:text(projectId,100,false),producer:text(producer,100)};
    if(input.orderId!==undefined)clean.orderId=text(input.orderId,100);
    const digest=hash(clean);
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const old=this.db.prepare('SELECT digest,payload FROM bridge_drafts WHERE request_id=?').get(requestId);
      if(old){if(old.digest!==digest)throw new DomainError('request_id_conflict',409);this.db.exec('COMMIT');return JSON.parse(old.payload);}
      const s=this.context();
      if(contextDigest!==s.digest)throw new DomainError('context_changed',409);
      if(clean.projectId&&!s.projects.some(p=>p.id===clean.projectId))throw new DomainError('unknown_project');
      if(clean.orderId){
        const row=this.db.prepare('SELECT payload FROM bridge_orders WHERE id=?').get(clean.orderId);
        if(!row)throw new DomainError('order_not_found',404);
        const order=JSON.parse(row.payload);
        if(order.projectId!==clean.projectId||order.contextDigest!==s.digest)throw new DomainError('order_context_changed',409);
      }
      const draft={id:randomUUID(),...clean,digest,status:'pending',createdAt:now()};
      this.db.prepare('INSERT INTO bridge_drafts VALUES(?,?,?,?)').run(draft.id,requestId,digest,JSON.stringify(draft));
      this.event('draft.proposed',draft.id);this.db.exec('COMMIT');return draft;
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  drafts(){return this.db.prepare('SELECT payload FROM bridge_drafts ORDER BY rowid DESC LIMIT 200').all().map(r=>JSON.parse(r.payload));}
  createOrder(input){
    const {requestId,projectId,role,goal,privateData}=input??{};
    if(typeof requestId!=='string'||!/^[A-Za-z0-9_-]{16,80}$/.test(requestId))throw new DomainError('invalid_request_id');
    if(!['research','hr','coding','learning'].includes(role)||typeof privateData!=='boolean')throw new DomainError('invalid_order');
    const clean={requestId,projectId:text(projectId,100),role,goal:text(goal,2000),privateData};
    const digest=hash(clean);
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const s=this.context();
      const project=s.projects.find(p=>p.id===clean.projectId&&!p.archived);
      if(!project)throw new DomainError('unknown_project');
      const old=this.db.prepare('SELECT digest,payload FROM bridge_orders WHERE request_id=?').get(requestId);
      if(old){if(old.digest!==digest)throw new DomainError('request_id_conflict',409);this.db.exec('COMMIT');return JSON.parse(old.payload);}
      const order={id:randomUUID(),...clean,digest,projectName:project.name,contextDigest:s.digest,createdAt:now()};
      this.db.prepare('INSERT INTO bridge_orders VALUES(?,?,?,?)').run(order.id,requestId,digest,JSON.stringify(order));
      this.event('order.created',order.id);this.db.exec('COMMIT');return order;
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  orders({offset=0,limit=25,sharedOnly=false}={}){
    if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>50)throw new DomainError('invalid_page');
    const context=sharedOnly?this.context():this.context(false);
    const ids=context?.projects.filter(p=>!p.archived).map(p=>p.id)??[];
    const where=sharedOnly?" WHERE json_extract(payload,'$.projectId') IN (SELECT value FROM json_each(?))":'';
    const parameters=sharedOnly?[JSON.stringify(ids)]:[];
    const total=this.db.prepare('SELECT COUNT(*) AS n FROM bridge_orders'+where).get(...parameters).n;
    const raw=this.db.prepare('SELECT payload FROM bridge_orders'+where+' ORDER BY rowid DESC LIMIT ? OFFSET ?').all(...parameters,limit,offset).map(r=>JSON.parse(r.payload));
    const rows=raw.map(order=>{
      const drafts=this.db.prepare("SELECT payload FROM bridge_drafts WHERE json_extract(payload,'$.orderId')=? ORDER BY rowid").all(order.id).map(r=>JSON.parse(r.payload));
      const stale=!context||context.digest!==order.contextDigest;
      return {...order,stale,state:!drafts.length?'queued':drafts.some(d=>d.status==='pending')?'awaiting_review':'reviewed',executionVerified:false,drafts};
    });
    return {rows,total,nextOffset:offset+limit<total?offset+limit:null};
  }
  receipt({id,digest,decision,taskId}){
    if(!['received','rejected'].includes(decision))throw new DomainError('invalid_decision');
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const row=this.db.prepare('SELECT payload FROM bridge_drafts WHERE id=?').get(id);
      if(!row)throw new DomainError('draft_not_found',404);
      const draft=JSON.parse(row.payload);
      if(draft.digest!==digest)throw new DomainError('draft_changed',409);
      if(decision==='received'&&taskId!==`task-maus-${id}`)throw new DomainError('invalid_task_receipt');
      if(draft.status!=='pending'){
        if(draft.status!==decision)throw new DomainError('decision_conflict',409);
        this.db.exec('COMMIT');return draft;
      }
      const result={...draft,status:decision,decidedAt:now(),...(decision==='received'?{taskId,verification:'browser_readback_receipt'}:{})};
      this.db.prepare('UPDATE bridge_drafts SET payload=? WHERE id=?').run(JSON.stringify(result),id);
      this.event('draft.'+decision,id);this.db.exec('COMMIT');return result;
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
}
