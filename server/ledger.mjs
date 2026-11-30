import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {DomainError} from './database.mjs';

const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(v);
const iso=()=>new Date().toISOString();
const text=(value,max)=>{if(typeof value!=='string'||!value.trim()||value.length>max)throw new DomainError('invalid_ledger_field');return value.trim();};
const optional=(value,max)=>value===undefined||value===null||value===''?null:text(value,max);
const json=value=>JSON.stringify(value??{});
const normalizeGates=gates=>gates?{gate1:gates?.gate1===true,gate2:gates?.gate2===true,gate3:gates?.gate3===true}:null;

// Task -> Run -> Attempt -> Event/Artifact. One durable ledger; MausBot owns the conversation itself.
export class Ledger {
 constructor(path){
  this.db=new DatabaseSync(path);
  this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
   CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,title TEXT NOT NULL,goal TEXT NOT NULL,project_id TEXT,expert_request_id TEXT,status TEXT NOT NULL,approval_required INTEGER NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,task_id TEXT NOT NULL,attempt_no INTEGER NOT NULL,bot_id TEXT NOT NULL,thread_id TEXT NOT NULL,status TEXT NOT NULL,execution_state TEXT,turn_id TEXT,error_code TEXT,started_at TEXT NOT NULL,ended_at TEXT);
   CREATE TABLE IF NOT EXISTS attempts(id TEXT PRIMARY KEY,run_id TEXT NOT NULL,request_id TEXT NOT NULL UNIQUE,status TEXT NOT NULL,error_code TEXT,started_at TEXT NOT NULL,ended_at TEXT);
   CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT,run_id TEXT NOT NULL,type TEXT NOT NULL,payload TEXT NOT NULL,at TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS artifacts(id TEXT PRIMARY KEY,run_id TEXT NOT NULL,task_id TEXT NOT NULL,kind TEXT NOT NULL,content TEXT NOT NULL,at TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS approvals(id TEXT PRIMARY KEY,task_id TEXT NOT NULL,action TEXT NOT NULL,status TEXT NOT NULL,note TEXT,requested_at TEXT NOT NULL,decided_at TEXT);
   CREATE TABLE IF NOT EXISTS task_evidence(id TEXT PRIMARY KEY,task_id TEXT NOT NULL,kind TEXT NOT NULL,name TEXT NOT NULL,path TEXT,sha256 TEXT,note TEXT,content TEXT,created_at TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS evidence_task ON task_evidence(task_id);
   CREATE INDEX IF NOT EXISTS runs_task ON runs(task_id);
   CREATE INDEX IF NOT EXISTS events_run ON events(run_id);
   CREATE INDEX IF NOT EXISTS artifacts_run ON artifacts(run_id);
   CREATE INDEX IF NOT EXISTS approvals_task ON approvals(task_id);`);
  const columns=this.db.prepare('PRAGMA table_info(tasks)').all().map(column=>column.name);
  if(!columns.includes('parent_id'))this.db.exec('ALTER TABLE tasks ADD COLUMN parent_id TEXT');
  for(const [name,definition] of [['task_type',"TEXT NOT NULL DEFAULT 'general'"],['dev_phase','TEXT'],['gates','TEXT'],['auditor','TEXT'],['audit_note','TEXT'],['risk',"TEXT NOT NULL DEFAULT 'normal'"]]){if(!columns.includes(name))this.db.exec(`ALTER TABLE tasks ADD COLUMN ${name} ${definition}`);}
  const evidenceColumns=this.db.prepare('PRAGMA table_info(task_evidence)').all().map(column=>column.name);
  if(evidenceColumns.length&&!evidenceColumns.includes('content'))this.db.exec('ALTER TABLE task_evidence ADD COLUMN content TEXT');
  // A turn that was in flight at shutdown is unknown, not silently failed: sync can still recover it from MausBot.
  const stale=this.db.prepare("SELECT id,task_id FROM runs WHERE status='running'").all();
  for(const row of stale){
   this.db.prepare("UPDATE runs SET status='unknown' WHERE id=?").run(row.id);
   this.db.prepare("UPDATE tasks SET status='unknown',updated_at=? WHERE id=? AND status='running'").run(iso(),row.task_id);
   this.event(row.id,'ledger.restart',{status:'unknown'});
  }
 }
 close(){this.db.close()}

 createTask({title,goal,projectId,expertRequestId,approvalRequired=true,parentId,taskType='general',risk='normal',devPhase=null,gates=null,auditor=null}={}){
  if(!['general','development'].includes(taskType))throw new DomainError('invalid_task_type');
  if(!['low','normal','high'].includes(risk))throw new DomainError('invalid_task_risk');
  const task={id:randomUUID(),title:text(title,200),goal:text(goal,4000),projectId:optional(projectId,100),expertRequestId:optional(expertRequestId,100),parentId:optional(parentId,100),status:'draft',approvalRequired:risk==='high'?true:approvalRequired!==false,createdAt:iso(),updatedAt:iso(),taskType,risk,devPhase:devPhase??null,gates:normalizeGates(gates),auditor:optional(auditor,100),auditNote:null};
  this.db.prepare('INSERT INTO tasks(id,title,goal,project_id,expert_request_id,status,approval_required,created_at,updated_at,parent_id,task_type,risk,dev_phase,gates,auditor,audit_note) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(task.id,task.title,task.goal,task.projectId,task.expertRequestId,task.status,task.approvalRequired?1:0,task.createdAt,task.updatedAt,task.parentId,task.taskType,task.risk,task.devPhase,task.gates?JSON.stringify(task.gates):null,task.auditor,task.auditNote);
  return this.projectTask(this.db.prepare('SELECT * FROM tasks WHERE id=?').get(task.id));
 }
 projectTask(row){return {id:row.id,title:row.title,goal:row.goal,projectId:row.project_id,expertRequestId:row.expert_request_id,parentId:row.parent_id??null,status:row.status,approvalRequired:row.approval_required===1,taskType:row.task_type??'general',risk:row.risk??'normal',devPhase:row.dev_phase??null,gates:row.gates?JSON.parse(row.gates):null,auditor:row.auditor??null,auditNote:row.audit_note??null,createdAt:row.created_at,updatedAt:row.updated_at};}
 children(parentId){if(!id(parentId))throw new DomainError('invalid_task_id');return this.db.prepare('SELECT * FROM tasks WHERE parent_id=? ORDER BY created_at').all(parentId).map(row=>this.projectTask(row));}
 projectRun(row){return {id:row.id,taskId:row.task_id,attemptNo:row.attempt_no,botId:row.bot_id,threadId:row.thread_id,status:row.status,executionState:row.execution_state,turnId:row.turn_id,errorCode:row.error_code,startedAt:row.started_at,endedAt:row.ended_at};}
 task(id){const row=this.db.prepare('SELECT * FROM tasks WHERE id=?').get(id);return row?this.projectTask(row):null;}
 runs(taskId){return this.db.prepare('SELECT * FROM runs WHERE task_id=? ORDER BY attempt_no').all(taskId).map(r=>this.projectRun(r));}
 events(taskId){return this.db.prepare('SELECT * FROM events WHERE run_id IN (SELECT id FROM runs WHERE task_id=?) ORDER BY seq').all(taskId).map(r=>({seq:r.seq,runId:r.run_id,type:r.type,payload:JSON.parse(r.payload),at:r.at}));}
 artifacts(taskId){return this.db.prepare('SELECT * FROM artifacts WHERE task_id=? ORDER BY at').all(taskId).map(r=>({id:r.id,runId:r.run_id,kind:r.kind,content:JSON.parse(r.content),at:r.at}));}
 approvals(taskId){return this.db.prepare('SELECT * FROM approvals WHERE task_id=? ORDER BY requested_at').all(taskId).map(r=>({id:r.id,taskId:r.task_id,action:r.action,status:r.status,note:r.note,requestedAt:r.requested_at,decidedAt:r.decided_at}));}
 get(taskId){if(!id(taskId))throw new DomainError('invalid_task_id');const task=this.task(taskId);if(!task)throw new DomainError('task_not_found',404);return {task,runs:this.runs(taskId),events:this.events(taskId),artifacts:this.artifacts(taskId),approvals:this.approvals(taskId),children:this.children(taskId),evidence:this.evidence(taskId)};}
 evidence(taskId){return this.db.prepare('SELECT id,task_id,kind,name,path,sha256,note,created_at FROM task_evidence WHERE task_id=? ORDER BY created_at').all(taskId).map(row=>({id:row.id,taskId:row.task_id,kind:row.kind,name:row.name,path:row.path??null,sha256:row.sha256??null,note:row.note??null,createdAt:row.created_at}));}
 evidenceContent(taskId,evidenceId){
  const row=this.db.prepare('SELECT id,content,path FROM task_evidence WHERE task_id=? AND id=?').get(taskId,evidenceId);
  if(!row)throw new DomainError('evidence_not_found',404);
  return {id:row.id,path:row.path??null,content:row.content??null};
 }
 addEvidence(taskId,{kind='log',name,path=null,sha256=null,note=null,content=null}={}){
  if(!this.task(taskId))throw new DomainError('task_not_found',404);
  const evidenceId='ev-'+randomUUID();
  this.db.prepare('INSERT INTO task_evidence(id,task_id,kind,name,path,sha256,note,content,created_at) VALUES(?,?,?,?,?,?,?,?,?)').run(evidenceId,taskId,text(kind,40),text(name,200),optional(path,1000),optional(sha256,128),optional(note,500),optional(content,200000),iso());
  return this.evidence(taskId).find(row=>row.id===evidenceId);
 }
 list({status,limit=50}={}){const rows=Number.isSafeInteger(limit)&&limit>0&&limit<=100?(status?this.db.prepare('SELECT * FROM tasks WHERE status=? ORDER BY created_at DESC LIMIT ?').all(status,limit):this.db.prepare('SELECT * FROM tasks ORDER BY created_at DESC LIMIT ?').all(limit)):[];return rows.map(r=>this.projectTask(r));}
 updateTask(taskId,status){this.db.prepare('UPDATE tasks SET status=?,updated_at=? WHERE id=?').run(status,iso(),taskId);}
 setProject(taskId,projectId){if(!id(taskId))throw new DomainError('invalid_task_id');if(projectId!==null&&!id(projectId))throw new DomainError('invalid_project_id');this.db.prepare('UPDATE tasks SET project_id=?,updated_at=? WHERE id=?').run(projectId,iso(),taskId);}
 event(runId,type,payload={}){this.db.prepare('INSERT INTO events(run_id,type,payload,at) VALUES(?,?,?,?)').run(runId,String(type).slice(0,80),json(payload),iso());}
 eventOnLatestRun(taskId,type,payload={}){const run=this.latestRun(taskId);if(run)this.event(run.id,type,payload);}
 setStage(taskId,{taskType,devPhase,gates,auditor,auditNote}={}){
  const task=this.task(taskId);if(!task)throw new DomainError('task_not_found',404);
  const type=taskType===undefined?task.taskType:taskType;if(!['general','development'].includes(type))throw new DomainError('invalid_task_type');
  const phase=devPhase===undefined?task.devPhase:devPhase;if(phase!==null&&phase!==undefined&&!['A','B','C'].includes(phase))throw new DomainError('invalid_dev_phase');
  const normalizedGates=gates===undefined?task.gates:normalizeGates(gates);
  const nextAuditor=auditor===undefined?task.auditor:optional(auditor,100);
  const note=auditNote===undefined?task.auditNote:optional(auditNote,500);
  this.db.prepare('UPDATE tasks SET task_type=?,dev_phase=?,gates=?,auditor=?,audit_note=?,updated_at=? WHERE id=?').run(type,phase??null,normalizedGates?JSON.stringify(normalizedGates):null,nextAuditor,note,iso(),taskId);
  this.eventOnLatestRun(taskId,'dev.stage',{taskType:type,devPhase:phase??null,gates:normalizedGates,auditor:nextAuditor});
  return this.task(taskId);
 }
 cancel(taskId,{reason=null}={}){
  const task=this.task(taskId);if(!task)throw new DomainError('task_not_found',404);
  if(['completed','cancelled'].includes(task.status))throw new DomainError('task_not_cancellable',409);
  const run=this.latestRun(taskId);
  if(run&&['running','unknown'].includes(run.status)){
   this.db.prepare("UPDATE runs SET status='cancelled',error_code='cancelled_by_person',ended_at=? WHERE id=?").run(iso(),run.id);
   this.db.prepare("UPDATE attempts SET status='cancelled',ended_at=? WHERE run_id=?").run(iso(),run.id);
   this.event(run.id,'run.cancelled',{reason:optional(reason,200)});
  }
  this.db.prepare("UPDATE tasks SET status='cancelled',updated_at=? WHERE id=?").run(iso(),taskId);
  return this.task(taskId);
 }
 reopen(taskId){
  const task=this.task(taskId);if(!task)throw new DomainError('task_not_found',404);
  if(!['cancelled','failed','unknown','rejected'].includes(task.status))throw new DomainError('task_not_reopenable',409);
  this.db.prepare("UPDATE tasks SET status='draft',updated_at=? WHERE id=?").run(iso(),taskId);
  this.eventOnLatestRun(taskId,'task.reopened',{});
  return this.task(taskId);
 }
 reassign(taskId,expertRequestId){
  const task=this.task(taskId);if(!task)throw new DomainError('task_not_found',404);
  const expert=expertRequestId===null||expertRequestId===''?null:optional(expertRequestId,100);
  this.db.prepare('UPDATE tasks SET expert_request_id=?,updated_at=? WHERE id=?').run(expert,iso(),taskId);
  this.eventOnLatestRun(taskId,'task.reassigned',{expertRequestId:expert});
  return this.task(taskId);
 }

 /** Approves a gated dispatch; returns the existing approval so callers stay idempotent. */
 requestApproval(taskId,{action='dispatch'}={}){
  const existing=this.db.prepare("SELECT * FROM approvals WHERE task_id=? AND action=? AND status='pending'").get(taskId,action);
  if(existing)return {approval:this.approvals(taskId).find(a=>a.id===existing.id)};
  const approved=this.db.prepare("SELECT * FROM approvals WHERE task_id=? AND action=? AND status='approved'").get(taskId,action);
  if(approved)return null;
  const row={id:randomUUID(),action};
  this.db.prepare('INSERT INTO approvals VALUES(?,?,?,?,?,?,?)').run(row.id,taskId,action,'pending',null,iso(),null);
  this.updateTask(taskId,'awaiting_approval');
  return {approval:this.approvals(taskId).find(a=>a.id===row.id)};
 }
 decide(taskId,{approvalId,approve,note}={}){
  if(typeof approve!=='boolean')throw new DomainError('decision_required');
  const row=this.db.prepare('SELECT * FROM approvals WHERE id=? AND task_id=?').get(approvalId,taskId);
  if(!row)throw new DomainError('approval_not_found',404);
  if(row.status!=='pending')throw new DomainError('approval_already_decided',409);
  this.db.prepare('UPDATE approvals SET status=?,note=?,decided_at=? WHERE id=?').run(approve?'approved':'rejected',optional(note,500),iso(),approvalId);
  this.updateTask(taskId,approve?'approved':'rejected');
  return this.approvals(taskId).find(a=>a.id===approvalId);
 }
 approved(taskId,action='dispatch'){return this.db.prepare("SELECT 1 FROM approvals WHERE task_id=? AND action=? AND status='approved'").get(taskId,action)!==undefined;}

 startRun(taskId,{botId,threadId,requestId}={}){
  if(!id(botId)||!id(threadId))throw new DomainError('invalid_run_target');
  if(typeof requestId!=='string'||!/^[A-Za-z0-9_-]{16,80}$/.test(requestId))throw new DomainError('invalid_request_id');
  const attemptNo=(this.db.prepare('SELECT COUNT(*) n FROM runs WHERE task_id=?').get(taskId)?.n??0)+1;
  const run={id:randomUUID(),taskId,attemptNo,botId,threadId,requestId};
  this.db.prepare('INSERT INTO runs VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(run.id,taskId,attemptNo,botId,threadId,'running',null,null,null,iso(),null);
  this.db.prepare('INSERT INTO attempts VALUES(?,?,?,?,?,?,?)').run(randomUUID(),run.id,requestId,'sent',null,iso(),null);
  this.event(run.id,'run.started',{attemptNo,botId,threadId});
  this.updateTask(taskId,'running');
  return this.projectRun(this.db.prepare('SELECT * FROM runs WHERE id=?').get(run.id));
 }
 recordSend(runId,{requestId,messageId,source='native'}={}){
  this.event(runId,'send.accepted',{requestId,messageId:typeof messageId==='string'?messageId.slice(0,120):null,source});
 }
 /** Terminal bookkeeping from one sync; artifacts are bounded copies of what MausBot already stored. */
 finishRun(runId,{status,executionState,turnId,errorCode,artifacts=[]}={}){
  if(!['completed','failed','cancelled','unknown'].includes(status))throw new DomainError('invalid_run_status');
  const row=this.db.prepare('SELECT * FROM runs WHERE id=?').get(runId);if(!row)throw new DomainError('run_not_found',404);
  this.db.prepare('UPDATE runs SET status=?,execution_state=?,turn_id=?,error_code=?,ended_at=? WHERE id=?').run(status,optional(executionState,60),optional(turnId,100),optional(errorCode,60),iso(),runId);
  this.db.prepare('UPDATE attempts SET status=?,error_code=?,ended_at=? WHERE run_id=?').run(status,optional(errorCode,60),iso(),runId);
  for(const artifact of artifacts){
   if(!artifact||typeof artifact.kind!=='string'||typeof artifact.content!=='object')continue;
   this.db.prepare('INSERT INTO artifacts VALUES(?,?,?,?,?,?)').run(randomUUID(),runId,row.task_id,artifact.kind.slice(0,40),json(artifact.content),iso());
  }
  this.event(runId,'run.'+status,{executionState:executionState??null,turnId:turnId??null,errorCode:errorCode??null});
  this.updateTask(row.task_id,status);
  return this.projectRun(this.db.prepare('SELECT * FROM runs WHERE id=?').get(runId));
 }
 pendingRuns(){return this.db.prepare("SELECT * FROM runs WHERE status IN ('running','unknown') ORDER BY started_at").all().map(r=>this.projectRun(r));}
 /** Recent cross-task activity for the dashboard: newest events first, with task titles. */
 activity(limit=30){
  const n=Number.isSafeInteger(limit)&&limit>0&&limit<=100?limit:30;
  const rows=this.db.prepare(`SELECT e.seq,e.type,e.payload,e.at,r.task_id AS task_id,t.title AS title FROM events e JOIN runs r ON r.id=e.run_id LEFT JOIN tasks t ON t.id=r.task_id ORDER BY e.seq DESC LIMIT ?`).all(n);
  return rows.map(row=>({seq:row.seq,type:row.type,payload:JSON.parse(row.payload),at:row.at,taskId:row.task_id,taskTitle:row.title??null}));
 }
 latestRun(taskId){const row=this.db.prepare('SELECT * FROM runs WHERE task_id=? ORDER BY attempt_no DESC LIMIT 1').get(taskId);return row?this.projectRun(row):null;}
}
