import {DatabaseSync} from 'node:sqlite';
import {createHash, randomUUID} from 'node:crypto';
import {DomainError} from './database.mjs';

const SOURCE_TYPES = new Set(['web', 'chat', 'agent', 'radar', 'file', 'manual', 'project_result']);
const ACTIONS = new Set(['create', 'update', 'merge', 'link', 'project', 'log', 'retro', 'resource', 'defer']);
const REVIEW_STATES = new Set(['pending', 'approved', 'rejected', 'deferred', 'applied', 'conflict']);

const clean = (value, max) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
const optional = (value, max) => value === undefined || value === null ? null : clean(value, max) || null;
const now = () => new Date().toISOString();

/** Normalize a URL for identity matching without discarding semantic query parameters. */
export function canonicalizeUrl(raw) {
  if (!raw) return null;
  let url;
  try { url = new URL(String(raw)); } catch { throw new DomainError('invalid_source_url', 400); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new DomainError('invalid_source_url', 400);
  const tracking = /^(utm_|fbclid$|gclid$|mc_cid$|mc_eid$|ref$|source$)/i;
  const entries = [...url.searchParams.entries()].filter(([key]) => !tracking.test(key)).sort(([a], [b]) => a.localeCompare(b));
  url.search = '';
  for (const [key, value] of entries) url.searchParams.append(key, value);
  url.hash = '';
  return url.href;
}

/** Knowledge Center Phase 1: inbox, proposals and audit only. No Obsidian writes. */
export class KnowledgeCenter {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS inbox_items(
        id TEXT PRIMARY KEY,source_type TEXT NOT NULL,source_url TEXT,canonical_url TEXT,title TEXT NOT NULL,
        raw_content TEXT NOT NULL,excerpt TEXT NOT NULL DEFAULT '',content_hash TEXT NOT NULL,published_at TEXT,locale TEXT,
        status TEXT NOT NULL DEFAULT 'new',created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS proposals(
        id TEXT PRIMARY KEY,inbox_id TEXT NOT NULL,action TEXT NOT NULL,target_kind TEXT,target_id TEXT,title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',reason TEXT NOT NULL DEFAULT '',confidence REAL NOT NULL DEFAULT 0,
        before_excerpt TEXT NOT NULL DEFAULT '',after_excerpt TEXT NOT NULL DEFAULT '',
        relations_json TEXT NOT NULL DEFAULT '[]',evidence_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'pending',review_note TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS audit_events(
        id TEXT PRIMARY KEY,actor TEXT NOT NULL,action TEXT NOT NULL,object_type TEXT NOT NULL,object_id TEXT NOT NULL,
        detail_json TEXT NOT NULL DEFAULT '{}',created_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS inbox_status ON inbox_items(status,created_at);
      CREATE INDEX IF NOT EXISTS proposals_status ON proposals(status,created_at);
      CREATE INDEX IF NOT EXISTS inbox_canonical ON inbox_items(canonical_url);`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS knowledge_objects(
        id TEXT PRIMARY KEY,type TEXT NOT NULL,title TEXT NOT NULL,path TEXT UNIQUE,lifecycle TEXT NOT NULL DEFAULT 'raw',
        status TEXT NOT NULL DEFAULT 'active',confidence REAL NOT NULL DEFAULT 0,version INTEGER NOT NULL DEFAULT 1,
        supersedes TEXT,source_ids_json TEXT NOT NULL DEFAULT '[]',project_ids_json TEXT NOT NULL DEFAULT '[]',
        content_hash TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS knowledge_links(
        id TEXT PRIMARY KEY,from_id TEXT NOT NULL,to_id TEXT NOT NULL,relation TEXT NOT NULL,confidence REAL NOT NULL DEFAULT 0,created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS knowledge_versions(
        id TEXT PRIMARY KEY,knowledge_id TEXT NOT NULL,version INTEGER NOT NULL,path TEXT NOT NULL,content_hash TEXT NOT NULL,
        changed_by TEXT NOT NULL,proposal_id TEXT,backup_path TEXT,created_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS knowledge_objects_path ON knowledge_objects(path);
      CREATE INDEX IF NOT EXISTS knowledge_links_from ON knowledge_links(from_id);`);
    const objectColumns = this.db.prepare('PRAGMA table_info(knowledge_objects)').all().map(column => column.name);
    if (!objectColumns.includes('reuse_count')) this.db.exec('ALTER TABLE knowledge_objects ADD COLUMN reuse_count INTEGER NOT NULL DEFAULT 0');
    if (!objectColumns.includes('last_used_at')) this.db.exec('ALTER TABLE knowledge_objects ADD COLUMN last_used_at TEXT');
    this.db.exec(`CREATE TABLE IF NOT EXISTS radar_cases(
      case_id TEXT PRIMARY KEY,inbox_id TEXT,title TEXT NOT NULL,source_url TEXT,canonical_url TEXT,
      facts_json TEXT NOT NULL DEFAULT '[]',inferences_json TEXT NOT NULL DEFAULT '[]',hypotheses_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'imported',revision INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS radar_canonical ON radar_cases(canonical_url);`);
  }
  close() { this.db.close(); }

  inbox(row) {
    return row ? {id: row.id, sourceType: row.source_type, sourceUrl: row.source_url ?? null, canonicalUrl: row.canonical_url ?? null, title: row.title, rawContent: row.raw_content, excerpt: row.excerpt ?? '', contentHash: row.content_hash, publishedAt: row.published_at ?? null, locale: row.locale ?? null, status: row.status, createdAt: row.created_at, updatedAt: row.updated_at} : null;
  }
  proposal(row) {
    if (!row) return null;
    return {id: row.id, inboxId: row.inbox_id, action: row.action, targetKind: row.target_kind ?? null, targetId: row.target_id ?? null, title: row.title, summary: row.summary, reason: row.reason, confidence: Number(row.confidence ?? 0), beforeExcerpt: row.before_excerpt, afterExcerpt: row.after_excerpt, relations: JSON.parse(row.relations_json || '[]'), evidence: JSON.parse(row.evidence_json || '[]'), status: row.status, reviewNote: row.review_note ?? null, createdAt: row.created_at, updatedAt: row.updated_at};
  }
  knowledgeObject(row) {
    if (!row) return null;
    return {id: row.id, type: row.type, title: row.title, path: row.path, lifecycle: row.lifecycle, status: row.status, confidence: Number(row.confidence ?? 0), version: Number(row.version ?? 1), supersedes: row.supersedes ?? null, sourceIds: JSON.parse(row.source_ids_json || '[]'), projectIds: JSON.parse(row.project_ids_json || '[]'), contentHash: row.content_hash ?? '', reuseCount: Number(row.reuse_count ?? 0), lastUsedAt: row.last_used_at ?? null, createdAt: row.created_at, updatedAt: row.updated_at};
  }

  audit(actor, action, objectType, objectId, detail = {}) {
    this.db.prepare('INSERT INTO audit_events(id,actor,action,object_type,object_id,detail_json,created_at) VALUES(?,?,?,?,?,?,?)')
      .run(`audit-${randomUUID()}`, actor, action, objectType, objectId, JSON.stringify(detail).slice(0, 20000), now());
  }

  createInbox(input = {}) {
    const title = clean(input.title, 300);
    const rawContent = typeof input.rawContent === 'string' ? input.rawContent.slice(0, 300000) : '';
    if (!title) throw new DomainError('inbox_title_required', 400);
    if (!rawContent.trim()) throw new DomainError('inbox_content_required', 400);
    const sourceType = SOURCE_TYPES.has(input.sourceType) ? input.sourceType : 'manual';
    const sourceUrl = optional(input.sourceUrl, 4000);
    const canonicalUrl = canonicalizeUrl(sourceUrl);
    const contentHash = createHash('sha256').update(rawContent).digest('hex');
    const duplicate = canonicalUrl
      ? this.db.prepare('SELECT * FROM inbox_items WHERE canonical_url=? AND content_hash=? LIMIT 1').get(canonicalUrl, contentHash)
      : this.db.prepare('SELECT * FROM inbox_items WHERE title=? AND content_hash=? LIMIT 1').get(title, contentHash);
    if (duplicate) return {...this.inbox(duplicate), duplicate: true};
    const id = `inbox-${randomUUID()}`;
    const excerpt = rawContent.replace(/\s+/g, ' ').trim().slice(0, 500);
    const ts = now();
    this.db.prepare('INSERT INTO inbox_items(id,source_type,source_url,canonical_url,title,raw_content,excerpt,content_hash,published_at,locale,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, sourceType, sourceUrl, canonicalUrl, title, rawContent, excerpt, contentHash, optional(input.publishedAt, 100), optional(input.locale, 100), 'new', ts, ts);
    this.audit('owner', 'inbox.created', 'inbox', id, {sourceType, canonicalUrl});
    return this.getInbox(id);
  }

  listInbox({status = null, limit = 50} = {}) {
    const n = Number.isSafeInteger(limit) && limit > 0 && limit <= 200 ? limit : 50;
    const rows = status
      ? this.db.prepare('SELECT * FROM inbox_items WHERE status=? ORDER BY created_at DESC LIMIT ?').all(String(status), n)
      : this.db.prepare('SELECT * FROM inbox_items ORDER BY created_at DESC LIMIT ?').all(n);
    return rows.map(row => this.inbox(row));
  }
  getInbox(id) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(id)) return null;
    return this.inbox(this.db.prepare('SELECT * FROM inbox_items WHERE id=?').get(id));
  }
  setInboxStatus(id, status) {
    if (!['new', 'analyzing', 'proposed', 'approved', 'rejected', 'deferred', 'archived', 'applied', 'conflict'].includes(status)) throw new DomainError('invalid_inbox_status', 400);
    this.db.prepare('UPDATE inbox_items SET status=?,updated_at=? WHERE id=?').run(status, now(), id);
    return this.getInbox(id);
  }

  createProposal(input = {}) {
    const inbox = this.getInbox(input.inboxId);
    if (!inbox) throw new DomainError('inbox_not_found', 404);
    const action = ACTIONS.has(input.action) ? input.action : 'defer';
    const title = clean(input.title ?? inbox.title, 300) || inbox.title;
    const id = `proposal-${randomUUID()}`;
    const ts = now();
    const status = REVIEW_STATES.has(input.status) ? input.status : 'pending';
    this.db.prepare('INSERT INTO proposals(id,inbox_id,action,target_kind,target_id,title,summary,reason,confidence,before_excerpt,after_excerpt,relations_json,evidence_json,status,review_note,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, inbox.id, action, optional(input.targetKind, 40), optional(input.targetId, 100), title, clean(input.summary, 4000), clean(input.reason, 4000), Math.max(0, Math.min(1, Number(input.confidence) || 0)), clean(input.beforeExcerpt, 4000), clean(input.afterExcerpt, 8000), JSON.stringify(Array.isArray(input.relations) ? input.relations.slice(0, 50) : []), JSON.stringify(Array.isArray(input.evidence) ? input.evidence.slice(0, 50) : []), status, null, ts, ts);
    this.setInboxStatus(inbox.id, 'proposed');
    this.audit('agent', 'proposal.created', 'proposal', id, {inboxId: inbox.id, action});
    return this.getProposal(id);
  }

  listProposals({status = null, limit = 100} = {}) {
    const n = Number.isSafeInteger(limit) && limit > 0 && limit <= 300 ? limit : 100;
    const rows = status
      ? this.db.prepare('SELECT * FROM proposals WHERE status=? ORDER BY created_at DESC LIMIT ?').all(String(status), n)
      : this.db.prepare('SELECT * FROM proposals ORDER BY created_at DESC LIMIT ?').all(n);
    return rows.map(row => this.proposal(row));
  }
  getProposal(id) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(id)) return null;
    return this.proposal(this.db.prepare('SELECT * FROM proposals WHERE id=?').get(id));
  }
  reviewProposal(id, {decision, note = ''} = {}) {
    const proposal = this.getProposal(id);
    if (!proposal) throw new DomainError('proposal_not_found', 404);
    if (proposal.status !== 'pending') throw new DomainError('proposal_not_pending', 409);
    const target = decision === 'approve' ? 'approved' : decision === 'reject' ? 'rejected' : decision === 'defer' ? 'deferred' : null;
    if (!target) throw new DomainError('invalid_review_decision', 400);
    this.db.prepare('UPDATE proposals SET status=?,review_note=?,updated_at=? WHERE id=?').run(target, clean(note, 500), now(), id);
    this.setInboxStatus(proposal.inboxId, target === 'approved' ? 'approved' : target === 'rejected' ? 'rejected' : 'deferred');
    this.audit('owner', `proposal.${target}`, 'proposal', id, {inboxId: proposal.inboxId, note: clean(note, 500)});
    return this.getProposal(id);
  }

  updateProposal(id, patch = {}) {    const proposal = this.getProposal(id);
    if (!proposal) throw new DomainError('proposal_not_found', 404);
    if (proposal.status !== 'pending') throw new DomainError('proposal_not_pending', 409);
    const action = ACTIONS.has(patch.action) ? patch.action : proposal.action;
    const title = clean(patch.title ?? proposal.title, 300);
    const summary = clean(patch.summary ?? proposal.summary, 4000);
    const reason = clean(patch.reason ?? proposal.reason, 4000);
    const afterExcerpt = clean(patch.afterExcerpt ?? proposal.afterExcerpt, 8000);
    this.db.prepare('UPDATE proposals SET action=?,title=?,summary=?,reason=?,after_excerpt=?,updated_at=? WHERE id=?').run(action, title, summary, reason, afterExcerpt, now(), id);
    this.audit('owner', 'proposal.edited', 'proposal', id, {inboxId: proposal.inboxId, action});
    return this.getProposal(id);
  }
  listAudit({limit = 100} = {}) {
    const n = Number.isSafeInteger(limit) && limit > 0 && limit <= 300 ? limit : 100;
    return this.db.prepare('SELECT * FROM audit_events ORDER BY created_at DESC LIMIT ?').all(n).map(row => ({id: row.id, actor: row.actor, action: row.action, objectType: row.object_type, objectId: row.object_id, detail: JSON.parse(row.detail_json || '{}'), createdAt: row.created_at}));
  }

  getKnowledgeObject(id) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(id)) return null;
    return this.knowledgeObject(this.db.prepare('SELECT * FROM knowledge_objects WHERE id=?').get(id));
  }
  knowledgeObjectByPath(path) {
    return this.knowledgeObject(this.db.prepare('SELECT * FROM knowledge_objects WHERE path=?').get(String(path)));
  }
  listKnowledgeObjects({limit = 100, lifecycle = null, status = null, type = null} = {}) {
    const n = Number.isSafeInteger(limit) && limit > 0 && limit <= 300 ? limit : 100;
    const clauses = [];
    const values = [];
    for (const [column, value] of [['lifecycle', lifecycle], ['status', status], ['type', type]]) {
      if (typeof value === 'string' && value) { clauses.push(`${column}=?`); values.push(value); }
    }
    const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
    return this.db.prepare(`SELECT * FROM knowledge_objects${where} ORDER BY updated_at DESC LIMIT ?`).all(...values, n).map(row => this.knowledgeObject(row));
  }
  listObjectLinks(id = null) {
    const rows = id
      ? this.db.prepare('SELECT * FROM knowledge_links WHERE from_id=? OR to_id=? ORDER BY created_at DESC LIMIT 300').all(id, id)
      : this.db.prepare('SELECT * FROM knowledge_links ORDER BY created_at DESC LIMIT 1000').all();
    return rows.map(row => ({id: row.id, fromId: row.from_id, toId: row.to_id, relation: row.relation, confidence: Number(row.confidence ?? 0), createdAt: row.created_at}));
  }
  listVersions(knowledgeId) {
    return this.db.prepare('SELECT * FROM knowledge_versions WHERE knowledge_id=? ORDER BY version DESC LIMIT 100').all(knowledgeId).map(row => ({id: row.id, knowledgeId: row.knowledge_id, version: Number(row.version), path: row.path, contentHash: row.content_hash, changedBy: row.changed_by, proposalId: row.proposal_id, backupPath: row.backup_path, createdAt: row.created_at}));
  }
  markKnowledgeObjectUsed(id) {
    const object = this.getKnowledgeObject(id);
    if (!object) throw new DomainError('knowledge_object_not_found', 404);
    if (object.status !== 'active') throw new DomainError('knowledge_object_inactive', 409);
    this.db.prepare('UPDATE knowledge_objects SET reuse_count=reuse_count+1,last_used_at=?,updated_at=? WHERE id=?').run(now(), now(), id);
    this.audit('owner', 'knowledge.reused', 'knowledge', id, {});
    return this.getKnowledgeObject(id);
  }
  searchKnowledgeObjects(query, {limit = 20, expandLinks = true} = {}) {
    const value = clean(query, 200);
    if (!value) return [];
    const n = Number.isSafeInteger(limit) && limit > 0 && limit <= 100 ? limit : 20;
    const like = `%${value}%`;
    const direct = this.db.prepare("SELECT * FROM knowledge_objects WHERE (title LIKE ? OR path LIKE ?) AND status='active' ORDER BY updated_at DESC LIMIT ?").all(like, like, n).map(row => this.knowledgeObject(row));
    if (!expandLinks || direct.length === 0) return direct;
    const ids = new Set(direct.map(object => object.id));
    const related = [];
    for (const link of this.listObjectLinks()) {
      const otherId = ids.has(link.fromId) ? link.toId : ids.has(link.toId) ? link.fromId : null;
      if (!otherId || ids.has(otherId)) continue;
      const object = this.getKnowledgeObject(otherId);
      if (object?.status === 'active') { ids.add(otherId); related.push(object); }
      if (direct.length + related.length >= n) break;
    }
    return [...direct, ...related];
  }

  radarCase(row) {
    if (!row) return null;
    return {caseId: row.case_id, inboxId: row.inbox_id ?? null, title: row.title, sourceUrl: row.source_url ?? null, canonicalUrl: row.canonical_url ?? null, facts: JSON.parse(row.facts_json || '[]'), inferences: JSON.parse(row.inferences_json || '[]'), hypotheses: JSON.parse(row.hypotheses_json || '[]'), status: row.status, revision: Number(row.revision ?? 1), createdAt: row.created_at, updatedAt: row.updated_at};
  }
  listRadarCases({limit = 100} = {}) {
    const n = Number.isSafeInteger(limit) && limit > 0 && limit <= 300 ? limit : 100;
    return this.db.prepare('SELECT * FROM radar_cases ORDER BY updated_at DESC LIMIT ?').all(n).map(row => this.radarCase(row));
  }
  importRadarCase(input = {}) {
    const caseId = clean(input.caseId, 120);
    if (!/^[A-Za-z0-9._:-]{1,120}$/.test(caseId)) throw new DomainError('invalid_case_id', 400);
    const title = clean(input.title, 300);
    if (!title) throw new DomainError('case_title_required', 400);
    const sourceUrl = optional(input.sourceUrl, 4000);
    const canonicalUrl = canonicalizeUrl(sourceUrl);
    const normalizeList = value => Array.isArray(value)
      ? value.map(item => typeof item === 'string' ? {text: clean(item, 4000)} : {text: clean(item?.text, 4000), sourceUrl: optional(item?.sourceUrl, 4000)}).filter(item => item.text).slice(0, 100)
      : [];
    const facts = normalizeList(input.facts);
    const inferences = normalizeList(input.inferences);
    const hypotheses = normalizeList(input.hypotheses);
    const existing = this.db.prepare('SELECT * FROM radar_cases WHERE case_id=?').get(caseId);
    if (existing) {
      return {...this.radarCase(existing), duplicate: true};
    }
    const byUrl = canonicalUrl ? this.db.prepare('SELECT * FROM radar_cases WHERE canonical_url=? LIMIT 1').get(canonicalUrl) : null;
    if (byUrl) return {...this.radarCase(byUrl), duplicate: true};
    const ts = now();
    this.db.prepare('INSERT INTO radar_cases(case_id,inbox_id,title,source_url,canonical_url,facts_json,inferences_json,hypotheses_json,status,revision,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(caseId, input.inboxId ?? null, title, sourceUrl, canonicalUrl, JSON.stringify(facts), JSON.stringify(inferences), JSON.stringify(hypotheses), 'imported', 1, ts, ts);
    this.audit('agent', 'radar.case.imported', 'radar_case', caseId, {canonicalUrl});
    return this.radarCase(this.db.prepare('SELECT * FROM radar_cases WHERE case_id=?').get(caseId));
  }
  importRadarReport({title = '商业机会日报', rawContent = '', cases = []} = {}) {
    if (!Array.isArray(cases) || cases.length < 2) {
      const inbox = this.createInbox({title: clean(title, 300) || '商业机会日报待拆分', sourceType: 'radar', rawContent: String(rawContent || '').slice(0, 300000)});
      this.audit('system', 'radar.report.deferred', 'inbox', inbox.id, {reason: 'report_not_split'});
      return {accepted: false, reason: 'report_not_split', inboxId: inbox.id};
    }
    const imported = [];
    for (const item of cases) imported.push(this.importRadarCase(item));
    return {accepted: true, cases: imported};
  }
  createKnowledgeObject(input = {}) {
    const id = input.id ?? `knowledge-${randomUUID()}`;
    const ts = now();
    this.db.prepare('INSERT INTO knowledge_objects(id,type,title,path,lifecycle,status,confidence,version,supersedes,source_ids_json,project_ids_json,content_hash,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, clean(input.type, 40) || 'knowledge', clean(input.title, 300), String(input.path), clean(input.lifecycle, 20) || 'raw', clean(input.status, 20) || 'active', Number(input.confidence) || 0, Number(input.version) || 1, input.supersedes ?? null, JSON.stringify(Array.isArray(input.sourceIds) ? input.sourceIds.slice(0, 50) : []), JSON.stringify(Array.isArray(input.projectIds) ? input.projectIds.slice(0, 50) : []), String(input.contentHash ?? ''), ts, ts);
    return this.getKnowledgeObject(id);
  }
  updateKnowledgeObject(id, patch = {}) {
    const object = this.getKnowledgeObject(id);
    if (!object) throw new DomainError('knowledge_object_not_found', 404);
    this.db.prepare('UPDATE knowledge_objects SET title=?,path=?,lifecycle=?,status=?,confidence=?,version=?,supersedes=?,source_ids_json=?,project_ids_json=?,content_hash=?,updated_at=? WHERE id=?')
      .run(clean(patch.title ?? object.title, 300), String(patch.path ?? object.path), clean(patch.lifecycle ?? object.lifecycle, 20), clean(patch.status ?? object.status, 20), Number(patch.confidence ?? object.confidence) || 0, Number(patch.version ?? object.version), patch.supersedes ?? object.supersedes, JSON.stringify(patch.sourceIds ?? object.sourceIds), JSON.stringify(patch.projectIds ?? object.projectIds), String(patch.contentHash ?? object.contentHash), now(), id);
    return this.getKnowledgeObject(id);
  }
  addKnowledgeLink({fromId, toId, relation = 'related_to', confidence = 0} = {}) {
    if (!fromId || !toId || fromId === toId) return null;
    const id = `link-${randomUUID()}`;
    this.db.prepare('INSERT INTO knowledge_links(id,from_id,to_id,relation,confidence,created_at) VALUES(?,?,?,?,?,?)').run(id, fromId, toId, clean(relation, 40) || 'related_to', Math.max(0, Math.min(1, Number(confidence) || 0)), now());
    return {id, fromId, toId, relation: clean(relation, 40) || 'related_to'};
  }
  listKnowledgeLinks() {
    return this.db.prepare('SELECT * FROM knowledge_links ORDER BY created_at DESC LIMIT 1000').all().map(row => ({id: row.id, fromId: row.from_id, toId: row.to_id, relation: row.relation, confidence: Number(row.confidence ?? 0), createdAt: row.created_at}));
  }
  addVersion({knowledgeId, version, path, contentHash, changedBy = 'owner', proposalId = null, backupPath = null} = {}) {
    const id = `version-${randomUUID()}`;
    this.db.prepare('INSERT INTO knowledge_versions(id,knowledge_id,version,path,content_hash,changed_by,proposal_id,backup_path,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(id, knowledgeId, Number(version) || 1, String(path), String(contentHash), String(changedBy), proposalId, backupPath, now());
    return {id, knowledgeId, version: Number(version) || 1, path, contentHash, changedBy, proposalId, backupPath};
  }
  setProposalStatus(id, status) {
    const allowed = ['pending', 'approved', 'rejected', 'deferred', 'applied', 'conflict'];
    if (!allowed.includes(status)) throw new DomainError('invalid_proposal_status', 400);
    this.db.prepare('UPDATE proposals SET status=?,updated_at=? WHERE id=?').run(status, now(), id);
    return this.getProposal(id);
  }
  setProposalTarget(id, {targetKind, targetId} = {}) {
    this.db.prepare('UPDATE proposals SET target_kind=?,target_id=?,updated_at=? WHERE id=?').run(targetKind ?? null, targetId ?? null, now(), id);
    return this.getProposal(id);
  }
}
