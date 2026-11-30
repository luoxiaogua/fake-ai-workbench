import {DatabaseSync} from 'node:sqlite';
import {DomainError} from './database.mjs';

const clean = (value, max) => String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().slice(0, max);

/** Product-level profile for a native MausBot Bot. Execution remains in the native thread. */
export class BotProfileStore {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS bot_profiles(
        bot_id TEXT PRIMARY KEY,one_job TEXT NOT NULL DEFAULT '',persona TEXT NOT NULL DEFAULT '',
        boundaries TEXT NOT NULL DEFAULT '',memory_scope TEXT NOT NULL DEFAULT 'project',
        engine_model TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS bot_profiles_updated ON bot_profiles(updated_at);`);
    const columns = this.db.prepare('PRAGMA table_info(bot_profiles)').all().map(column => column.name);
    if (!columns.includes('engine_model')) this.db.exec("ALTER TABLE bot_profiles ADD COLUMN engine_model TEXT NOT NULL DEFAULT ''");
  }
  close() { this.db.close(); }
  project(row) {
    if (!row) return null;
    return {botId: row.bot_id, oneJob: row.one_job, persona: row.persona, boundaries: row.boundaries, memoryScope: row.memory_scope, engineModel: row.engine_model ?? '', createdAt: row.created_at, updatedAt: row.updated_at};
  }
  get(botId) {
    if (typeof botId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(botId)) return null;
    return this.project(this.db.prepare('SELECT * FROM bot_profiles WHERE bot_id=?').get(botId));
  }
  list() { return this.db.prepare('SELECT * FROM bot_profiles ORDER BY updated_at DESC LIMIT 200').all().map(row => this.project(row)); }
  save(botId, input = {}) {
    if (typeof botId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(botId)) throw new DomainError('invalid_bot', 400);
    const existing = this.get(botId);
    const oneJob = clean(input.oneJob ?? existing?.oneJob ?? '', 2000);
    const persona = clean(input.persona ?? existing?.persona ?? '', 8000);
    const boundaries = clean(input.boundaries ?? existing?.boundaries ?? '', 8000);
    const memoryScope = ['personal', 'project', 'task', 'none'].includes(input.memoryScope) ? input.memoryScope : (existing?.memoryScope ?? 'project');
    const engineModel = clean(input.engineModel ?? existing?.engineModel ?? '', 200);
    const ts = new Date().toISOString();
    if (existing) this.db.prepare('UPDATE bot_profiles SET one_job=?,persona=?,boundaries=?,memory_scope=?,engine_model=?,updated_at=? WHERE bot_id=?').run(oneJob, persona, boundaries, memoryScope, engineModel, ts, botId);
    else this.db.prepare('INSERT INTO bot_profiles(bot_id,one_job,persona,boundaries,memory_scope,engine_model,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run(botId, oneJob, persona, boundaries, memoryScope, engineModel, ts, ts);
    return this.get(botId);
  }
}
