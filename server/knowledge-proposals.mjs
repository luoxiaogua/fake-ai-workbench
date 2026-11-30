import {createSession, sendMessage, snapshot, deleteSession} from './engine-service.mjs';

const ACTIONS = new Set(['create', 'update', 'merge', 'link', 'project', 'log', 'retro', 'resource', 'defer']);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function safeAction(value) {
  return ACTIONS.has(String(value ?? '').toLowerCase()) ? String(value).toLowerCase() : 'defer';
}

function matchContext(item, knowledge) {
  if (!knowledge) return [];
  try {
    return knowledge.search(`${item.title} ${item.excerpt}`.slice(0, 180), {limit: 6});
  } catch {
    return [];
  }
}

function ruleProposal(item, matches, projects) {
  const text = `${item.title}\n${item.rawContent}`.toLowerCase();
  const project = (projects ?? []).find(candidate => candidate.name && text.includes(String(candidate.name).toLowerCase()));
  const best = matches[0];
  let action = 'create';
  let targetKind = null;
  let targetId = null;
  let confidence = 0.55;
  let reason = '未找到足够相似的知识，建议创建新的知识条目。';
  if (project) {
    action = 'project';
    targetKind = 'project';
    targetId = project.id;
    confidence = 0.7;
    reason = `材料中包含项目「${project.name}」，建议归入项目资料。`;
  } else if (best && ['asset', 'doc', 'obsidian'].includes(best.type)) {
    targetKind = best.type;
    targetId = best.type === 'asset' ? best.path : best.path;
    action = /补充|更新|新增|修正/.test(text) ? 'update' : 'link';
    confidence = 0.6;
    reason = `已找到相似知识「${best.title}」，建议先关联；若确有新增内容，再更新原条目。`;
  } else if (item.sourceType === 'web' || item.sourceType === 'file') {
    action = 'resource';
    confidence = 0.58;
    reason = '这是外部资料，建议先归入资源库，等形成结论后再提炼为知识资产。';
  } else if (String(item.rawContent).trim().length < 120 && !item.sourceUrl) {
    action = 'defer';
    confidence = 0.35;
    reason = '内容较短且缺少明确来源，建议暂存，等待补充上下文。';
  }
  return {
    action, targetKind, targetId,
    title: item.title,
    summary: item.excerpt || item.title,
    reason,
    confidence,
    beforeExcerpt: best?.snippet ?? '',
    afterExcerpt: item.excerpt || '',
    relations: matches.slice(0, 5).map(match => ({type: 'related_to', title: match.title, kind: match.type, path: match.path ?? null})),
    evidence: [{type: 'source', sourceUrl: item.sourceUrl, publishedAt: item.publishedAt, locale: item.locale, contentHash: item.contentHash}],
    engine: 'rules',
  };
}

function parseAiJson(text) {
  const cleaned = String(text ?? '').replace(/```(?:json)?/gi, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('proposal_not_json');
  const parsed = JSON.parse(cleaned.slice(start, end + 1));
  return {
    action: safeAction(parsed.action),
    targetKind: typeof parsed.targetKind === 'string' ? parsed.targetKind.slice(0, 40) : null,
    targetId: typeof parsed.targetId === 'string' ? parsed.targetId.slice(0, 100) : null,
    title: String(parsed.title ?? '').slice(0, 300),
    summary: String(parsed.summary ?? '').slice(0, 4000),
    reason: String(parsed.reason ?? '').slice(0, 4000),
    confidence: Math.max(0, Math.min(1, Number(parsed.confidence) || 0)),
    beforeExcerpt: String(parsed.beforeExcerpt ?? '').slice(0, 4000),
    afterExcerpt: String(parsed.afterExcerpt ?? '').slice(0, 8000),
    relations: Array.isArray(parsed.relations) ? parsed.relations.slice(0, 20) : [],
    evidence: Array.isArray(parsed.evidence) ? parsed.evidence.slice(0, 20) : [],
    engine: 'ai',
  };
}

async function aiProposal(item, matches) {
  const session = await createSession({title: 'KAMC 材料分析', hidden: true});
  try {
    const prompt = `你是 Personal OS 的知识处理引擎。你只能读取和分析，不能写入任何文件或数据库。
根据下面的原始材料和已有知识匹配，判断应该如何处理，并只返回一个 JSON 对象。
可选 action: create|update|merge|link|project|log|retro|resource|defer。
保留原始思想，不要扩大含义；无法判断时用 defer。
JSON 格式：
{"action":"...","targetKind":null,"targetId":null,"title":"...","summary":"...","reason":"...","confidence":0.0,"beforeExcerpt":"...","afterExcerpt":"...","relations":[],"evidence":[]}
原始材料：
标题：${item.title}
来源：${item.sourceType} ${item.sourceUrl ?? ''}
发布时间：${item.publishedAt ?? ''}
内容：
${String(item.rawContent).slice(0, 12000)}
已有知识匹配：
${matches.map((match, index) => `${index + 1}. [${match.type}] ${match.title} ${match.path ?? ''} ${match.snippet ?? ''}`).join('\n') || '无'}`;
    await sendMessage(session.sessionId, prompt);
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      await sleep(1200);
      const data = snapshot(session.sessionId);
      if (!data) throw new Error('proposal_session_missing');
      if (data.pendingPermission) throw new Error('proposal_permission_required');
      if (data.status !== 'running') {
        const assistant = [...(data.messages ?? [])].reverse().find(message => message.role === 'assistant' && typeof message.text === 'string' && message.text.trim());
        if (!assistant) throw new Error('proposal_empty');
        return parseAiJson(assistant.text);
      }
    }
    throw new Error('proposal_timeout');
  } finally {
    try { deleteSession(session.sessionId); } catch { /* transcript archive is best-effort */ }
  }
}

/** Generate a proposal only; never writes Obsidian or formal knowledge. */
export async function generateProposal(item, {knowledge = null, projects = []} = {}) {
  const matches = matchContext(item, knowledge);
  if (process.env.KAMC_AI_PROPOSAL !== '0') {
    try {
      const ai = await aiProposal(item, matches);
      if (!ai.summary) ai.summary = item.excerpt;
      if (!ai.afterExcerpt) ai.afterExcerpt = item.excerpt;
      if (!ai.title) ai.title = item.title;
      return ai;
    } catch { /* fall back to deterministic proposal */ }
  }
  return ruleProposal(item, matches, projects);
}
