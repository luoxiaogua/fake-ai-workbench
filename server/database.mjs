import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {normalize} from '../src/data.js';
import {readBackup} from '../src/backup.js';

export class DomainError extends Error {
  constructor(code, status=400) { super(code); this.code=code; this.status=status; }
}
const encode=value=>JSON.stringify(value);
const digest=value=>createHash('sha256').update(encode(value)).digest('hex');
const empty=()=>normalize({schemaVersion:4,projects:[],tasks:[],items:[],inbox:[],journals:[],ledger:[]});

// Compatibility snapshots preserve V0.4.1 domain semantics; this is not yet
// the final normalized multi-workspace database described in the design.
export class Repository {
  constructor(path) {
    this.db=new DatabaseSync(path);
    const version=this.db.prepare('PRAGMA user_version').get().user_version;
    if(version>1){this.db.close();throw new DomainError('unsupported_database_version');}
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS snapshots (workspace TEXT PRIMARY KEY, revision INTEGER NOT NULL, payload TEXT NOT NULL, recovery TEXT);
      CREATE TABLE IF NOT EXISTS imports (digest TEXT PRIMARY KEY, workspace TEXT NOT NULL, source TEXT NOT NULL);
      PRAGMA user_version=1;`);
  }
  close(){this.db.close();}
  load(workspace='personal') {
    if(!/^[a-zA-Z0-9_-]{1,100}$/.test(workspace))throw new DomainError('invalid_workspace');
    const row=this.db.prepare('SELECT * FROM snapshots WHERE workspace=?').get(workspace);
    return {workspaceId:workspace,revision:row?.revision??0,data:row?JSON.parse(row.payload):empty(),recovery:row?.recovery?JSON.parse(row.recovery):null};
  }
  save(workspace,data,baseRevision,{backup=false}={}) {
    if(!Number.isSafeInteger(baseRevision)||baseRevision<0)throw new DomainError('revision_required');
    if(data?.schemaVersion!==4)throw new DomainError('schema_4_required');
    const clean=normalize(data);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const previous=this.load(workspace);
      if(previous.revision!==baseRevision)throw new DomainError('revision_conflict',409);
      const recovery=backup?previous.data:previous.recovery;
      this.db.prepare('INSERT INTO snapshots VALUES (?,?,?,?) ON CONFLICT(workspace) DO UPDATE SET revision=excluded.revision,payload=excluded.payload,recovery=excluded.recovery')
        .run(workspace,baseRevision+1,encode(clean),recovery?encode(recovery):null);
      this.db.exec('COMMIT');return this.load(workspace);
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  preview(bundle) {
    if(!bundle||typeof bundle.source!=='string'||!bundle.source.trim()||bundle.source.length>200||!bundle.storage||typeof bundle.storage!=='object'||Array.isArray(bundle.storage))throw new DomainError('invalid_import');
    const entries=Object.entries(bundle.storage);
    if(entries.some(([key,value])=>typeof value!=='string'||!(key==='personal-os.v1'||key==='personal-os.v1.recovery'||/^personal-os\.journal-draft\.\d{4}-\d{2}-\d{2}$/.test(key))))throw new DomainError('invalid_storage_keys');
    const raw=bundle.storage['personal-os.v1'];
    if(!raw)throw new DomainError('missing_source_data');
    const {data}=readBackup(raw);
    // Preserve exact raw main data, drafts and recovery for round-trip export,
    // including fields unsupported by the old normalizer.
    return {digest:digest(bundle),counts:Object.fromEntries(Object.entries(data).filter(([,v])=>Array.isArray(v)).map(([k,v])=>[k,v.length])),draftCount:entries.filter(([k])=>k.includes('journal-draft.')).length,data};
  }
  commit(bundle,expectedDigest,workspace='personal') {
    const preview=this.preview(bundle);
    if(preview.digest!==expectedDigest)throw new DomainError('preview_changed',409);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing=this.db.prepare('SELECT workspace FROM imports WHERE digest=?').get(expectedDigest);
      if(existing){if(existing.workspace!==workspace)throw new DomainError('import_workspace_conflict',409);this.db.exec('COMMIT');return this.load(workspace);}
      if(this.load(workspace).revision!==0)throw new DomainError('target_not_empty',409);
      this.db.prepare('INSERT INTO snapshots VALUES (?,?,?,?)').run(workspace,1,encode(preview.data),null);
      this.db.prepare('INSERT INTO imports VALUES (?,?,?)').run(expectedDigest,workspace,encode(bundle));
      this.db.exec('COMMIT');return this.load(workspace);
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  exportSource(hash){const row=this.db.prepare('SELECT source FROM imports WHERE digest=?').get(hash);if(!row)throw new DomainError('not_found',404);return JSON.parse(row.source);}
}
