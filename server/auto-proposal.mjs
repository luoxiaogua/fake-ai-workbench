import {DomainError} from './database.mjs';

const MIN_TEXT = 120;
const MAX_BODY = 20_000;

/**
 * Turn a completed ledger task into a pending knowledge asset proposal.
 * - only top-level tasks (children are folded into the parent summary)
 * - only meaningful output (>=120 chars)
 * - never duplicates: one proposal per source task
 */
export function autoProposeFromTask(projects, detail) {
  if (!projects || !detail?.task) return null;
  const task = detail.task;
  if (task.parentId) return null;
  if (task.status !== 'completed') return null;
  const existing = projects.assetBySourceTask?.(task.id) ?? projects.assetByTitle?.(task.title, task.projectId ?? null);
  if (existing) return existing;
  const artifacts = detail.artifacts ?? [];
  const preferred = artifacts.find(artifact => artifact.kind === 'summary') ?? [...artifacts].reverse().find(artifact => artifact.kind === 'reply');
  const text = typeof preferred?.content?.text === 'string' ? preferred.content.text.trim() : '';
  if (text.length < MIN_TEXT) return null;
  const tools = artifacts.find(artifact => artifact.kind === 'execution')?.content?.tools ?? [];
  const footer = [
    '',
    '---',
    `自动候选：来自任务 ${task.id}`,
    tools.length ? `工具证据：${tools.map(tool => `${tool.name}×${Number(tool.count) || 0}`).join('、')}` : '',
  ].filter(Boolean).join('\n');
  try {
    return projects.proposeAsset({
      projectId: task.projectId ?? null,
      title: task.title,
      body: (text + footer).slice(0, MAX_BODY),
      kind: 'report',
      evidenceStatus: 'hypothesis',
      sourceTaskId: task.id,
      provenance: `auto:task:${task.id}`,
      author: 'bot',
      whenToUse: String(task.goal ?? task.title ?? '').slice(0, 2000),
      sourceRefs: [`task:${task.id}`],
      tags: ['自动提议'],
    });
  } catch (error) {
    if (error?.code === 'project_not_found') {
      return projects.proposeAsset({
        projectId: null,
        title: task.title,
        body: (text + footer).slice(0, MAX_BODY),
        kind: 'report',
        evidenceStatus: 'hypothesis',
        sourceTaskId: task.id,
        provenance: `auto:task:${task.id}`,
        author: 'bot',
        whenToUse: String(task.goal ?? task.title ?? '').slice(0, 2000),
        sourceRefs: [`task:${task.id}`],
        tags: ['自动提议'],
      });
    }
    return null;
  }
}
