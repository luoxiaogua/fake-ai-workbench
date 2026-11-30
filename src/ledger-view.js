const LEDGER = '/api/v3/ledger/tasks';
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const STATUS = {draft:'草稿',awaiting_approval:'等待审批',approved:'已批准',rejected:'已拒绝',running:'执行中',completed:'已完成',failed:'失败',unknown:'待核对',cancelled:'已取消'};
const statusLabel = state => STATUS[state] ?? state ?? '未知';
const errorText = code => ({
  confirmation_required:'缺少确认，请重试。',invalid_ledger_field:'标题或目标不合法。',task_not_found:'找不到该任务，请刷新。',
  approval_pending:'任务仍在等待审批。',approval_already_decided:'审批已处理，请刷新。',approval_not_found:'找不到待审批记录。',
  task_already_dispatched:'该任务已派发或已完成。',run_not_retryable:'当前运行还未结束，不能重试。',
  expert_not_active:'所选专家当前不可用（可能已暂停或归档）。',expert_not_found:'找不到所选专家。',
  no_expert_available:'当前没有可用专家。',task_thread_unavailable:'无法为任务创建独立会话。',mausbot_unavailable:'暂时无法连接 MausBot。',
  ledger_unavailable:'任务账本服务未启用。',invalid_task_id:'任务编号无效。',execution_failed:'执行失败，可重试。'
}[code] ?? '操作未完成，请重试。');
async function getJson(fetcher, path) {
  const response = await fetcher(path, {cache:'no-store'});
  const json = await response.json().catch(() => ({}));
  if (!response.ok || json.ok !== true) throw Error(json.error?.code ?? 'ledger_unavailable');
  return json.result;
}
async function postJson(fetcher, path, body) {
  const response = await fetcher(path, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({...body, confirm:true})});
  const json = await response.json().catch(() => ({}));
  if (!response.ok || json.ok !== true) throw Error(json.error?.code ?? 'ledger_unavailable');
  return json.result;
}
function ledgerState(state) {
  state.ledger ??= {tasks:[],detail:null,selected:null,loading:false,error:'',loaded:false,taskLoaded:false};
  return state.ledger;
}
export async function loadLedger(state, {fetcher=fetch, taskId}={}) {
  const ledger = ledgerState(state);
  ledger.loading = true; ledger.error = '';
  try {
    const list = await getJson(fetcher, LEDGER);
    ledger.tasks = Array.isArray(list.tasks) ? list.tasks : [];
    const target = taskId ?? ledger.selected ?? ledger.tasks[0]?.id ?? null;
    if (target) {
      ledger.detail = await getJson(fetcher, `${LEDGER}/${encodeURIComponent(target)}`);
      ledger.selected = target;
    } else { ledger.detail = null; ledger.selected = null; }
    ledger.loaded = true;
  } catch (error) { ledger.error = errorText(error.message); }
  finally { ledger.loading = false; }
}
export async function ledgerAction(state, action, id, {fetcher=fetch, title='', goal=''}={}) {
  const ledger = ledgerState(state);
  ledger.error = '';
  const base = id ? `${LEDGER}/${encodeURIComponent(id)}` : '';
  try {
    if (action === 'create') await postJson(fetcher, LEDGER, {title, goal});
    else if (action === 'dispatch') await postJson(fetcher, `${base}/dispatch`, {});
    else if (action === 'orchestrate') await postJson(fetcher, `${base}/orchestrate`, {});
    else if (action === 'finalize') await postJson(fetcher, `${base}/finalize`, {});
    else if (action === 'sync') await postJson(fetcher, `${base}/sync`, {});
    else if (action === 'approve' || action === 'reject') {
      const pending = ledger.detail?.approvals?.find(item => item.status === 'pending');
      if (!pending) throw Error('approval_not_found');
      await postJson(fetcher, `${base}/approve`, {approvalId:pending.id, approve:action === 'approve'});
    } else if (action === 'retry') await postJson(fetcher, `${base}/retry`, {});
    await loadLedger(state, {fetcher, taskId:id ?? ledger.selected});
  } catch (error) { ledger.error = errorText(error.message); }
}
function artifactsMarkup(detail, e) {
  const artifacts = detail?.artifacts ?? [];
  if (!artifacts.length) return '<p class="muted">还没有成果。执行完成后，回复与工具证据会记录在这里。</p>';
  return artifacts.map(artifact => {
    if (artifact.kind === 'reply') {
      return `<article class="ledger-artifact"><div class="eyebrow">成果 · 回复</div><pre class="ledger-pre">${e(artifact.content?.text ?? '')}</pre></article>`;
    }
    if (artifact.kind === 'execution') {
      const tools = artifact.content?.tools;
      const usage = artifact.content?.usage;
      return `<article class="ledger-artifact"><div class="eyebrow">执行证据</div><p class="muted">工具调用：${tools?.length ? tools.map(tool => `${e(tool.name)} ×${Number(tool.count) || 0}${tool.failed ? '（失败 '+tool.failed+'）' : ''}`).join('；') : '无工具调用'}</p>${usage ? `<p class="muted">输入 ${Number(usage.input) || 0} tokens · 输出 ${Number(usage.output) || 0} tokens</p>` : ''}<pre class="ledger-pre">${e(JSON.stringify(tools ?? [], null, 1))}</pre></article>`;
    }
    return `<article class="ledger-artifact"><div class="eyebrow">${e(artifact.kind)}</div><pre class="ledger-pre">${e(JSON.stringify(artifact.content ?? {}, null, 1))}</pre></article>`;
  }).join('');
}
function detailMarkup(detail, e) {
  if (!detail) return '<p class="muted">选择或创建一个任务。</p>';
  const task = detail.task;
  const runs = detail.runs ?? [];
  const events = detail.events ?? [];
  const pending = (detail.approvals ?? []).find(approval => approval.status === 'pending');
  const run = runs.at(-1);
  const children = detail.children ?? [];
  const actions = [];
  if (task.status === 'draft' || task.status === 'approved' || task.status === 'rejected' || task.status === 'awaiting_approval') {
    if (pending) {
      actions.push('<button class="button button-primary" data-action="ledger-approve">批准执行</button>');
      actions.push('<button class="button button-quiet" data-action="ledger-reject">拒绝</button>');
    } else if (!children.length) {
      actions.push('<button class="button button-primary" data-action="ledger-dispatch">派发给单个专家</button>');
      actions.push('<button class="button button-primary" data-action="ledger-orchestrate">多专家协作</button>');
    }
  }
  if (children.length && ['running', 'unknown', 'completed', 'failed'].includes(task.status)) actions.push('<button class="button button-primary" data-action="ledger-finalize">同步并汇总协作</button>');
  if (!children.length && (task.status === 'running' || task.status === 'unknown')) actions.push('<button class="button button-quiet" data-action="ledger-sync">同步执行状态</button>');
  if (!children.length && ['failed', 'unknown'].includes(task.status)) actions.push('<button class="button button-quiet" data-action="ledger-retry">重试</button>');
  if (task.status === 'completed') actions.push('<button class="button button-quiet" data-action="ledger-sync">刷新结果</button>');
  return `<div class="ledger-detail-head"><div><div class="eyebrow">任务详情</div><h2>${e(task.title)}</h2></div><span class="ledger-badge status-${e(task.status)}">${e(statusLabel(task.status))}</span></div>
   <p>${e(task.goal)}</p>
   <dl class="ledger-facts"><dt>任务号</dt><dd>${e(task.id.slice(0, 8))}</dd><dt>审批</dt><dd>${task.approvalRequired ? '需要人工审批' : '无需审批'}</dd><dt>专家</dt><dd>${task.expertRequestId ? e(task.expertRequestId) : '主 Bot'}</dd></dl>
   <div class="actions">${actions.join('')}</div>
   ${children.length ? `<h3>协作子任务</h3><ol class="ledger-runs">${children.map(child => `<li><button class="link-button" data-action="ledger-select" data-id="${e(child.id)}">${e(child.title)}</button> · ${e(statusLabel(child.status))}</li>`).join('')}</ol>` : ''}
   <h3>执行记录</h3>${runs.length ? `<ol class="ledger-runs">${runs.map(item => `<li><strong>第 ${item.attemptNo} 次</strong> · ${e(statusLabel(item.status))}${item.turnId ? ` · 运行 ${e(item.turnId.slice(0, 8))}` : ''}${item.errorCode ? ` · ${e(item.errorCode)}` : ''}</li>`).join('')}</ol>` : '<p class="muted">还没有执行记录。</p>'}
   <h3>成果</h3>${artifactsMarkup(detail, e)}
   <h3>事件</h3>${events.length ? `<ol class="ledger-events">${events.slice(-12).map(event => `<li>${e(event.type)}${event.at ? ` · ${e(new Date(event.at).toLocaleString('zh-CN'))}` : ''}</li>`).join('')}</ol>` : '<p class="muted">还没有事件。</p>'}`;
}
export function ledgerView(state, {head, e, empty}) {
  const ledger = ledgerState(state);
  const tasks = ledger.tasks ?? [];
  return head('任务账本', '把目标变成可追踪的执行：审批、派发、运行、证据、成果。') +
   `<section class="panel ledger-create"><div class="panel-head"><h2>新建任务</h2><span class="muted">默认需要人工审批后才会派发</span></div>
     <label>任务标题<input id="ledgerTitle" maxlength="200" placeholder="例如：核查本周供应链成本假设" value="${e(ledger.form?.title ?? '')}"></label>
     <label>目标与要求<textarea id="ledgerGoal" rows="4" maxlength="4000" placeholder="写清楚要完成什么、希望拿到什么可核验的结果。"></textarea></label>
     <div class="actions"><button class="button button-primary" data-action="ledger-create">创建任务</button><button class="button button-quiet" data-action="ledger-refresh">刷新列表</button></div>
     ${ledger.error ? `<p class="overdue" role="status">${e(ledger.error)}</p>` : ''}
   </section>
   <div class="ledger-grid">
     <section class="panel ledger-list"><div class="panel-head"><h2>任务</h2><span class="muted">${tasks.length} 个</span></div>
       ${ledger.loading && !tasks.length ? '<p class="muted">正在读取任务账本…</p>' : tasks.length ? `<div class="ledger-items">${tasks.map(task => `<button class="ledger-item ${ledger.selected === task.id ? 'selected' : ''}" data-action="ledger-select" data-id="${e(task.id)}"><span>${e(task.title)}</span><small>${task.parentId ? '子任务 · ' : ''}${e(statusLabel(task.status))} · ${e(task.id.slice(0, 8))}</small></button>`).join('')}</div>` : empty('还没有任务。先创建一个，再审批、派发给真实专家。')}
     </section>
     <section class="panel ledger-detail" id="ledger-detail">${detailMarkup(ledger.detail, e)}</section>
   </div>`;
}
