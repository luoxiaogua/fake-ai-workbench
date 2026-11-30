import {LocalStorageAdapter} from './data.js';
import {receiveDraft} from './team-drafts.js';
import {checkConnections} from './command.js';
import {EXPERT_ROLES,buildTeamBrief,draftRows,draftsMarkup,savedOrderBrief,ordersMarkup,teamConnectionSummary} from './team-view.js';

const store=new LocalStorageAdapter(globalThis.localStorage,{initialData:{projects:[],tasks:[],items:[]}});
const $=s=>document.querySelector(s),escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let drafts=[],data={projects:[],tasks:[]},busy=false,filter='pending';
let orders=[],prepared=null,orderRequestId=null;
const messages={workspace_not_shared:'尚未共享项目，请先选择要共享的内容。',context_changed:'共享快照已更新，请让专家重新读取后提交。',project_missing_in_browser:'当前浏览器找不到草稿关联的项目，请先导入正确的数据副本。',existing_task_changed:'之前接收的任务已被修改，请在任务列表中查看，原内容不会被覆盖。',draft_changed:'草稿已变化，请刷新后重新审阅。',decision_conflict:'该草稿已有其他处理结果，请刷新。',service_unavailable:'无法连接开发版数据服务，请运行 Start-Agent-Team-Dev.cmd。',browser_readback_failed:'任务保存后未能通过回读核验，草稿尚未确认接收。请检查浏览器存储后重试。'};
function notice(text,error=false){$('#message').textContent=text;$('#message').className=error?'error':'';}
async function request(action,body){
  const response=await fetch('/api/v3/bridge/'+action,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,confirm:true}),signal:AbortSignal.timeout(10000)}:{cache:'no-store',signal:AbortSignal.timeout(10000)});
  const json=await response.json().catch(()=>({}));
  if(!response.ok||!json.ok)throw Error(json.error?.code??'service_unavailable');
  return json.result;
}
async function guarded(action){
  if(busy)return;busy=true;
  const buttons=[...document.querySelectorAll('button')].map(button=>({button,disabled:button.disabled}));
  buttons.forEach(({button})=>button.disabled=true);
  try{await action();}catch(e){notice(messages[e.message]||e.message||'操作未完成，请检查服务后重试。',true);}
  finally{busy=false;buttons.forEach(({button,disabled})=>button.disabled=disabled);}
}
function renderDrafts(){
  $('#drafts').innerHTML=draftsMarkup(draftRows(drafts,filter),data,escape);
  document.querySelectorAll('[data-draft-filter]').forEach(button=>{
    const active=button.dataset.draftFilter===filter;button.classList.toggle('selected',active);button.setAttribute('aria-pressed',String(active));
    const count=filterCount(button.dataset.draftFilter);button.querySelector('span').textContent=count;
  });
}
function filterCount(key){return key==='all'?drafts.length:drafts.filter(d=>d.status===key).length;}
function renderProjects(){
  const selected=new Set([...document.querySelectorAll('[data-project]:checked')].map(x=>x.dataset.project));
  const current=$('#brief-project').value;
  $('#projects').innerHTML=data.projects.filter(p=>!p.archived).map(p=>`<label><input type="checkbox" data-project="${escape(p.id)}" ${selected.has(p.id)?'checked':''}>${escape(p.name)}</label>`).join('')||'<p class="muted">先在工作台创建一个项目，再回来共享。</p>';
  $('#brief-project').innerHTML='<option value="">选择要推进的项目</option>'+data.projects.filter(p=>!p.archived).map(p=>`<option value="${escape(p.id)}">${escape(p.name)}</option>`).join('');
  if(data.projects.some(p=>p.id===current&&!p.archived))$('#brief-project').value=current;
}
async function refresh(){
  // Read browser data first so creating a brief remains possible when the bridge is offline.
  data=await store.load();renderProjects();
  let status,rows,orderPage;
  try{[status,rows,orderPage]=await Promise.all([request('status'),request('drafts'),request('orders?limit=50')]);}
  catch(error){$('#status').textContent='共享状态暂不可用，请检查数据服务后刷新。';$('#drafts').innerHTML='<p class="muted">无法获取最新草稿，请连接数据服务后刷新。</p>';$('#orders').innerHTML='<p class="muted">无法读取最新委派，请检查数据服务后刷新。</p>';$('#order-count').textContent='暂不可用';orders=[];throw error;}
  drafts=rows;
  orders=orderPage.rows;
  $('#orders').innerHTML=ordersMarkup(orders,escape);
  $('#order-count').textContent=`最近 ${orders.length} / 共 ${orderPage.total} 条`;
  $('#status').textContent=status.shared?`已共享 ${status.projectCount} 个项目、${status.taskCount} 项任务 · ${new Date(status.capturedAt).toLocaleString('zh-CN')} 更新`:'尚未共享项目上下文。';
  $('#shared-count').textContent=status.projectCount;$('#pending-count').textContent=filterCount('pending');$('#received-count').textContent=filterCount('received');
  $('#origin-warning').hidden=!status.shared||status.sourceOrigin===location.origin;
  renderDrafts();
}
async function refreshConnections(){
  const c=await checkConnections();
  const summary=teamConnectionSummary(c);
  $('#team-connection').textContent=summary.label;
  const endpoint=c?.mausbot?.url;
  const localEndpoint=/^http:\/\/127\.0\.0\.1(?::\d+)?$/.test(endpoint??'');
  $('#open-mausbot').hidden=!summary.open||!localEndpoint;
  if(localEndpoint)$('#open-mausbot').href=endpoint+'/';
  $('#team-execution').textContent=summary.note;
}
$('#share').onclick=()=>guarded(async()=>{
  if(localStorage.getItem('personal-os.v1')===null){notice('当前站点还没有业务数据，请先创建项目或导入备份。',true);return;}
  data=await store.load();const selected=new Set([...document.querySelectorAll('[data-project]:checked')].map(x=>x.dataset.project));
  if(!selected.size&&!$('#unassigned').checked){notice('请至少选择一个项目或未关联任务。',true);return;}
  const notes=$('#notes').checked;
  await request('share',{sourceOrigin:location.origin,projects:data.projects.filter(p=>selected.has(p.id)).map(p=>({...p,description:notes?p.description:''})),tasks:data.tasks.filter(t=>selected.has(t.projectId)||(!t.projectId&&$('#unassigned').checked)).map(t=>({...t,note:notes?t.note:''}))});
  await refresh();notice('所选内容已共享。项目发生变化后，请重新共享以更新快照。');
});
$('#revoke').onclick=()=>guarded(async()=>{await request('revoke',{});await refresh();notice('已撤回共享快照。已进入 Bot 会话的内容需在 MausBot 中分别管理。');});
$('#refresh').onclick=()=>guarded(async()=>{await Promise.all([refresh(),refreshConnections()]);notice('已刷新草稿和连接状态。');});
document.querySelectorAll('[data-draft-filter]').forEach(button=>button.onclick=()=>{filter=button.dataset.draftFilter;renderDrafts();});
$('#drafts').onclick=event=>{const button=event.target.closest('[data-decision]');if(!button)return;guarded(async()=>{
  const draft=drafts.find(d=>d.id===button.dataset.id);if(!draft)throw Error('draft_changed');
  let taskId;
  if(button.dataset.decision==='received')taskId=(await receiveDraft(store,draft)).id;
  try{await request('receipt',{id:draft.id,digest:draft.digest,decision:button.dataset.decision,taskId});}
  catch(error){if(taskId){data=await store.load();renderDrafts();notice('任务已保存，但草稿回执未完成。请刷新后重试接收；重试会复用同一任务。',true);return;}throw error;}
  await refresh();notice(taskId?'已保存并回读核验。可点击“查看任务”继续安排。':'已拒绝该草稿。');
});};
$('#brief-role').innerHTML=Object.entries(EXPERT_ROLES).map(([key,value])=>`<option value="${key}">${value.name}</option>`).join('');
$('#brief-form').onsubmit=event=>{
  event.preventDefault();guarded(async()=>{
    data=await store.load();
    prepared={projectId:$('#brief-project').value,role:$('#brief-role').value,goal:$('#brief-goal').value,privateData:$('#brief-private').checked};
    orderRequestId??=crypto.randomUUID();
    $('#save-order').hidden=false;
    const text=buildTeamBrief({projectId:$('#brief-project').value,role:$('#brief-role').value,goal:$('#brief-goal').value,privateData:$('#brief-private').checked},data.projects);
    $('#brief-output').value=text;$('#brief-preview').hidden=false;
    notice('委派指令已准备，可复制给 MausBot 主 Bot。尚未创建专家或调用模型。');
  });
};
// Editing any input invalidates the old output, so cloud consent cannot change silently.
$('#brief-form').addEventListener('input',()=>{$('#brief-preview').hidden=true;$('#brief-output').value='';});
$('#brief-form').addEventListener('input',()=>{prepared=null;orderRequestId=null;$('#save-order').hidden=false;});
$('#save-order').onclick=()=>guarded(async()=>{
  if(!prepared||!orderRequestId)return;
  let order;
  try{order=await request('orders',{...prepared,requestId:orderRequestId});}
  catch(error){
    const mapped={unknown_project:'请先共享所选项目，再保存委派。',workspace_not_shared:'请先共享所选项目，再保存委派。',request_id_conflict:'该委派编号的内容已变化，请重新准备指令。'};
    notice(mapped[error.message]??'委派保存未确认。可重试保存，相同编号不会重复创建。',true);return;
  }
  $('#brief-output').value=savedOrderBrief(order);$('#save-order').hidden=true;
  try{await refresh();notice('委派已保存，刷新页面仍可查看。请将指令交给主 Bot；尚未自动启动专家。');}
  catch{notice('委派已保存，但列表刷新失败。可稍后刷新查看；尚未自动启动专家。',true);}
});
$('#orders').onclick=event=>{
  const button=event.target.closest('[data-order-brief]');if(!button||busy)return;
  const order=orders.find(o=>o.id===button.dataset.orderBrief);if(!order||order.stale)return;
  prepared=null;$('#brief-output').value=savedOrderBrief(order);$('#brief-preview').hidden=false;$('#save-order').hidden=true;
  $('#brief-output').focus();notice('已恢复保存的交接指令。可复制给主 Bot，继续同一次委派。');
};
$('#copy-brief').onclick=()=>guarded(async()=>{
  try{await navigator.clipboard.writeText($('#brief-output').value);notice('已复制，请粘贴到 MausBot 主 Bot 对话。');}
  catch{$('#brief-output').focus();$('#brief-output').select();notice('浏览器未允许自动复制。指令已选中，请按 Ctrl+C 复制。');}
});
window.addEventListener('storage',event=>{if(event.key==='personal-os.v1')notice('另一个页面更新了项目或任务。请刷新草稿，再继续操作。');});
await guarded(async()=>{
  await Promise.all([refresh(),refreshConnections()]);
});
