import {DatabaseSync} from 'node:sqlite';
import {randomUUID, createHash} from 'node:crypto';
import {readFileSync, realpathSync} from 'node:fs';
import {resolve, relative} from 'node:path';
import {DomainError} from './database.mjs';

export const DOCUMENTS = ['docs/PRODUCT_REQUIREMENTS.md', 'docs/AI_ARCHITECTURE.md', 'docs/ROADMAP.md'];
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Bounded workflow, not a general autonomous tool loop. No arbitrary paths or commands.
export class AgentRuntime {
  constructor(path, root, ai) {
    this.root = realpathSync(root); this.ai = ai;
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS task_drafts(id TEXT PRIMARY KEY, run_id TEXT UNIQUE, payload TEXT NOT NULL);`);
    for (const run of this.list()) if (run.status === 'running') this.save({...run, status:'failed', error:'interrupted', updatedAt:new Date().toISOString()});
  }
  close() { this.db.close(); }
  list() { return this.db.prepare('SELECT payload FROM runs ORDER BY rowid DESC').all().map(r=>JSON.parse(r.payload)); }
  get(id) { const row=this.db.prepare('SELECT payload FROM runs WHERE id=?').get(id); if(!row)throw new DomainError('run_not_found',404); return JSON.parse(row.payload); }
  save(run) { this.db.prepare('INSERT INTO runs VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(run.id,JSON.stringify(run)); return run; }
  async plan({document,goal}) {
    if(!DOCUMENTS.includes(document))throw new DomainError('document_not_allowed',403);
    if(typeof goal!=='string'||!goal.trim()||goal.length>1000)throw new DomainError('invalid_goal');
    const path=realpathSync(resolve(this.root,document));
    if(relative(this.root,path).startsWith('..')||path!==resolve(this.root,document))throw new DomainError('document_not_allowed',403);
    const bytes=readFileSync(path); if(bytes.length>32768)throw new DomainError('document_too_large');
    const run=this.save({id:randomUUID(),goal:goal.trim(),document,status:'running',createdAt:new Date().toISOString(),events:['document.read'],sourceHash:hash(bytes.toString('utf8'))});
    try {
      const result=await this.ai.chat([{role:'user',content:`目标：${run.goal}\n请提炼文档摘要及一项可执行的后续任务建议；不要声称已执行。`}],{source:document,content:bytes.toString('utf8')});
      run.plan={tool:'task_draft.create',title:run.goal.slice(0,200),note:result.reply,source:document};
      run.model=result.model; run.planHash=hash(run.plan); run.status='awaiting_approval'; run.events.push('model.analyze','plan.validated');
    } catch(e) {run.status='failed';run.error=e.code||'analysis_failed';run.events.push('analysis.failed');}
    return this.save({...run,updatedAt:new Date().toISOString()});
  }
  decide({id,planHash,approve}) {
    if(typeof approve!=='boolean')throw new DomainError('decision_required');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const run=this.get(id);
      if(run.status==='succeeded'&&approve&&run.planHash===planHash){this.db.exec('COMMIT');return run;}
      if(run.status!=='awaiting_approval')throw new DomainError('invalid_run_state',409);
      if(run.planHash!==planHash)throw new DomainError('plan_changed',409);
      if(!approve){run.status='cancelled';run.events.push('approval.rejected');}
      else {
        const draft={id:randomUUID(),...run.plan,createdAt:new Date().toISOString()};
        this.db.prepare('INSERT INTO task_drafts VALUES(?,?,?)').run(draft.id,run.id,JSON.stringify(draft));
        const verified=JSON.parse(this.db.prepare('SELECT payload FROM task_drafts WHERE run_id=?').get(run.id).payload);
        if(hash(verified)!==hash(draft))throw new DomainError('verification_failed');
        run.result=verified;run.status='succeeded';run.events.push('approval.granted','task_draft.create','result.verified');
      }
      this.save({...run,updatedAt:new Date().toISOString()});this.db.exec('COMMIT');return run;
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
}
