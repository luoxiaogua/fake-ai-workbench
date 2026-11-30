import {readFileSync, readdirSync, statSync, existsSync} from 'node:fs';
import {join, basename} from 'node:path';

const MAX_NOTES = 500;
const MAX_BYTES = 200_000;
const clean = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function parseFrontmatter(body) {
  const result = {title: '', tags: [], body};
  const match = body.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return result;
  const meta = match[1];
  result.body = body.slice(match[0].length);
  for (const line of meta.split(/\r?\n/)) {
    const pair = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!pair) continue;
    const key = pair[1].toLowerCase();
    const value = pair[2].trim().replace(/^["']|["']$/g, '');
    if (key === 'title') result.title = value;
    if (key === 'tags') {
      result.tags = value.replace(/^\[|\]$/g, '').split(/[,;]/).map(tag => tag.trim().replace(/^#/, '')).filter(Boolean);
    }
  }
  return result;
}

function walk(dir, depth, notes) {
  if (depth > 8 || notes.length >= MAX_NOTES) return;
  let entries = [];
  try { entries = readdirSync(dir, {withFileTypes: true}); } catch { return; }
  for (const entry of entries) {
    if (notes.length >= MAX_NOTES) break;
    if (entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) { walk(full, depth + 1, notes); continue; }
    if (!entry.isFile() || !/\.md$/i.test(entry.name)) continue;
    try { if (statSync(full).size > MAX_BYTES) continue; } catch { continue; }
    let raw = '';
    try { raw = readFileSync(full, 'utf8'); } catch { continue; }
    const relative = full.slice(dir.length + 1).replace(/\\/g, '/');
    const frontmatter = parseFrontmatter(raw);
    const heading = frontmatter.body.match(/^#\s+(.+)$/m)?.[1];
    const title = clean(frontmatter.title || heading || relative.replace(/\.md$/i, ''), 300);
    const tags = [...new Set(frontmatter.tags.map(tag => clean(tag, 40)).filter(Boolean))];
    for (const tag of frontmatter.body.matchAll(/(?:^|\s)#([A-Za-z0-9_\u4e00-\u9fff/-]{1,40})/g)) {
      const value = clean(tag[1], 40);
      if (value && !tags.includes(value)) tags.push(value);
    }
    const links = [];
    for (const match of frontmatter.body.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\]/g)) {
      const target = clean(match[1], 300);
      if (target && !links.some(link => link.target === target)) links.push({target, label: clean(match[2] || target, 300)});
    }
    notes.push({path: relative, title, body: frontmatter.body, tags, links, size: Buffer.byteLength(raw)});
  }
}

/** Read an Obsidian vault as Markdown notes. Read-only; `.obsidian` is skipped. */
export function scanObsidian(vaultDir) {
  const notes = [];
  if (vaultDir && existsSync(vaultDir)) walk(vaultDir, 0, notes);
  return {
    vaultDir: vaultDir ?? null,
    vaultName: vaultDir ? basename(vaultDir) : null,
    notes,
    stats: {notes: notes.length, tags: new Set(notes.flatMap(note => note.tags)).size, links: notes.reduce((sum, note) => sum + note.links.length, 0)},
  };
}

function normalize(value) {
  return String(value ?? '').replace(/\\/g, '/').replace(/\.md$/i, '').toLowerCase();
}

/**
 * Build a compact graph of projects, approved assets, Obsidian notes and tags.
 * Links resolve by vault-relative path, filename or note title.
 */
export function knowledgeGraph(vaultDir, {projects = [], assets = [], objects = [], links = [], mode = 'assets'} = {}) {
  const includeAssets = mode !== 'sources' && mode !== 'knowledge';
  const includeSources = mode !== 'assets' && mode !== 'knowledge';
  const includeKnowledge = mode === 'knowledge';
  const vault = includeSources ? scanObsidian(vaultDir) : {vaultDir: vaultDir ?? null, vaultName: vaultDir ? basename(vaultDir) : null, notes: [], stats: {notes: 0, tags: 0, links: 0}};
  const nodes = new Map();
  const edges = new Map();
  const addNode = node => { if (!nodes.has(node.id)) nodes.set(node.id, node); return nodes.get(node.id); };
  const addEdge = (source, target) => {
    if (!source || !target || source === target) return;
    const key = `${source}->${target}`;
    if (!edges.has(key)) edges.set(key, {source, target});
  };

  if (includeAssets) {
    for (const project of projects) {
      const id = `project:${project.id}`;
      addNode({id, type: 'project', label: project.name, path: null, tags: [], projectId: project.id});
    }
    for (const asset of assets) {
      const id = `asset:${asset.id}`;
      addNode({id, type: 'asset', label: asset.title, path: null, tags: [], projectId: asset.projectId ?? null, evidence: asset.evidenceStatus, whenToUse: asset.whenToUse ?? '', reuseCount: Number(asset.reuseCount ?? 0), sourceRefs: asset.sourceRefs ?? []});
      if (asset.projectId) addEdge(id, `project:${asset.projectId}`);
    }
  }

  const byPath = new Map();
  const byName = new Map();
  const byTitle = new Map();
  if (includeSources) {
    for (const note of vault.notes) {
      byPath.set(normalize(note.path), note);
      byName.set(normalize(basename(note.path)), note);
      byTitle.set(normalize(note.title), note);
    }
    for (const note of vault.notes) {
      const id = `note:${note.path}`;
      addNode({id, type: 'obsidian', label: note.title, path: note.path, tags: note.tags, vault: vault.vaultName});
      for (const tag of note.tags) {
        const tagId = `tag:${tag}`;
        addNode({id: tagId, type: 'tag', label: tag, path: null, tags: []});
        addEdge(id, tagId);
      }
      for (const link of note.links) {
        const target = byPath.get(normalize(link.target)) || byName.get(normalize(link.target)) || byTitle.get(normalize(link.target));
        if (target) addEdge(id, `note:${target.path}`);
      }
    }
  }

  if (includeKnowledge) {
    for (const object of objects) {
      addNode({id: `knowledge:${object.id}`, type: 'knowledge', label: object.title, path: object.path, tags: [], lifecycle: object.lifecycle, objectStatus: object.status, version: object.version, confidence: object.confidence});
    }
    for (const link of links) {
      addEdge(`knowledge:${link.fromId}`, `knowledge:${link.toId}`);
    }
  }

  return {
    mode,
    vault: {name: vault.vaultName, path: vault.vaultDir, stats: vault.stats},
    stats: {nodes: nodes.size, edges: edges.size, notes: includeSources ? vault.stats.notes : 0, assets: includeAssets ? assets.length : 0, projects: includeAssets ? projects.length : 0, tags: includeSources ? vault.stats.tags : 0, objects: includeKnowledge ? objects.length : 0},
    nodes: [...nodes.values()],
    edges: [...edges.values()],
  };
}
