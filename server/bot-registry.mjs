import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {DomainError} from './database.mjs';

const clean = value => String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ');
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(value);

/**
 * Persistent expert Bot registry. A Bot is a product object (role, persona,
 * session, status); execution still happens in a DSH ACP session.
 */
export class BotRegistry {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS bots (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        role TEXT NOT NULL,
        goal TEXT NOT NULL DEFAULT '',
        persona TEXT NOT NULL DEFAULT '',
        template TEXT NOT NULL DEFAULT 'expert',
        model TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        session_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS bots_role ON bots(role, status);`);
  }

  close() { this.db.close(); }

  project(row) {
    if (!row) return null;
    return {
      id: row.id, name: row.name, role: row.role, goal: row.goal, persona: row.persona,
      template: row.template, model: row.model, status: row.status, sessionId: row.session_id,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }

  create({name, role, goal = '', persona = '', template = 'expert', model = ''} = {}) {
    const safeName = clean(name);
    const safeRole = clean(role);
    if (!safeName || safeName.length > 100) throw new DomainError('invalid_bot_name', 400);
    if (!safeRole || safeRole.length > 100) throw new DomainError('invalid_bot_role', 400);
    const now = new Date().toISOString();
    const id = `bot-${randomUUID()}`;
    this.db.prepare('INSERT INTO bots(id,name,role,goal,persona,template,model,status,session_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, safeName, safeRole, clean(goal).slice(0, 2000), clean(persona).slice(0, 8000), clean(template).slice(0, 40) || 'expert', clean(model).slice(0, 100), 'active', null, now, now);
    return this.project(this.db.prepare('SELECT * FROM bots WHERE id=?').get(id));
  }

  get(id) {
    if (!validId(id)) return null;
    return this.project(this.db.prepare('SELECT * FROM bots WHERE id=?').get(id));
  }

  list({status = null} = {}) {
    const rows = status
      ? this.db.prepare('SELECT * FROM bots WHERE status=? ORDER BY updated_at DESC LIMIT 100').all(status)
      : this.db.prepare('SELECT * FROM bots ORDER BY updated_at DESC LIMIT 100').all();
    return rows.map(row => this.project(row));
  }

  findByRole(role) {
    const safeRole = clean(role);
    if (!safeRole) return null;
    return this.project(this.db.prepare("SELECT * FROM bots WHERE role=? AND status='active' ORDER BY updated_at DESC LIMIT 1").get(safeRole));
  }

  setSession(id, sessionId) {
    if (!validId(id)) throw new DomainError('invalid_bot', 400);
    this.db.prepare('UPDATE bots SET session_id=?,updated_at=? WHERE id=?').run(sessionId ?? null, new Date().toISOString(), id);
    return this.get(id);
  }

  setStatus(id, status) {
    if (!validId(id)) throw new DomainError('invalid_bot', 400);
    if (!['active', 'paused', 'archived'].includes(status)) throw new DomainError('invalid_bot_status', 400);
    this.db.prepare('UPDATE bots SET status=?,updated_at=? WHERE id=?').run(status, new Date().toISOString(), id);
    return this.get(id);
  }
}
