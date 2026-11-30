import {readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync, unlinkSync} from 'node:fs';
import {createHash, randomUUID} from 'node:crypto';
import {join, dirname, basename} from 'node:path';
import {DomainError} from './database.mjs';

const ROOT = 'E:/workspace/personal-os-mausbot-dev';
const BACKUP_ROOT = `${ROOT}/data/personal-os-v3/kamc-backups`;
const clean = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const hash = value => createHash('sha256').update(value).digest('hex');
const now = () => new Date().toISOString();

function vault() {
  return process.env.KNOWLEDGE_OBSIDIAN_DIR ?? 'knowledge-vault';
}
function folderFor(action) {
  if (action === 'project') return '04_Projects';
  if (action === 'log') return '05_LearningLog';
  if (action === 'retro') return '06_Reviews';
  if (action === 'resource') return '03_Resources';
  return '02_Knowledge';
}
function slugify(title) {
  const value = clean(title, 120).replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  return value.slice(0, 80) || 'knowledge';
}
function yamlList(values) {
  return `[${values.map(value => JSON.stringify(String(value))).join(', ')}]`;
}
function frontmatter(object) {
  return `---\nknowledge_id: ${object.id}\ntype: ${object.type}\nlifecycle: ${object.lifecycle}\nstatus: ${object.status}\nconfidence: ${object.confidence}\nversion: ${object.version}\nsupersedes: ${object.supersedes ?? 'null'}\nsource_ids: ${yamlList(object.sourceIds)}\nproject_ids: ${yamlList(object.projectIds)}\ncreated_at: ${object.createdAt}\nupdated_at: ${object.updatedAt}\n---\n`;
}
function renderNew(object, inbox, proposal) {
  return `${frontmatter(object)}# ${object.title}\n\n## 原始材料\n\n${inbox.rawContent}\n\n## 来源\n\n- 类型：${inbox.sourceType}\n- 原始链接：${inbox.sourceUrl ?? '—'}\n- 规范链接：${inbox.canonicalUrl ?? '—'}\n- 发布时间：${inbox.publishedAt ?? '—'}\n- 采集时间：${inbox.createdAt}\n- 地区/适用：${inbox.locale ?? '—'}\n\n## AI 理解\n\n${proposal.summary || '—'}\n\n## 处理理由\n\n${proposal.reason || '—'}\n`;
}
function renderAppend(existing, object, inbox, proposal) {
  return `${existing.replace(/\s+$/, '')}\n\n## 更新 · ${now()}\n\n- 提案：${proposal.id}\n- 来源材料：${inbox.title} (${inbox.id})\n- 来源链接：${inbox.sourceUrl ?? '—'}\n\n${proposal.afterExcerpt || proposal.summary || '—'}\n`;
}
function backupFile(absPath) {
  const stamp = now().replace(/[:.]/g, '-');
  const backup = join(BACKUP_ROOT, stamp, absPath.replace(/^[A-Za-z]:[\\/]/, '').replace(/[\\/]/g, '__'));
  mkdirSync(dirname(backup), {recursive: true});
  copyFileSync(absPath, backup);
  return backup;
}
function objectById(kamc, id) {
  return id ? kamc.getKnowledgeObject(id) : null;
}

/**
 * The only Phase 2 write path. It never writes unless the proposal is approved.
 * It creates/updates Markdown and mirrors metadata into SQLite with audit/version.
 */
export async function applyApprovedProposal(kamc, proposal, {vaultDir = vault()} = {}) {
  if (!proposal) throw new DomainError('proposal_not_found', 404);
  if (proposal.status !== 'approved') throw new DomainError('proposal_not_approved', 409);
  const inbox = kamc.getInbox(proposal.inboxId);
  if (!inbox) throw new DomainError('inbox_not_found', 404);
  if (proposal.action === 'defer') throw new DomainError('proposal_deferred', 409);

  const target = objectById(kamc, proposal.targetId);
  const updateExisting = ['update', 'merge', 'link'].includes(proposal.action) && target;
  if (['update', 'merge', 'link'].includes(proposal.action) && !target) {
    // A proposal that points at an asset/doc path is not a formal knowledge object yet.
    // Refuse to guess; the owner can modify the proposal to "create".
    throw new DomainError('target_not_knowledge_object', 409);
  }

  const folder = folderFor(proposal.action);
  const knowledgeId = target?.id ?? `knowledge-${randomUUID()}`;
  let relativePath = target?.path ?? `${folder}/${slugify(proposal.title)}.md`;
  let absPath = join(vaultDir, relativePath);
  if (!updateExisting) {
    let suffix = 1;
    while (existsSync(absPath)) {
      relativePath = `${folder}/${slugify(proposal.title)}-${suffix}.md`;
      absPath = join(vaultDir, relativePath);
      suffix += 1;
    }
  }

  let backupPath = null;
  let oldBody = null;
  if (updateExisting) {
    if (!existsSync(absPath)) throw new DomainError('knowledge_file_missing', 409);
    oldBody = readFileSync(absPath, 'utf8');
    const currentHash = hash(oldBody);
    if (target.contentHash && currentHash !== target.contentHash) {
      kamc.setProposalStatus(proposal.id, 'conflict');
      kamc.audit('owner', 'write.conflict', 'proposal', proposal.id, {knowledgeId: target.id, path: relativePath});
      throw new DomainError('write_conflict', 409);
    }
    backupPath = backupFile(absPath);
  }

  const object = updateExisting ? {
    ...target,
    title: proposal.title || target.title,
    lifecycle: proposal.action === 'resource' ? 'fact' : target.lifecycle,
    confidence: proposal.confidence,
    version: target.version + 1,
    sourceIds: [...new Set([...(target.sourceIds ?? []), inbox.id])],
    projectIds: target.projectIds ?? [],
    updatedAt: now(),
  } : {
    id: knowledgeId, type: 'knowledge', title: proposal.title || inbox.title, path: relativePath,
    lifecycle: proposal.action === 'resource' ? 'fact' : 'hypothesis', status: 'active', confidence: proposal.confidence,
    version: 1, supersedes: null, sourceIds: [inbox.id], projectIds: [], contentHash: '', createdAt: now(), updatedAt: now(),
  };
  const markdown = updateExisting ? renderAppend(oldBody, object, inbox, proposal) : renderNew(object, inbox, proposal);
  object.contentHash = hash(markdown);
  object.updatedAt = now();
  mkdirSync(dirname(absPath), {recursive: true});
  writeFileSync(absPath, markdown, 'utf8');

  try {
    const saved = updateExisting
      ? kamc.updateKnowledgeObject(target.id, {title: object.title, lifecycle: object.lifecycle, confidence: object.confidence, version: object.version, sourceIds: object.sourceIds, contentHash: object.contentHash, status: 'active'})
      : kamc.createKnowledgeObject(object);
    kamc.addVersion({knowledgeId: saved.id, version: saved.version, path: saved.path, contentHash: saved.contentHash, changedBy: 'owner', proposalId: proposal.id, backupPath});
    for (const relation of proposal.relations ?? []) {
      const related = relation.targetKind === 'knowledge' || relation.knowledgeId
        ? kamc.getKnowledgeObject(relation.knowledgeId ?? relation.targetId)
        : null;
      if (related) kamc.addKnowledgeLink({fromId: saved.id, toId: related.id, relation: relation.type ?? 'related_to', confidence: relation.confidence ?? proposal.confidence});
    }
    kamc.setProposalTarget(proposal.id, {targetKind: 'knowledge', targetId: saved.id});
    kamc.setProposalStatus(proposal.id, 'applied');
    kamc.setInboxStatus(inbox.id, 'applied');
    kamc.audit('owner', 'knowledge.applied', 'knowledge', saved.id, {proposalId: proposal.id, path: relativePath, backupPath});
    return {object: saved, path: relativePath, backupPath, version: saved.version};
  } catch (error) {
    // Restore the old file when the mirror write fails.
    try {
      if (oldBody !== null) writeFileSync(absPath, oldBody, 'utf8');
      else if (existsSync(absPath)) unlinkSync(absPath);
    } catch {}
    throw error;
  }
}
