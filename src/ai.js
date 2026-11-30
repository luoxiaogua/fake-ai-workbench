// Personal OS 3.0 · AI 助手（L2 只读分析）
// 快照由浏览器侧只读构建，随请求发往本机 /api/v3/ai/chat；服务端固定系统提示词并标注不可信上下文。
export const BRIEF_PROMPT = '请根据附带的只读快照生成今日简报：今天完成了什么、还有什么逾期或待处理、本月财务状况如何；再给出 3 条明天的建议。凡引用数据请标注来源类别；证据不足请说"不确定"。';

export function buildAiContext(state, today) {
  const d = state.data;
  const open = d.tasks
    .filter(t => t.status !== 'done' && !d.projects.find(p => p.id === t.projectId)?.archived)
    .sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999'));
  const month = today().slice(0, 7);
  const lm = d.ledger.filter(r => r.date && r.date.startsWith(month));
  const summary = {
    income: lm.filter(r => r.type === 'income').reduce((s, r) => s + r.amount, 0),
    expense: lm.filter(r => r.type === 'expense').reduce((s, r) => s + r.amount, 0),
  };
  summary.net = summary.income - summary.expense;
  const proj = id => d.projects.find(p => p.id === id)?.name || '未关联项目';
  return {
    generatedAt: new Date().toISOString(),
    date: today(),
    source: '浏览器 localStorage 只读快照（经本机服务转发，不落盘）',
    counts: {
      projects: d.projects.filter(p => !p.archived).length,
      openTasks: open.length,
      overdue: open.filter(t => t.dueDate && t.dueDate < today()).length,
      inboxPending: d.inbox.filter(i => !i.processed).length,
      items: d.items.length,
      journals: d.journals.length,
      ledgerRows: d.ledger.length,
    },
    openTasks: open.slice(0, 20).map(t => ({ title: t.title, project: proj(t.projectId), status: t.status, dueDate: t.dueDate || null, note: t.note || '' })),
    pendingInbox: d.inbox.filter(i => !i.processed).slice(0, 10).map(i => ({ title: i.title, note: i.note || '' })),
    ledger: { month, summary: {currency:'CNY', incomeYuan:(summary.income/100).toFixed(2), expenseYuan:(summary.expense/100).toFixed(2), netYuan:(summary.net/100).toFixed(2)}, recent: lm.slice(-15).map(r => ({ date: r.date, type: r.type, amountYuan: (r.amount / 100).toFixed(2), note: r.note || '' })) },
    projects: d.projects.filter(p => !p.archived).slice(0, 10).map(p => ({ name: p.name, area: p.area })),
    journalsRecent: d.journals.slice(-3).map(j => ({ date: j.date, energy: j.energy, wins: j.wins, blockers: j.blockers, next: j.next })),
  };
}

export async function aiStatus(fetcher = fetch) {
  try {
    const r = await fetcher('/api/v3/ai/status', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw Error('HTTP ' + r.status);
    const j = await r.json();
    return j.ai ?? { available: false, models: [] };
  } catch {
    return { available: false, models: [], error: 'unreachable' };
  }
}

export async function aiChat(messages, context, fetcher = fetch, model) {
  const r = await fetcher('/api/v3/ai/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages, context, model }),
    signal: AbortSignal.timeout(130000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const code = j?.error?.code;
    const errors={ai_unavailable:'本地模型服务不可达，请检查项目 AI 启动日志',ai_timeout:'模型响应超时，请检查加载状态后重试',ai_model_missing:'所选模型未安装，请刷新模型列表',ai_empty:'模型未返回内容'};
    throw Error(errors[code] || code || `服务返回 ${r.status}`);
  }
  return j.result;
}

export function aiView(state, { e, head, btn, empty, today,legacyAgent=false }) {
  const ai = state.ai;
  const st = ai.status;
  const statusLine = st?.available
    ? `本地模型已接通 · 默认 ${e(st.model || '')} · 已拉取 ${st.models.length} 个模型`
    : (st ? '本地模型未就绪（Ollama 未启动或尚无模型）；本页只读分析暂不可用' : '正在检查本地模型…');
  const msgs = ai.messages.map(m => {
    if (m.error) return `<div class="chat-msg error"><div class="chat-who">系统</div><p class="overdue">${e(m.error)}</p></div>`;
    const src = m.role === 'assistant'
      ? `<div class="chat-src">来源：浏览器只读快照 · 模型 ${e(m.model || st?.model || '本地')} · ${e(new Date(m.at).toLocaleTimeString('zh-CN'))}</div>`
      : '';
    return `<div class="chat-msg ${m.role}"><div class="chat-who">${m.role === 'user' ? '你' : '本地助手'}</div><p>${e(m.content)}</p>${src}</div>`;
  }).join('') || empty('问点什么：例如"分析一下我这个月的支出有没有异常？"（只读分析，不会修改任何数据）');
  return head('本地模型对话', '只读分析：基于本机数据快照回答并标注来源；不会执行任何写操作。')
    + `<p class="muted" role="status">${statusLine}</p>`
    + `<label>对话模型 <select id="aiModel">${(st?.models||[]).map(m=>`<option value="${e(m)}" ${(ai.model||st.model)===m?'selected':''}>${e(m)}</option>`).join('')}</select></label><p class="muted">视觉模型：${e(st?.visionModel||'未就绪')}；当前对话入口只传文本，未验收图片推理。</p>`
    + (legacyAgent?agentView(ai, e, btn):'')
    + `<div class="chat-list">${msgs}</div>`
    + `<div class="ai-input"><textarea id="aiInput" rows="3" maxlength="4000" placeholder="问你的助手…（Ctrl+Enter 发送）">${e(ai.draft || '')}</textarea><div class="actions">${btn('发送', 'ai-send')}${btn('今日简报', 'ai-brief', '', true)}${btn('清空对话', 'ai-clear', '', true)}</div></div>`;
}

export async function agentRequest(action, body, fetcher=fetch) {
  const r=await fetcher('/api/v3/agent/'+action,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(125000)}:{cache:'no-store'});
  const j=await r.json();if(!r.ok)throw Error(j.error?.code||'Agent 请求失败');return j;
}
function agentView(ai,e,btn) {
  return `<section class="panel"><h2>Agent 文档任务 · 试运行</h2><p>读取一份授权项目文档 → 摘要与任务草稿 → 你批准 → 保存并核验。草稿保存在本机 Agent 草稿库，不改现有业务任务。</p><label>目标 <input id="agentGoal" maxlength="1000" value="${e(ai.agentGoal||'梳理文档并提出下一步任务')}" /></label><label>授权文档 <select id="agentDocument">${['docs/PRODUCT_REQUIREMENTS.md','docs/AI_ARCHITECTURE.md','docs/ROADMAP.md'].map(d=>`<option ${ai.agentDocument===d?'selected':''}>${d}</option>`).join('')}</select></label><div class="actions">${btn('生成计划','agent-plan')}${btn('刷新执行历史','agent-refresh','',true)}</div>${(ai.runs||[]).map(r=>`<article><h3>${e(r.goal)}</h3><p>${e(({running:'分析中',awaiting_approval:'等待你审批',succeeded:'已保存并核验',failed:'失败',cancelled:'已取消'})[r.status]||r.status)} · ${e(r.document)}</p><p style="white-space:pre-wrap">${e(r.plan?.note||r.error||'')}</p>${r.status==='awaiting_approval'?`${btn('批准保存草稿','agent-approve',r.id)} ${btn('拒绝','agent-reject',r.id,true)}`:''}<p class="muted">${e(r.events.map(v=>({'document.read':'已读授权文档','model.analyze':'已完成模型分析','plan.validated':'计划已校验','approval.granted':'已批准','approval.rejected':'已拒绝','task_draft.create':'已保存草稿','result.verified':'回读核验通过','analysis.failed':'分析失败'})[v]||v).join(' → '))}${r.result?' · 草稿 '+e(r.result.id):''}</p></article>`).join('')}</section>`;
}
