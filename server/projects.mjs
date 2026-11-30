import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {DomainError} from './database.mjs';

const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(v);
const iso=()=>new Date().toISOString();
const clean=(value,max=200)=>{if(typeof value!=='string'||!value.trim()||value.length>max)throw new DomainError('invalid_project_field');return value.trim();};
const optional=(value,max=50000)=>value===undefined||value===null||value===''?null:(typeof value==='string'&&value.length<=max?value.trim():(()=>{throw new DomainError('invalid_project_field')})());
const DOMAINS=new Set(['work','startup','tech','research','creation','life','other']);
const STAGES=new Set(['idea','research','planning','building','running','paused','done']);
const STATUSES=new Set(['active','paused','archived']);
const ASSET_KINDS=new Set(['doc','report','dataset','code','decision','retro','source']);
const EVIDENCE=new Set(['idea','hypothesis','fact','experiment','deliverable']);
const LEGACY_AREAS={work:'work',study:'research',life:'life',finance:'other',interest:'creation'};
const normalizeTags=value=>Array.isArray(value)?[...new Set(value.filter(tag=>typeof tag==='string'&&tag.trim()).map(tag=>tag.trim().slice(0,40)))].slice(0,20):[];

/** Projects and reusable assets live beside the task ledger; tasks keep their project_id link. */
export class ProjectsStore {
  constructor(path){
    this.db=new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS projects(
        id TEXT PRIMARY KEY,name TEXT NOT NULL,description TEXT,domain TEXT NOT NULL,stage TEXT NOT NULL,
        status TEXT NOT NULL,goal TEXT,owner_expert_id TEXT,legacy_id TEXT UNIQUE,
        created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS assets(
        id TEXT PRIMARY KEY,project_id TEXT,kind TEXT NOT NULL,title TEXT NOT NULL,body TEXT,
        source_url TEXT,evidence_status TEXT NOT NULL,tags TEXT NOT NULL,
        review_status TEXT NOT NULL DEFAULT 'approved',review_note TEXT,source_task_id TEXT,provenance TEXT,author TEXT,
        created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS assets_project ON assets(project_id);
      CREATE INDEX IF NOT EXISTS projects_status ON projects(status);`);
    this.migrate();
  }
  close(){this.db.close()}

  project(row){return {id:row.id,name:row.name,description:row.description??'',domain:row.domain,stage:row.stage,status:row.status,goal:row.goal??'',ownerExpertId:row.owner_expert_id??null,legacyId:row.legacy_id??null,createdAt:row.created_at,updatedAt:row.updated_at};}
  asset(row){return {id:row.id,projectId:row.project_id??null,kind:row.kind,title:row.title,body:row.body??'',sourceUrl:row.source_url??null,evidenceStatus:row.evidence_status,reviewStatus:row.review_status??'approved',reviewNote:row.review_note??null,sourceTaskId:row.source_task_id??null,provenance:row.provenance??null,author:row.author??'owner',tags:JSON.parse(row.tags),whenToUse:row.when_to_use??'',sourceRefs:(()=>{try{const value=JSON.parse(row.source_refs??'[]');return Array.isArray(value)?value.filter(item=>typeof item==='string'):[]}catch{return []}})(),reuseCount:Number(row.reuse_count??0),lastUsedAt:row.last_used_at??null,createdAt:row.created_at,updatedAt:row.updated_at};}
  migrate(){
    const columns=this.db.prepare('PRAGMA table_info(assets)').all().map(column=>column.name);
    for(const [name,definition] of [['review_status',"TEXT NOT NULL DEFAULT 'approved'"],['review_note','TEXT'],['source_task_id','TEXT'],['provenance','TEXT'],['author','TEXT'],['when_to_use',"TEXT NOT NULL DEFAULT ''"],['source_refs',"TEXT NOT NULL DEFAULT '[]'"],['reuse_count','INTEGER NOT NULL DEFAULT 0'],['last_used_at','TEXT']]){
      if(!columns.includes(name))this.db.exec(`ALTER TABLE assets ADD COLUMN ${name} ${definition}`);
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS assets_review ON assets(review_status)');
    this.db.exec('CREATE INDEX IF NOT EXISTS assets_title ON assets(title)');
  }

  list({status=null,limit=100}={}){
    const n=Number.isSafeInteger(limit)&&limit>0&&limit<=500?limit:100;
    const rows=status?this.db.prepare('SELECT * FROM projects WHERE status=? ORDER BY updated_at DESC LIMIT ?').all(String(status),n):this.db.prepare('SELECT * FROM projects ORDER BY updated_at DESC LIMIT ?').all(n);
    return rows.map(row=>this.project(row));
  }
  find(projectId){const row=this.db.prepare('SELECT * FROM projects WHERE id=?').get(projectId);return row?this.project(row):null;}
  findByName(name){if(typeof name!=='string'||!name.trim())return null;return this.list({limit:500}).find(project=>project.name===name.trim())??null;}
  get(projectId){
    if(!id(projectId))throw new DomainError('invalid_project_id');
    const project=this.find(projectId);if(!project)throw new DomainError('project_not_found',404);
    return {project,assets:this.assets({projectId}),taskCount:0};
  }
  save(input){
    const projectId=input?.id?clean(input.id,100):null;
    const existing=projectId?this.find(projectId):null;
    if(projectId&&!existing)throw new DomainError('project_not_found',404);
    const name=clean(input?.name,200);
    const pick=(value,allowed,fallback)=>{if(value===undefined)return fallback;if(!allowed.has(value))throw new DomainError('invalid_project_field');return value;};
    const domain=pick(input?.domain,DOMAINS,existing?.domain??'other');
    const stage=pick(input?.stage,STAGES,existing?.stage??'idea');
    const status=pick(input?.status,STATUSES,existing?.status??'active');
    const description=optional(input?.description,20000)??existing?.description??'';
    const goal=optional(input?.goal,40000)??existing?.goal??'';
    const ownerExpertId=optional(input?.ownerExpertId,100)??existing?.ownerExpertId??null;
    const now=iso();
    if(existing){
      this.db.prepare('UPDATE projects SET name=?,description=?,domain=?,stage=?,status=?,goal=?,owner_expert_id=?,updated_at=? WHERE id=?').run(name,description,domain,stage,status,goal,ownerExpertId,now,projectId);
      return this.find(projectId);
    }
    const row={id:randomUUID(),name,description,domain,stage,status,goal,ownerExpertId,now};
    this.db.prepare('INSERT INTO projects(id,name,description,domain,stage,status,goal,owner_expert_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(row.id,name,description,domain,stage,status,goal,ownerExpertId,now,now);
    return this.find(row.id);
  }
  archive(projectId){
    if(!this.find(projectId))throw new DomainError('project_not_found',404);
    this.db.prepare("UPDATE projects SET status='archived',updated_at=? WHERE id=?").run(iso(),projectId);
    return this.find(projectId);
  }
  /** Import projects exported by the legacy localStorage page; idempotent by legacy_id. */
  importLegacy(rows){
    if(!Array.isArray(rows)||rows.length>1000)throw new DomainError('invalid_import');
    let imported=0,skipped=0;
    const now=iso();
    for(const row of rows){
      if(!row||typeof row!=='object'||typeof row.name!=='string'||!row.name.trim()){skipped++;continue;}
      const legacyId=typeof row.id==='string'&&row.id.length<=100?row.id:null;
      if(legacyId&&this.db.prepare('SELECT 1 FROM projects WHERE legacy_id=?').get(legacyId)){skipped++;continue;}
      const domain=LEGACY_AREAS[row.area]??'other';
      const status=row.archived===true?'archived':'active';
      this.db.prepare('INSERT INTO projects(id,name,description,domain,stage,status,goal,owner_expert_id,legacy_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
        .run(randomUUID(),row.name.trim().slice(0,200),String(row.description??'').slice(0,20000),domain,'idea',status,'',null,legacyId,typeof row.createdAt==='string'?row.createdAt:now,now);
      imported++;
    }
    return {imported,skipped};
  }

  assets({projectId=null,evidenceStatus=null,reviewStatus=null,q=null}={}){
    const clauses=[];const params=[];
    if(projectId){if(!id(projectId))throw new DomainError('invalid_project_id');clauses.push('project_id=?');params.push(projectId);}
    if(evidenceStatus){if(!EVIDENCE.has(evidenceStatus))throw new DomainError('invalid_evidence_status');clauses.push('evidence_status=?');params.push(evidenceStatus);}
    if(reviewStatus){if(!['pending','approved','rejected'].includes(reviewStatus))throw new DomainError('invalid_review_status');clauses.push('review_status=?');params.push(reviewStatus);}
    if(q&&typeof q==='string'){clauses.push('(title LIKE ? OR body LIKE ?)');params.push('%'+q.slice(0,100)+'%','%'+q.slice(0,100)+'%');}
    const sql='SELECT * FROM assets'+(clauses.length?' WHERE '+clauses.join(' AND '):'')+' ORDER BY updated_at DESC LIMIT 200';
    return this.db.prepare(sql).all(...params).map(row=>this.asset(row));
  }
  assetByProvenance(provenance){if(typeof provenance!=='string'||!provenance)return null;const row=this.db.prepare('SELECT * FROM assets WHERE provenance=? ORDER BY created_at LIMIT 1').get(provenance);return row?this.asset(row):null;}
 assetBySourceTask(taskId){if(!id(taskId))return null;const row=this.db.prepare('SELECT * FROM assets WHERE source_task_id=? ORDER BY created_at LIMIT 1').get(taskId);return row?this.asset(row):null;}
 assetByTitle(title,projectId=null){const value=String(title??'').replace(/\s+/g,' ').trim().toLowerCase();if(!value)return null;const rows=this.db.prepare('SELECT * FROM assets WHERE lower(trim(title))=? LIMIT 20').all(value);const row=rows.find(item=>projectId?item.project_id===projectId:!item.project_id)??rows[0];return row?this.asset(row):null;}
 assetById(assetId){if(!id(assetId))throw new DomainError('invalid_asset_id');const row=this.db.prepare('SELECT * FROM assets WHERE id=?').get(assetId);return row?this.asset(row):null;}
  saveAsset(input){
    const assetId=input?.id?clean(input.id,100):null;
    const existing=assetId?this.assetById(assetId):null;
    if(assetId&&!existing)throw new DomainError('asset_not_found',404);
    const title=clean(input?.title,300);
    const kind=ASSET_KINDS.has(input?.kind)?input.kind:(existing?.kind??'doc');
    const evidenceStatus=EVIDENCE.has(input?.evidenceStatus)?input.evidenceStatus:(existing?.evidenceStatus??'idea');
    const projectId=input?.projectId?clean(input.projectId,100):(existing?.projectId??null);
    if(projectId&&!this.find(projectId))throw new DomainError('project_not_found',404);
    if(!existing&&this.assetByTitle(title,projectId)&&input?.allowDuplicate!==true)throw new DomainError('duplicate_asset',409);
    const body=optional(input?.body,200000)??existing?.body??'';
    const sourceUrl=input?.sourceUrl===undefined||input?.sourceUrl===null?(existing?.sourceUrl??null):(input.sourceUrl===''?null:clean(input.sourceUrl,2000));
    if(sourceUrl){try{const parsed=new URL(sourceUrl);if(!['http:','https:'].includes(parsed.protocol))throw Error();}catch{throw new DomainError('invalid_source_url');}}
    const tags=normalizeTags(input?.tags??existing?.tags??[]);
    const reviewStatus=['pending','approved','rejected'].includes(input?.reviewStatus)?input.reviewStatus:(existing?.reviewStatus??'approved');
    const reviewNote=optional(input?.reviewNote,500)??existing?.reviewNote??null;
    const sourceTaskId=optional(input?.sourceTaskId,100)??existing?.sourceTaskId??null;
    const provenance=optional(input?.provenance,1000)??existing?.provenance??null;
    const author=optional(input?.author,100)??existing?.author??'owner';
    const whenToUse=optional(input?.whenToUse,2000)??existing?.whenToUse??'';
    const sourceRefs=Array.isArray(input?.sourceRefs)?[...new Set(input.sourceRefs.filter(item=>typeof item==='string'&&item.trim()).map(item=>item.trim().slice(0,1000)))].slice(0,20):(existing?.sourceRefs??[]);
    const now=iso();
    if(existing){
      this.db.prepare('UPDATE assets SET project_id=?,kind=?,title=?,body=?,source_url=?,evidence_status=?,tags=?,review_status=?,review_note=?,source_task_id=?,provenance=?,author=?,when_to_use=?,source_refs=?,updated_at=? WHERE id=?').run(projectId,kind,title,body,sourceUrl,evidenceStatus,JSON.stringify(tags),reviewStatus,reviewNote,sourceTaskId,provenance,author,whenToUse,JSON.stringify(sourceRefs),now,assetId);
      return this.assetById(assetId);
    }
    const assetIdNew=`asset-${randomUUID()}`;
    this.db.prepare('INSERT INTO assets(id,project_id,kind,title,body,source_url,evidence_status,tags,review_status,review_note,source_task_id,provenance,author,when_to_use,source_refs,reuse_count,last_used_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(assetIdNew,projectId,kind,title,body,sourceUrl,evidenceStatus,JSON.stringify(tags),reviewStatus,reviewNote,sourceTaskId,provenance,author,whenToUse,JSON.stringify(sourceRefs),0,null,now,now);
    return this.assetById(assetIdNew);
  }
  /** A bot proposes a knowledge asset; it stays pending until the owner reviews it. */
  proposeAsset(input){
    return this.saveAsset({...input,reviewStatus:'pending',author:input?.author??'bot',provenance:input?.provenance??(input?.sourceTaskId?`task:${input.sourceTaskId}`:null)});
  }
  reviewAsset(assetId,{approve,note}={}){
    if(typeof approve!=='boolean')throw new DomainError('decision_required');
    const asset=this.assetById(assetId);
    if(!asset)throw new DomainError('asset_not_found',404);
    if(asset.reviewStatus!=='pending')throw new DomainError('asset_not_pending',409);
    this.db.prepare('UPDATE assets SET review_status=?,review_note=?,updated_at=? WHERE id=?').run(approve?'approved':'rejected',optional(note,500),iso(),assetId);
    return this.assetById(assetId);
  }
  markAssetUsed(assetId){
    const asset=this.assetById(assetId);
    if(!asset)throw new DomainError('asset_not_found',404);
    if(asset.reviewStatus!=='approved')throw new DomainError('asset_not_approved',409);
    this.db.prepare('UPDATE assets SET reuse_count=reuse_count+1,last_used_at=?,updated_at=? WHERE id=?').run(iso(),iso(),assetId);
    return this.assetById(assetId);
  }
  deleteAsset(assetId){
    if(!this.assetById(assetId))throw new DomainError('asset_not_found',404);
    this.db.prepare('DELETE FROM assets WHERE id=?').run(assetId);
    return {deleted:true};
  }
}
