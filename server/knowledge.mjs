import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {DomainError} from './database.mjs';
import {scanObsidian} from './obsidian.mjs';

const MAX_DOC_BYTES = 200_000;
const MAX_DOCS = 500;
const clean = (value, max) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';

/** Read-only knowledge index over projects, assets and Markdown docs; backed by a local FTS5 table. */
export class KnowledgeIndex {
  constructor(path, {projectsPath = null, docsDir = null, obsidianDir = null} = {}) {
    this.path = path; this.projectsPath = projectsPath; this.docsDir = docsDir; this.obsidianDir = obsidianDir;
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout=5000;
      CREATE VIRTUAL TABLE IF NOT EXISTS knowledge USING fts5(
        type,title,project_id,project_name,path,evidence,body,updated_at, tokenize='trigram'
      );`);
  }
  close() { this.db.close(); }
  count() { return Number(this.db.prepare('SELECT count(*) AS n FROM knowledge').get()?.n ?? 0); }

  rebuild() {
    this.db.exec('DELETE FROM knowledge;');
    let projects = 0, assets = 0, docs = 0, obsidian = 0;
    if (this.projectsPath) {
      let source = null;
      try { source = new DatabaseSync(this.projectsPath, {readOnly: true}); } catch { source = null; }
      if (source) {
        try {
          const projectRows = source.prepare('SELECT id,name,description,goal,domain,stage,status,updated_at FROM projects').all();
          const insert = this.db.prepare('INSERT INTO knowledge(type,title,project_id,project_name,path,evidence,body,updated_at) VALUES(?,?,?,?,?,?,?,?)');
          for (const project of projectRows) {
            insert.run('project', clean(project.name, 200), project.id, clean(project.name, 200), '', project.status, clean(`${project.description ?? ''}\n${project.goal ?? ''}\n领域:${project.domain} 阶段:${project.stage}`, 20_000), project.updated_at);
            projects += 1;
          }
          const assetRows = source.prepare("SELECT id,project_id,kind,title,body,source_url,evidence_status,updated_at FROM assets WHERE review_status='approved'").all();
          const projectName = Object.fromEntries(projectRows.map(project => [project.id, project.name]));
          for (const asset of assetRows) {
            insert.run('asset', clean(asset.title, 300), asset.project_id, clean(projectName[asset.project_id] ?? '', 200), clean(asset.source_url ?? '', 1000), asset.evidence_status, clean(asset.body, 200_000), asset.updated_at);
            assets += 1;
          }
        } catch { /* missing tables: keep what indexed so far */ }
        finally { source.close(); }
      }
    }
    if (this.docsDir) {
      const files = [];
      const walk = (dir, depth) => {
        if (depth > 2 || files.length >= MAX_DOCS) return;
        let entries = [];
        try { entries = readdirSync(dir, {withFileTypes: true}); } catch { return; }
        for (const entry of entries) {
          if (files.length >= MAX_DOCS) break;
          const full = join(dir, entry.name);
          if (entry.isDirectory()) { if (!entry.name.startsWith('history')) walk(full, depth + 1); continue; }
          if (!entry.isFile() || !/\.md$/i.test(entry.name)) continue;
          try { if (statSync(full).size <= MAX_DOC_BYTES) files.push(full); } catch {}
        }
      };
      walk(this.docsDir, 0);
      const insert = this.db.prepare('INSERT INTO knowledge(type,title,project_id,project_name,path,evidence,body,updated_at) VALUES(?,?,?,?,?,?,?,?)');
      for (const file of files) {
        let body = '';
        try { body = readFileSync(file, 'utf8'); } catch { continue; }
        const relative = file.slice(this.docsDir.length + 1).replace(/\\/g, '/');
        const heading = body.match(/^#\s+(.+)$/m)?.[1] ?? relative.replace(/\.md$/i, '');
        insert.run('doc', clean(heading, 300), '', '', relative, 'reference', body.slice(0, MAX_DOC_BYTES), '');
        docs += 1;
      }
    }
    if (this.obsidianDir) {
      try {
        const vault = scanObsidian(this.obsidianDir);
        const insert = this.db.prepare('INSERT INTO knowledge(type,title,project_id,project_name,path,evidence,body,updated_at) VALUES(?,?,?,?,?,?,?,?)');
        for (const note of vault.notes) {
          insert.run('obsidian', clean(note.title, 300), '', '', note.path, 'note', clean(note.body, 200_000), '');
          obsidian += 1;
        }
      } catch { /* a missing or unreadable vault must not break the index */ }
    }
    return {projects, assets, docs, obsidian, total: projects + assets + docs + obsidian};
  }

  search(query, {projectId = null, limit = 8} = {}) {
    if (typeof query !== 'string' || !query.trim() || query.length > 200) throw new DomainError('invalid_search_query');
    const n = Number.isSafeInteger(limit) && limit > 0 && limit <= 20 ? limit : 8;
    const clauses = [];
    const params = [];
    if (projectId) { clauses.push('project_id = ?'); params.push(String(projectId).slice(0, 100)); }
    let rows = [];
    const terms = query.trim().split(/\s+/).slice(0, 6).map(term => term.replace(/"/g, '""')).filter(Boolean);
    try {
      const match = terms.map(term => `"${term}"`).join(' OR ');
      const where = clauses.length ? ' AND ' + clauses.join(' AND ') : '';
      rows = this.db.prepare(`SELECT type,title,project_id AS projectId,project_name AS projectName,path,evidence,updated_at AS updatedAt, snippet(knowledge,6,'[',']','…',24) AS snippet, rank FROM knowledge WHERE knowledge MATCH ?${where} ORDER BY rank LIMIT ?`).all(match, ...params, n);
    } catch { rows = []; }
    if (!rows.length && [...query.trim()].length <= 4) {
      // FTS trigram cannot match 1–2 character CJK queries; fall back to LIKE for short phrases.
      const like = '%' + query.trim() + '%';
      const where = ["(title LIKE ? OR body LIKE ?)"];
      const values = [like, like];
      if (projectId) { where.push('project_id = ?'); values.push(String(projectId).slice(0, 100)); }
      rows = this.db.prepare(`SELECT type,title,project_id AS projectId,project_name AS projectName,path,evidence,updated_at AS updatedAt, snippet(knowledge,6,'[',']','…',24) AS snippet, 0 AS rank FROM knowledge WHERE ${where.join(' AND ')} LIMIT ?`).all(...values, n);
    }
    return rows.map(row => ({type: row.type, title: row.title, projectId: row.projectId || null, projectName: row.projectName || null, path: row.path || null, evidence: row.evidence || null, updatedAt: row.updatedAt || null, snippet: String(row.snippet ?? '').slice(0, 1200)}));
  }
}
