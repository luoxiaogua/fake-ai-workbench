import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {DomainError} from './database.mjs';

const STATUSES = new Set(['pending', 'in_progress', 'blocked', 'done', 'paused']);
const KINDS = new Set(['milestone', 'bug', 'chore', 'decision']);
const clean = (value, max = 1000) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * Persistent development workstream board.
 * This is deliberately separate from business tasks in the Personal OS ledger.
 */
export class WorkstreamStore {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS workstreams(
        id TEXT PRIMARY KEY,title TEXT NOT NULL,objective TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS workstream_items(
        id TEXT PRIMARY KEY,workstream_id TEXT NOT NULL,code TEXT NOT NULL,title TEXT NOT NULL,kind TEXT NOT NULL DEFAULT 'milestone',
        status TEXT NOT NULL DEFAULT 'pending',next_action TEXT NOT NULL DEFAULT '',evidence TEXT NOT NULL DEFAULT '',
        blocker TEXT NOT NULL DEFAULT '',sort INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS workstream_events(
        id TEXT PRIMARY KEY,item_id TEXT NOT NULL,type TEXT NOT NULL,detail TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS workstream_items_ws ON workstream_items(workstream_id,sort);`);
    this.seed();
  }
  close() { this.db.close(); }
  now() { return new Date().toISOString(); }
  seed() {
    const row = this.db.prepare("SELECT * FROM workstreams WHERE status='active' ORDER BY created_at LIMIT 1").get();
    if (row) return;
    const id = `ws-${randomUUID()}`;
    const ts = this.now();
    this.db.prepare('INSERT INTO workstreams(id,title,objective,status,created_at,updated_at) VALUES(?,?,?,?,?,?)')
      .run(id, 'FAKE GrokBot-like P0', '把 Agent 包装成可招募、可管理、可协作的同事：Bot 档案/独立会话、对话式创建、2–6 Bot 群聊、总控派发、生命周期。', 'active', ts, ts);
    const items = [
      ['W0', '建立持久开发工作流与 bug 插队记录', 'chore', 'done', '已完成工作流看板与记录规则。', 'docs/WORKSTREAM.md；workstream.sqlite'],
      ['W1', 'Bot 档案与独立长期会话', 'milestone', 'in_progress', '定义 Bot 档案字段，接入专家页并支持独立对话入口。', '现有 BotRegistry + MausBot 原生 Bot + experts 页'],
      ['W2', '对话式创建 Bot', 'milestone', 'pending', '让 02 通过自然语言创建/配置 Bot，表单作为兜底。', ''],
      ['W3', '2–6 Bot 群聊与总控派发', 'milestone', 'pending', '群聊线程、成员状态、02 派发、结果汇总。', ''],
      ['W4', 'Bot 生命周期与审批', 'milestone', 'pending', '暂停/恢复/归档；动作级 once/always/deny。', ''],
      ['W5', '模型/成本可见', 'milestone', 'pending', '每 Bot 模型策略、token/成本、预算。', ''],
    ];
    const insertItem = this.db.prepare('INSERT INTO workstream_items(id,workstream_id,code,title,kind,status,next_action,evidence,blocker,sort,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)');
    items.forEach(([code, title, kind, status, nextAction, evidence], index) => insertItem.run(`wsi-${randomUUID()}`, id, code, title, kind, status, nextAction, evidence, '', index, ts, ts));
    this.event(null, 'seeded', '初始化 GrokBot P0 工作流');
  }
  item(row) { return row ? {id: row.id, code: row.code, title: row.title, kind: row.kind, status: row.status, nextAction: row.next_action, evidence: row.evidence, blocker: row.blocker, sort: row.sort, createdAt: row.created_at, updatedAt: row.updated_at} : null; }
  active() {
    let row = this.db.prepare("SELECT * FROM workstreams WHERE status='active' ORDER BY created_at LIMIT 1").get();
    if (!row) { this.seed(); row = this.db.prepare("SELECT * FROM workstreams WHERE status='active' ORDER BY created_at LIMIT 1").get(); }
    const items = this.db.prepare('SELECT * FROM workstream_items WHERE workstream_id=? ORDER BY sort,created_at').all(row.id).map(item => this.item(item));
    return {id: row.id, title: row.title, objective: row.objective, status: row.status, items, stats: {total: items.length, done: items.filter(item => item.status === 'done').length, active: items.filter(item => item.status === 'in_progress').length, blocked: items.filter(item => item.status === 'blocked').length}};
  }
  event(itemId, type, detail) {
    this.db.prepare('INSERT INTO workstream_events(id,item_id,type,detail,created_at) VALUES(?,?,?,?,?)').run(`wse-${randomUUID()}`, itemId ?? '', type, clean(detail, 4000), this.now());
  }
  updateItem(id, patch = {}) {
    const item = this.db.prepare('SELECT * FROM workstream_items WHERE id=?').get(id);
    if (!item) throw new DomainError('workstream_item_not_found', 404);
    const status = STATUSES.has(patch.status) ? patch.status : item.status;
    const nextAction = patch.nextAction === undefined ? item.next_action : clean(patch.nextAction, 2000);
    const evidence = patch.evidence === undefined ? item.evidence : clean(patch.evidence, 2000);
    const blocker = patch.blocker === undefined ? item.blocker : clean(patch.blocker, 2000);
    this.db.prepare('UPDATE workstream_items SET status=?,next_action=?,evidence=?,blocker=?,updated_at=? WHERE id=?').run(status, nextAction, evidence, blocker, this.now(), id);
    this.event(id, 'updated', JSON.stringify({status, nextAction}).slice(0, 4000));
    const row = this.db.prepare('SELECT * FROM workstream_items WHERE id=?').get(id);
    return this.item(row);
  }
  createItem(input = {}) {
    const ws = this.active();
    const title = clean(input.title, 300);
    if (!title) throw new DomainError('workstream_title_required', 400);
    const code = clean(input.code, 20) || 'B';
    const kind = KINDS.has(input.kind) ? input.kind : 'bug';
    const status = STATUSES.has(input.status) ? input.status : 'pending';
    const id = `wsi-${randomUUID()}`;
    const ts = this.now();
    const sort = Number(this.db.prepare('SELECT COALESCE(MAX(sort),0)+1 AS n FROM workstream_items WHERE workstream_id=?').get(ws.id).n);
    this.db.prepare('INSERT INTO workstream_items(id,workstream_id,code,title,kind,status,next_action,evidence,blocker,sort,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, ws.id, code, title, kind, status, clean(input.nextAction, 2000), clean(input.evidence, 2000), clean(input.blocker, 2000), sort, ts, ts);
    this.event(id, 'created', title);
    return this.item(this.db.prepare('SELECT * FROM workstream_items WHERE id=?').get(id));
  }
}
