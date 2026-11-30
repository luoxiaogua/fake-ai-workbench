import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {DomainError} from './database.mjs';

const clean = (value, max) => String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().slice(0, max);
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(value);

/** Durable multi-Bot group threads. Messages are stored here; execution is delegated. */
export class GroupChatStore {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS chat_groups(
        id TEXT PRIMARY KEY,name TEXT NOT NULL,member_ids TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS chat_messages(
        id TEXT PRIMARY KEY,group_id TEXT NOT NULL,role TEXT NOT NULL,bot_id TEXT,bot_name TEXT,text TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'done',created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS chat_runs(
        id TEXT PRIMARY KEY,group_id TEXT NOT NULL,status TEXT NOT NULL,error TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS chat_messages_group ON chat_messages(group_id,created_at);`);
  }
  close() { this.db.close(); }
  now() { return new Date().toISOString(); }
  group(row) {
    if (!row) return null;
    return {id: row.id, name: row.name, memberIds: JSON.parse(row.member_ids || '[]'), createdAt: row.created_at, updatedAt: row.updated_at};
  }
  list() {
    return this.db.prepare('SELECT * FROM chat_groups ORDER BY updated_at DESC LIMIT 100').all().map(row => this.group(row));
  }
  get(id) {
    if (!validId(id)) return null;
    return this.group(this.db.prepare('SELECT * FROM chat_groups WHERE id=?').get(id));
  }
  create({name, memberIds} = {}) {
    const normalizedName = clean(name, 120);
    const members = [...new Set(Array.isArray(memberIds) ? memberIds.filter(validId) : [])].slice(0, 6);
    if (!normalizedName) throw new DomainError('group_name_required', 400);
    if (members.length < 2 || members.length > 6) throw new DomainError('group_members_2_to_6', 400);
    const id = `group-${randomUUID()}`;
    const ts = this.now();
    this.db.prepare('INSERT INTO chat_groups(id,name,member_ids,created_at,updated_at) VALUES(?,?,?,?,?)').run(id, normalizedName, JSON.stringify(members), ts, ts);
    return this.get(id);
  }
  message(row) {
    return row ? {id: row.id, groupId: row.group_id, role: row.role, botId: row.bot_id ?? null, botName: row.bot_name ?? null, text: row.text, status: row.status, createdAt: row.created_at} : null;
  }
  messages(groupId) {
    if (!this.get(groupId)) throw new DomainError('group_not_found', 404);
    return this.db.prepare('SELECT * FROM chat_messages WHERE group_id=? ORDER BY created_at,id LIMIT 500').all(groupId).map(row => this.message(row));
  }
  addMessage(groupId, {role = 'user', botId = null, botName = null, text = '', status = 'done'} = {}) {
    if (!this.get(groupId)) throw new DomainError('group_not_found', 404);
    const value = clean(text, 24000);
    if (!value) throw new DomainError('message_required', 400);
    const id = `msg-${randomUUID()}`;
    this.db.prepare('INSERT INTO chat_messages(id,group_id,role,bot_id,bot_name,text,status,created_at) VALUES(?,?,?,?,?,?,?,?)').run(id, groupId, role, botId, botName, value, status, this.now());
    this.db.prepare('UPDATE chat_groups SET updated_at=? WHERE id=?').run(this.now(), groupId);
    return this.message(this.db.prepare('SELECT * FROM chat_messages WHERE id=?').get(id));
  }
  run(groupId) {
    const row = this.db.prepare('SELECT * FROM chat_runs WHERE group_id=? ORDER BY created_at DESC LIMIT 1').get(groupId);
    return row ? {id: row.id, groupId: row.group_id, status: row.status, error: row.error, createdAt: row.created_at, updatedAt: row.updated_at} : null;
  }
  startRun(groupId) {
    const id = `run-${randomUUID()}`;
    this.db.prepare('INSERT INTO chat_runs(id,group_id,status,error,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(id, groupId, 'running', '', this.now(), this.now());
    return this.run(groupId);
  }
  finishRun(groupId, status, error = '') {
    const run = this.run(groupId);
    if (!run) return null;
    this.db.prepare('UPDATE chat_runs SET status=?,error=?,updated_at=? WHERE id=?').run(status, clean(error, 3000), this.now(), run.id);
    return this.run(groupId);
  }
}
