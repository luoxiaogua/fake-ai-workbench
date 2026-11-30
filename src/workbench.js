import {renderMarkdown, escapeHtml} from './markdown.js';

const API = '/api/v3';
const $ = selector => document.querySelector(selector);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const STATUS_LABEL = {draft:'草稿', awaiting_approval:'待审批', approved:'已批准', rejected:'已拒绝', running:'执行中', completed:'已完成', failed:'失败', unknown:'待核对', cancelled:'已取消', idle:'空闲', paused:'已暂停', active:'可用', archived:'已归档', 'needs-input':'等你回复', stalled:'已停滞'};
const VIEW_TITLE = {
  overview: ['总览', '任务、审批、动态与团队状态'],
  chat: ['对话', '主协调 · 统筹专家团队'],
  projects: ['项目', '长期方向 · 阶段 · 任务 · 资产'],
  tasks: ['任务', '真实执行 · 审批 · 证据 · 成果'],
  library: ['资料库', '想法 → 假设 → 事实 → 实验 → 成果'],
  experts: ['专家', '身份 · 模型 · 工作区工具'],
  apps: ['应用中心', '专业业务模块与工具入口'],
  team: ['团队任务', '02 拆解 · 专家认领 · 执行 · 汇总'],
  graph: ['知识图谱', '项目 · 资产 · Obsidian · 标签'],
  kamc: ['知识中心', '收件箱 · AI 提案 · 审核'],
  workstream: ['开发工作流', '主线任务 · bug 插队 · 下一步'],
  groups: ['群聊', '2–6 Bot · 02 派发 · 成员回复'],
  settings: ['设置', '连接、模型与工作台信息'],
};
const DOMAIN_LABEL = {work:'工作', startup:'创业', tech:'技术', research:'研究', creation:'创作', life:'生活', other:'其他'};
const STAGE_LABEL = {idea:'想法', research:'研究', planning:'规划', building:'开发', running:'运行', paused:'暂停', done:'完成'};
const PROJECT_STATUS_LABEL = {active:'进行中', paused:'已暂停', archived:'已归档'};
const projectStatusMarkup = status => `<span class="wb-status ${status === 'archived' ? 'unknown' : status === 'paused' ? 'awaiting_approval' : 'completed'}"><i></i>${escapeHtml(PROJECT_STATUS_LABEL[status] ?? status)}</span>`;
const ASSET_KIND_LABEL = {doc:'文档', report:'报告', dataset:'数据', code:'代码', decision:'决策', retro:'复盘', source:'来源'};
const EVIDENCE_LABEL = {idea:'想法', hypothesis:'假设', fact:'事实', experiment:'实验', deliverable:'成果'};
const RISK_LABEL = {low:'低', normal:'中', high:'高'};
const PHASE_LABEL = {A:'A · 项目规划', B:'B · 技术决策', C:'C · 开发交付'};

const state = {
  view: 'chat',
  bots: [],
  botProfiles: {},
  modelCatalog: [],
  engineModelOptions: [],
  engineModel: '',
  experts: [],
  tasks: [],
  activity: [],
  integration: null,
  providersData: null,
  selected: null,
  taskId: null,
  engineSessionId: null,
  renamingSessionId: null,
  engineAvailable: false,
  engineSessions: [],
  engineEvents: [],
  enginePermission: null,
  messages: [],
  exec: 'idle',
  pendingCard: null,
  activity: null,
  stalled: false,
  context: null,
  lastFailedText: '',
  signature: '',
  sending: false,
  typing: false,
  lastSendAt: 0,
  error: '',
  seen: new Set(),
  firstRender: true,
  pollTimer: null,
  slowTimer: null,
  saving: false,
  taskPicked: null,
  taskDetail: null,
  chatTask: null,
  chatTaskSig: '',
  projects: [],
  assets: [],
  projectPicked: null,
  projectDetail: null,
  assetPicked: null,
  assetFilter: 'all',
  expertPicked: null,
  expertDetail: null,
  teamRuns: [],
  teamRun: null,
  teamBusy: false,
  graph: null,
  graphMode: 'assets',
  kamcInbox: [],
  kamcProposals: [],
  kamcItem: null,
  kamcProposal: null,
  kamcObjects: [],
  kamcObject: null,
  radarCases: [],
  kcSearchResults: [],
  workstream: null,
  groups: [],
  groupId: null,
  groupMessages: [],
  groupRun: null,
  groupTimer: null,
};

async function api(path, {method = 'GET', body} = {}) {
  const response = await fetch(API + path, {
    method,
    headers: body ? {'Content-Type': 'application/json'} : undefined,
    body: body ? JSON.stringify({...body, confirm: true}) : undefined,
    cache: 'no-store',
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok || json.ok !== true) throw new Error(json.error?.code ?? `http_${response.status}`);
  return json.result;
}
const ERROR_TEXT = {
  confirmation_required:'缺少确认，请重试。', invalid_message:'消息不能为空，且不超过 8000 字。', session_busy:'上一轮还在执行，请等待结束或点击“停止”。',
  mausbot_unavailable:'MausBot 连接暂时不可用。', mausbot_pairing_required:'MausBot 要求先完成本机授权。',
  invalid_bot:'这个专家不可用，请刷新。', thread_create_failed:'新对话创建失败，请稍后重试。',
  task_already_dispatched:'该任务已派发或已完成。', approval_pending:'任务仍在等待审批。', run_not_retryable:'当前运行还未结束。',
  invalid_expert_transition:'当前状态不能执行该操作。', expert_state_conflict:'状态刚被其他操作更新，请刷新。',
  expert_bot_missing:'该专家还没有绑定真实 Bot。', mausbot_control_failed:'MausBot 暂时无法执行该操作。',
  provider_invalid_url:'API 地址无效（请填写 https 基础地址，本地服务可用 http://127.0.0.1）。',
  provider_https_required:'公网 API 必须使用 https。', provider_key_required:'该线路需要 API Key。',
  provider_invalid_name:'请填写线路名称。', provider_invalid_model:'请填写模型 ID。',
  duplicate_asset:'已有同名资产；请编辑已有资产，或确认这是不同版本。', asset_not_approved:'只有已通过审核的资产才能记录复用。',
  proposal_not_approved:'提案尚未批准，不能写入。', target_not_knowledge_object:'更新目标还不是正式知识对象；请先修改提案为新建。', write_conflict:'文件已被人工修改，写入被拒绝；请先处理冲突。',
  invalid_case_id:'case_id 只能包含字母、数字、点、下划线、冒号或短横线。', case_title_required:'请填写案例标题。', knowledge_object_not_found:'知识对象不存在。',
  provider_not_found:'找不到该线路。', provider_limit:'线路数量已达上限。',
  provider_auth_failed:'鉴权失败，请检查 Key。', provider_endpoint_missing:'接口或模型不存在。',
  provider_rate_limited:'线路限流或额度不足。', provider_upstream_failed:'线路返回错误。',
  provider_timeout:'线路响应超时。', provider_unreachable:'无法连接该线路，请检查网络。',
  provider_invalid_response:'线路返回了不兼容的数据。', provider_invalid_mode:'路由模式无效。',
  provider_invalid_price:'价格必须是非负数字。', provider_invalid_schedule:'后台测速间隔无效。',
  provider_benchmark_busy:'测速正在进行，请稍后。',
  provider_models_failed:'无法获取模型列表，请检查 URL / Key。', provider_models_unavailable:'该线路没有 /models 接口。',
  provider_models_empty:'接口返回了空模型列表。', provider_unreachable:'无法连接该线路，请检查网络。',
  invalid_task_type:'任务类型无效。', invalid_task_risk:'风险等级无效。', invalid_dev_phase:'开发阶段只能是 A/B/C。',
  task_not_cancellable:'该任务当前状态不能取消。', task_not_reopenable:'该任务当前状态不能恢复。',
  invalid_card_answer:'问题卡片已失效，请刷新会话。', invalid_card_behavior:'回答类型无效。',
  mausbot_respond_failed:'回答没有送达 MausBot，请重试或刷新。',
};
const errorText = code => ERROR_TEXT[code] ?? '操作未完成，请重试。';

function toast(message) {
  const el = $('#wb-toast');
  el.textContent = message; el.hidden = false;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => { el.hidden = true; }, 2400);
}
function setConnection(kind, text) {
  const dot = $('#wb-dot');
  dot.className = kind === 'ok' ? 'ok' : kind === 'bad' ? 'bad' : '';
  $('#wb-conn-text').textContent = text;
}
function relative(iso) {
  const time = new Date(iso).getTime();
  if (!Number.isFinite(time)) return '';
  const diff = Math.max(0, Date.now() - time);
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return new Date(iso).toLocaleDateString('zh-CN');
}
const currentBot = () => state.bots.find(bot => bot.id === state.selected) ?? null;
const shortModel = bot => bot?.model ? String(bot.model).replace(/^.*\//, '') : '';
function statusMarkup(status) {
  const statusKey = status ?? 'unknown';
  return `<span class="wb-status ${escapeHtml(statusKey)}"><i></i>${escapeHtml(STATUS_LABEL[statusKey] ?? statusKey)}</span>`;
}

/* ── Navigation ─────────────────────────── */
const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
function setView(view) {
  state.view = view;
  const apply = () => {
    document.querySelectorAll('.wb-nav-item').forEach(item => item.classList.toggle('active', item.dataset.view === view));
    ['overview', 'chat', 'projects', 'tasks', 'library', 'experts', 'apps', 'team', 'groups', 'graph', 'kamc', 'workstream', 'settings'].forEach(name => { $(`#wb-view-${name}`).hidden = name !== view; });
    const [title, subtitle] = VIEW_TITLE[view] ?? VIEW_TITLE.chat;
    $('#wb-title').textContent = title;
    $('#wb-subtitle').textContent = view === 'chat' ? (currentBot()?.name ? `${currentBot().name} · ${currentBot().chief ? '统筹专家团队' : '独立专家'}` : subtitle) : subtitle;
    $('#wb-app').classList.toggle('no-side', view !== 'chat');
  };
  if (document.startViewTransition && !reduceMotion()) document.startViewTransition(apply);
  else apply();
  if (view === 'chat') loadConversation({force: true});
  if (view === 'overview') { loadActivity().then(renderOverview); }
  if (view === 'projects') { loadProjects().then(() => { renderProjectList(); if (state.projects.length) openProject(state.projectPicked ?? state.projects[0].id); else $('#wb-project-detail').innerHTML = '<p class="wb-empty">还没有项目。点"＋ 新建"或"导入旧版"。</p>'; }); }
  if (view === 'library') { loadAssets().then(() => { renderAssetList(); if (state.assets.length) openAsset(state.assetPicked ?? state.assets[0].id); else $('#wb-asset-detail').innerHTML = '<p class="wb-empty">还没有资料。点"＋ 新建"。</p>'; }); }
  if (view === 'apps') renderApps();
  if (view === 'team') loadTeamRuns();
  if (view === 'graph') loadKnowledgeGraph();
  if (view === 'kamc') loadKnowledgeCenter();
  if (view === 'workstream') loadWorkstream();
  if (view === 'groups') loadGroups();
  if (view === 'tasks') { loadTasks().then(renderTaskList); }
  if (view === 'experts') { loadExperts().then(renderExpertList); }
  if (view === 'settings') loadSettings();
  scheduleSlow();
}

/* ── Chat ───────────────────────────────── */
function nearBottom() {
  const thread = $('#wb-thread');
  return thread.scrollHeight - thread.scrollTop - thread.clientHeight < 130;
}
function scrollThread(force = false, smooth = true) {
  const thread = $('#wb-thread');
  if (force || nearBottom()) {
    thread.scrollTo({top: thread.scrollHeight, behavior: smooth && !reduceMotion() ? 'smooth' : 'auto'});
    $('#wb-jump').hidden = true;
  }
  else if (state.messages.length) $('#wb-jump').hidden = false;
}

async function loadEngineSessions() {
  try {
    const result = await api('/engine/sessions');
    state.engineSessions = Array.isArray(result.sessions) ? result.sessions : [];
  } catch { /* the engine may still be starting */ }
}

async function selectEngineSession(sessionId) {
  if (!sessionId) return;
  state.engineSessionId = sessionId;
  state.selected = 'engine-02';
  state.signature = ''; state.firstRender = true; state.messages = []; state.seen.clear();
  state.engineEvents = []; state.exec = 'idle'; state.typing = false; state.error = '';
  renderSessions();
  setView('chat');
  await loadConversation({force: true});
}

async function renameEngineSession(sessionId) {
  state.renamingSessionId = sessionId;
  renderSessions();
  const input = document.querySelector('[data-session-rename-input]');
  if (input) {
    input.focus();
    input.select();
  }
}

async function commitSessionRename(sessionId, title) {
  const current = state.engineSessions.find(session => session.id === sessionId);
  const clean = String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  state.renamingSessionId = null;
  if (!clean || clean === current?.title) { renderSessions(); return; }
  try {
    await api('/engine/session/rename', {method: 'POST', body: {sessionId, title: clean}});
    await loadEngineSessions();
    renderSessions();
    toast('会话已重命名');
  } catch (error) { toast(errorText(error.message)); renderSessions(); }
}

async function deleteEngineSession(sessionId) {
  const current = state.engineSessions.find(session => session.id === sessionId);
  if (!window.confirm(`删除会话「${current?.title ?? sessionId}」？记录会归档，不会影响其他会话。`)) return;
  try {
    await api('/engine/session/delete', {method: 'POST', body: {sessionId}});
    if (state.engineSessionId === sessionId) state.engineSessionId = null;
    await loadEngineSessions();
    if (state.engineSessionId) { renderSessions(); await loadConversation({force: true}); }
    else { await ensureEngineSession(); renderSessions(); await loadConversation({force: true}); }
    toast('会话已删除并归档');
  } catch (error) { toast(errorText(error.message)); }
}

function renderSessions() {
  const box = $('#wb-sessions');
  if (state.engineAvailable) {
    const sessions = [...state.engineSessions]
      .filter(session => !/^(专家 ·|02 任务规划|02 任务汇总|KAMC 材料分析)/.test(String(session.title ?? '')))
      .filter(session => !/^(请调用 pwsh 工具执行命令|Agent Teams ACP 验收|FAKE 引擎服务验收)/.test(String(session.title ?? '')))
      .filter(session => session.id === state.engineSessionId || session.messageCount > 0)
      .sort((a, b) => String(b.updatedAt ?? b.createdAt).localeCompare(String(a.updatedAt ?? a.createdAt)));
    box.innerHTML = sessions.map(session => `<div class="wb-session-row">
      ${state.renamingSessionId === session.id
        ? `<div class="wb-session wb-session-editing"><input class="wb-session-rename" data-session-rename-input maxlength="120" value="${escapeHtml(session.title || '02 主控会话')}" aria-label="会话名称"></div>`
        : `<button class="wb-session ${session.id === state.engineSessionId ? 'active' : ''}" data-engine-session="${escapeHtml(session.id)}" type="button">
        <strong><i class="wb-pip"></i>${escapeHtml(session.title || '02 主控会话')}</strong>
        <small>02 · DSH 引擎</small>
      </button>
      <span class="wb-session-actions">
        <button class="wb-session-icon" data-session-rename="${escapeHtml(session.id)}" type="button" title="重命名">✎</button>
        <button class="wb-session-icon" data-session-delete="${escapeHtml(session.id)}" type="button" title="删除">×</button>
      </span>`}
    </div>`).join('') || '<p class="wb-empty">还没有会话</p>';
    box.querySelectorAll('[data-engine-session]').forEach(button => button.addEventListener('click', () => selectEngineSession(button.dataset.engineSession)));
    box.querySelectorAll('[data-session-rename]').forEach(button => button.addEventListener('click', event => { event.stopPropagation(); renameEngineSession(button.dataset.sessionRename); }));
    box.querySelectorAll('[data-session-delete]').forEach(button => button.addEventListener('click', event => { event.stopPropagation(); deleteEngineSession(button.dataset.sessionDelete); }));
    const renameInput = box.querySelector('[data-session-rename-input]');
    if (renameInput) {
      const sessionId = state.renamingSessionId;
      let done = false;
      const finish = save => { if (done) return; done = true; if (save) commitSessionRename(sessionId, renameInput.value); else { state.renamingSessionId = null; renderSessions(); } };
      renameInput.addEventListener('keydown', event => {
        if (event.key === 'Enter') { event.preventDefault(); finish(true); }
        if (event.key === 'Escape') { event.preventDefault(); finish(false); }
      });
      renameInput.addEventListener('blur', () => finish(true));
    }
    return;
  }
  const ordered = [...state.bots].sort((a, b) => Number(b.chief === true) - Number(a.chief === true));
  box.innerHTML = ordered.map(bot => {
    const subtitle = bot.chief ? '主协调 · 统筹专家团队' : (shortModel(bot) || '独立专家');
    return `<button class="wb-session ${bot.id === state.selected ? 'active' : ''}" data-bot="${escapeHtml(bot.id)}" type="button">
      <strong>${bot.chief ? '<i class="wb-pip"></i>' : ''}${escapeHtml(bot.name)}</strong>
      <small>${escapeHtml(subtitle)}</small>
    </button>`;
  }).join('') || '<p class="wb-empty">连接中…</p>';
  box.querySelectorAll('[data-bot]').forEach(button => button.addEventListener('click', () => selectBot(button.dataset.bot)));
}

function renderSide() {
  const tasks = (state.tasks ?? []).slice(0, 8);
  $('#wb-tasks').innerHTML = tasks.map(task => `
    <a class="wb-task" href="#tasks" data-task-jump="${escapeHtml(task.id)}">
      <div class="wb-task-title">${escapeHtml(task.title)}</div>
      <div class="wb-task-meta">${statusMarkup(task.status)}<span>${relative(task.updatedAt ?? task.createdAt)}</span></div>
    </a>`).join('') || '<p class="wb-empty">暂无任务</p>';
  $('#wb-tasks').querySelectorAll('[data-task-jump]').forEach(link => link.addEventListener('click', event => {
    event.preventDefault();
    setView('tasks');
    setTimeout(() => openTask(link.dataset.taskJump), 0);
  }));

  const experts = state.experts.filter(expert => ['active', 'paused'].includes(expert.state)).slice(0, 6);
  $('#wb-roster').innerHTML = experts.map(expert => {
    const bot = state.bots.find(candidate => candidate.id === expert.botId);
    const status = expert.state === 'paused' ? '已暂停' : bot ? '可用' : '待核对';
    return `<div class="wb-roster-item" role="${bot ? 'button' : 'presentation'}" tabindex="${bot ? '0' : '-1'}" data-expert-jump="${escapeHtml(expert.requestId)}">
      <strong>${escapeHtml(expert.name)}</strong><small>${status} · ${escapeHtml(String(expert.roleKey ?? ''))}</small></div>`;
  }).join('') || '<p class="wb-empty">暂无专家</p>';
  $('#wb-roster').querySelectorAll('[data-expert-jump]').forEach(item => item.addEventListener('click', () => {
    setView('experts');
    setTimeout(() => openExpert(item.dataset.expertJump), 0);
  }));
}

function execChip() {
  const chip = $('#wb-exec');
  const status = state.sending ? 'running' : state.exec;
  chip.textContent = state.sending ? '发送中' : state.enginePermission ? '等你批准' : state.pendingCard ? '等你回复' : (STATUS_LABEL[status] ?? '空闲');
  chip.className = `wb-chip ${state.enginePermission || state.pendingCard ? 'awaiting_approval' : status}`;
  renderProgress();
}

function skeletonMarkup() {
  return `<div class="wb-skeleton" aria-hidden="true"><div class="wb-skeleton-row"></div><div class="wb-skeleton-row"></div><div class="wb-skeleton-row"></div></div>`;
}

function welcomeMarkup() {
  return `<div class="wb-welcome">
    <div class="wb-kicker">FAKE · AI WORKBENCH</div>
    <h1>把想做的事，<em>直接说出来</em>。</h1>
    <p>主协调理解目标、拆解任务、安排专家执行，并把结果汇总给你。</p>
    <div class="wb-suggest">
      <button data-suggest="帮我评估一个轻资产家居品牌的供应链成本与风险，给出可执行建议。">评估一个业务的成本与风险</button>
      <button data-suggest="研究一个消费品牌的机会：整理市场需求、竞争格局和可验证的切入假设。">研究一个消费品牌机会</button>
      <button data-suggest="把这件事拆成两位专家可以并行的子任务，分别执行后汇总给我：分析我们产品的定价与竞品差异。">让两位专家并行干活</button>
      <button data-suggest="回顾一下最近的任务账本，指出哪些执行失败了、原因是什么、下一步怎么改进。">检查执行记录与问题</button>
    </div>
  </div>`;
}

function renderEngineTools() {
  if (!state.engineAvailable) return '';
  const tools = state.engineEvents.filter(event => event.type === 'tool').slice(-8);
  if (!tools.length) return '';
  return `<div class="wb-exec-card">
    <div class="wb-exec-head"><span>DSH 执行</span><small>${tools.filter(tool => tool.status === 'in_progress').length ? '运行中' : '已结束'}</small></div>
    ${tools.map(tool => `<div class="wb-exec-step">
      <i class="${escapeHtml(tool.status ?? 'unknown')}"></i>
      <span>${escapeHtml(tool.title ?? tool.id)}</span>
      <small>${escapeHtml(tool.status ?? '')}</small>
    </div>`).join('')}
  </div>`;
}

function renderEnginePermissionCard() {
  const permission = state.enginePermission;
  if (!permission) return '';
  const request = permission.request ?? {};
  const tool = request.toolCall ?? {};
  const raw = tool.rawInput ? JSON.stringify(tool.rawInput).slice(0, 800) : '';
  return `<div class="wb-exec-card">
    <div class="wb-exec-head"><span>需要你批准</span><small>owner-only</small></div>
    <div class="wb-exec-step"><i class="awaiting_approval"></i><span>${escapeHtml(tool.title ?? '高风险操作')}</span><small>${escapeHtml(tool.kind ?? '')}</small></div>
    ${raw ? `<pre class="wb-exec-summary">${escapeHtml(raw)}</pre>` : ''}
      <div class="wb-head-actions">
      <button class="wb-mini" type="button" data-engine-permission="allow">批准一次</button>
      <button class="wb-mini" type="button" data-engine-permission="always">始终允许</button>
      <button class="wb-mini" type="button" data-engine-permission="reject">拒绝</button>
      <button class="wb-mini" type="button" data-engine-permission="reject_always">始终拒绝</button>
      </div>
  </div>`;
}

function bindEnginePermission() {
  $('#wb-thread')?.querySelectorAll('[data-engine-permission]').forEach(button => button.addEventListener('click', async () => {
    const permission = state.enginePermission;
    if (!permission || !state.engineSessionId) return;
    button.disabled = true;
    try {
      await api('/engine/permission', {method: 'POST', body: {sessionId: state.engineSessionId, requestId: permission.requestId, decision: button.dataset.enginePermission}});
      state.enginePermission = null;
      scheduleChatPoll(300);
    } catch (error) { toast(errorText(error.message)); button.disabled = false; }
  }));
}

function renderThread(force = false) {
  const thread = $('#wb-thread');
  if (!state.messages.length) {
    thread.innerHTML = welcomeMarkup() + renderExecCard() + renderAskCard();
    thread.querySelectorAll('[data-suggest]').forEach(button => button.addEventListener('click', () => {
      const input = $('#wb-input'); input.value = button.dataset.suggest; input.dispatchEvent(new Event('input')); input.focus();
    }));
    bindExecCard(); bindAskCard();
    state.seen.clear(); state.firstRender = false; return;
  }
  const stick = state.firstRender || nearBottom();
  const wasEmpty = !thread.querySelector('.wb-row');
  const bot = currentBot();
  thread.innerHTML = state.messages.map(message => {
    const assistant = message.role === 'assistant';
    const isNew = !state.seen.has(message.id) && !state.firstRender;
    state.seen.add(message.id);
    return `<div class="wb-row ${assistant ? 'assistant' : 'user'} ${isNew ? 'is-new' : ''}">
      <div class="wb-avatar">${assistant ? '✦' : '你'}</div>
      <div class="wb-bubble">
        <div class="wb-body">${assistant ? renderMarkdown(message.text) : escapeHtml(message.text).replace(/\n/g, '<br>')}</div>
        <div class="wb-meta"><span>${assistant ? escapeHtml(bot?.name ?? '专家') : '你'}</span><span>${message.at ? new Date(message.at).toLocaleTimeString('zh-CN', {hour:'2-digit', minute:'2-digit'}) : ''}</span></div>
      </div>
    </div>`;
  }).join('') + renderExecCard() + renderEnginePermissionCard() + renderEngineTools() + renderAskCard() + stallMarkup();
  bindExecCard(); bindAskCard(); bindStallActions(); bindEnginePermission();
  state.firstRender = false;
  if (stick) scrollThread(true, !wasEmpty);
}

function renderTyping() {
  const typing = $('#wb-typing');
  const waitingInput = state.exec === 'needs-input' && !state.pendingCard;
  const pending = state.typing || state.sending || Boolean(state.pendingCard) || waitingInput;
  typing.hidden = !pending;
  renderProgress();
  if (!pending) return;
  const botName = currentBot()?.name ?? '专家';
  if (state.pendingCard && !state.sending) $('#wb-typing-text').textContent = '主协调在等你回答上面的问题…';
  else if (waitingInput && !state.sending) $('#wb-typing-text').textContent = '主协调在等你输入，可直接在下方回复…';
  else if (state.enginePermission) $('#wb-typing-text').textContent = '02 在等你批准一个高风险操作…';
  else if (state.sending) $('#wb-typing-text').textContent = '正在发送…';
  else $('#wb-typing-text').textContent = state.activity?.name ? `${botName}正在执行 ${chatActivityLabel(state.activity.name)}…` : `${botName}正在处理…`;
}
function renderProgress() {
  const bar = $('#wb-progress');
  if (!bar) return;
  bar.hidden = !(state.sending || state.typing || state.exec === 'running' || state.pendingCard || state.enginePermission);
}

const ACTIVITY_LABEL = {
  'run.started': '开始执行', 'send.accepted': '已发送', 'run.completed': '执行完成',
  'run.failed': '执行失败', 'run.cancelled': '已取消', 'run.unknown': '待核对',
  'orchestrate.plan': '主协调完成拆解', 'orchestrate.dispatched': '已派发给专家',
  'orchestrate.invalid': '拆分失败', 'ledger.restart': '服务重启标记', 'approval.requested': '请求审批',
  'approval.approved': '审批通过', 'approval.rejected': '审批驳回',
};
const activityLabel = type => ACTIVITY_LABEL[type] ?? (String(type).startsWith('execution.') ? '执行状态更新' : type);
const expertName = requestId => state.experts.find(expert => expert.requestId === requestId)?.name ?? null;

/** Inline execution card for the current conversation: plan → experts → artifacts. */
function renderExecCard() {
  const detail = state.chatTask;
  if (!detail) return '';
  const task = detail.task;
  const children = detail.children ?? [];
  const artifacts = detail.artifacts ?? [];
  const summary = artifacts.find(artifact => artifact.kind === 'summary');
  const tools = artifacts.filter(artifact => artifact.kind === 'execution').flatMap(artifact => artifact.content?.tools ?? []);
  if (!children.length && !tools.length && !summary) return '';
  const rows = children.map(child => `<div class="wb-exec-step">
      <i class="${escapeHtml(child.status)}"></i>
      <span>${escapeHtml(child.title)}${expertName(child.expertRequestId) ? ` · ${escapeHtml(expertName(child.expertRequestId))}` : ''}</span>
      <small>${escapeHtml(STATUS_LABEL[child.status] ?? child.status)}</small>
    </div>`).join('');
  return `<div class="wb-exec-card">
    <div class="wb-exec-head"><span>本次执行</span>${statusMarkup(task.status)}<button class="wb-mini" type="button" data-exec-open>查看任务 →</button></div>
    ${rows}
    ${tools.length ? `<div class="wb-exec-tools">工具调用：${tools.map(tool => `${escapeHtml(tool.name)}×${Number(tool.count) || 0}`).join(' · ')}</div>` : ''}
    ${summary ? '<div class="wb-exec-summary">主协调已汇总结果，详细内容见上方回复。</div>' : ''}
  </div>`;
}

function bindExecCard() {
  $('#wb-thread').querySelectorAll('[data-exec-open]').forEach(button => button.addEventListener('click', () => {
    if (!state.chatTask) return;
    const taskId = state.chatTask.task.id;
    setView('tasks');
    setTimeout(() => openTask(taskId), 0);
  }));
}

/** A pending ask_user card must be answered; the plain composer does not resume a waiting turn. */
function renderAskCard() {
  const card = state.pendingCard;
  if (!card) return '';
  if (card.requestType !== 'question') {
    const reason = card.reason || card.subtitle || card.title || '主协调请求你批准一个操作';
    return `<div class="wb-ask-card" data-ask="${escapeHtml(card.requestId)}">
      <div class="wb-ask-head">需要你批准：${escapeHtml(card.tool || card.requestType)}</div>
      <div class="wb-ask-q">${escapeHtml(reason)}</div>
      <div class="wb-ask-options"><button class="wb-ask-option" type="button" data-answer="allow">批准</button><button class="wb-ask-option" type="button" data-answer="deny">拒绝</button></div>
      <div class="wb-ask-hint">批准后主协调会继续执行；拒绝会终止这一步。</div>
    </div>`;
  }
  const questions = (card.questions ?? []).length ? card.questions : [{question: card.subtitle || card.title || '主协调需要你确认', options: (card.options ?? []).map(label => ({label}))}];
  return `<div class="wb-ask-card" data-ask="${escapeHtml(card.requestId)}">
    <div class="wb-ask-head">主协调在等你回答</div>
    ${questions.map(question => `<div class="wb-ask-q">${escapeHtml(question.question)}</div>
      <div class="wb-ask-options">${(question.options ?? []).map(option => `<button class="wb-ask-option" type="button" data-answer="${escapeHtml(option.label ?? option)}">${escapeHtml(option.label ?? option)}</button>`).join('')}</div>`).join('')}
    <div class="wb-ask-hint">也可以直接在下方输入框回复；回答后主协调会继续。</div>
  </div>`;
}

function bindAskCard() {
  $('#wb-thread').querySelectorAll('[data-answer]').forEach(button => button.addEventListener('click', () => answerCard(button.dataset.answer)));
}

function stallMarkup() {
  if (state.lastError) {
    return `<div class="wb-stall"><strong>操作没有完成：</strong>${escapeHtml(state.lastError)}
      <div class="wb-stall-actions"><button class="wb-btn" type="button" data-retry>重试</button><button class="wb-btn" type="button" data-diagnostics>检查连接与状态</button></div></div>`;
  }
  if (!state.stalled) return '';
  const last = state.messages.at(-1);
  const seconds = Math.max(1, Math.round((Date.now() - (Date.parse(last?.at ?? '') || Date.now())) / 1000));
  const activity = state.activity?.name ? `；最近活动：${chatActivityLabel(state.activity.name)}` : '';
  const slow = state.exec === 'running';
  return `<div class="wb-stall"><strong>${slow ? '任务已执行' : '已发送'} ${seconds} 秒仍未完成。</strong>执行状态：${escapeHtml(STATUS_LABEL[state.exec] ?? state.exec)}${escapeHtml(activity)}。${slow ? '可能仍在跑，也可能卡在模型/线路。' : '这不代表内容没发送，可能是模型/线路或会话卡住。'}
    <div class="wb-stall-actions"><button class="wb-btn" type="button" data-retry>重试发送</button><button class="wb-btn" type="button" data-new-chat>新开对话</button><button class="wb-btn" type="button" data-recover>重启会话服务</button><button class="wb-btn" type="button" data-diagnostics>检查连接与状态</button></div></div>`;
}

function bindStallActions() {
  $('#wb-thread').querySelectorAll('[data-retry]').forEach(button => button.addEventListener('click', retryLast));
  $('#wb-thread').querySelectorAll('[data-diagnostics]').forEach(button => button.addEventListener('click', diagnoseChat));
  $('#wb-thread').querySelectorAll('[data-new-chat]').forEach(button => button.addEventListener('click', newConversation));
  $('#wb-thread').querySelectorAll('[data-recover]').forEach(button => button.addEventListener('click', recoverChat));
}

function retryLast() {
  const lastUser = [...state.messages].reverse().find(message => message.role === 'user');
  if (!lastUser) return;
  state.lastError = ''; state.stalled = false;
  const input = $('#wb-input'); input.value = lastUser.text; input.dispatchEvent(new Event('input'));
  renderThread(true);
  sendMessage();
}

async function diagnoseChat() {
  const input = $('#wb-input');
  const parts = [`执行状态：${STATUS_LABEL[state.exec] ?? state.exec}`];
  if (state.pendingCard) parts.push('存在待回答问题卡片');
  if (state.activity?.name) parts.push(`最近工具：${state.activity.name}`);
  parts.push(`会话任务：${state.taskId ? state.taskId.slice(0, 8) : '未知'}`);
  toast(parts.join(' · '));
  try { await loadConversation({force: true}); } catch {}
}

async function answerCard(text) {
  const card = state.pendingCard;
  if (!card || !state.taskId || state.sending) return;
  const behavior = card.requestType !== 'question' && ['allow','deny'].includes(text) ? text : 'answer';
  if (behavior === 'answer' && !String(text ?? '').trim()) return;
  state.sending = true; state.lastError = ''; state.stalled = false; renderTyping();
  try {
    await api('/mausbot/respond', {method:'POST', body:{botId:state.selected, taskId:state.taskId, requestId:card.requestId, behavior, message:behavior === 'answer' ? String(text).trim() : ''}});
    state.pendingCard = null;
    state.signature = ''; state.lastSendAt = Date.now();
    toast(behavior === 'allow' ? '已批准，等待主协调继续' : behavior === 'deny' ? '已拒绝' : '已回复，等待主协调继续');
    scheduleChatPoll(800);
  } catch (error) {
    state.lastError = errorText(error.message);
    renderThread(true);
  } finally {
    state.sending = false; renderTyping(); execChip();
  }
}

async function loadChatTask() {
  if (!state.taskId) { state.chatTask = null; state.chatTaskSig = ''; return; }
  const taskId = state.taskId;
  try {
    const detail = await api('/ledger/tasks/' + encodeURIComponent(taskId));
    if (taskId !== state.taskId) return;
    const signature = JSON.stringify({
      status: detail.task.status,
      runs: (detail.runs ?? []).map(run => run.status),
      artifacts: (detail.artifacts ?? []).map(artifact => artifact.kind),
      children: (detail.children ?? []).map(child => child.status),
    });
    if (signature === state.chatTaskSig) return;
    state.chatTaskSig = signature;
    state.chatTask = detail;
    if (state.view === 'chat') { renderThread(true); }
  } catch { /* the task may not exist yet; keep the last snapshot */ }
}


async function loadBots() {
  try {
    const status = await api('/engine/status');    if (status?.ok) {
      state.engineAvailable = true;
      let nativeBots = [];
      try {
        const native = await api('/mausbot/bots');
        nativeBots = Array.isArray(native.bots) ? native.bots : [];
      } catch { /* native roster is optional while MausBot starts */ }
      state.bots = [{id: 'engine-02', name: '02', chief: true, title: 'DSH ACP 引擎', engine: true}, ...nativeBots];
      state.selected = 'engine-02';
      setConnection('ok', 'DSH 引擎已连接');
      await loadEngineSessions();
      await ensureEngineSession();
      renderSessions();
      await loadConversation({force: true});
      return;
    }
  } catch { /* fall back to the old MausBot path while the engine starts */ }
  state.engineAvailable = false;
  try {
    const result = await api('/mausbot/bots');
    state.bots = Array.isArray(result.bots) ? result.bots : [];
    setConnection('ok', '已连接');
    if (!state.selected) state.selected = (state.bots.find(bot => bot.chief) ?? state.bots[0])?.id ?? null;
    renderSessions();
  } catch { setConnection('bad', '连接失败'); }
}
async function loadBotProfiles() {
  try {
    const result = await api('/bot-profiles');
    state.botProfiles = Object.fromEntries((result.profiles ?? []).map(profile => [profile.botId, profile]));
  } catch { state.botProfiles = {}; }
}

async function loadModelCatalog() {
  try {
    const result = await api('/mausbot/models');
    state.modelCatalog = Array.isArray(result.instances) ? result.instances : [];
  } catch { state.modelCatalog = []; }
}

async function loadEngineModelOptions() {
  try {
    const result = await api('/engine/model-options');
    state.engineModelOptions = Array.isArray(result.options) ? result.options : [];
    const modelOption = state.engineModelOptions.find(option => option.id === 'model');
    if (!state.engineModel) state.engineModel = modelOption?.currentValue ?? '';
  } catch { state.engineModelOptions = []; }
}

function botModelOptions(bot) {
  const available = state.modelCatalog.filter(instance => instance.state !== 'unavailable' && instance.state !== 'not_installed');
  const current = `${bot.instanceId ?? ''}::${bot.model ?? ''}`;
  const options = available.flatMap(instance => (instance.models ?? []).map(model => ({value: `${instance.instanceId}::${model.id}`, label: `${instance.displayName ?? instance.instanceId} · ${model.label ?? model.id}`})));
  if (bot.instanceId && bot.model && !options.some(option => option.value === current)) options.unshift({value: current, label: `${bot.model}（当前）`});
  return options.map(option => `<option value="${escapeHtml(option.value)}" ${option.value === current ? 'selected' : ''}>${escapeHtml(option.label)}</option>`).join('');
}

async function loadExperts() {
  try { const result = await api('/mausbot/experts'); state.experts = Array.isArray(result.experts) ? result.experts : []; }
  catch { /* 专家不可用不阻塞对话 */ }
}
async function loadTasks() {
  try { const result = await api('/ledger/tasks'); state.tasks = Array.isArray(result.tasks) ? result.tasks : []; }
  catch { /* 账本不可用不阻塞对话 */ }
}
async function loadActivity() {
  try { const result = await api('/ledger/activity?limit=40'); state.activity = Array.isArray(result.events) ? result.events : []; }
  catch { state.activity = []; }
}
async function loadIntegration() {
  try { const result = await api('/integrations/status'); state.integration = result; } catch { state.integration = null; }
}
async function loadContext() {
  if (state.selected === 'engine-02') { renderContext(); return; }
  if (!state.selected) return;
  try {
    const result = await api('/mausbot/context?botId=' + encodeURIComponent(state.selected));
    state.context = result;
  } catch { state.context = null; }
  renderContext();
}
function renderContext() {
  const box = $('#wb-context');
  if (!box) return;
  const context = state.context;
  if (!context) { box.innerHTML = '<span>读取失败或不可用</span>'; return; }
  if (context.engine) {
    const used = Math.round(Number(context.used ?? 0) / 1000);
    const size = Math.round(Number(context.size ?? 0) / 1000);
    box.innerHTML = `<div><strong>DSH ACP 引擎</strong> · 02 主控</div>
      <div>当前会话：${escapeHtml(String(context.sessionId ?? '').slice(0, 18))}…</div>
      <div>上下文：${used}k / ${size}k · 消息 ${Number(context.messages ?? 0)} 条</div>`;
    return;
  }
  const compacted = (context.compactions ?? []).length;
  const windowK = Math.round(Number(context.window ?? 0) / 1000);
  const budgetK = Math.round(Number(context.compactAt ?? 0) / 1000);
  box.innerHTML = `<div><strong>${compacted}</strong> 次折叠 · 阈值 ${budgetK}k / 窗口 ${windowK}k</div>
    <div>自动压缩：${context.autoCompact ? '开' : '关'} · 消息 ${Number(context.messages ?? 0)} 条</div>
    ${context.lastCompactionAt ? `<div>最近压缩：${escapeHtml(relative(context.lastCompactionAt))}</div><details><summary>查看最近摘要</summary><p>${escapeHtml(context.lastCompactionSummary ?? '（空）')}</p></details>` : '<div>尚未压缩（低于阈值）</div>'}`;
}

function computeStalled(messages, pendingCard, exec) {
  if (!messages.length || pendingCard) return false;
  const last = messages.at(-1);
  if (last.role !== 'user') return false;
  const age = Date.now() - (Date.parse(last.at ?? '') || 0);
  if (exec === 'running') return age > 45_000;
  return age > 45_000;
}

function chatActivityLabel(name) {
  if (!name) return '';
  if (/^notice:/i.test(name)) return '模型/线路暂时没有响应';
  return String(name).replace(/^personal_os_workspace_/, '');
}

async function recoverChat() {
  if (!window.confirm('重启 02 的会话服务？正在执行的任务会中断。')) return;
  try {
    await api('/mausbot/recover', {method:'POST', body:{}});
    toast('会话服务已重启，已为你新开对话');
    await newConversation();
  } catch (error) { toast(errorText(error.message)); }
}

async function ensureEngineSession() {
  if (state.engineSessionId) return state.engineSessionId;
  if (!state.engineSessions.length) await loadEngineSessions();
  if (state.engineSessions.length) {
    state.engineSessionId = (state.engineSessions.find(session => session.messageCount > 0) ?? state.engineSessions[0]).id;
    return state.engineSessionId;
  }
  const result = await api('/engine/session', {method: 'POST', body: {title: '02 主控会话', ...(state.engineModel ? {model: state.engineModel} : {})}});
  state.engineSessionId = result.sessionId;
  await loadEngineSessions();
  return state.engineSessionId;
}

async function loadEngineConversation({force = false} = {}) {
  try {
    const sessionId = await ensureEngineSession();
    const conv = await api('/engine/conversation?sessionId=' + encodeURIComponent(sessionId));
    const messages = (Array.isArray(conv.messages) ? conv.messages : [])
      .filter(message => typeof message.text === 'string' && message.text.trim())
      .map(message => ({id: String(message.id ?? ''), role: message.role, text: message.text, at: message.at, error: message.error === true}));
    if (conv.status === 'running' && conv.pending?.text && conv.pending.text !== '正在处理…') {
      messages.push({id: 'engine-live', role: 'assistant', text: conv.pending.text, at: conv.pending.at, streaming: true});
    }
    const signature = messages.map(message => `${message.id}:${message.text.length}`).join('|') + '#' + conv.status + '#' + (conv.pending ? 'pending' : '');
    if (!force && signature === state.signature) {
      if (state.view === 'chat') { renderTyping(); execChip(); }
      return;
    }
    state.signature = signature;
    state.messages = messages;
    state.engineEvents = conv.events ?? [];
    state.enginePermission = conv.pendingPermission ?? null;
    state.exec = conv.status === 'running' ? 'running' : (conv.status === 'waiting_approval' ? 'needs-input' : 'idle');
    state.pendingCard = null;
    state.taskId = null;
    state.chatTask = null;
    state.error = '';
    state.typing = conv.status === 'running' || conv.status === 'waiting_approval';
    const usage = [...(conv.events ?? [])].reverse().find(event => event.update?.sessionUpdate === 'usage_update')?.update;
    state.context = {engine: true, used: Number(usage?.used ?? 0), size: Number(usage?.size ?? 0), messages: messages.length, sessionId};
    const runningTool = [...(conv.events ?? [])].reverse().find(event => event.type === 'tool' && event.status === 'in_progress');
    state.activity = runningTool ? {name: runningTool.title} : null;
    renderContext();
    if (conv.status !== 'running') { loadEngineSessions().then(renderSessions).catch(() => {}); }
    if (conv.pending?.text) $('#wb-typing-text').textContent = conv.pending.text;
    if (state.view === 'chat') { renderThread(force); execChip(); renderTyping(); }
    $('#wb-title').textContent = 'AI 协作';
    $('#wb-subtitle').textContent = '02 · DSH 引擎';
  } catch (error) {
    state.error = errorText(error.message);
    setConnection('bad', '引擎连接异常');
    if (state.view === 'chat') {
      let banner = document.querySelector('.wb-error');
      if (!banner) { banner = document.createElement('div'); banner.className = 'wb-error'; $('#wb-thread').prepend(banner); }
      banner.textContent = state.error;
    }
  }
}

async function loadConversation({force = false} = {}) {  if (!state.selected) return;
  if (state.selected === 'engine-02') return loadEngineConversation({force});
  const botId = state.selected;
  try {
    const conv = await api('/mausbot/conversation?botId=' + encodeURIComponent(botId));
    if (botId !== state.selected) return;
    const messages = (Array.isArray(conv.messages) ? conv.messages : [])
      .filter(message => typeof message.text === 'string' && message.text.trim())
      .map(message => ({id: String(message.id ?? ''), role: message.role, text: message.text, at: message.at}));
    const exec = conv.execution?.state ?? 'idle';
    const pendingCard = conv.pendingCard ?? null;
    const activity = conv.activity ?? null;
    state.activity = activity;
    const signature = messages.map(message => `${message.id}:${message.text.length}`).join('|') + '#' + exec + '#' + (pendingCard?.requestId ?? '');
    const nextTaskId = conv.taskId ?? state.taskId;
    const taskChanged = nextTaskId !== state.taskId;
    if (taskChanged) { state.taskId = nextTaskId; state.chatTask = null; state.chatTaskSig = ''; }
    if (!force && !taskChanged && signature === state.signature) {
      if (state.taskId) loadChatTask();
      if (state.view === 'chat') { renderTyping(); execChip(); }
      return;
    }
    state.signature = signature; state.messages = messages; state.exec = exec; state.error = '';
    state.pendingCard = pendingCard;
    state.stalled = computeStalled(messages, pendingCard, exec);
    if (messages.at(-1)?.role === 'assistant') { state.lastError = ''; state.stalled = false; }
    if (state.view === 'chat') { renderThread(force); execChip(); renderTyping(); }
    if (state.taskId) loadChatTask();
    $('#wb-title').textContent = VIEW_TITLE.chat[0];
    $('#wb-subtitle').textContent = currentBot()?.name ? `${currentBot().name} · ${currentBot().chief ? '统筹专家团队' : '独立专家'}` : VIEW_TITLE.chat[1];
  } catch (error) {
    state.error = errorText(error.message);
    if (state.view === 'chat') {
      let banner = document.querySelector('.wb-error');
      if (!banner) { banner = document.createElement('div'); banner.className = 'wb-error'; $('#wb-thread').prepend(banner); }
      banner.textContent = state.error;
    }
    setConnection('bad', '连接异常');
  }
}

async function selectBot(botId) {
  if (!state.bots.some(bot => bot.id === botId)) return;
  state.selected = botId; state.signature = ''; state.firstRender = true; state.messages = []; state.seen.clear();
  state.chatTask = null; state.chatTaskSig = ''; state.taskId = null;
  state.pendingCard = null; state.activity = null; state.stalled = false; state.lastError = '';
  renderSessions(); setView('chat');
  $('#wb-thread').innerHTML = skeletonMarkup();
  await loadConversation({force: true});
  loadContext();
}

function autoGrow() {
  const input = $('#wb-input');
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight, 220) + 'px';
  $('#wb-count').textContent = `${input.value.length} / 8000`;
  $('#wb-send').disabled = !input.value.trim() || state.sending || !state.selected;
}

async function sendMessage() {
  const input = $('#wb-input');
  const text = input.value.trim();
  if (!text || state.sending || !state.selected) return;
  if (state.selected === 'engine-02') {
    if (!state.engineSessionId) { try { await ensureEngineSession(); } catch (error) { toast(errorText(error.message)); return; } }
    state.sending = true; state.error = ''; state.lastError = ''; state.lastSendAt = Date.now();
    const local = {id: 'local-' + Date.now(), role: 'user', text, at: new Date().toISOString()};
    state.messages = [...state.messages, local];
    state.exec = 'running'; state.signature = '';
    renderThread(true); renderTyping(); input.value = ''; autoGrow(); scrollThread(true);
    try {
      await api('/engine/send', {method: 'POST', body: {sessionId: state.engineSessionId, text}});
      scheduleChatPoll(500);
    } catch (error) {
      state.messages = state.messages.filter(message => message.id !== local.id);
      input.value = text; state.lastError = errorText(error.message);
      renderThread(true); autoGrow(); toast(state.lastError);
    } finally { state.sending = false; renderTyping(); execChip(); autoGrow(); }
    return;
  }
  if (!state.taskId) return;
  if (state.pendingCard) {
    if (state.pendingCard.requestType !== 'question') { toast('请点击上方的"批准"或"拒绝"'); return; }
    input.value = ''; autoGrow(); await answerCard(text); return;
  }
  const botId = state.selected, taskId = state.taskId;
  state.sending = true; state.error = ''; state.lastError = ''; state.stalled = false; state.lastSendAt = Date.now();
  const local = {id: 'local-' + Date.now(), role: 'user', text, at: new Date().toISOString()};
  state.messages = [...state.messages, local]; state.seen.add(local.id);
  renderThread(true); renderTyping(); input.value = ''; autoGrow(); scrollThread(true);
  try {
    const result = await api('/mausbot/send', {method:'POST', body:{botId, taskId, requestId: crypto.randomUUID().replace(/-/g, ''), text}});
    if (!result?.accepted) throw new Error('消息未被接受，请重试。');
    state.signature = '';
    scheduleChatPoll(700);
  } catch (error) {
    state.messages = state.messages.filter(message => message.id !== local.id); state.seen.delete(local.id);
    input.value = text; state.lastError = errorText(error.message); state.lastFailedText = text;
    renderThread(true); autoGrow();
  } finally { state.sending = false; renderTyping(); execChip(); autoGrow(); }
}

async function newConversation() {
  if (!state.selected || state.saving) return;
  if (state.selected === 'engine-02') {
    state.saving = true;
    try {
      const result = await api('/engine/session', {method: 'POST', body: {title: '02 主控会话', ...(state.engineModel ? {model: state.engineModel} : {})}});
      state.engineSessionId = result.sessionId;
      state.signature = ''; state.firstRender = true; state.messages = []; state.seen.clear();
      state.pendingCard = null; state.exec = 'idle'; state.typing = false; state.stalled = false; state.lastError = '';
      await loadEngineSessions();
      renderSessions();
      await loadConversation({force: true});
      toast('已开始新的 02 引擎会话');
    } catch (error) { toast(errorText(error.message)); }
    finally { state.saving = false; }
    return;
  }
  if (!state.selected || state.saving) return;
  state.saving = true;
  try {
    await api('/mausbot/conversations', {method:'POST', body:{botId: state.selected}});
    state.signature = ''; state.firstRender = true; state.messages = []; state.seen.clear();
    state.chatTask = null; state.chatTaskSig = ''; state.taskId = null;
    state.pendingCard = null; state.activity = null; state.stalled = false; state.lastError = '';
    await loadConversation({force: true}); toast('已开始新对话');
  } catch (error) { toast(errorText(error.message)); } finally { state.saving = false; }
}

function computeTyping() {
  const last = state.messages.at(-1);
  const recentSend = Date.now() - state.lastSendAt < 25_000;
  state.typing = state.exec === 'running';
  if (recentSend && last?.role === 'user') state.typing = true;
  if (recentSend && last?.role === 'assistant') state.typing = false;
}

/* ── Overview ───────────────────────────── */
function renderOverview() {
  const tasks = state.tasks ?? [];
  const running = tasks.filter(task => ['running', 'approved'].includes(task.status)).length;
  const awaiting = tasks.filter(task => task.status === 'awaiting_approval').length;
  const today = new Date().toDateString();
  const todayCompleted = tasks.filter(task => task.status === 'completed' && new Date(task.updatedAt ?? task.createdAt).toDateString() === today).length;
  const activeExperts = state.experts.filter(expert => expert.state === 'active').length;
  $('#wb-overview-stats').innerHTML = [
    ['进行中', running, '项'], ['待我决策', awaiting, '项'], ['今日完成', todayCompleted, '项'], ['可用专家', activeExperts, '位'],
  ].map(([label, value, unit]) => `<div class="wb-stat"><span class="wb-stat-label">${label}</span><div class="wb-stat-value">${escapeHtml(String(value))}<small>${unit}</small></div></div>`).join('');

  const bindTaskRows = selector => $('#wb-overview-' + selector).querySelectorAll('[data-task-jump]').forEach(link => link.addEventListener('click', event => {
    event.preventDefault(); setView('tasks'); setTimeout(() => openTask(link.dataset.taskJump), 0);
  }));

  const pending = tasks.filter(task => task.status === 'awaiting_approval').slice(0, 5);
  $('#wb-overview-approvals').innerHTML = pending.map(task => `
    <a class="wb-rowline" href="#tasks" data-task-jump="${escapeHtml(task.id)}">
      <div class="wb-rowline-main"><strong>${escapeHtml(task.title)}</strong><small>等待你批准或拒绝</small></div>
      <div class="wb-rowline-meta">${statusMarkup(task.status)}<span>去决策 →</span></div>
    </a>`).join('') || '<p class="wb-empty">没有待决策事项。重要操作会在这里提醒你。</p>';
  bindTaskRows('approvals');

  const activity = (state.activity ?? []).slice(0, 10);
  $('#wb-overview-activity').innerHTML = activity.map(event => `
    <a class="wb-rowline" href="#tasks" ${event.taskId ? `data-task-jump="${escapeHtml(event.taskId)}"` : ''}>
      <div class="wb-rowline-main"><strong>${escapeHtml(activityLabel(event.type))}</strong><small>${escapeHtml(event.taskTitle ?? event.taskId ?? '系统事件')}</small></div>
      <div class="wb-rowline-meta"><span>${escapeHtml(relative(event.at))}</span></div>
    </a>`).join('') || '<p class="wb-empty">还没有执行动态。</p>';
  bindTaskRows('activity');

  const open = tasks.filter(task => !task.parentId && ['draft', 'approved', 'running', 'awaiting_approval'].includes(task.status)).slice(0, 6);
  const focus = open.length ? open : tasks.filter(task => !task.parentId).slice(0, 6);
  $('#wb-overview-tasks').innerHTML = focus.map(task => `
    <a class="wb-rowline" href="#tasks" data-task-jump="${escapeHtml(task.id)}">
      <div class="wb-rowline-main"><strong>${escapeHtml(task.title)}</strong><small>${escapeHtml(task.id.slice(0, 8))}</small></div>
      <div class="wb-rowline-meta">${statusMarkup(task.status)}<span>${escapeHtml(relative(task.updatedAt ?? task.createdAt))}</span></div>
    </a>`).join('') || '<p class="wb-empty">还没有任务。去对话里让主协调开始工作。</p>';
  bindTaskRows('tasks');

  const team = state.experts.slice(0, 6);
  $('#wb-overview-team').innerHTML = team.map(expert => {
    const busy = tasks.filter(task => task.expertRequestId === expert.requestId && ['running', 'awaiting_approval'].includes(task.status)).length;
    const bot = state.bots.find(candidate => candidate.id === expert.botId);
    return `<a class="wb-rowline" href="#experts" data-expert-jump="${escapeHtml(expert.requestId)}">
      <div class="wb-rowline-main"><strong>${escapeHtml(expert.name)}</strong><small>${escapeHtml(shortModel(bot) || '未绑定模型')}</small></div>
      <div class="wb-rowline-meta"><span class="wb-chip">${escapeHtml(STATUS_LABEL[expert.state] ?? expert.state)}</span>${busy ? `<span>${busy} 项执行</span>` : ''}</div>
    </a>`;
  }).join('') || '<p class="wb-empty">还没有专家。</p>';
  $('#wb-overview-team').querySelectorAll('[data-expert-jump]').forEach(link => link.addEventListener('click', event => {
    event.preventDefault(); setView('experts'); setTimeout(() => openExpert(link.dataset.expertJump), 0);
  }));
}

/* ── Tasks view ─────────────────────────── */
function renderTaskList() {
  const box = $('#wb-task-list');
  box.innerHTML = (state.tasks ?? []).map(task => `
    <button class="wb-list-item ${state.taskPicked === task.id ? 'active' : ''}" data-task="${escapeHtml(task.id)}" type="button">
      <strong>${task.parentId ? '↳ ' : ''}${escapeHtml(task.title)}</strong>
      <small>${statusMarkup(task.status)}${task.taskType === 'development' ? `<span class="wb-chip">开发${task.devPhase ? ' · ' + task.devPhase : ''}</span>` : ''}<span>${relative(task.updatedAt ?? task.createdAt)}</span></small>
    </button>`).join('') || '<p class="wb-empty">还没有任务</p>';
  box.querySelectorAll('[data-task]').forEach(button => button.addEventListener('click', () => openTask(button.dataset.task)));
  if (!state.taskPicked && state.tasks.length) openTask(state.tasks[0].id);
}

function taskActions(detail) {
  const task = detail.task, pending = (detail.approvals ?? []).find(approval => approval.status === 'pending');
  const children = detail.children ?? [];
  const actions = [];
  if (['draft', 'approved', 'rejected', 'awaiting_approval'].includes(task.status) && !children.length) {
    if (pending) {
      actions.push('<button class="wb-btn primary" data-act="approve">批准执行</button>');
      actions.push('<button class="wb-btn" data-act="reject">拒绝</button>');
    } else {
      actions.push('<button class="wb-btn primary" data-act="dispatch">派发给单个专家</button>');
      actions.push('<button class="wb-btn" data-act="orchestrate">多专家协作</button>');
    }
  }
  if (children.length) actions.push('<button class="wb-btn primary" data-act="finalize">同步并汇总协作</button>');
  if (!children.length && ['running', 'unknown'].includes(task.status)) actions.push('<button class="wb-btn" data-act="sync">同步执行状态</button>');
  if (!children.length && ['failed', 'unknown'].includes(task.status)) actions.push('<button class="wb-btn" data-act="retry">重试</button>');
  if (!['completed', 'cancelled'].includes(task.status)) actions.push('<button class="wb-btn" data-act="cancel">取消任务</button>');
  if (['cancelled', 'failed', 'unknown', 'rejected'].includes(task.status)) actions.push('<button class="wb-btn" data-act="reopen">恢复为草稿</button>');
  if (task.status === 'completed') actions.push('<button class="wb-btn" data-act="knowledge-candidate">沉淀为待审资料</button>');
  return actions.join('');
}

function taskForm() {
  const box = $('#wb-task-detail');
  const projectOptions = ['<option value="">不关联项目</option>', ...state.projects.map(project => `<option value="${escapeHtml(project.id)}">${escapeHtml(project.name)}</option>`)].join('');
  box.innerHTML = `<form class="wb-provider-form" id="wb-task-form">
    <div class="wb-form-grid">
      <label class="wb-form-wide">任务标题<input id="wb-task-title" maxlength="200" placeholder="例如：实现项目中心 API"></label>
      <label class="wb-form-wide">目标与验收<textarea id="wb-task-goal" rows="4" maxlength="4000" placeholder="要做什么、完成标准是什么"></textarea></label>
      <label>类型<select id="wb-task-type"><option value="general">普通任务</option><option value="development">开发任务</option></select></label>
      <label>风险<select id="wb-task-risk"><option value="normal">中（默认审批）</option><option value="low">低</option><option value="high">高（强制审批）</option></select></label>
      <label class="wb-form-wide">关联项目<select id="wb-task-project-new">${projectOptions}</select></label>
    </div>
    <div class="wb-form-actions"><button class="wb-btn primary" type="submit">创建任务</button><button class="wb-btn" type="button" id="wb-task-cancel">取消</button><span class="wb-form-hint" id="wb-task-hint"></span></div>
  </form>`;
  $('#wb-task-cancel').addEventListener('click', () => { $('#wb-task-detail').innerHTML = '<p class="wb-empty">选择或新建任务</p>'; });
  $('#wb-task-form').addEventListener('submit', async event => {
    event.preventDefault();
    try {
      const created = await api('/ledger/tasks', {method:'POST', body:{title:$('#wb-task-title').value, goal:$('#wb-task-goal').value, taskType:$('#wb-task-type').value, risk:$('#wb-task-risk').value, projectId:$('#wb-task-project-new').value || null}});
      toast('任务已创建');
      await loadTasks(); renderTaskList(); state.taskPicked = created.id; await openTask(created.id);
    } catch (error) { $('#wb-task-hint').textContent = errorText(error.message); }
  });
}

function artifactMarkup(artifact) {
  if (artifact.kind === 'reply' || artifact.kind === 'summary') {
    return `<div class="wb-artifact"><div class="wb-artifact-label">${artifact.kind === 'summary' ? '汇总' : '回复'}</div><div class="wb-body">${renderMarkdown(String(artifact.content?.text ?? ''))}</div></div>`;
  }
  if (artifact.kind === 'execution') {
    const tools = artifact.content?.tools ?? [];
    const toolRows = tools.map(tool => `<div class="wb-runline"><span>${escapeHtml(tool.name)}</span><small>×${Number(tool.count) || 0}${tool.failed ? ` · 失败 ${tool.failed}` : ''}</small></div>`).join('');
    return `<div class="wb-artifact"><div class="wb-artifact-label">执行证据</div>${toolRows || '<p class="wb-empty">无工具调用</p>'}</div>`;
  }
  if (artifact.kind === 'collaboration') {
    const children = artifact.content?.children ?? [];
    return `<div class="wb-artifact"><div class="wb-artifact-label">协作子任务</div>${children.map(child => `<div class="wb-runline"><span>${escapeHtml(child.title)}</span><small>${escapeHtml(STATUS_LABEL[child.status] ?? child.status)}</small></div>`).join('')}</div>`;
  }
  return `<div class="wb-artifact"><div class="wb-artifact-label">${escapeHtml(artifact.kind)}</div><pre class="md-code"><code>${escapeHtml(JSON.stringify(artifact.content ?? {}, null, 2))}</code></pre></div>`;
}

function renderTaskDetail() {
  const detail = state.taskDetail;
  const box = $('#wb-task-detail');
  if (!detail) { box.innerHTML = '<p class="wb-empty">选择一个任务</p>'; return; }
  const task = detail.task, runs = detail.runs ?? [], events = detail.events ?? [], children = detail.children ?? [];
  const projectOptions = ['<option value="">未关联项目</option>', ...state.projects.map(project => `<option value="${escapeHtml(project.id)}" ${task.projectId === project.id ? 'selected' : ''}>${escapeHtml(project.name)}</option>`)].join('');
  box.innerHTML = `
    <div class="wb-detail-head"><div><div class="wb-eyebrow">TASK</div><h1>${escapeHtml(task.title)}</h1><p>${escapeHtml(task.goal)}</p></div>${statusMarkup(task.status)}</div>
    <div class="wb-detail-actions">${taskActions(detail)}</div>
    <div class="wb-detail-meta">
      <div class="wb-meta-cell"><span>任务号</span><strong>${escapeHtml(task.id.slice(0, 8))}</strong></div>
      <div class="wb-meta-cell"><span>审批</span><strong>${task.approvalRequired ? '需要人工审批' : '无需审批'}</strong></div>
      <div class="wb-meta-cell"><span>项目</span><select class="wb-select" id="wb-task-project">${projectOptions}</select></div>
      <div class="wb-meta-cell"><span>类型</span><strong>${task.taskType === 'development' ? '开发任务' : '普通任务'}</strong></div>
      <div class="wb-meta-cell"><span>阶段</span><strong>${escapeHtml(PHASE_LABEL[task.devPhase] ?? '—')}</strong></div>
      <div class="wb-meta-cell"><span>风险</span><strong>${escapeHtml(RISK_LABEL[task.risk] ?? task.risk ?? '中')}</strong></div>
      <div class="wb-meta-cell"><span>审计</span><strong>${escapeHtml(task.auditor ?? '—')}</strong></div>
      <div class="wb-meta-cell"><span>更新时间</span><strong>${escapeHtml(relative(task.updatedAt ?? task.createdAt))}</strong></div>
    </div>
    ${children.length ? `<div class="wb-detail-section"><h3>协作子任务</h3>${children.map(child => `<button class="wb-runline" data-child="${escapeHtml(child.id)}" type="button"><span>${escapeHtml(child.title)}</span><small>${STATUS_LABEL[child.status] ?? child.status}</small></button>`).join('')}</div>` : ''}
    <div class="wb-detail-section"><h3>执行记录</h3>${runs.length ? runs.map(run => `<div class="wb-runline"><span>第 ${run.attemptNo} 次 · ${escapeHtml(STATUS_LABEL[run.status] ?? run.status)}</span><small>${escapeHtml(run.turnId ? run.turnId.slice(0, 8) : '—')}</small></div>`).join('') : '<p class="wb-empty">还没有执行记录</p>'}</div>
    <div class="wb-detail-section"><h3>成果</h3>${(detail.artifacts ?? []).length ? detail.artifacts.map(artifactMarkup).join('') : '<p class="wb-empty">还没有成果</p>'}</div>
    <div class="wb-detail-section"><h3>证据</h3>${(detail.evidence ?? []).length ? detail.evidence.map(item => `<div class="wb-runline"><span>${escapeHtml(item.name)}${item.note ? ' · ' + escapeHtml(item.note) : ''}</span><small>${escapeHtml(item.sha256 ? item.sha256.slice(0, 12) : item.kind)}</small></div>`).join('') : '<p class="wb-empty">还没有归档证据</p>'}</div>
    <div class="wb-detail-section"><h3>事件</h3>${events.length ? events.slice(-15).map(event => `<div class="wb-eventline"><span>${escapeHtml(event.type)}</span><small>${escapeHtml(String(event.at ?? '').slice(11, 19))}</small></div>`).join('') : '<p class="wb-empty">还没有事件</p>'}</div>
    <div class="wb-detail-section"><h3>开发模式记录</h3>
      <form class="wb-provider-form" id="wb-dev-form">
        <div class="wb-form-grid">
          <label>类型<select id="wb-dev-type"><option value="general" ${task.taskType !== 'development' ? 'selected' : ''}>普通任务</option><option value="development" ${task.taskType === 'development' ? 'selected' : ''}>开发任务</option></select></label>
          <label>阶段<select id="wb-dev-phase"><option value="" ${!task.devPhase ? 'selected' : ''}>—</option><option value="A" ${task.devPhase === 'A' ? 'selected' : ''}>A · 项目规划</option><option value="B" ${task.devPhase === 'B' ? 'selected' : ''}>B · 技术决策</option><option value="C" ${task.devPhase === 'C' ? 'selected' : ''}>C · 开发交付</option></select></label>
          <label class="wb-form-wide">门禁<span class="wb-gates">
            <label><input type="checkbox" id="wb-gate1" ${task.gates?.gate1 ? 'checked' : ''}> Gate1 · 技术</label>
            <label><input type="checkbox" id="wb-gate2" ${task.gates?.gate2 ? 'checked' : ''}> Gate2 · 产品</label>
            <label><input type="checkbox" id="wb-gate3" ${task.gates?.gate3 ? 'checked' : ''}> Gate3 · 交付</label>
          </span></label>
          <label>审计人<input id="wb-dev-auditor" maxlength="100" value="${escapeHtml(task.auditor ?? '')}" placeholder="独立审计 Agent / 姓名"></label>
          <label class="wb-form-wide">审计备注<input id="wb-dev-note" maxlength="500" value="${escapeHtml(task.auditNote ?? '')}" placeholder="结论、风险、未解决项"></label>
        </div>
        <div class="wb-form-actions"><button class="wb-btn primary" type="submit">保存阶段记录</button><span class="wb-form-hint" id="wb-dev-hint"></span></div>
      </form>
    </div>
    <div class="wb-detail-section"><h3>重新分配</h3>
      <div class="wb-reassign">
        <select class="wb-select" id="wb-reassign-expert"><option value="">主协调（默认）</option>${state.experts.map(expert => `<option value="${escapeHtml(expert.requestId)}" ${task.expertRequestId === expert.requestId ? 'selected' : ''}>${escapeHtml(expert.name)}</option>`).join('')}</select>
        <button class="wb-btn" type="button" id="wb-reassign-save">保存分配</button>
      </div>
    </div>`;
  box.querySelectorAll('[data-child]').forEach(button => button.addEventListener('click', () => openTask(button.dataset.child)));
  box.querySelectorAll('[data-act]').forEach(button => button.addEventListener('click', () => taskAction(button.dataset.act)));
  box.querySelector('#wb-task-project')?.addEventListener('change', async event => {
    try {
      await api('/ledger/tasks/' + encodeURIComponent(task.id) + '/project', {method:'POST', body:{projectId: event.target.value || null}});
      toast(event.target.value ? '已关联项目' : '已取消项目关联');
      await loadProjects(); await loadTasks(); renderTaskList(); await openTask(task.id);
    } catch (error) { toast(errorText(error.message)); }
  });
  box.querySelector('#wb-dev-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    try {
      await api('/ledger/tasks/' + encodeURIComponent(task.id) + '/stage', {method:'POST', body:{
        taskType: $('#wb-dev-type').value,
        devPhase: $('#wb-dev-phase').value || null,
        gates: {gate1: $('#wb-gate1').checked, gate2: $('#wb-gate2').checked, gate3: $('#wb-gate3').checked},
        auditor: $('#wb-dev-auditor').value,
        auditNote: $('#wb-dev-note').value,
      }});
      toast('阶段记录已保存');
      await loadTasks(); await openTask(task.id);
    } catch (error) { toast(errorText(error.message)); }
  });
  box.querySelector('#wb-reassign-save')?.addEventListener('click', async () => {
    try {
      await api('/ledger/tasks/' + encodeURIComponent(task.id) + '/reassign', {method:'POST', body:{expertRequestId: $('#wb-reassign-expert').value || null}});
      toast('已重新分配');
      await loadTasks(); await openTask(task.id);
    } catch (error) { toast(errorText(error.message)); }
  });
}

async function openTask(taskId) {
  state.taskPicked = taskId;
  renderTaskList();
  try {
    state.taskDetail = await api('/ledger/tasks/' + encodeURIComponent(taskId));
    state.tasks = state.tasks.map(task => task.id === taskId ? state.taskDetail.task : task);
    renderTaskDetail(); renderSide();
  } catch (error) { $('#wb-task-detail').innerHTML = `<p class="wb-error">${escapeHtml(errorText(error.message))}</p>`; }
}

async function taskAction(action) {
  const detail = state.taskDetail;
  if (!detail) return;
  const taskId = detail.task.id;
  const path = `/ledger/tasks/${encodeURIComponent(taskId)}/${action}`;
  try {
    if (action === 'knowledge-candidate') {
      const result = await api(`/ledger/tasks/${encodeURIComponent(taskId)}/knowledge-candidate`, {method:'POST', body:{}});
      toast('已生成待审资料：' + (result.asset?.title ?? ''));
      await loadAssets();
      await openTask(taskId);
      return;
    }
    if (action === 'cancel') {
      if (!window.confirm('取消该任务？已结束的执行记录会保留。')) return;
      await api(path, {method:'POST', body:{reason:'manual_cancel'}});
      toast('任务已取消');
    } else if (action === 'reopen') {
      await api(path, {method:'POST', body:{}});
      toast('任务已恢复为草稿');
    } else if (action === 'approve' || action === 'reject') {
      const pending = (detail.approvals ?? []).find(approval => approval.status === 'pending');
      if (!pending) throw new Error('approval_not_found');
      await api(path, {method:'POST', body:{approvalId: pending.id, approve: action === 'approve'}});
      toast(action === 'approve' ? '已批准，可以派发' : '已拒绝');
    } else {
      await api(path, {method:'POST', body:{}});
      toast({dispatch:'已派发给专家', orchestrate:'已开始多专家协作', finalize:'已同步并汇总', sync:'已同步', retry:'已重试'}[action] ?? '已完成');
    }
    await loadTasks();
    await openTask(taskId);
  } catch (error) { toast(errorText(error.message)); }
}

/* ── Experts view ───────────────────────── */
function renderExpertList() {
  const box = $('#wb-expert-list');
  const experts = state.experts ?? [];
  box.innerHTML = experts.map(expert => `
    <button class="wb-list-item ${state.expertPicked === expert.requestId ? 'active' : ''}" data-expert="${escapeHtml(expert.requestId)}" type="button">
      <strong>${escapeHtml(expert.name)}</strong>
      <small><span class="wb-chip">${escapeHtml(STATUS_LABEL[expert.state] ?? expert.state)}</span><span>${escapeHtml(String(expert.roleKey ?? ''))}</span></small>
    </button>`).join('') || '<p class="wb-empty">还没有专家</p>';
  box.querySelectorAll('[data-expert]').forEach(button => button.addEventListener('click', () => openExpert(button.dataset.expert)));
  renderBotRoster();
  if (!state.expertPicked && experts.length) openExpert(experts[0].requestId);
}

function renderBotRoster() {
  const box = $('#wb-bot-roster');
  if (!box) return;
  const bots = (state.bots ?? []).filter(bot => bot.id !== 'engine-02' && bot.hidden !== true);
  const models = [...new Set(bots.map(bot => shortModel(bot)).filter(Boolean))];
  const provider = (state.providersData?.providers ?? []).find(item => item.id === state.providersData?.activeId) ?? (state.providersData?.providers ?? []).find(item => item.enabled) ?? null;
  const metrics = provider?.metrics ?? null;
  const costLine = provider ? `线路：${provider.name}${metrics ? ` · 成功率 ${Math.round((metrics.successRate ?? 0) * 100)}% · ${metrics.lastLatencyMs ?? '—'}ms · 成本 ${Number(metrics.lastCost ?? 0)}` : ''}` : '';
  const summary = models.length ? `模型：${models.join(' / ')}${models.length === 1 ? ' · 统一线路' : ' · 多线路'}` : '模型：未报告';
  box.innerHTML = `<div class="wb-model-summary">${escapeHtml(summary)}${costLine ? `<br>${escapeHtml(costLine)}` : ''}</div>` + (bots.map(bot => {
    const profile = state.botProfiles[bot.id];
    return `<button class="wb-bot-pill ${bot.paused ? 'paused' : ''}" data-bot-roster="${escapeHtml(bot.id)}" type="button" title="${escapeHtml(profile?.oneJob ?? bot.title ?? bot.name)}"><i></i>${escapeHtml(bot.name)}${bot.paused ? ' · 已暂停' : profile?.oneJob ? ` · ${escapeHtml(String(profile.oneJob).slice(0, 16))}` : ''}</button>`;
  }).join('') || '<span class="wb-form-hint">暂无原生 Bot</span>');
  box.querySelectorAll('[data-bot-roster]').forEach(button => button.addEventListener('click', () => selectBot(button.dataset.botRoster)));
}

function botCreateForm() {
  const box = $('#wb-expert-detail');
  box.innerHTML = `<div class="wb-detail-head"><div><div class="wb-eyebrow">NEW BOT</div><h1>创建 Bot</h1><p>创建一个有名字、职责、边界和独立会话的原生 Bot。</p></div></div>
    <div class="wb-form-grid">
      <label class="wb-form-wide">名称<input id="wb-new-bot-name" maxlength="100" placeholder="例如：知识收件助理"></label>
      <label class="wb-form-wide">主要职责（one job）<input id="wb-new-bot-job" maxlength="2000" placeholder="只做一件事"></label>
      <label class="wb-form-wide">工作方式 / persona<textarea id="wb-new-bot-persona" rows="3" maxlength="8000"></textarea></label>
      <label class="wb-form-wide">边界<textarea id="wb-new-bot-boundaries" rows="3" maxlength="8000"></textarea></label>
      <label>记忆范围<select id="wb-new-bot-memory"><option value="project">项目</option><option value="personal">个人</option><option value="task">仅当前任务</option><option value="none">不保留</option></select></label>
    </div>
    <div class="wb-detail-actions"><button class="wb-btn primary" id="wb-new-bot-submit" type="button">创建并进入对话</button><button class="wb-btn" id="wb-new-bot-cancel" type="button">取消</button><span class="wb-form-hint" id="wb-new-bot-hint"></span></div>`;
  $('#wb-new-bot-cancel').addEventListener('click', () => state.expertDetail ? renderExpertDetail() : ($('#wb-expert-detail').innerHTML = '<p class="wb-empty">选择一个专家</p>'));
  $('#wb-new-bot-submit').addEventListener('click', async () => {
    const name = $('#wb-new-bot-name').value.trim();
    if (!name) { $('#wb-new-bot-hint').textContent = '请填写 Bot 名称。'; return; }
    const button = $('#wb-new-bot-submit');
    button.disabled = true;
    try {
      const result = await api('/bot-create', {method: 'POST', body: {
        name,
        oneJob: $('#wb-new-bot-job').value, persona: $('#wb-new-bot-persona').value,
        boundaries: $('#wb-new-bot-boundaries').value, memoryScope: $('#wb-new-bot-memory').value,
      }});
      await loadBots(); await loadBotProfiles(); await loadExperts();
      toast(`Bot「${result.bot.name}」已创建`);
      selectBot(result.bot.id);
    } catch (error) {
      $('#wb-new-bot-hint').textContent = errorText(error.message);
      button.disabled = false;
    }
  });
}

function renderExpertDetail() {
  const expert = state.expertDetail;
  const box = $('#wb-expert-detail');
  if (!expert) { box.innerHTML = '<p class="wb-empty">选择一个专家</p>'; return; }
  const bot = state.bots.find(candidate => candidate.id === expert.botId);
  const profile = bot ? state.botProfiles[bot.id] ?? {oneJob:'', persona:'', boundaries:'', memoryScope:'project'} : null;
  const actions = [];
  if (expert.state === 'active') { actions.push('<button class="wb-btn" data-eact="paused">暂停</button>'); actions.push('<button class="wb-btn" data-eact="archived">归档</button>'); }
  if (expert.state === 'paused') { actions.push('<button class="wb-btn primary" data-eact="active">恢复</button>'); actions.push('<button class="wb-btn" data-eact="archived">归档</button>'); }
  if (bot && !bot.chief) {
    actions.push(bot.paused ? `<button class="wb-btn" data-bot-lifecycle="${escapeHtml(bot.id)}" data-bot-next="active">恢复 Bot</button>` : `<button class="wb-btn" data-bot-lifecycle="${escapeHtml(bot.id)}" data-bot-next="paused">暂停 Bot</button>`);
    actions.push(`<button class="wb-btn" data-bot-lifecycle="${escapeHtml(bot.id)}" data-bot-next="archived">归档 Bot</button>`);
  }
  box.innerHTML = `
    <div class="wb-detail-head"><div><div class="wb-eyebrow">EXPERT</div><h1>${escapeHtml(expert.name)}</h1><p>${escapeHtml(expert.goal)}</p></div>${statusMarkup(expert.state)}</div>
    <div class="wb-detail-actions">${actions.join('')}${bot ? `<button class="wb-btn" data-chat-bot="${escapeHtml(bot.id)}">和这位专家对话</button>` : ''}</div>
    <div class="wb-detail-meta">
      <div class="wb-meta-cell"><span>角色</span><strong>${escapeHtml(String(expert.roleKey ?? ''))}</strong></div>
      <div class="wb-meta-cell"><span>绑定 Bot</span><strong>${escapeHtml(bot?.name ?? expert.botId ?? '未绑定')}</strong></div>
      <div class="wb-meta-cell"><span>模型</span><strong>${escapeHtml(shortModel(bot) || '—')}</strong></div>
      <div class="wb-meta-cell"><span>隐私</span><strong>${expert.privacy === 'localOnly' ? '仅限本地处理' : '仅使用已授权材料'}</strong></div>
    </div>
    <div class="wb-detail-section"><h3>职责</h3><div class="wb-body"><p class="md-p">${escapeHtml(expert.responsibilities ?? '')}</p></div></div>
    <div class="wb-detail-section"><h3>交付</h3><div class="wb-body"><p class="md-p">${escapeHtml(expert.deliverables ?? '')}</p></div></div>
    <div class="wb-detail-section"><h3>边界</h3><div class="wb-body"><p class="md-p">${escapeHtml(expert.boundaries ?? '')}</p></div></div>
    ${bot ? `<div class="wb-detail-section"><h3>Bot 档案</h3>
      <div class="wb-form-grid">
        <label class="wb-form-wide">主要职责（one job）<input id="wb-bot-one-job" maxlength="2000" value="${escapeHtml(profile.oneJob)}"></label>
        <label class="wb-form-wide">工作方式 / persona<textarea id="wb-bot-persona" rows="3" maxlength="8000">${escapeHtml(profile.persona)}</textarea></label>
        <label class="wb-form-wide">边界<textarea id="wb-bot-boundaries" rows="3" maxlength="8000">${escapeHtml(profile.boundaries)}</textarea></label>
        <label>记忆范围<select id="wb-bot-memory">${[['project','项目'],['personal','个人'],['task','仅当前任务'],['none','不保留']].map(([value,label]) => `<option value="${value}" ${profile.memoryScope === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
        <label>当前模型<select id="wb-bot-model">${botModelOptions(bot)}</select></label>
        <label class="wb-form-wide">群聊 DSH 模型<select id="wb-bot-engine-model"><option value="">跟随全局</option>${(() => {
          const modelOption = state.engineModelOptions.find(option => option.id === 'model');
          return (modelOption?.options ?? []).flatMap(group => (group.options ?? []).map(item => `<option value="${escapeHtml(item.value)}" ${profile.engineModel === item.value ? 'selected' : ''}>${escapeHtml(`${group.name ?? group.group ?? ''} · ${item.name ?? item.value}`)}</option>`)).join('');
        })()}</select></label>
      </div>
      <div class="wb-detail-actions"><button class="wb-btn primary" data-save-bot-profile="${escapeHtml(bot.id)}" type="button">保存 Bot 档案</button><button class="wb-btn" data-save-bot-model="${escapeHtml(bot.id)}" type="button">切换模型</button><span class="wb-form-hint">长期会话：${escapeHtml(bot.taskId ? String(bot.taskId).slice(0, 18) + '…' : '尚未建立')}</span></div>
    </div>` : ''}`;
  box.querySelectorAll('[data-eact]').forEach(button => button.addEventListener('click', () => expertAction(button.dataset.eact)));
  box.querySelectorAll('[data-bot-lifecycle]').forEach(button => button.addEventListener('click', async () => {
    try {
      await api('/mausbot/bot-state', {method:'POST', body:{botId: button.dataset.botLifecycle, state: button.dataset.botNext}});
      toast({active:'Bot 已恢复', paused:'Bot 已暂停', archived:'Bot 已归档'}[button.dataset.botNext] ?? 'Bot 状态已更新');
      await loadBots(); await loadBotProfiles(); await loadExperts();
      renderBotRoster(); renderExpertList(); renderExpertDetail();
    } catch (error) { toast(errorText(error.message)); }
  }));
  box.querySelectorAll('[data-chat-bot]').forEach(button => button.addEventListener('click', () => selectBot(button.dataset.chatBot)));
  box.querySelector('[data-save-bot-profile]')?.addEventListener('click', async () => {
    try {
      await api('/bot-profiles', {method: 'POST', body: {botId: bot.id, profile: {
        oneJob: $('#wb-bot-one-job').value, persona: $('#wb-bot-persona').value,
        boundaries: $('#wb-bot-boundaries').value, memoryScope: $('#wb-bot-memory').value,
        engineModel: $('#wb-bot-engine-model').value,
      }}});
      await loadBotProfiles();
      renderExpertDetail();
      toast('Bot 档案已保存');
    } catch (error) { toast(errorText(error.message)); }
  });
  box.querySelector('[data-save-bot-model]')?.addEventListener('click', async () => {
    const value = $('#wb-bot-model')?.value ?? '';
    const [instanceId, ...rest] = value.split('::');
    const model = rest.join('::');
    if (!instanceId || !model) return;
    try {
      await api('/mausbot/bot-model', {method: 'POST', body: {botId: bot.id, instanceId, model}});
      await loadBots(); await loadBotProfiles(); await loadExperts();
      renderBotRoster(); renderExpertList(); renderExpertDetail();
      toast(`模型已切换：${shortModel(state.bots.find(item => item.id === bot.id)) || model}`);
    } catch (error) { toast(errorText(error.message)); }
  });
}

async function openExpert(requestId) {
  state.expertPicked = requestId;
  renderExpertList();
  state.expertDetail = state.experts.find(expert => expert.requestId === requestId) ?? null;
  renderExpertDetail();
}

async function expertAction(target) {
  const expert = state.expertDetail;
  if (!expert) return;
  try {
    await api('/mausbot/experts/state', {method:'POST', body:{requestId: expert.requestId, state: target}});
    toast({paused:'已暂停', active:'已恢复', archived:'已归档'}[target] ?? '已更新');
    await loadExperts();
    state.expertDetail = state.experts.find(item => item.requestId === expert.requestId) ?? state.expertDetail;
    renderExpertList(); renderExpertDetail(); renderSide();
  } catch (error) { toast(errorText(error.message)); }
}

/* ── Providers ─────────────────────────── */
async function loadProviders() {
  try { state.providersData = await api('/providers'); }
  catch { state.providersData = null; }
}

function metricsLine(provider) {
  const metrics = provider.metrics;
  if (!metrics || !metrics.samples) return '未测速';
  const parts = [];
  if (metrics.lastLatencyMs) parts.push(`延迟 ${metrics.lastLatencyMs} ms`);
  if (metrics.tokensPerSecond) parts.push(`吞吐 ${metrics.tokensPerSecond} tok/s`);
  if (metrics.lastCost !== null && metrics.lastCost !== undefined) parts.push(`估算 ¥${(metrics.lastCost * 1000).toFixed(4)}/千次`);
  if (metrics.successRate !== undefined) parts.push(`成功率 ${Math.round(metrics.successRate * 100)}%`);
  return parts.join(' · ') || '未测速';
}

function formatAmount(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  return new Intl.NumberFormat('zh-CN', {maximumFractionDigits: 2}).format(number);
}

function billingMarkup(provider) {
  const billing = provider.billing;
  if (!billing) return '<div class="wb-usage-empty">尚未查询平台用量</div>';
  const used = Number.isFinite(Number(billing.usageRaw)) ? Number(billing.usageRaw) : null;
  const limit = Number.isFinite(Number(billing.hardLimitUsd)) ? Number(billing.hardLimitUsd) : null;
  const hasBoth = used !== null && limit !== null && limit > 0;
  const usedPercent = hasBoth ? Math.max(0, Math.min(100, (used / limit) * 100)) : null;
  const balance = hasBoth ? Math.max(0, limit - used) : null;
  const balancePercent = usedPercent === null ? null : Math.max(0, 100 - usedPercent);
  const tone = usedPercent !== null && usedPercent >= 80 ? 'danger' : usedPercent !== null && usedPercent >= 60 ? 'warn' : '';
  return `<div class="wb-usage">
    <div class="wb-usage-head"><span>用量</span><strong>${used === null ? '平台未返回' : `${formatAmount(used)}${limit === null ? '' : ` / ${formatAmount(limit)}`}`}</strong></div>
    <div class="wb-meter ${tone}"><i style="width:${usedPercent === null ? 0 : usedPercent.toFixed(1)}%"></i></div>
    <div class="wb-usage-head"><span>余额</span><strong>${balance === null ? '额度未知' : formatAmount(balance)}</strong></div>
    <div class="wb-meter balance"><i style="width:${balancePercent === null ? 0 : balancePercent.toFixed(1)}%"></i></div>
    <div class="wb-usage-note">平台原始单位 · ${escapeHtml(relative(billing.at))}${billing.hasPaymentMethod === false ? ' · 未绑定支付方式' : ''}</div>
  </div>`;
}

function renderProviders() {
  const box = $('#wb-provider-list');
  if (!box) return;
  const data = state.providersData;
  if (!data) { box.innerHTML = '<p class="wb-empty">暂时无法读取线路配置</p>'; return; }
  const modeRow = `<div class="wb-provider-mode"><span>路由模式</span><select id="wb-provider-mode"><option value="primary" ${data.mode === 'primary' ? 'selected' : ''}>主选优先（故障自动切备选）</option><option value="auto" ${data.mode === 'auto' ? 'selected' : ''}>自动择优（成功率 / 延迟 / 费用）</option></select></div>
  <div class="wb-provider-mode"><span>后台测速${data.lastBenchmarkAt ? `（上次 ${escapeHtml(relative(data.lastBenchmarkAt))}）` : ''}</span><select id="wb-provider-schedule">${[0, 10, 30, 60, 240].map(minutes => `<option value="${minutes}" ${(data.autoBenchmarkMinutes ?? 10) === minutes ? 'selected' : ''}>${minutes === 0 ? '关闭' : `每 ${minutes} 分钟`}</option>`).join('')}</select></div>`;
  const rows = (data.providers ?? []).map(provider => {
    const active = provider.id === data.activeId;
    return `<div class="wb-provider">
      <div class="wb-provider-top"><div class="wb-provider-name">${escapeHtml(provider.name)}
        ${active ? '<span class="wb-badge primary">主选</span>' : ''}
        ${provider.enabled ? '' : '<span class="wb-badge">已停用</span>'}
        <span class="wb-badge">${provider.kind === 'local' ? '本地' : '云端'}</span></div></div>
      <div class="wb-provider-meta"><span>${escapeHtml(provider.model)}${(provider.models ?? []).length > 1 ? ` +${provider.models.length - 1}` : ''}</span><span>${escapeHtml(provider.baseUrl)}</span></div>
      <div class="wb-provider-metrics">${escapeHtml(metricsLine(provider))}${provider.hasKey ? '' : ' · 无需 Key'}</div>
      ${billingMarkup(provider)}
      <div class="wb-provider-actions">
        <button class="wb-mini" type="button" data-pact="test" data-pid="${escapeHtml(provider.id)}">测试</button>
        <button class="wb-mini" type="button" data-pact="billing" data-pid="${escapeHtml(provider.id)}">查用量</button>
        ${active ? '' : `<button class="wb-mini" type="button" data-pact="activate" data-pid="${escapeHtml(provider.id)}">设为主选</button>`}
        <button class="wb-mini" type="button" data-pact="edit" data-pid="${escapeHtml(provider.id)}">编辑</button>
        <button class="wb-mini" type="button" data-pact="remove" data-pid="${escapeHtml(provider.id)}">删除</button>
      </div>
    </div>`;
  }).join('');
  box.innerHTML = modeRow + (rows || '<p class="wb-empty">还没有线路，点"＋ 添加"接入第一个 API。</p>');
}

function renderProviderModels(models, selected = []) {
  const box = $('#wb-p-models');
  if (!box) return;
  const chosen = new Set(selected);
  box.innerHTML = (models ?? []).map(model => `<label style="display:flex;gap:5px;align-items:center;font-size:11px;color:var(--muted);white-space:nowrap"><input type="checkbox" value="${escapeHtml(model)}" ${chosen.has(model) ? 'checked' : ''}>${escapeHtml(model)}</label>`).join('');
}

function selectedProviderModels() {
  return [...document.querySelectorAll('#wb-p-models input[type=checkbox]:checked')].map(input => input.value);
}

function openProviderForm(provider) {
  const form = $('#wb-provider-form');
  if (!form) return;
  form.hidden = false;
  $('#wb-p-id').value = provider?.id ?? '';
  $('#wb-p-name').value = provider?.name ?? '';
  $('#wb-p-kind').value = provider?.kind ?? 'cloud';
  $('#wb-p-url').value = provider?.baseUrl ?? '';
  $('#wb-p-model').value = provider?.model ?? '';
  renderProviderModels(provider?.models ?? (provider?.model ? [provider.model] : []), provider?.models ?? (provider?.model ? [provider.model] : []));
  $('#wb-p-key').value = '';
  $('#wb-p-price-in').value = provider?.priceIn ?? 0;
  $('#wb-p-price-out').value = provider?.priceOut ?? 0;
  $('#wb-p-price-request').value = provider?.pricePerRequest ?? 0;
  $('#wb-p-notes').value = provider?.notes ?? '';
  $('#wb-p-priority').value = provider?.priority ?? '';
  $('#wb-provider-hint').textContent = provider?.hasKey ? 'Key 已保存；留空表示不修改。' : 'Key 只保存在本机，不会出现在页面或日志里。';
  $('#wb-p-name').focus();
}

async function providerAction(action, id) {
  const provider = (state.providersData?.providers ?? []).find(item => item.id === id);
  if (!provider) return;
  if (action === 'edit') { openProviderForm(provider); return; }
  if (action === 'remove') {
    if (!window.confirm(`删除线路「${provider.name}」？`)) return;
    try { await api('/providers/remove', {method:'POST', body:{id}}); toast('已删除'); await loadProviders(); renderProviders(); }
    catch (error) { toast(errorText(error.message)); }
    return;
  }
  if (action === 'activate') {
    try { await api('/providers/activate', {method:'POST', body:{id}}); toast('已设为主选'); await loadProviders(); renderProviders(); }
    catch (error) { toast(errorText(error.message)); }
    return;
  }
  if (action === 'test') {
    toast('正在测试线路…');
    try {
      const result = await api('/providers/test', {method:'POST', body:{id}});
      await loadProviders(); renderProviders();
      toast(`测速完成：延迟 ${result.latencyMs} ms · 吞吐 ${result.tokensPerSecond ?? '—'} tok/s · 估算 ¥${Number(result.estimatedCost ?? 0).toFixed(6)}/次`);
    } catch (error) { toast(errorText(error.message)); await loadProviders(); renderProviders(); }
    return;
  }
  if (action === 'billing') {
    toast('正在查询平台用量…');
    try {
      const result = await api('/providers/billing', {method:'POST', body:{id}});
      await loadProviders(); renderProviders();
      toast(result.ok ? `平台用量：${result.usageRaw ?? '不可用'}（平台原始单位）` : '该线路未提供用量查询接口');
    } catch (error) { toast(errorText(error.message)); }
  }
}

/* ── Projects ───────────────────────────── */
async function loadProjects() {
  try { const result = await api('/projects'); state.projects = Array.isArray(result.projects) ? result.projects : []; }
  catch { state.projects = []; }
}
function renderProjectList() {
  const box = $('#wb-project-list');
  if (!box) return;
  box.innerHTML = state.projects.map(project => `
    <button class="wb-list-item ${project.id === state.projectPicked ? 'active' : ''}" data-project="${escapeHtml(project.id)}" type="button">
      <strong>${escapeHtml(project.name)}</strong>
      <small><span class="wb-chip">${escapeHtml(DOMAIN_LABEL[project.domain] ?? project.domain)}</span><span>${escapeHtml(STAGE_LABEL[project.stage] ?? project.stage)}</span><span>${project.taskCount ?? 0} 任务</span></small>
    </button>`).join('') || '<p class="wb-empty">还没有项目</p>';
  box.querySelectorAll('[data-project]').forEach(button => button.addEventListener('click', () => openProject(button.dataset.project)));
}
function projectForm(project = null) {
  const box = $('#wb-project-detail');
  const options = (entries, selected) => Object.entries(entries).map(([value, label]) => `<option value="${value}" ${selected === value ? 'selected' : ''}>${label}</option>`).join('');
  box.innerHTML = `<form class="wb-provider-form" id="wb-project-form">
    <div class="wb-form-grid">
      <label class="wb-form-wide">项目名称<input id="wb-proj-name" maxlength="200" value="${escapeHtml(project?.name ?? '')}" placeholder="例如：多 Agent 闭环"></label>
      <label>领域<select id="wb-proj-domain">${options(DOMAIN_LABEL, project?.domain ?? 'tech')}</select></label>
      <label>阶段<select id="wb-proj-stage">${options(STAGE_LABEL, project?.stage ?? 'idea')}</select></label>
      <label class="wb-form-wide">目标（可长文本）<textarea id="wb-proj-goal" maxlength="40000" rows="3">${escapeHtml(project?.goal ?? '')}</textarea></label>
      <label class="wb-form-wide">描述<textarea id="wb-proj-desc" maxlength="20000" rows="3">${escapeHtml(project?.description ?? '')}</textarea></label>
    </div>
    <div class="wb-form-actions"><button class="wb-btn primary" type="submit">保存项目</button><button class="wb-btn" type="button" id="wb-proj-cancel">取消</button><span class="wb-form-hint" id="wb-proj-hint"></span></div>
  </form>`;
  $('#wb-proj-cancel').addEventListener('click', () => project && openProject(project.id));
  $('#wb-project-form').addEventListener('submit', async event => {
    event.preventDefault();
    const payload = {
      name: $('#wb-proj-name').value, domain: $('#wb-proj-domain').value, stage: $('#wb-proj-stage').value,
      goal: $('#wb-proj-goal').value, description: $('#wb-proj-desc').value,
    };
    if (project) payload.id = project.id;
    try {
      const saved = await api('/projects', {method:'POST', body:{project:payload}});
      toast(project ? '项目已更新' : '项目已创建');
      await loadProjects(); state.projectPicked = saved.id; renderProjectList(); await openProject(saved.id);
    } catch (error) { $('#wb-proj-hint').textContent = errorText(error.message); }
  });
}
function renderProjectDetail() {
  const detail = state.projectDetail;
  const box = $('#wb-project-detail');
  if (!detail) { box.innerHTML = '<p class="wb-empty">选择一个项目</p>'; return; }
  const project = detail.project;
  const tasks = detail.tasks ?? [];
  const assets = detail.assets ?? [];
  const activity = detail.activity ?? [];
  box.innerHTML = `
    <div class="wb-detail-head"><div><div class="wb-eyebrow">PROJECT</div><h1>${escapeHtml(project.name)}</h1><p>${escapeHtml(project.goal || project.description || '还没有填写目标')}</p></div>${projectStatusMarkup(project.status)}</div>
    <div class="wb-detail-actions"><button class="wb-btn" data-pact="edit">编辑</button><button class="wb-btn" data-pact="asset">添加资料</button><button class="wb-btn" data-pact="archive">归档</button></div>
    <div class="wb-detail-meta">
      <div class="wb-meta-cell"><span>领域</span><strong>${escapeHtml(DOMAIN_LABEL[project.domain] ?? project.domain)}</strong></div>
      <div class="wb-meta-cell"><span>阶段</span><strong>${escapeHtml(STAGE_LABEL[project.stage] ?? project.stage)}</strong></div>
      <div class="wb-meta-cell"><span>状态</span><strong>${escapeHtml(PROJECT_STATUS_LABEL[project.status] ?? project.status)}</strong></div>
      <div class="wb-meta-cell"><span>更新时间</span><strong>${escapeHtml(relative(project.updatedAt))}</strong></div>
    </div>
    <div class="wb-detail-section"><h3>关联任务</h3>${tasks.length ? tasks.map(task => `<div class="wb-runline" role="button" tabindex="0" data-task-jump="${escapeHtml(task.id)}"><span>${escapeHtml(task.title)}</span><small>${escapeHtml(STATUS_LABEL[task.status] ?? task.status)}</small></div>`).join('') : '<p class="wb-empty">还没有任务关联到这个项目</p>'}</div>
    <div class="wb-detail-section"><h3>关联资料</h3>${assets.length ? assets.map(asset => `<div class="wb-runline" role="button" tabindex="0" data-asset-jump="${escapeHtml(asset.id)}"><span>${escapeHtml(asset.title)}</span><small>${escapeHtml(EVIDENCE_LABEL[asset.evidenceStatus] ?? asset.evidenceStatus)}</small></div>`).join('') : '<p class="wb-empty">还没有资料</p>'}</div>
    <div class="wb-detail-section"><h3>项目动态</h3>${activity.length ? activity.map(event => `<div class="wb-eventline"><span>${escapeHtml(activityLabel(event.type))}</span><small>${escapeHtml(relative(event.at))}</small></div>`).join('') : '<p class="wb-empty">还没有动态</p>'}</div>`;
  box.querySelectorAll('[data-pact]').forEach(button => button.addEventListener('click', () => {
    if (button.dataset.pact === 'edit') projectForm(project);
    if (button.dataset.pact === 'asset') assetForm(null, project.id);
    if (button.dataset.pact === 'archive') archiveProject(project.id);
  }));
  box.querySelectorAll('[data-task-jump]').forEach(button => button.addEventListener('click', () => { setView('tasks'); setTimeout(() => openTask(button.dataset.taskJump), 0); }));
  box.querySelectorAll('[data-asset-jump]').forEach(button => button.addEventListener('click', () => { setView('library'); setTimeout(() => openAsset(button.dataset.assetJump), 0); }));
}
async function openProject(projectId) {
  state.projectPicked = projectId;
  renderProjectList();
  try { state.projectDetail = await api('/projects/' + encodeURIComponent(projectId)); renderProjectDetail(); }
  catch (error) { $('#wb-project-detail').innerHTML = `<p class="wb-error">${escapeHtml(errorText(error.message))}</p>`; }
}
async function archiveProject(projectId) {
  if (!window.confirm('归档这个项目？任务和资料会保留。')) return;
  try { await api('/projects/' + encodeURIComponent(projectId) + '/archive', {method:'POST', body:{}}); toast('项目已归档'); await loadProjects(); renderProjectList(); await openProject(projectId); }
  catch (error) { toast(errorText(error.message)); }
}
async function importLegacyProjects() {
  const raw = localStorage.getItem('personal-os.v1');
  if (!raw) { toast('没有找到旧版数据（personal-os.v1）'); return; }
  let data;
  try { data = JSON.parse(raw); } catch { toast('旧版数据无法解析'); return; }
  const projects = (data.projects ?? []).filter(project => project && typeof project.name === 'string' && project.name.trim())
    .map(project => ({id: project.id, name: project.name, description: project.description ?? '', area: project.area ?? 'work', archived: project.archived === true, createdAt: project.createdAt}));
  if (!projects.length) { toast('旧版数据里没有项目'); return; }
  if (!window.confirm(`导入 ${projects.length} 个旧版项目？（重复的会自动跳过）`)) return;
  try {
    const result = await api('/projects/import', {method:'POST', body:{projects}});
    toast(`已导入 ${result.imported} 个，跳过 ${result.skipped} 个`);
    await loadProjects(); renderProjectList();
    if (state.projects.length) await openProject(state.projects[0].id);
  } catch (error) { toast(errorText(error.message)); }
}

/* ── Library ───────────────────────────── */
async function loadAssets() {
  try { const result = await api('/assets'); state.assets = Array.isArray(result.assets) ? result.assets : []; }
  catch { state.assets = []; }
  renderPendingBadge();
}
function renderPendingBadge() {
  const count = state.assets.filter(asset => (asset.reviewStatus ?? 'approved') === 'pending').length;
  const badge = $('#wb-pending-assets');
  if (badge) { badge.hidden = count === 0; badge.textContent = String(count); }
  if (state.pendingCount !== undefined && count > state.pendingCount) toast(`有 ${count - state.pendingCount} 条新的待审知识资产，可在资料库审核`);
  state.pendingCount = count;
}
function renderAssetList() {
  const box = $('#wb-asset-list');
  if (!box) return;
  const filtered = state.assets.filter(asset => state.assetFilter === 'all' || (asset.reviewStatus ?? 'approved') === state.assetFilter);
  box.innerHTML = filtered.map(asset => {
    const project = state.projects.find(item => item.id === asset.projectId);
    const review = asset.reviewStatus ?? 'approved';
    return `<button class="wb-list-item ${asset.id === state.assetPicked ? 'active' : ''}" data-asset="${escapeHtml(asset.id)}" type="button">
      <strong>${escapeHtml(asset.title)}</strong>
      <small>${review === 'pending' ? '<span class="wb-chip awaiting_approval">待审</span>' : review === 'rejected' ? '<span class="wb-chip">已拒绝</span>' : ''}<span class="wb-chip">${escapeHtml(EVIDENCE_LABEL[asset.evidenceStatus] ?? asset.evidenceStatus)}</span><span>${escapeHtml(project?.name ?? '未关联项目')}</span></small>
    </button>`;
  }).join('') || '<p class="wb-empty">没有符合条件的资料</p>';
  box.querySelectorAll('[data-asset]').forEach(button => button.addEventListener('click', () => openAsset(button.dataset.asset)));
}
function assetForm(asset = null, projectId = null) {
  const box = $('#wb-asset-detail');
  const projectOptions = ['<option value="">不关联项目</option>', ...state.projects.map(project => `<option value="${escapeHtml(project.id)}" ${(asset?.projectId ?? projectId) === project.id ? 'selected' : ''}>${escapeHtml(project.name)}</option>`)].join('');
  const options = (entries, selected) => Object.entries(entries).map(([value, label]) => `<option value="${value}" ${selected === value ? 'selected' : ''}>${label}</option>`).join('');
  box.innerHTML = `<form class="wb-provider-form" id="wb-asset-form">
    <div class="wb-form-grid">
      <label class="wb-form-wide">标题<input id="wb-asset-title" maxlength="300" value="${escapeHtml(asset?.title ?? '')}" placeholder="例如：供应链成本结论"></label>
      <label>类型<select id="wb-asset-kind">${options(ASSET_KIND_LABEL, asset?.kind ?? 'doc')}</select></label>
      <label>认知阶段<select id="wb-asset-evidence">${options(EVIDENCE_LABEL, asset?.evidenceStatus ?? 'idea')}</select></label>
      <label>关联项目<select id="wb-asset-project">${projectOptions}</select></label>
      <label>来源链接（可选）<input id="wb-asset-source" maxlength="2000" value="${escapeHtml(asset?.sourceUrl ?? '')}" placeholder="https://..."></label>
      <label class="wb-form-wide">何时复用（适用场景/触发条件）<input id="wb-asset-when" maxlength="2000" value="${escapeHtml(asset?.whenToUse ?? '')}" placeholder="例如：遇到同类供应链成本评估时复用"></label>
      <label class="wb-form-wide">来源引用（逗号分隔，可选）<input id="wb-asset-refs" maxlength="2000" value="${escapeHtml((asset?.sourceRefs ?? []).join(','))}" placeholder="obsidian:02_Knowledge/Python.md, https://..."></label>
      <label class="wb-form-wide">内容<textarea id="wb-asset-body" maxlength="200000" rows="8" placeholder="支持 Markdown">${escapeHtml(asset?.body ?? '')}</textarea></label>
      <label class="wb-form-wide">标签（逗号分隔）<input id="wb-asset-tags" maxlength="400" value="${escapeHtml((asset?.tags ?? []).join(','))}"></label>
    </div>
    <div class="wb-form-actions"><button class="wb-btn primary" type="submit">保存资料</button><button class="wb-btn" type="button" id="wb-asset-cancel">取消</button><span class="wb-form-hint" id="wb-asset-hint"></span></div>
  </form>`;
  $('#wb-asset-cancel').addEventListener('click', () => asset ? openAsset(asset.id) : ($('#wb-asset-detail').innerHTML = '<p class="wb-empty">选择或新建资料</p>'));
  $('#wb-asset-form').addEventListener('submit', async event => {
    event.preventDefault();
    const payload = {
      title: $('#wb-asset-title').value, kind: $('#wb-asset-kind').value, evidenceStatus: $('#wb-asset-evidence').value,
      projectId: $('#wb-asset-project').value || null, sourceUrl: $('#wb-asset-source').value,
      whenToUse: $('#wb-asset-when').value, sourceRefs: $('#wb-asset-refs').value.split(',').map(ref => ref.trim()).filter(Boolean),
      body: $('#wb-asset-body').value, tags: $('#wb-asset-tags').value.split(',').map(tag => tag.trim()).filter(Boolean),
    };
    if (asset) payload.id = asset.id;
    try {
      const saved = await api('/assets', {method:'POST', body:{asset:payload}});
      toast(asset ? '资料已更新' : '资料已保存');
      await loadAssets(); state.assetPicked = saved.id; renderAssetList(); await openAsset(saved.id);
    } catch (error) { $('#wb-asset-hint').textContent = errorText(error.message); }
  });
}
function renderAssetDetail() {
  const asset = state.assets.find(item => item.id === state.assetPicked);
  const box = $('#wb-asset-detail');
  if (!asset) { box.innerHTML = '<p class="wb-empty">选择一份资料</p>'; return; }
  const project = state.projects.find(item => item.id === asset.projectId);
  const review = asset.reviewStatus ?? 'approved';
  box.innerHTML = `
    <div class="wb-detail-head"><div><div class="wb-eyebrow">ASSET</div><h1>${escapeHtml(asset.title)}</h1><p>${escapeHtml(ASSET_KIND_LABEL[asset.kind] ?? asset.kind)} · ${escapeHtml(project?.name ?? '未关联项目')}</p></div><span class="wb-badge">${escapeHtml(EVIDENCE_LABEL[asset.evidenceStatus] ?? asset.evidenceStatus)}</span></div>
    <div class="wb-detail-actions"><button class="wb-btn" data-aact="edit">编辑</button><button class="wb-btn" data-aact="delete">删除</button>${review === 'pending' ? '<button class="wb-btn primary" data-aact="approve">批准入库</button><button class="wb-btn" data-aact="reject">拒绝</button>' : ''}${review === 'approved' ? '<button class="wb-btn" data-aact="use">标记已复用</button>' : ''}</div>
    <div class="wb-detail-meta">
      <div class="wb-meta-cell"><span>审核</span><strong>${review === 'pending' ? '待你审核' : review === 'rejected' ? '已拒绝' : '已通过'}</strong></div>
      <div class="wb-meta-cell"><span>复用</span><strong>${Number(asset.reuseCount ?? 0)} 次${asset.lastUsedAt ? ` · ${relative(asset.lastUsedAt)}` : ''}</strong></div>
      <div class="wb-meta-cell"><span>来源</span><strong>${escapeHtml(asset.author === 'bot' ? '主协调 / 专家提议' : '人工创建')}</strong></div>
      <div class="wb-meta-cell"><span>认知阶段</span><strong>${escapeHtml(EVIDENCE_LABEL[asset.evidenceStatus] ?? asset.evidenceStatus)}</strong></div>
      <div class="wb-meta-cell"><span>关联项目</span><strong>${escapeHtml(project?.name ?? '—')}</strong></div>
      <div class="wb-meta-cell"><span>来源链接</span><strong>${asset.sourceUrl ? `<a class="wb-link" href="${escapeHtml(asset.sourceUrl)}" target="_blank" rel="noopener">打开 ↗</a>` : '—'}</strong></div>
      <div class="wb-meta-cell"><span>更新</span><strong>${escapeHtml(relative(asset.updatedAt))}</strong></div>
    </div>
    ${asset.whenToUse ? `<div class="wb-detail-section"><h3>何时复用</h3><div class="wb-body">${renderMarkdown(asset.whenToUse)}</div></div>` : ''}
    ${(asset.sourceRefs ?? []).length ? `<div class="wb-detail-section"><h3>来源引用</h3><div class="wb-provider-metrics">${asset.sourceRefs.map(ref => /^https?:/.test(ref) ? `<a class="wb-link" href="${escapeHtml(ref)}" target="_blank" rel="noopener">${escapeHtml(ref)}</a>` : `<span class="wb-badge">${escapeHtml(ref)}</span>`).join(' ')}</div></div>` : ''}
    <div class="wb-detail-section"><h3>内容</h3><div class="wb-body">${renderMarkdown(asset.body || '（空）')}</div></div>
    ${asset.tags.length ? `<div class="wb-detail-section"><h3>标签</h3><div class="wb-provider-metrics">${asset.tags.map(tag => `<span class="wb-badge">${escapeHtml(tag)}</span>`).join(' ')}</div></div>` : ''}`;
  box.querySelectorAll('[data-aact]').forEach(button => button.addEventListener('click', async () => {
    if (button.dataset.aact === 'edit') assetForm(asset);
    if (button.dataset.aact === 'approve' || button.dataset.aact === 'reject') {
      const approve = button.dataset.aact === 'approve';
      try {
        await api('/assets/' + encodeURIComponent(asset.id) + '/review', {method:'POST', body:{approve, note: approve ? 'owner approved' : 'owner rejected'}});
        toast(approve ? '已批准入库，可用于知识检索' : '已拒绝');
        await loadAssets(); renderAssetList(); await openAsset(asset.id);
      } catch (error) { toast(errorText(error.message)); }
      return;
    }
    if (button.dataset.aact === 'delete') {
      if (!window.confirm('删除这份资料？此操作不可逆。')) return;
      try { await api('/assets/' + encodeURIComponent(asset.id) + '/delete', {method:'POST', body:{}}); toast('资料已删除'); await loadAssets(); renderAssetList(); state.assetPicked = state.assets[0]?.id ?? null; renderAssetDetail(); }
      catch (error) { toast(errorText(error.message)); }
    }
    if (button.dataset.aact === 'use') {
      try { await api('/assets/' + encodeURIComponent(asset.id) + '/use', {method:'POST', body:{}}); toast('已记录一次复用'); await loadAssets(); renderAssetList(); await openAsset(asset.id); }
      catch (error) { toast(errorText(error.message)); }
    }
  }));
}
async function openAsset(assetId) {
  state.assetPicked = assetId;
  renderAssetList();
  renderAssetDetail();
}

/* ── Applications ───────────────────────── */
function renderApps() {
  const rows = [
    ['机会雷达', '外部执行', '当前由 GPT 负责；后续可接入工作台', '—'],
    ['薪酬绩效', '规划中', 'HR 业务模块，计划作为应用接入', '—'],
    ['开发执行（DSH）', '可用', '通过对话与任务账本推进开发', 'tasks'],
    ['模型线路', '运行中', '主选/备选与自动择优在设置中管理', 'settings'],
  ];
  $('#wb-apps-list').innerHTML = rows.map(([name, status, note, view]) => `
    <div class="wb-rowline"><div class="wb-rowline-main"><strong>${escapeHtml(name)}</strong><small>${escapeHtml(note)}</small></div>
    <div class="wb-rowline-meta"><span class="wb-chip">${escapeHtml(status)}</span>${view !== '—' ? `<button class="wb-link" type="button" data-app-view="${view}">打开 →</button>` : ''}</div></div>`).join('');
  document.querySelectorAll('[data-app-view]').forEach(button => button.addEventListener('click', () => setView(button.dataset.appView)));
}

/* ── Legacy data ───────────────────────── */
function legacyLocalData() {
  const raw = localStorage.getItem('personal-os.v1');
  if (!raw) return null;
  try { const parsed = JSON.parse(raw); return parsed?.app === 'personal-os' && parsed.data ? parsed.data : parsed; }
  catch { return null; }
}
function setLegacyStatus(text, ok = true) {
  const box = $('#wb-legacy-status');
  if (!box) return;
  box.textContent = text;
  box.style.color = ok ? 'var(--muted)' : 'var(--bad)';
}
function exportLegacyData() {
  const data = legacyLocalData();
  if (!data) { setLegacyStatus('没有检测到旧版数据。', false); return; }
  const blob = new Blob([JSON.stringify({app:'personal-os', exportedAt:new Date().toISOString(), data}, null, 2)], {type:'application/json'});
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url; link.download = `personal-os-legacy-${new Date().toISOString().slice(0, 10)}.json`; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  setLegacyStatus('已导出旧版数据 JSON 备份。');
}
async function importLegacyData() {
  const data = legacyLocalData();
  if (!data) { setLegacyStatus('没有检测到旧版数据。可到 /legacy.html 从备份文件迁移。', false); return; }
  const counts = ['projects','tasks','items','inbox','journals','ledger','opportunities'].map(key => `${key}:${Array.isArray(data[key]) ? data[key].length : 0}`).join(' · ');
  if (!window.confirm(`迁移旧版数据？\n${counts}\n项目进入项目中心，其余内容归档为资料。`)) return;
  try {
    const result = await api('/legacy/import', {method:'POST', body:{data}});
    const archived = Object.entries(result.archived ?? {}).map(([key, value]) => `${key}: ${value.count ?? 0}`).join(' · ');
    setLegacyStatus(`迁移完成。项目导入 ${result.projects?.imported ?? 0} 个，跳过 ${result.projects?.skipped ?? 0} 个。归档：${archived || '无'}`);
    await loadProjects(); await loadAssets(); renderProjectList(); renderAssetList();
    toast('旧版数据已迁移');
  } catch (error) { setLegacyStatus('迁移失败：' + errorText(error.message), false); }
}

/* ── Settings ───────────────────────────── */
async function loadSettings() {
  await loadIntegration();
  await loadProviders();
  const mausbot = state.integration?.mausbot ?? {};
  const chief = state.bots.find(bot => bot.chief) ?? state.bots[0];
  const providerData = state.providersData;
  const activeProvider = (providerData?.providers ?? []).find(provider => provider.id === providerData?.activeId);
  $('#wb-settings-connection').innerHTML = [
    ['工作台 API', state.integration?.api?.connected ? '已连接' : '未连接'],
    ['MausBot', mausbot.connected ? `已连接 · ${mausbot.version ?? ''}` : '未连接'],
    ['执行引擎', mausbot.engineVerified ? '已验证可用' : '不可用'],
    ['工作区工具', mausbot.workspaceToolsVerified ? '已验证' : '未验证'],
    ['整体就绪', mausbot.ready ? '就绪' : (mausbot.message ?? '未就绪')],
  ].map(([label, value]) => `<div class="wb-rowline"><div class="wb-rowline-main"><strong>${escapeHtml(label)}</strong></div><div class="wb-rowline-meta">${escapeHtml(String(value))}</div></div>`).join('');
  $('#wb-settings-model').innerHTML = [
    ['主协调模型', shortModel(chief) || '—'],
    ['引擎实例', chief?.instanceId ?? '—'],
    ['路由模式', providerData?.mode === 'auto' ? '自动择优（按成功率 / 延迟 / 费用）' : '主选优先（故障自动切备选）'],
    ['当前主选', activeProvider ? `${activeProvider.name} · ${activeProvider.model}` : '未配置'],
  ].map(([label, value]) => `<div class="wb-rowline"><div class="wb-rowline-main"><strong>${escapeHtml(label)}</strong></div><div class="wb-rowline-meta">${escapeHtml(String(value))}</div></div>`).join('') + (() => {
    const modelOption = state.engineModelOptions.find(option => option.id === 'model');
    const choices = (modelOption?.options ?? []).flatMap(group => (group.options ?? []).map(item => ({value: item.value, label: `${group.name ?? group.group ?? ''} · ${item.name ?? item.value}`})));
    if (!choices.length) return '';
    return `<div class="wb-rowline"><div class="wb-rowline-main"><strong>新会话模型</strong><small>影响之后新建的 DSH 会话</small></div><div class="wb-rowline-meta"><select class="wb-select" id="wb-engine-model">${choices.map(item => `<option value="${escapeHtml(item.value)}" ${item.value === state.engineModel ? 'selected' : ''}>${escapeHtml(item.label)}</option>`).join('')}</select></div></div>`;
  })();
  renderProviders();
  $('#wb-settings-info').innerHTML = [
    ['当前界面', 'FAKE · AI 工作台'],
    ['服务地址', location.origin],
    ['旧版工作台', '已下线，数据已归档'],
    ['旧版数据页面', '/legacy.html'],
  ].map(([label, value]) => `<div class="wb-rowline"><div class="wb-rowline-main"><strong>${escapeHtml(label)}</strong></div><div class="wb-rowline-meta">${value.startsWith('/') ? `<a class="wb-link" href="${escapeHtml(value)}" target="_blank" rel="noopener">打开 ↗</a>` : escapeHtml(value)}</div></div>`).join('');
  $('#wb-legacy-info').innerHTML = [
    ['旧版界面', '已下线（保留数据导出页面）'],
    ['可迁移内容', '项目 → 项目中心；任务/收藏/收件箱/每日记录/收支账本/商业机会 → 资料库归档'],
  ].map(([label, value]) => `<div class="wb-rowline"><div class="wb-rowline-main"><strong>${escapeHtml(label)}</strong></div><div class="wb-rowline-meta">${escapeHtml(value)}</div></div>`).join('');
}

/* ── Knowledge graph ────────────────────── */
async function loadKnowledgeGraph() {
  try {
    state.graph = await api('/knowledge/graph?mode=' + encodeURIComponent(state.graphMode));
    renderKnowledgeGraph();
  } catch (error) {
    $('#wb-graph-stats').textContent = errorText(error.message);
  }
}

function graphPositions(nodes) {
  const groups = {project: [], asset: [], knowledge: [], obsidian: [], tag: []};
  for (const node of nodes) (groups[node.type] ?? groups.tag).push(node);
  const positions = new Map();
  const center = {x: 480, y: 320};
  groups.project.forEach((node, index) => positions.set(node.id, {x: center.x + (index - (groups.project.length - 1) / 2) * 120, y: center.y}));
  const ring = (items, radius, startAngle = -Math.PI / 2) => {
    items.forEach((node, index) => {
      const angle = startAngle + (Math.PI * 2 * index) / Math.max(1, items.length);
      positions.set(node.id, {x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius});
    });
  };
  ring(groups.asset, 120);
  ring(groups.knowledge, 210);
  ring(groups.obsidian, 245);
  ring(groups.tag, 320, -Math.PI / 2 + Math.PI / Math.max(8, groups.tag.length));
  return positions;
}

function renderKnowledgeGraph() {
  const graph = state.graph;
  const svg = $('#wb-graph-svg');
  if (!svg || !graph) return;
  const positions = graphPositions(graph.nodes);
  const radii = {project: 25, asset: 17, knowledge: 15, obsidian: 11, tag: 6};
  const edges = graph.edges.map(edge => {
    const a = positions.get(edge.source), b = positions.get(edge.target);
    if (!a || !b) return '';
    return `<line class="wb-graph-edge" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"/>`;
  }).join('');
  const nodes = graph.nodes.map(node => {
    const position = positions.get(node.id);
    if (!position) return '';
    const label = String(node.label ?? '').length > 16 ? String(node.label).slice(0, 15) + '…' : String(node.label ?? '');
    return `<g class="wb-graph-node ${escapeHtml(node.type)}" data-graph-node="${escapeHtml(node.id)}" transform="translate(${position.x},${position.y})">
      <title>${escapeHtml(node.label ?? '')}</title>
      <circle r="${radii[node.type] ?? 9}"></circle>
      ${node.type === 'tag' ? '' : `<text x="0" y="${(radii[node.type] ?? 9) + 13}" text-anchor="middle">${escapeHtml(label)}</text>`}
    </g>`;
  }).join('');
  svg.innerHTML = edges + nodes;
  svg.querySelectorAll('[data-graph-node]').forEach(group => group.addEventListener('click', () => {
    const node = graph.nodes.find(item => item.id === group.dataset.graphNode);
    if (node) renderGraphDetail(node);
  }));
  const vault = graph.vault ?? {};
  const modeLabel = graph.mode === 'sources' ? '来源视图' : graph.mode === 'all' ? '全部视图' : graph.mode === 'knowledge' ? '知识对象视图' : '资产视图';
  $('#wb-graph-stats').textContent = `${modeLabel} · ${graph.stats.objects ?? 0} 个知识对象 · ${graph.stats.assets} 条资产 · ${graph.stats.projects} 个项目 · ${graph.stats.notes} 篇来源笔记 · ${graph.stats.edges} 条连接${vault.name ? ` · Obsidian「${vault.name}」` : ''}`;
}

function renderGraphDetail(node) {
  const graph = state.graph;
  const box = $('#wb-graph-detail');
  if (!box) return;
  const color = {project: '项目', asset: '知识资产', obsidian: 'Obsidian 笔记', tag: '标签'}[node.type] ?? node.type;
  let html = `<div class="wb-eyebrow">${escapeHtml(color)}</div><h3 style="margin:6px 0 10px">${escapeHtml(node.label ?? '')}</h3>`;
  if (node.path) html += `<div>路径：${escapeHtml(node.path)}</div>`;
  if (node.lifecycle) html += `<div>生命周期：${escapeHtml(node.lifecycle)} · v${escapeHtml(String(node.version ?? 1))}</div>`;
  if (node.whenToUse) html += `<div>何时复用：${escapeHtml(node.whenToUse)}</div>`;
  if (node.reuseCount !== undefined) html += `<div>复用次数：${Number(node.reuseCount) || 0}</div>`;
  if (node.sourceRefs?.length) html += `<div>来源引用：${node.sourceRefs.map(item => escapeHtml(item)).join('、')}</div>`;
  if (node.tags?.length) html += `<div>标签：${node.tags.map(tag => `<span class="wb-chip">${escapeHtml(tag)}</span>`).join(' ')}</div>`;
  if (node.type === 'obsidian' && graph?.vault?.name) {
    const vault = encodeURIComponent(graph.vault.name);
    const file = encodeURIComponent(String(node.path ?? '').replace(/\.md$/i, ''));
    html += `<div style="margin-top:12px"><a href="obsidian://open?vault=${vault}&file=${file}">在 Obsidian 中打开 ↗</a></div>`;
  }
  if (node.type === 'knowledge' && graph?.vault?.name && node.path) {
    const vault = encodeURIComponent(graph.vault.name);
    const file = encodeURIComponent(String(node.path).replace(/\.md$/i, ''));
    html += `<div style="margin-top:12px"><a href="obsidian://open?vault=${vault}&file=${file}">在 Obsidian 中打开 ↗</a></div>`;
  }
  box.innerHTML = html;
}

/* ── Knowledge Center Phase 1 ───────────── */
async function loadKnowledgeCenter() {
  try {
    const [inbox, proposals, objects, radar] = await Promise.all([api('/knowledge/inbox'), api('/knowledge/proposals?status=all'), api('/knowledge/objects'), api('/knowledge/radar/cases')]);
    state.kamcInbox = Array.isArray(inbox.items) ? inbox.items : [];
    state.kamcProposals = Array.isArray(proposals.proposals) ? proposals.proposals : [];
    state.kamcObjects = Array.isArray(objects.objects) ? objects.objects : [];
    state.radarCases = Array.isArray(radar.cases) ? radar.cases : [];
    state.kamcVault = objects.vault ?? null;
    if (state.kamcItem && !state.kamcInbox.some(item => item.id === state.kamcItem.id)) state.kamcItem = null;
    if (state.kamcProposal && !state.kamcProposals.some(item => item.id === state.kamcProposal.id)) state.kamcProposal = null;
    if (state.kamcObject && !state.kamcObjects.some(item => item.id === state.kamcObject.id)) state.kamcObject = null;
    renderKCInbox();
    renderKCProposals();
    renderKCObjects();
    renderKCRadar();
  } catch (error) { $('#wb-kc-hint').textContent = errorText(error.message); }
}

function renderKCInbox() {
  const box = $('#wb-kc-items');
  if (!box) return;
  box.innerHTML = state.kamcInbox.map(item => `<button class="wb-list-item ${state.kamcItem?.id === item.id ? 'active' : ''}" data-kc-item="${escapeHtml(item.id)}" type="button">
    <strong>${escapeHtml(item.title)}</strong>
    <small><span class="wb-chip">${escapeHtml(item.sourceType)}</span><span>${escapeHtml(item.status)}</span><span>${escapeHtml(relative(item.createdAt))}</span></small>
  </button>`).join('') || '<p class="wb-empty">收件箱为空。所有材料先进入这里。</p>';
  box.querySelectorAll('[data-kc-item]').forEach(button => button.addEventListener('click', () => { state.kamcItem = state.kamcInbox.find(item => item.id === button.dataset.kcItem) ?? null; renderKCInbox(); renderKCDetail(); }));
  $('#wb-kc-item-detail').innerHTML = state.kamcItem ? '' : '<p class="wb-empty">选择一条材料。</p>';
  if (state.kamcItem) renderKCDetail();
}

function renderKCDetail() {
  const item = state.kamcItem;
  const box = $('#wb-kc-item-detail');
  if (!item) { box.innerHTML = '<p class="wb-empty">选择一条材料。</p>'; return; }
  const proposals = state.kamcProposals.filter(proposal => proposal.inboxId === item.id);
  box.innerHTML = `<div class="wb-kc-item">
    <div class="wb-detail-head"><div><div class="wb-eyebrow">INBOX MATERIAL</div><h2>${escapeHtml(item.title)}</h2><p>${escapeHtml(item.sourceType)} · ${escapeHtml(item.status)}${item.sourceUrl ? ` · <a class="wb-link" href="${escapeHtml(item.sourceUrl)}" target="_blank" rel="noopener">原始来源 ↗</a>` : ''}</p></div></div>
    <div class="wb-meta">采集 ${escapeHtml(relative(item.createdAt))}${item.publishedAt ? ` · 发布 ${escapeHtml(item.publishedAt)}` : ''}${item.locale ? ` · ${escapeHtml(item.locale)}` : ''} · hash ${escapeHtml(String(item.contentHash).slice(0, 12))}…</div>
    <div class="wb-section-head"><h3>原始内容</h3></div><div class="wb-kc-raw">${escapeHtml(item.rawContent)}</div>
    <div class="wb-detail-actions" style="margin-top:12px"><button class="wb-btn primary" data-kc-analyze="${escapeHtml(item.id)}" type="button">AI 分析并生成提案</button><span class="wb-form-hint">只生成提案；不会写 Obsidian。</span></div>
    ${proposals.length ? `<div class="wb-section-head"><h3>已有提案</h3></div>${proposals.map(proposal => `<div class="wb-rowline"><div class="wb-rowline-main"><strong>${escapeHtml(proposal.action)} · ${escapeHtml(proposal.title)}</strong><div class="wb-rowline-meta">${escapeHtml(proposal.status)} · 置信度 ${Math.round(proposal.confidence * 100)}%</div></div></div>`).join('')}` : ''}
  </div>`;
  box.querySelector('[data-kc-analyze]')?.addEventListener('click', async () => {
    const button = box.querySelector('[data-kc-analyze]');
    button.disabled = true; button.textContent = 'AI 分析中…';
    try {
      await api('/knowledge/inbox/' + encodeURIComponent(item.id) + '/analyze', {method: 'POST', body: {}});
      await loadKnowledgeCenter();
      state.kamcProposal = state.kamcProposals.find(proposal => proposal.inboxId === item.id) ?? null;
      renderKCProposals();
      toast('提案已生成，等待你审核');
    } catch (error) { toast(errorText(error.message)); button.disabled = false; button.textContent = 'AI 分析并生成提案'; }
  });
}

function renderKCObjects() {
  const box = $('#wb-kc-object-list');
  if (!box) return;
  box.innerHTML = state.kamcObjects.map(object => `<button class="wb-list-item ${state.kamcObject?.id === object.id ? 'active' : ''}" data-kc-object="${escapeHtml(object.id)}" type="button">
    <strong>${escapeHtml(object.title)}</strong>
    <small><span class="wb-chip">${escapeHtml(object.lifecycle)}</span><span>v${escapeHtml(String(object.version))}</span><span>${escapeHtml(object.status)}</span></small>
  </button>`).join('') || '<p class="wb-empty">还没有正式知识对象。先在审核中心执行写入。</p>';
  box.querySelectorAll('[data-kc-object]').forEach(button => button.addEventListener('click', () => openKCObject(button.dataset.kcObject)));
  if (state.kamcObject) renderKCObjectDetail();
}

async function openKCObject(id) {
  try {
    const result = await api('/knowledge/objects/' + encodeURIComponent(id));
    state.kamcObject = {...result.object, links: result.links ?? [], versions: result.versions ?? [], vault: result.vault};
    renderKCObjects();
    renderKCObjectDetail();
  } catch (error) { toast(errorText(error.message)); }
}

function renderKCObjectDetail() {
  const box = $('#wb-kc-object-detail');
  const object = state.kamcObject;
  if (!object) { box.innerHTML = '<p class="wb-empty">选择一个知识对象。</p>'; return; }
  const vault = object.vault ?? state.kamcVault;
  const obsidian = vault?.name && object.path ? `obsidian://open?vault=${encodeURIComponent(vault.name)}&file=${encodeURIComponent(object.path.replace(/\.md$/i, ''))}` : null;
  box.innerHTML = `<div class="wb-kc-item">
    <div class="wb-detail-head"><div><div class="wb-eyebrow">KNOWLEDGE OBJECT · v${escapeHtml(String(object.version))}</div><h2>${escapeHtml(object.title)}</h2><p>${escapeHtml(object.type)} · ${escapeHtml(object.lifecycle)} · ${escapeHtml(object.status)}</p></div></div>
    <div class="wb-detail-meta"><div class="wb-meta-cell"><span>路径</span><strong>${escapeHtml(object.path)}</strong></div><div class="wb-meta-cell"><span>置信度</span><strong>${Math.round((object.confidence ?? 0) * 100)}%</strong></div><div class="wb-meta-cell"><span>来源</span><strong>${(object.sourceIds ?? []).length} 条</strong></div><div class="wb-meta-cell"><span>关系</span><strong>${(object.links ?? []).length} 条</strong></div></div>
    ${obsidian ? `<div class="wb-detail-actions"><a class="wb-btn" href="${escapeHtml(obsidian)}" target="_blank" rel="noopener">在 Obsidian 中打开 ↗</a></div>` : ''}
    ${(object.links ?? []).length ? `<div class="wb-detail-section"><h3>关系</h3>${object.links.map(link => `<div class="wb-rowline"><div class="wb-rowline-main"><strong>${escapeHtml(link.relation)}</strong><div class="wb-rowline-meta">${escapeHtml(link.fromId === object.id ? '→ ' + link.toId : link.fromId + ' →')}</div></div></div>`).join('')}</div>` : ''}
    ${(object.versions ?? []).length ? `<div class="wb-detail-section"><h3>版本</h3>${object.versions.map(version => `<div class="wb-rowline"><div class="wb-rowline-main"><strong>v${escapeHtml(String(version.version))}</strong><div class="wb-rowline-meta">${escapeHtml(version.changedBy)} · ${escapeHtml(relative(version.createdAt))}</div></div></div>`).join('')}</div>` : ''}
    <div class="wb-detail-actions"><button class="wb-btn" data-kc-object-use="${escapeHtml(object.id)}" type="button">标记已复用 · ${Number(object.reuseCount ?? 0)} 次</button></div>
  </div>`;
  box.querySelector('[data-kc-object-use]')?.addEventListener('click', async () => {
    try {
      const result = await api('/knowledge/objects/' + encodeURIComponent(object.id) + '/use', {method: 'POST', body: {}});
      state.kamcObject = {...state.kamcObject, ...result.object};
      renderKCObjectDetail();
      toast('已记录一次知识复用');
    } catch (error) { toast(errorText(error.message)); }
  });
}

function renderKCRadar() {
  const box = $('#wb-kc-radar-list');
  if (!box) return;
  box.innerHTML = state.radarCases.map(item => `<div class="wb-kc-item">
    <div class="wb-rowline-main"><strong>${escapeHtml(item.title)}</strong><div class="wb-rowline-meta">${escapeHtml(item.caseId)} · v${escapeHtml(String(item.revision))}${item.sourceUrl ? ` · <a class="wb-link" href="${escapeHtml(item.sourceUrl)}" target="_blank" rel="noopener">来源 ↗</a>` : ''}</div></div>
    <div class="wb-provider-metrics">${item.facts?.length ? `<span class="wb-badge">事实 ${item.facts.length}</span>` : ''}${item.inferences?.length ? `<span class="wb-badge">推断 ${item.inferences.length}</span>` : ''}${item.hypotheses?.length ? `<span class="wb-badge">假设 ${item.hypotheses.length}</span>` : ''}</div>
    ${item.facts?.length ? `<div class="wb-kc-fact">${item.facts.map(fact => escapeHtml(fact.text)).join('<br>')}</div>` : ''}
    ${item.inferences?.length ? `<div class="wb-kc-inference">${item.inferences.map(inference => escapeHtml(inference.text)).join('<br>')}</div>` : ''}
    ${item.hypotheses?.length ? `<div class="wb-kc-hypothesis">${item.hypotheses.map(hypothesis => escapeHtml(hypothesis.text)).join('<br>')}</div>` : ''}
  </div>`).join('') || '<p class="wb-empty">还没有商业案例。每个案例需要 case_id 和来源 URL。</p>';
}

async function runKCSearch() {
  const query = $('#wb-kc-search-input')?.value?.trim();
  if (!query) return;
  try {
    const result = await api('/knowledge/objects/search?q=' + encodeURIComponent(query));
    state.kcSearchResults = result.objects ?? [];
    const box = $('#wb-kc-search-results');
    box.innerHTML = state.kcSearchResults.map(object => `<button class="wb-list-item" data-kc-search-object="${escapeHtml(object.id)}" type="button"><strong>${escapeHtml(object.title)}</strong><small><span class="wb-chip">${escapeHtml(object.lifecycle)}</span><span>v${escapeHtml(String(object.version))}</span><span>复用 ${Number(object.reuseCount ?? 0)} 次</span></small></button>`).join('') || '<p class="wb-empty">没有匹配的 active 知识对象。</p>';
    box.querySelectorAll('[data-kc-search-object]').forEach(button => button.addEventListener('click', () => {
      document.querySelector('[data-kc-tab="objects"]').click();
      openKCObject(button.dataset.kcSearchObject);
    }));
  } catch (error) { toast(errorText(error.message)); }
}

function renderKCProposals() {
  const box = $('#wb-kc-proposals');
  if (!box) return;
  const pending = state.kamcProposals.filter(proposal => ['pending', 'approved', 'conflict'].includes(proposal.status));
  box.innerHTML = pending.map(proposal => `<button class="wb-list-item ${state.kamcProposal?.id === proposal.id ? 'active' : ''}" data-kc-proposal="${escapeHtml(proposal.id)}" type="button">
    <strong>${escapeHtml(proposal.title)}</strong>
    <small><span class="wb-chip">${escapeHtml(proposal.action)}</span><span>${escapeHtml(proposal.status)}</span><span>${Math.round(proposal.confidence * 100)}%</span></small>
  </button>`).join('') || '<p class="wb-empty">没有待处理提案。先到收件箱分析材料。</p>';
  box.querySelectorAll('[data-kc-proposal]').forEach(button => button.addEventListener('click', () => { state.kamcProposal = state.kamcProposals.find(proposal => proposal.id === button.dataset.kcProposal) ?? null; renderKCProposals(); renderKCProposalDetail(); }));
  if (state.kamcProposal) renderKCProposalDetail();
}

function renderKCProposalDetail() {
  const box = $('#wb-kc-proposal-detail');
  const proposal = state.kamcProposal;
  if (!proposal) { box.innerHTML = '<p class="wb-empty">选择一条提案。</p>'; return; }
  const item = state.kamcInbox.find(candidate => candidate.id === proposal.inboxId);
  box.innerHTML = `<div class="wb-kc-item">
    <div class="wb-detail-head"><div><div class="wb-eyebrow">PROPOSAL · ${escapeHtml(proposal.status)}</div><h2>${escapeHtml(proposal.title)}</h2><p>${escapeHtml(proposal.action)} · 置信度 ${Math.round(proposal.confidence * 100)}%</p></div></div>
    <div class="wb-detail-meta"><div class="wb-meta-cell"><span>来源材料</span><strong>${escapeHtml(item?.title ?? proposal.inboxId)}</strong></div><div class="wb-meta-cell"><span>目标</span><strong>${escapeHtml(proposal.targetKind ?? '新建')} ${escapeHtml(proposal.targetId ?? '')}</strong></div></div>
    <div class="wb-detail-section"><h3>AI 理解</h3><div class="wb-body">${renderMarkdown(proposal.summary || '')}</div></div>
    <div class="wb-detail-section"><h3>处理理由</h3><div class="wb-body">${renderMarkdown(proposal.reason || '')}</div></div>
    <div class="wb-detail-section"><h3>修改前后</h3><div class="wb-kc-diff"><div><strong>已有内容</strong><br>${escapeHtml(proposal.beforeExcerpt || '（无）')}</div><div><strong>拟处理内容</strong><br>${escapeHtml(proposal.afterExcerpt || '（无）')}</div></div></div>
    ${proposal.relations?.length ? `<div class="wb-detail-section"><h3>关系建议</h3><div class="wb-provider-metrics">${proposal.relations.map(relation => `<span class="wb-badge">${escapeHtml(relation.type ?? 'related_to')} · ${escapeHtml(relation.title ?? relation.path ?? '')}</span>`).join(' ')}</div></div>` : ''}
    <div class="wb-detail-actions">${proposal.status === 'pending' ? '<button class="wb-btn primary" data-kc-decision="approve" type="button">批准提案</button><button class="wb-btn" data-kc-edit type="button">修改提案</button><button class="wb-btn" data-kc-decision="reject" type="button">拒绝</button><button class="wb-btn" data-kc-decision="defer" type="button">暂缓</button>' : proposal.status === 'approved' ? '<button class="wb-btn primary" data-kc-apply type="button">执行写入 Obsidian</button>' : proposal.status === 'conflict' ? '<span class="wb-badge">文件已被人工修改，需重新审核</span>' : '<span class="wb-badge">提案已处理</span>'}<span class="wb-form-hint">只有 approved 提案可写入；写入前会备份并校验 hash。</span></div>
    <div class="wb-provider-form" id="wb-kc-edit-form" hidden>
      <div class="wb-form-grid">
        <label>建议动作<select id="wb-kc-edit-action">${['create','update','merge','link','project','log','retro','resource','defer'].map(action => `<option value="${action}" ${proposal.action === action ? 'selected' : ''}>${action}</option>`).join('')}</select></label>
        <label>标题<input id="wb-kc-edit-title" maxlength="300" value="${escapeHtml(proposal.title)}"></label>
        <label class="wb-form-wide">摘要<textarea id="wb-kc-edit-summary" rows="3">${escapeHtml(proposal.summary)}</textarea></label>
        <label class="wb-form-wide">处理理由<textarea id="wb-kc-edit-reason" rows="4">${escapeHtml(proposal.reason)}</textarea></label>
        <label class="wb-form-wide">拟处理内容<textarea id="wb-kc-edit-after" rows="4">${escapeHtml(proposal.afterExcerpt)}</textarea></label>
      </div>
      <div class="wb-form-actions"><button class="wb-btn primary" data-kc-edit-save type="button">保存修改</button><button class="wb-btn" data-kc-edit-cancel type="button">取消</button></div>
    </div>
  </div>`;
  box.querySelectorAll('[data-kc-decision]').forEach(button => button.addEventListener('click', async () => {
    try {
      await api('/knowledge/proposals/' + encodeURIComponent(proposal.id) + '/review', {method: 'POST', body: {decision: button.dataset.kcDecision}});
      toast(button.dataset.kcDecision === 'approve' ? '提案已批准（尚未写入 Obsidian）' : '提案状态已更新');
      state.kamcProposal = null;
      await loadKnowledgeCenter();
      renderKCProposalDetail();
    } catch (error) { toast(errorText(error.message)); }
  }));
  box.querySelector('[data-kc-edit]')?.addEventListener('click', () => { $('#wb-kc-edit-form').hidden = false; });
  box.querySelector('[data-kc-apply]')?.addEventListener('click', async () => {
    try {
      const result = await api('/knowledge/proposals/' + encodeURIComponent(proposal.id) + '/apply', {method: 'POST', body: {}});
      toast(`已写入 Obsidian：${result.path}（v${result.version}）`);
      state.kamcProposal = null;
      await loadKnowledgeCenter();
      renderKCProposalDetail();
    } catch (error) { toast(errorText(error.message)); }
  });
  box.querySelector('[data-kc-edit-cancel]')?.addEventListener('click', () => { $('#wb-kc-edit-form').hidden = true; });
  box.querySelector('[data-kc-edit-save]')?.addEventListener('click', async () => {
    try {
      await api('/knowledge/proposals/' + encodeURIComponent(proposal.id) + '/edit', {method: 'POST', body: {patch: {
        action: $('#wb-kc-edit-action').value, title: $('#wb-kc-edit-title').value,
        summary: $('#wb-kc-edit-summary').value, reason: $('#wb-kc-edit-reason').value,
        afterExcerpt: $('#wb-kc-edit-after').value,
      }}});
      toast('提案已修改，仍未写入');
      state.kamcProposal = null;
      await loadKnowledgeCenter();
      renderKCProposalDetail();
    } catch (error) { toast(errorText(error.message)); }
  });
}

/* ── Local references / document viewer ───── */
async function openLocalFile(path) {
  const overlay = $('#wb-file-viewer');
  const content = $('#wb-file-content');
  if (!overlay || !path) return;
  $('#wb-file-path').textContent = path;
  content.innerHTML = '<p class="wb-empty">读取中…</p>';
  overlay.hidden = false;
  try {
    const result = await api('/files/read?path=' + encodeURIComponent(path));
    content.innerHTML = renderMarkdown(result.content ?? '');
    content.scrollTop = 0;
  } catch (error) { content.innerHTML = `<p class="wb-error">${escapeHtml(errorText(error.message))}</p>`; }
}

function closeLocalFile() {
  const overlay = $('#wb-file-viewer');
  if (overlay) overlay.hidden = true;
}

async function jumpToAssetRef(ref) {
  const prefix = String(ref).replace(/(?:…|\.\.\.)$/, '');
  if (!state.assets.length) await loadAssets();
  let asset = state.assets.find(item => item.id === prefix || item.id.startsWith(prefix));
  if (!asset) { await loadAssets(); asset = state.assets.find(item => item.id === prefix || item.id.startsWith(prefix)); }
  if (!asset) { toast('没有找到对应资料，可能已归档'); return; }
  setView('library');
  setTimeout(() => openAsset(asset.id), 0);
}

async function jumpToTaskRef(ref) {
  const prefix = String(ref).replace(/(?:…|\.\.\.)$/, '');
  if (!state.tasks.length) await loadTasks();
  let task = state.tasks.find(item => item.id === prefix || item.id.startsWith(prefix));
  if (!task) { await loadTasks(); task = state.tasks.find(item => item.id === prefix || item.id.startsWith(prefix)); }
  if (!task) { toast('没有找到对应任务，可能未同步'); return; }
  setView('tasks');
  setTimeout(() => openTask(task.id), 0);
}

async function jumpToKnowledgeRef(ref) {
  const prefix = String(ref).replace(/(?:…|\.\.\.)$/, '');
  if (!state.kamcObjects.length) await loadKnowledgeCenter();
  const object = state.kamcObjects.find(item => item.id === prefix || item.id.startsWith(prefix));
  if (!object) { toast('没有找到对应知识对象'); return; }
  setView('kamc');
  setTimeout(() => openKCObject(object.id), 0);
}

/* ── Development workstream ───────────────── */
async function loadWorkstream() {
  try {
    state.workstream = await api('/workstream');
    renderWorkstream();
  } catch (error) { $('#wb-ws-objective').textContent = errorText(error.message); }
}

const WS_LABEL = {pending: '待开始', in_progress: '进行中', blocked: '阻塞', done: '已完成', paused: '暂停'};
function renderWorkstream() {
  const data = state.workstream;
  if (!data) return;
  $('#wb-ws-title').textContent = data.title;
  $('#wb-ws-objective').textContent = data.objective;
  const stats = data.stats ?? {};
  $('#wb-ws-stats').innerHTML = [
    ['总项', stats.total ?? 0], ['已完成', stats.done ?? 0], ['进行中', stats.active ?? 0], ['阻塞', stats.blocked ?? 0],
  ].map(([label, value]) => `<div class="wb-stat"><div class="wb-stat-label">${label}</div><div class="wb-stat-value">${value}</div></div>`).join('');
  $('#wb-ws-items').innerHTML = (data.items ?? []).map(item => `<div class="wb-kc-item">
    <div class="wb-rowline" style="border:0;padding:0">
      <div class="wb-rowline-main"><strong>${escapeHtml(item.code)} · ${escapeHtml(item.title)}</strong><div class="wb-rowline-meta">${item.kind === 'bug' ? '<span class="wb-chip">bug</span>' : ''}<span>${escapeHtml(WS_LABEL[item.status] ?? item.status)}</span></div></div>
      <select class="wb-select" data-ws-status="${escapeHtml(item.id)}">${Object.entries(WS_LABEL).map(([value, label]) => `<option value="${value}" ${item.status === value ? 'selected' : ''}>${label}</option>`).join('')}</select>
    </div>
    ${item.nextAction ? `<div class="wb-form-hint" style="padding:6px 0">下一步：${escapeHtml(item.nextAction)}</div>` : ''}
    ${item.blocker ? `<div class="wb-form-hint" style="padding:4px 0;color:#e3c07b">阻塞：${escapeHtml(item.blocker)}</div>` : ''}
    ${item.evidence ? `<div class="wb-form-hint" style="padding:4px 0;color:#8a8f9c">证据：${escapeHtml(item.evidence)}</div>` : ''}
  </div>`).join('') || '<p class="wb-empty">工作流为空</p>';
  $('#wb-ws-items').querySelectorAll('[data-ws-status]').forEach(select => select.addEventListener('change', async () => {
    try {
      await api('/workstream/items/' + encodeURIComponent(select.dataset.wsStatus), {method: 'POST', body: {patch: {status: select.value}}});
      await loadWorkstream();
      toast('工作流状态已更新');
    } catch (error) { toast(errorText(error.message)); }
  }));
}

/* ── Bot group chat ─────────────────────── */
function renderGroupPicker() {
  const box = $('#wb-group-members');
  if (!box) return;
  const bots = (state.bots ?? []).filter(bot => bot.id !== 'engine-02' && bot.hidden !== true);
  box.innerHTML = bots.map(bot => `<label class="wb-group-member"><input type="checkbox" value="${escapeHtml(bot.id)}" data-group-member>${escapeHtml(bot.name)}</label>`).join('') || '<span class="wb-form-hint">先连接 MausBot 名册</span>';
}

async function loadGroups() {
  renderGroupPicker();
  try {
    const result = await api('/groups');
    state.groups = Array.isArray(result.groups) ? result.groups : [];
    renderGroupList();
    if (!state.groupId && state.groups.length) await selectGroup(state.groups[0].id);
    else if (state.groupId) await refreshGroup();
  } catch (error) { $('#wb-group-hint').textContent = errorText(error.message); }
}

function renderGroupList() {
  const box = $('#wb-group-list');
  if (!box) return;
  box.innerHTML = state.groups.map(group => `<button class="wb-list-item ${state.groupId === group.id ? 'active' : ''}" data-group-id="${escapeHtml(group.id)}" type="button"><strong>${escapeHtml(group.name)}</strong><small><span class="wb-chip">${group.memberIds.length} 位成员</span><span>${escapeHtml(relative(group.updatedAt))}</span></small></button>`).join('') || '<p class="wb-empty">还没有群聊。</p>';
  box.querySelectorAll('[data-group-id]').forEach(button => button.addEventListener('click', () => selectGroup(button.dataset.groupId)));
}

function renderGroupThread() {
  const box = $('#wb-group-thread');
  if (!box) return;
  box.innerHTML = state.groupMessages.map(message => {
    if (message.role === 'system') return `<div class="wb-group-msg system">${escapeHtml(message.text)}</div>`;
    return `<div class="wb-group-msg ${message.role === 'user' ? 'user' : ''}"><div class="wb-group-author">${escapeHtml(message.role === 'user' ? '你' : message.botName || 'Bot')}</div><div class="wb-body">${renderMarkdown(message.text)}</div></div>`;
  }).join('') || '<p class="wb-empty">还没有消息。</p>';
  box.scrollTop = box.scrollHeight;
  $('#wb-group-run').textContent = state.groupRun?.status === 'running' ? '成员回复中…' : state.groupRun?.status === 'failed' ? `失败：${state.groupRun.error}` : state.groupRun?.status === 'completed' ? '本轮完成' : '';
}

async function refreshGroup() {
  if (!state.groupId) return;
  const result = await api('/groups/' + encodeURIComponent(state.groupId));
  state.groupMessages = result.messages ?? [];
  state.groupRun = result.run ?? null;
  renderGroupThread();
  renderGroupList();
  clearTimeout(state.groupTimer);
  if (state.groupRun?.status === 'running') state.groupTimer = setTimeout(() => { refreshGroup().catch(() => {}); }, 2000);
}

async function selectGroup(groupId) {
  state.groupId = groupId;
  await refreshGroup();
}

async function createGroup() {
  const name = $('#wb-group-name').value.trim();
  const memberIds = [...document.querySelectorAll('[data-group-member]:checked')].map(input => input.value);
  if (!name) { $('#wb-group-hint').textContent = '请填写群聊名称。'; return; }
  if (memberIds.length < 2 || memberIds.length > 6) { $('#wb-group-hint').textContent = '请选择 2–6 位成员。'; return; }
  try {
    const result = await api('/groups', {method: 'POST', body: {name, memberIds}});
    $('#wb-group-name').value = '';
    document.querySelectorAll('[data-group-member]').forEach(input => { input.checked = false; });
    $('#wb-group-hint').textContent = '群聊已创建。';
    await loadGroups();
    await selectGroup(result.group.id);
    toast('群聊已创建');
  } catch (error) { $('#wb-group-hint').textContent = errorText(error.message); }
}

async function sendGroupMessage() {
  if (!state.groupId) { toast('先创建或选择一个群聊'); return; }
  const input = $('#wb-group-input');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  try {
    await api('/groups/' + encodeURIComponent(state.groupId) + '/send', {method: 'POST', body: {text}});
    state.groupRun = {status: 'running'};
    await refreshGroup();
  } catch (error) { toast(errorText(error.message)); input.value = text; }
}

/* ── AI team orchestration ───────────────── */
async function loadTeamRuns() {
  try {
    renderTeamModelOptions();
    const result = await api('/orchestrator/runs');
    state.teamRuns = Array.isArray(result.runs) ? result.runs : [];
    if (!state.teamRun || !state.teamRuns.some(run => run.id === state.teamRun.id)) state.teamRun = state.teamRuns[0] ?? null;
    else state.teamRun = state.teamRuns.find(run => run.id === state.teamRun.id) ?? state.teamRun;
    renderTeam();
  } catch (error) {
    $('#wb-team-hint').textContent = errorText(error.message);
  }
}

async function startTeamRun() {
  if (state.teamBusy) return;
  const goal = $('#wb-team-goal').value.trim();
  if (!goal) { toast('先写一个目标'); return; }
  const model = $('#wb-team-model')?.value || null;
  state.teamBusy = true;
  $('#wb-team-start').disabled = true;
  $('#wb-team-hint').textContent = '02 正在规划任务并创建专家…';
  try {
    const run = await api('/orchestrator/runs', {method: 'POST', body: {goal, ...(model ? {model} : {})}});
    state.teamRun = run;
    $('#wb-team-goal').value = '';
    $('#wb-team-hint').textContent = '已启动：02 正在规划/执行，下面会显示任务状态。';
    await loadTeamRuns();
  } catch (error) {
    $('#wb-team-hint').textContent = errorText(error.message);
  } finally {
    state.teamBusy = false;
    $('#wb-team-start').disabled = false;
  }
}

function renderTeamModelOptions() {
  const select = $('#wb-team-model');
  if (!select) return;
  const modelOption = state.engineModelOptions.find(option => option.id === 'model');
  const choices = (modelOption?.options ?? []).flatMap(group => (group.options ?? []).map(item => ({value: item.value, label: `${group.name ?? group.group ?? ''} · ${item.name ?? item.value}`})));
  select.innerHTML = `<option value="">默认模型</option>${choices.map(item => `<option value="${escapeHtml(item.value)}">${escapeHtml(item.label)}</option>`).join('')}`;
}

function renderTeam() {
  const runsBox = $('#wb-team-runs');
  if (!runsBox) return;
  runsBox.innerHTML = state.teamRuns.map(run => `
    <button class="wb-session ${state.teamRun?.id === run.id ? 'active' : ''}" data-team-run="${escapeHtml(run.id)}" type="button" style="width:100%;text-align:left">
      <strong>${escapeHtml(run.goal.slice(0, 60))}</strong>
      <small>${escapeHtml(run.status)} · ${relative(run.createdAt)} · ${(run.tasks ?? []).length} 任务${run.model ? ' · 自定义模型' : ''}</small>
    </button>`).join('') || '<p class="wb-empty">还没有团队任务。</p>';
  runsBox.querySelectorAll('[data-team-run]').forEach(button => button.addEventListener('click', () => {
    state.teamRun = state.teamRuns.find(run => run.id === button.dataset.teamRun) ?? null;
    renderTeam();
  }));

  const box = $('#wb-team-detail');
  const run = state.teamRun;
  if (!run) { box.innerHTML = '<p class="wb-empty">还没有团队任务。</p>'; return; }
  const tasks = (run.tasks ?? []).map(task => `
    <div class="wb-rowline">
      <div class="wb-rowline-main"><strong>#${task.seq} ${escapeHtml(task.title)}</strong><div class="wb-rowline-meta">${escapeHtml(task.role)} · ${escapeHtml(task.botId ?? '未分配')} · ${escapeHtml(task.status)}</div></div>
      <div class="wb-rowline-meta">${task.result ? escapeHtml(task.result.slice(0, 160)) : escapeHtml(task.error ?? '')}</div>
    </div>`).join('') || '<p class="wb-empty">没有任务。</p>';
  box.innerHTML = `<div class="wb-rowline"><div class="wb-rowline-main"><strong>${escapeHtml(run.status)}</strong><div class="wb-rowline-meta">${escapeHtml(run.goal.slice(0, 240))}</div></div><div class="wb-rowline-meta">${escapeHtml(relative(run.updatedAt))}${run.model ? ` · ${escapeHtml(run.model)}` : ''}</div></div>
    <div class="wb-section-head"><h2>任务</h2></div>${tasks}
    ${run.summary ? `<div class="wb-section-head"><h2>02 汇总</h2></div><div class="wb-asset-body">${renderMarkdown(run.summary)}</div>` : ''}`;
}

function scheduleChatPoll(delay) {
  clearTimeout(state.pollTimer);
  state.pollTimer = setTimeout(async () => {
    if (!document.hidden && state.view === 'chat') {
      computeTyping(); renderTyping(); execChip();
      await loadConversation();
      if (state.taskId) loadChatTask();
      loadAssets();
      const stalled = computeStalled(state.messages, state.pendingCard, state.exec);
      if (stalled !== state.stalled) { state.stalled = stalled; if (state.view === 'chat') renderThread(true); }
      scheduleChatPoll(state.typing ? 1500 : 2500);
    } else {
      scheduleChatPoll(2500);
    }
  }, delay);
}
function scheduleSlow() {
  clearInterval(state.slowTimer);
  state.slowTimer = setInterval(async () => {
    if (document.hidden || state.view === 'chat') return;
    if (state.view === 'tasks') { await loadTasks(); renderTaskList(); renderSide(); }
    if (state.view === 'experts') { await loadExperts(); renderExpertList(); renderSide(); }
    if (state.view === 'projects') { await loadProjects(); renderProjectList(); if (state.projectPicked) await openProject(state.projectPicked); }
    if (state.view === 'library') { await loadAssets(); renderAssetList(); if (state.assetPicked) renderAssetDetail(); }
    if (state.view === 'overview') { await loadTasks(); await loadExperts(); await loadActivity(); renderOverview(); }
    if (state.view === 'team') await loadTeamRuns();
    if (state.view === 'settings') await loadSettings();
  }, 6000);
}

function mountDesktopChrome() {
  if (!window.fakeDesktop) return;
  document.body.classList.add('desktop-shell');
  const actions = $('#wb-top-actions');
  if (!actions || document.querySelector('.wb-window-controls')) return;
  const controls = document.createElement('div');
  controls.className = 'wb-window-controls';
  controls.innerHTML = '<button class="wb-winbtn" type="button" data-win="min" title="最小化">–</button><button class="wb-winbtn" type="button" data-win="max" title="最大化">□</button><button class="wb-winbtn close" type="button" data-win="close" title="关闭">✕</button>';
  actions.prepend(controls);
  controls.querySelector('[data-win="min"]').addEventListener('click', () => window.fakeDesktop.minimize());
  controls.querySelector('[data-win="max"]').addEventListener('click', () => window.fakeDesktop.toggleMaximize());
  controls.querySelector('[data-win="close"]').addEventListener('click', () => window.fakeDesktop.close());
  const titlebar = document.querySelector('.wb-top');
  if (titlebar) {
    titlebar.addEventListener('mousedown', event => {
      if (event.button !== 0 || event.target.closest('button,select,a,input,textarea,[contenteditable]')) return;
      event.preventDefault();
      window.fakeDesktop.startDrag();
    });
  }
  window.addEventListener('mouseup', () => window.fakeDesktop.endDrag());
  window.addEventListener('blur', () => window.fakeDesktop.endDrag());
}
function boot() {
  mountDesktopChrome();
  document.querySelectorAll('.wb-nav-item').forEach(item => item.addEventListener('click', () => setView(item.dataset.view)));
  $('#wb-form').addEventListener('submit', event => { event.preventDefault(); sendMessage(); });
  const input = $('#wb-input');
  input.addEventListener('input', autoGrow);
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); sendMessage(); }
  });
  $('#wb-new').addEventListener('click', newConversation);
  $('#wb-team-open')?.addEventListener('click', () => setView('team'));
  $('#wb-groups-open')?.addEventListener('click', () => setView('groups'));
  $('#wb-groups-refresh')?.addEventListener('click', loadGroups);
  $('#wb-group-create')?.addEventListener('click', createGroup);
  $('#wb-group-form')?.addEventListener('submit', event => { event.preventDefault(); sendGroupMessage(); });
  $('#wb-workstream-open')?.addEventListener('click', () => setView('workstream'));
  $('#wb-ws-refresh')?.addEventListener('click', loadWorkstream);
  $('#wb-ws-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    try {
      await api('/workstream/items', {method: 'POST', body: {
        code: $('#wb-ws-code').value, title: $('#wb-ws-name').value, kind: 'bug',
        nextAction: $('#wb-ws-next').value, status: 'pending',
      }});
      $('#wb-ws-form').reset();
      $('#wb-ws-hint').textContent = '已记录；修复后回到主线项。';
      await loadWorkstream();
      toast('bug 已记入工作流');
    } catch (error) { $('#wb-ws-hint').textContent = errorText(error.message); }
  });
  $('#wb-graph-open')?.addEventListener('click', () => setView('graph'));
  $('#wb-kamc-open')?.addEventListener('click', () => setView('kamc'));
  $('#wb-kc-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    const payload = {
      title: $('#wb-kc-title').value,
      sourceType: $('#wb-kc-source-type').value,
      sourceUrl: $('#wb-kc-url').value,
      publishedAt: $('#wb-kc-published').value,
      locale: $('#wb-kc-locale').textContent.trim(),
      rawContent: $('#wb-kc-content').value,
    };
    try {
      await api('/knowledge/inbox', {method: 'POST', body: payload});
      $('#wb-kc-form').reset();
      $('#wb-kc-locale').textContent = '';
      $('#wb-kc-hint').textContent = '已放入收件箱，等待分析。';
      await loadKnowledgeCenter();
      toast('材料已进入收件箱');
    } catch (error) { $('#wb-kc-hint').textContent = errorText(error.message); }
  });
  document.querySelectorAll('[data-kc-tab]').forEach(button => button.addEventListener('click', () => {
    const tab = button.dataset.kcTab;
    $('#wb-kc-inbox').hidden = tab !== 'inbox';
    $('#wb-kc-review').hidden = tab !== 'review';
    $('#wb-kc-objects').hidden = tab !== 'objects';
    $('#wb-kc-radar').hidden = tab !== 'radar';
    $('#wb-kc-search').hidden = tab !== 'search';
  }));
  document.addEventListener('click', event => {
    const file = event.target.closest('[data-open-file]');
    if (file) { event.preventDefault(); openLocalFile(file.dataset.openFile); return; }
    const asset = event.target.closest('[data-asset-ref]');
    if (asset) { event.preventDefault(); jumpToAssetRef(asset.dataset.assetRef); return; }
    const task = event.target.closest('[data-task-ref]');
    if (task) { event.preventDefault(); jumpToTaskRef(task.dataset.taskRef); return; }
    const knowledge = event.target.closest('[data-knowledge-ref]');
    if (knowledge) { event.preventDefault(); jumpToKnowledgeRef(knowledge.dataset.knowledgeRef); return; }
    if (event.target.closest('[data-file-close]')) closeLocalFile();
  });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') closeLocalFile(); });
  $('#wb-file-close')?.addEventListener('click', closeLocalFile);
  $('#wb-kc-refresh')?.addEventListener('click', loadKnowledgeCenter);
  $('#wb-kc-radar-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    const lines = id => $(id).value.split('\n').map(line => line.trim()).filter(Boolean);
    try {
      await api('/knowledge/radar/cases', {method: 'POST', body: {
        caseId: $('#wb-radar-id').value, title: $('#wb-radar-title').value, sourceUrl: $('#wb-radar-url').value,
        facts: lines('#wb-radar-facts'), inferences: lines('#wb-radar-inferences'), hypotheses: lines('#wb-radar-hypotheses'),
      }});
      $('#wb-kc-radar-form').reset();
      $('#wb-radar-hint').textContent = '案例已导入；重复 case_id/URL 会幂等返回。';
      await loadKnowledgeCenter();
      toast('商业案例已导入');
    } catch (error) { $('#wb-radar-hint').textContent = errorText(error.message); }
  });
  $('#wb-kc-search-button')?.addEventListener('click', runKCSearch);
  $('#wb-kc-search-input')?.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); runKCSearch(); } });
  document.querySelectorAll('[data-graph-mode]').forEach(button => button.addEventListener('click', async () => {
    state.graphMode = button.dataset.graphMode;
    await loadKnowledgeGraph();
  }));
  $('#wb-graph-reindex')?.addEventListener('click', async () => {
    try { await api('/knowledge/reindex', {method: 'POST', body: {}}); await loadKnowledgeGraph(); toast('知识索引已刷新'); }
    catch (error) { toast(errorText(error.message)); }
  });
  $('#wb-team-start')?.addEventListener('click', startTeamRun);
  $('#wb-team-refresh')?.addEventListener('click', loadTeamRuns);
  $('#wb-refresh').addEventListener('click', async () => {
    await loadBots(); await loadExperts(); await loadTasks(); await loadProjects(); await loadAssets();
    if (state.view === 'chat') await loadConversation({force: true});
    if (state.view === 'tasks') renderTaskList();
    if (state.view === 'experts') renderExpertList();
    if (state.view === 'projects') renderProjectList();
    if (state.view === 'library') renderAssetList();
    if (state.view === 'overview') { await loadActivity(); renderOverview(); }
    if (state.view === 'team') await loadTeamRuns();
    toast('已刷新');
  });
  $('#wb-task-add')?.addEventListener('click', taskForm);
  $('#wb-task-refresh').addEventListener('click', async () => { await loadTasks(); renderTaskList(); toast('任务已刷新'); });
  $('#wb-expert-refresh').addEventListener('click', async () => { await loadExperts(); renderExpertList(); toast('专家已刷新'); });
  $('#wb-bot-add')?.addEventListener('click', botCreateForm);
  $('#wb-settings-link')?.addEventListener('click', () => setView('settings'));
  $('#wb-settings-model')?.addEventListener('change', event => {
    if (event.target.id === 'wb-engine-model') {
      state.engineModel = event.target.value;
      toast('新会话模型已更新');
    }
  });
  $('#wb-legacy-export')?.addEventListener('click', exportLegacyData);
  $('#wb-legacy-import')?.addEventListener('click', importLegacyData);
  $('#wb-context-refresh')?.addEventListener('click', async () => { await loadContext(); toast('上下文状态已刷新'); });
  $('#wb-project-add')?.addEventListener('click', () => projectForm(null));
  $('#wb-project-import')?.addEventListener('click', importLegacyProjects);
  $('#wb-asset-add')?.addEventListener('click', () => assetForm(null));
  $('#wb-asset-filter')?.addEventListener('change', event => { state.assetFilter = event.target.value; renderAssetList(); });
  $('#wb-provider-add')?.addEventListener('click', () => openProviderForm(null));
  $('#wb-provider-cancel')?.addEventListener('click', () => { $('#wb-provider-form').hidden = true; });
  $('#wb-p-fetch')?.addEventListener('click', async () => {
    const baseUrl = $('#wb-p-url').value.trim();
    if (!baseUrl) { $('#wb-provider-hint').textContent = '先填写 Base URL'; return; }
    $('#wb-p-fetch').disabled = true;
    $('#wb-p-models-hint').textContent = '正在获取模型列表…';
    try {
      const payload = {baseUrl};
      const key = $('#wb-p-key').value.trim(); if (key) payload.apiKey = key;
      const id = $('#wb-p-id').value; if (id) payload.id = id;
      const result = await api('/providers/discover', {method: 'POST', body: payload});
      renderProviderModels(result.models, result.models);
      $('#wb-p-model').value = result.models[0] ?? '';
      $('#wb-p-models-hint').textContent = `发现 ${result.models.length} 个模型，默认全选；取消勾选不需要的模型。`;
      $('#wb-provider-hint').textContent = '模型列表已获取，可勾选后保存。';
    } catch (error) {
      $('#wb-p-models-hint').textContent = errorText(error.message);
    } finally { $('#wb-p-fetch').disabled = false; }
  });
  $('#wb-provider-benchmark')?.addEventListener('click', async () => {
    toast('正在测速全部线路…');
    try {
      const result = await api('/providers/benchmark', {method:'POST', body:{}});
      await loadProviders(); renderProviders();
      const ok = (result.results ?? []).filter(item => item.ok);
      toast(ok.length ? `测速完成：${ok.length} 条可用，已按当前模式择优` : '测速完成：没有可用线路');
    } catch (error) { toast(errorText(error.message)); }
  });
  $('#wb-provider-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    const payload = {
      name: $('#wb-p-name').value, kind: $('#wb-p-kind').value, baseUrl: $('#wb-p-url').value,
      models: selectedProviderModels(), priceIn: $('#wb-p-price-in').value, priceOut: $('#wb-p-price-out').value,
      pricePerRequest: $('#wb-p-price-request').value, notes: $('#wb-p-notes').value,
    };
    if (!payload.models.length) payload.model = $('#wb-p-model').value.trim();
    const id = $('#wb-p-id').value; if (id) payload.id = id;
    const key = $('#wb-p-key').value.trim(); if (key) payload.apiKey = key;
    try {
      await api('/providers/save', {method:'POST', body:{provider:payload}});
      $('#wb-provider-form').hidden = true;
      toast('线路已保存');
      await loadProviders(); renderProviders();
    } catch (error) { $('#wb-provider-hint').textContent = errorText(error.message); }
  });
  $('#wb-provider-list')?.addEventListener('click', event => {
    const button = event.target.closest('[data-pact]');
    if (button) providerAction(button.dataset.pact, button.dataset.pid);
  });
  $('#wb-provider-list')?.addEventListener('change', async event => {
    if (event.target.id === 'wb-provider-mode') {
      try {
        await api('/providers/mode', {method:'POST', body:{mode:event.target.value}});
        toast(event.target.value === 'auto' ? '已切换为自动择优' : '已切换为主选优先');
        await loadProviders(); renderProviders();
      } catch (error) { toast(errorText(error.message)); }
      return;
    }
    if (event.target.id === 'wb-provider-schedule') {
      try {
        await api('/providers/schedule', {method:'POST', body:{minutes:Number(event.target.value)}});
        toast(Number(event.target.value) === 0 ? '已关闭后台测速' : `已开启后台测速：每 ${event.target.value} 分钟`);
        await loadProviders(); renderProviders();
      } catch (error) { toast(errorText(error.message)); }
    }
  });
  const jump = $('#wb-jump');
  jump.addEventListener('click', () => scrollThread(true));
  $('#wb-thread').addEventListener('scroll', () => {
    if (nearBottom()) jump.hidden = true;
    else if (state.messages.length) jump.hidden = false;
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { loadConversation(); } });
  (async () => {
    await loadBots(); await loadProviders(); await loadBotProfiles(); await loadModelCatalog(); await loadEngineModelOptions(); await loadExperts(); await loadTasks(); await loadProjects(); await loadAssets(); await loadIntegration(); await loadActivity();
    renderSessions(); renderSide(); renderOverview(); renderTaskList(); renderProjectList(); renderAssetList(); renderExpertList();
    $('#wb-thread').innerHTML = skeletonMarkup();
    await loadConversation({force: true});
    state.firstRender = false;
    autoGrow();
    await loadContext();
    const initialView = location.hash.slice(1);
    const views = ['overview', 'chat', 'projects', 'tasks', 'library', 'experts', 'apps', 'team', 'groups', 'graph', 'kamc', 'workstream', 'settings'];
    if (views.includes(initialView)) setView(initialView);
    window.addEventListener('hashchange', () => {
      const view = location.hash.slice(1);
      if (views.includes(view)) setView(view);
    });
    scheduleChatPoll(2500);
    scheduleSlow();
  })();
}

boot();
