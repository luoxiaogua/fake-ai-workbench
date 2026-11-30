import {opportunitiesView, opportunityFields, readOpportunityForm} from './opportunities.js';
import {ledgerView, loadLedger, ledgerAction} from './ledger-view.js';
import {StoragePreparation,mountStoragePanel} from './storage-panel.js';
import {createRepository} from './repository.js';
import {financeView, cents} from './finance.js';
import {setTaskStatus, saveJournal, journalToTask, validDate} from './review.js';
import {journalView, reviewView} from './review-view.js';
import {commandView, checkDataService,workspaceNav,applicationsView,aiHubView,connectionsView,checkConnections} from './command.js';
import {aiView, aiStatus, aiChat, buildAiContext, BRIEF_PROMPT, agentRequest} from './ai.js';
import {readBackup, backupComparison, MAX_BACKUP_BYTES} from './backup.js';
import {JournalDraftStore, DRAFT_PREFIX} from './drafts.js';
import {LocalStorageAdapter, AREAS, createId, today, normalize, convertToTask} from './data.js';
const storagePreparation=new StoragePreparation({storage:globalThis.localStorage,source:location.origin});
const store=createRepository({initialData:{projects:[],tasks:[],items:[]}}); // Keep legacy storage authoritative until an explicit migration cutover.
const draftStore=new JournalDraftStore();
const unsavedDrafts=new Set();
let pendingRestore=null;
const app=document.querySelector('#app'), modal=document.querySelector('#modal'), form=document.querySelector('#modalForm');
const labels={connections:'连接与运行',apps:'应用中心',labs:'文档任务原型',command:'总览',ai:'AI 专家',overview:'今日',areas:'我的领域',inbox:'收件箱',projects:'项目',tasks:'任务',library:'资料收藏',journal:'每日记录',review:'每周回顾',finance:'收支账本',opportunities:'商业机会',wechat:'消息工作台',settings:'数据与备份'};
labels.ledger='任务账本';
const state={data:null,view:'command',health:null,healthPromise:null,ai:{status:null,statusPromise:null,messages:[],busy:false,draft:''},opportunityStage:'',area:'all',project:'all',status:'all',query:'',archived:false,inboxDone:false,editing:null,journalDate:today(),reviewDate:today(),journalDrafts:{},draftErrors:{},financeMonth:today().slice(0,7),wechat:null,social:null,replying:null};
let socialRefreshTimer=null; let mausbotPanelCleanup=null; state.mausbot={}; state.ledger={};
const e=(s='')=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const projectName=id=>state.data.projects.find(p=>p.id===id)?.name || '未关联项目';
const projectTasks=id=>state.data.tasks.filter(t=>t.projectId===id);
const progress=id=>{const ts=projectTasks(id);return ts.length?Math.round(ts.filter(t=>t.status==='done').length/ts.length*100):0;};
const btn=(label,action,id='',quiet=false)=>`<button class="button ${quiet?'button-quiet':'button-primary'}" data-action="${action}" data-id="${e(id)}">${label}</button>`;
const head=(title,subtitle,actions='')=>`<div class="page-head"><div><div class="eyebrow">PERSONAL OS · WORKSPACE</div><h1>${e(title)}</h1><p>${e(subtitle)}</p></div><div class="actions">${actions}</div></div>`;
const empty=msg=>`<div class="empty-state">${e(msg)}</div>`;
const options=(obj,selected)=>Object.entries(obj).map(([id,label])=>`<option value="${e(id)}" ${id===selected?'selected':''}>${e(label)}</option>`).join('');
const projects=()=>Object.fromEntries([['','暂不关联'],...state.data.projects.map(p=>[p.id,p.name+(p.archived?'（已归档）':'')])]);
function toast(message){const el=document.querySelector('#toast');el.textContent=message;el.classList.add('show');clearTimeout(toast.timer);toast.timer=setTimeout(()=>el.classList.remove('show'),4200);}
async function commit(change,message){const next=structuredClone(state.data);change(next);state.data=await store.save(next);render();toast(message);}
function navigate(hash){location.hash=hash;if(location.hash.slice(1)===hash)route();}
function route(){const [view,id]=location.hash.slice(1).split('/');state.view=view==='project'?'project':labels[view]?view:'command';state.detail=id;if(state.view==='journal'&&validDate(id))state.journalDate=id;if(state.view!=='wechat'&&socialRefreshTimer){clearInterval(socialRefreshTimer);socialRefreshTimer=null;}render();if(state.view==='ledger'){loadLedger(state,{taskId:state.detail||undefined}).then(()=>{if(state.view==='ledger')render();});}if(state.view==='wechat'){if(!state.wechat)refreshWechat();refreshSocial();}}
function filterProject(p){return state.area==='all'||p.area===state.area;}
function taskRow(t){return `<div class="task-row"><input type="checkbox" class="check" data-action="toggle" data-id="${t.id}" ${t.status==='done'?'checked':''} aria-label="完成 ${e(t.title)}"><button class="title-button ${t.status==='done'?'completed':''}" data-action="edit-task" data-id="${t.id}">${e(t.title)}</button><span class="task-project">${e(projectName(t.projectId))}</span><span class="task-date ${t.dueDate&&t.dueDate<today()&&t.status!=='done'?'overdue':''}">${e(t.dueDate||'未安排')}</span><button class="icon-quiet" data-action="delete-task" data-id="${t.id}" aria-label="删除 ${e(t.title)}">×</button></div>`;}
function itemRow(r,kind='items'){const converted=state.data.tasks.some(t=>t.sourceId===r.id);return `<article class="library-item"><div class="library-symbol">${kind==='inbox'?'↓':'⌑'}</div><div class="library-info"><h3>${e(r.title)}</h3><p class="note">${e(r.note)}</p><div class="library-meta"><span class="tag green">${e(projectName(r.projectId))}</span>${r.url?`<a href="${e(r.url)}" target="_blank" rel="noopener noreferrer">打开来源 ↗</a>`:''}</div></div><div class="actions">${converted?'<span class="tag">已转任务</span>':btn('转任务',`convert-${kind}`,r.id,true)}${btn('编辑',kind==='inbox'?'edit-inbox':'edit-item',r.id,true)}${btn('删除',kind==='inbox'?'delete-inbox':'delete-item',r.id,true)}${kind==='inbox'?btn(r.processed?'放回收件箱':'标记已处理','process',r.id,true):''}</div></article>`;}
function projectCard(p){return `<article class="project-card"><a class="project-title" href="#project/${p.id}">${e(p.name)}</a><p>${e(p.description||'记录你希望推进的事情')}</p><div class="progress-line"><i style="width:${progress(p.id)}%"></i></div><div class="project-card-bottom"><span>${AREAS[p.area]} · ${projectTasks(p.id).length} 个任务${p.archived?' · 已归档':''}</span><span>${progress(p.id)}%</span></div></article>`;}
function areaCards(){return `<div class="area-grid">${Object.entries(AREAS).map(([id,name])=>{const ps=state.data.projects.filter(p=>p.area===id&&!p.archived);const ts=state.data.tasks.filter(t=>ps.some(p=>p.id===t.projectId)&&t.status!=='done');return `<a class="area-card" href="#areas/${id}"><span>${name}</span><strong>${ps.length}<small> 个项目</small></strong><small>${ts.length} 个待办</small></a>`;}).join('')}</div>`;}
function overview(){const d=state.data,open=d.tasks.filter(t=>t.status!=='done'&&!d.projects.find(p=>p.id===t.projectId)?.archived).sort((a,b)=>(a.dueDate||'9999').localeCompare(b.dueDate||'9999'));const pending=d.inbox.filter(i=>!i.processed).length;const overdue=open.filter(t=>t.dueDate&&t.dueDate<today()).length;return head('今天，留一点空间给重要的事',`${today()} · ${overdue} 项逾期 · ${pending} 条收件待整理`,btn('＋ 随手记','add-inbox'))+areaCards()+`<div class="daily-prompt panel"><div><strong>${d.journals.some(j=>j.date===today())?'今天的记录已保存':'给今天留几句话'}</strong><p>收获、困难、下一步，留给未来的自己。</p></div><div class="actions"><a class="button button-primary" href="#journal/${today()}">写每日记录</a><a class="button button-quiet" href="#review">每周回顾</a></div></div><div class="overview-grid"><section class="panel"><div class="panel-head"><h2>接下来做什么</h2><a href="#tasks">全部任务 →</a></div>${open.slice(0,5).map(taskRow).join('')||empty('暂时没有待办，享受你的空闲时间。')}</section><section class="panel"><div class="panel-head"><h2>统一收件箱</h2><a href="#inbox">去整理 →</a></div>${d.inbox.filter(i=>!i.processed).slice(0,3).map(r=>`<div class="project-mini"><strong>${e(r.title)}</strong><p class="note">${e(r.note)}</p></div>`).join('')||empty('随手记录想法、链接或临时事项，稍后再安排。')}</section></div><div class="section-title">正在推进</div><div class="project-grid">${d.projects.filter(p=>!p.archived).slice(0,6).map(projectCard).join('')}</div>`;}
function areasView(){const area=AREAS[state.detail]?state.detail:null;const ps=state.data.projects.filter(p=>(!area||p.area===area)&&!p.archived);return head(area?`${AREAS[area]}空间`:'我的领域','领域长期维护，项目有开始和结束。',btn('＋ 新建项目','add-project'))+areaCards()+`<div class="section-title">${area?AREAS[area]:'全部'}项目</div><div class="project-grid">${ps.map(projectCard).join('')||empty('从一个小项目开始。')}</div>`;}
function projectsView(){const ps=state.data.projects.filter(p=>filterProject(p)&&p.archived===state.archived);return head('项目','关联任务和资料，持续推进。',btn('＋ 新建项目','add-project'))+`<div class="filterbar"><select aria-label="筛选领域" data-filter="area">${options({all:'全部领域',...AREAS},state.area)}</select><label><input type="checkbox" data-filter="archived" ${state.archived?'checked':''}> 查看已归档</label></div><div class="project-grid">${ps.map(projectCard).join('')||empty('暂无项目')}</div>`;}
function projectView(){const p=state.data.projects.find(p=>p.id===state.detail);if(!p)return head('项目不存在','可返回项目列表查看。');return head(p.name,`${AREAS[p.area]} · ${progress(p.id)}% 完成${p.archived?' · 已归档':''}`,btn('编辑项目','edit-project',p.id,true)+btn(p.archived?'恢复项目':'归档项目','archive',p.id,true))+`<p class="note">${e(p.description)}</p><section class="panel"><div class="panel-head"><h2>任务</h2>${btn('＋ 添加任务','add-task')}</div>${projectTasks(p.id).map(taskRow).join('')||empty('把下一步行动写下来。')}</section><section class="panel detail-library"><div class="panel-head"><h2>相关资料</h2>${btn('＋ 添加收藏','add-item')}</div>${state.data.items.filter(i=>i.projectId===p.id).map(r=>itemRow(r)).join('')||empty('收藏资料并关联此项目。')}</section>`;}
function tasksView(){const ts=state.data.tasks.filter(t=>(state.status==='all'||t.status===state.status)&&(state.project==='all'||t.projectId===state.project)&&`${t.title} ${t.note} ${projectName(t.projectId)}`.toLowerCase().includes(state.query.toLowerCase()));return head('任务','点击任务名称可编辑内容、状态和截止日期。',btn('＋ 新建任务','add-task'))+`<div class="filterbar"><select aria-label="筛选状态" data-filter="status">${options({all:'全部状态',todo:'待开始',in_progress:'进行中',done:'已完成'},state.status)}</select><select aria-label="筛选项目" data-filter="project">${options({all:'全部项目',...projects()},state.project)}</select><input id="search" aria-label="搜索任务" placeholder="搜索任务或备注" value="${e(state.query)}"></div>${ts.map(taskRow).join('')||empty('没有符合条件的任务。')}`;}
function inboxView(){const rows=state.data.inbox.filter(r=>r.processed===state.inboxDone);return head('统一收件箱','先记下来，再决定要做什么。转成任务时会保留备注与来源。',btn('＋ 随手记','add-inbox'))+`<div class="filterbar"><label><input type="checkbox" data-filter="inboxDone" ${state.inboxDone?'checked':''}> 查看已处理</label></div><div class="library-list">${rows.map(r=>itemRow(r,'inbox')).join('')||empty('当前收件箱为空。')}</div>`;}
function libraryView(){return head('资料收藏','保存链接与笔记，需要行动时直接转成任务。',btn('＋ 添加收藏','add-item'))+`<div class="library-list">${state.data.items.map(r=>itemRow(r)).join('')||empty('还没有收藏资料。')}</div>`;}
function settingsView(){
  const drafts=Object.keys(state.journalDrafts).sort().reverse();
  return head('数据与备份','先核对，再恢复。备份文件可以带到另一台设备继续使用。')+`<section class="panel"><h2>本机数据</h2><div class="backup-summary">${backupComparison(state.data,state.data).map(row=>`<div><strong>${row.current}</strong><span>${row.label}</span></div>`).join('')}</div><p>数据保存在当前浏览器。Windows 数据服务与云同步尚未连接。</p><div class="actions">${btn('导出完整备份','export')}${btn('选择备份文件并预览','import','',true)}${btn('查看最近恢复点','recovery','',true)}</div><input id="backupFile" type="file" accept=".json,application/json" hidden><p class="muted">支持旧版备份。预览不会修改数据，确认恢复后替换已保存记录，并保留一次恢复点。请固定使用当前浏览器和 ${e(location.origin)}/；清除站点数据会清除本机记录、草稿和恢复点。</p></section>${drafts.length?`<section class="panel detail-library"><h2>${drafts.length} 份草稿尚未正式保存</h2><p>备份仅包含已保存记录。请先打开草稿并保存，避免遗漏；恢复备份不会清除这些草稿。</p><div class="journal-history">${drafts.map(date=>`<a href="#journal/${date}">${e(date)} · 草稿</a>`).join('')}</div></section>`:''}`;
}
function socialMessages(){
  const qqPanel='<section class="panel"><h2>QQ · NapCat 收件箱</h2><p>接收当前测试账号的新消息。</p><a href="http://127.0.0.1:4177/" target="_blank" rel="noopener">打开 QQ 收件箱 ↗</a><iframe title="QQ 收件箱" src="http://127.0.0.1:4177/" style="width:100%;height:520px;border:0"></iframe></section>';
  const s=state.social;
  if(!s)return qqPanel+'<section class="panel"><h2>统一新消息</h2><p>正在检查本机微信与 QQ 窗口；当前不会自动读取消息。</p></section>';
  const accounts=Object.values(s.accounts||{}).map(a=>`<div><strong>${a.available?'窗口可用':'未就绪'}</strong><span>${e(a.label)} · ${e(a.message)}</span></div>`).join('');
  const events=(s.events||[]).map(item=>`<article class="library-item"><div class="library-symbol">${item.platform==='qq'?'Q':'微'}</div><div class="library-info"><h3>${e(item.label)} · ${e(item.conversation||'会话')} · 新消息预览</h3><p class="note">${e(item.text)}</p><div class="library-meta"><span>${e(new Date(item.receivedAt).toLocaleTimeString('zh-CN'))}</span></div></div>${btn('打开会话并回复','social-reply',item.id,true)}</article>`).join('');
  const reply=state.replying?`<section class="panel detail-library"><h2>回复 ${e(state.replying.label)} · ${e(state.replying.conversation)}</h2><p class="muted">将切换到客户端对应会话，可能将其标记为已读。发送前会再次显示目标和完整内容供你确认。</p><div class="field"><label for="socialReply">回复内容</label><textarea id="socialReply" maxlength="1000" rows="4" placeholder="输入单条回复">${e(state.replying.text)}</textarea></div><div class="actions">${btn('发送回复','social-send')}${btn('取消','social-cancel','',true)}</div></section>`:'';
  return qqPanel+`<section class="panel"><div class="panel-head"><div><h2>统一新消息</h2><p class="muted">只识别客户端当前可见的会话预览。开始时先建立基线，之后只显示发生变化的行；停止后清空本次记录。</p></div><div class="actions">${s.scanning?btn('停止观察','social-stop','',true):btn('开始观察新消息','social-start')}${btn('刷新','social-refresh','',true)}</div></div><div class="backup-summary">${accounts||'<div><strong>等待本机状态</strong><span>打开并保持微信或 QQ 窗口可见。</span></div>'}</div>${s.error?`<p class="overdue">${e(s.error)}</p>`:''}<p class="muted">${s.scanning?'观察中 · 约每 3 秒检查一次 · 仅本机内存处理，不落盘、不自动发送':`上次检查：${e(s.lastScanAt?new Date(s.lastScanAt).toLocaleTimeString('zh-CN'):'尚未开始')}`}</p><div class="library-list">${events||'<div class="empty-state">还没有观察到新变化。开始后新消息预览会出现在这里。</div>'}</div></section>${reply}`;
}
function wechatView(){
  const w=state.wechat;
  if(!w)return head('消息工作台','首批：个人微信和 QQ；小红书、抖音后续接入。')+socialMessages();
  const wechatWindow=state.social?.accounts?.wechat;
  const desktopStatus=wechatWindow?.available?'窗口可读取（本机 OCR）':'等待客户端窗口';
  return head('消息工作台','首批：个人微信和 QQ；小红书、抖音后续接入。',btn('刷新连接条件','wechat-refresh','',true))+socialMessages()+
    `<section class="panel"><h2>个人微信桌面观察 · ${e(desktopStatus)}</h2><p>客户端版本 ${e(w.clientVersion||'暂未读取')} · 本机可见窗口 OCR。开始观察后只比较当前会话列表可见预览的变化；需要保持微信窗口可见，不读取历史数据库。该能力仍是调试原型，不代表完整消息同步。</p>${w.requirements.plusPathRequired?'<p class="overdue">当前微信版本超出免费适配路径的兼容范围。第三方 UI Automation 方案仍需另行验证，工作台不会绕过客户端限制。</p>':''}</section>`+
    `<section class="panel"><h2>独立机器人通道${w.connected?' · 已授权':' · 未连接'}</h2><p>这是专用 iLink 机器人会话，不是个人微信收件箱。二维码授权只允许该机器人通道收发消息，不能读取你原有的聊天列表。</p><p class="muted">${e(w.connected?'机器人通道凭证保存在本机忽略目录中；消息只暂存于服务内存。':w.message)}</p><div class="actions"><a class="button button-quiet" href="/wechat-authorization.html" target="_blank" rel="noopener noreferrer">打开机器人通道面板 ↗</a><a href="https://github.com/Tencent/openclaw-weixin" target="_blank" rel="noopener noreferrer">腾讯通道说明 ↗</a></div><p class="muted">Node.js ${e(w.nodeVersion||'未知版本')} · OpenClaw ${e(w.openclawVersion||'未安装')} · 腾讯通道${w.weixinPluginInstalled?'已安装':'未安装'} · 独立于个人会话观察。</p></section>${w.connected?`<section class="panel"><iframe title="微信机器人通道消息面板" src="/wechat-authorization.html" style="width:100%;height:860px;border:0;border-radius:14px" loading="lazy"></iframe></section>`:''}`;
}
async function refreshWechat(){try{const r=await fetch('/api/v1/wechat/status',{cache:'no-store'});if(!r.ok)throw Error(`服务返回 ${r.status}`);state.wechat=await r.json();}catch(error){state.wechat={python:'未知',clientVersion:'',adapterPackages:[],connected:false,requirements:{},message:`无法读取本机状态：${error.message}`};}render();}
async function refreshSocial(){try{const r=await fetch('/api/v1/social/status',{cache:'no-store'});if(!r.ok)throw Error(`服务返回 ${r.status}`);state.social=await r.json();if(state.social.scanning&&state.view==='wechat'&&!socialRefreshTimer)socialRefreshTimer=setInterval(refreshSocial,3000);if((!state.social.scanning||state.view!=='wechat')&&socialRefreshTimer){clearInterval(socialRefreshTimer);socialRefreshTimer=null;}}catch(error){state.social={scanning:false,accounts:{},events:[],error:`本机观察服务不可用：${error.message}`};}if(state.view==='wechat')render();}
function render(){if(!state.data)return;mausbotPanelCleanup?.();mausbotPanelCleanup=null;document.querySelector('#crumb').textContent=labels[state.view]||'项目详情';document.querySelector('#today').textContent=today();document.querySelectorAll('[data-view]').forEach(a=>a.classList.toggle('active',a.dataset.view===(state.view==='connections'?'settings':state.view==='project'?'projects':['inbox','areas','overview','journal','review','finance','opportunities','wechat','labs'].includes(state.view)?'apps':state.view)));app.innerHTML=({command:()=>commandView(state,{e,head,btn,empty,today,AREAS,taskRow}),ai:()=>aiHubView(state,{e,head,localView:()=>aiView(state,{e,head,btn,empty,today})}),ledger:()=>ledgerView(state,{e,head,empty}),apps:()=>applicationsView({head}),connections:()=>connectionsView(state,{e,head,btn}),labs:()=>aiView(state,{e,head,btn,empty,today,legacyAgent:true}),opportunities:()=>opportunitiesView(state,{e,head,btn,empty,today}),overview,areas:areasView,projects:projectsView,project:projectView,tasks:tasksView,inbox:inboxView,library:libraryView,journal:()=>journalView(state,{e,head,field,select,btn,empty,today}),review:()=>reviewView(state,{e,head,empty,taskRow}),finance:()=>financeView(state,{head,e,btn,empty}),wechat:wechatView,settings:settingsView}[state.view]||(()=>commandView(state,{e,head,btn,empty,today,AREAS,taskRow})))();if(state.view==='settings')mountStoragePanel(app,storagePreparation);if(state.view==='ai'){const target=app.querySelector('#maus-workspace');import('./mausbot-panel.js').then(module=>{if(target?.isConnected)mausbotPanelCleanup=module.mountMausbotPanel(target,{state:state.mausbot});}).catch(()=>{if(target?.isConnected){target.querySelector('#maus-error').textContent='对话面板需要更新工作台服务。请运行 Update-Workspace.cmd 后刷新。';target.querySelector('#maus-activity').textContent='等待工作台服务更新';target.querySelector('#maus-expert').disabled=true;target.querySelector('#maus-input').disabled=true;target.querySelector('#maus-refresh').onclick=()=>location.reload();}});}if(['command','ai','connections'].includes(state.view)&&!state.connectionsPromise&&Date.now()-(state.connectionsCheckedAt||0)>10000){state.connectionsPromise=checkConnections().then(c=>{state.connections=c;state.connectionsCheckedAt=Date.now();state.connectionsPromise=null;if(['command','ai','connections'].includes(state.view))render();}).catch(()=>{state.connectionsPromise=null;});}if(state.view==='command'&&!state.healthPromise&&Date.now()-(state.healthCheckedAt||0)>10000){state.healthPromise=checkDataService().then(h=>{state.health=h;state.healthCheckedAt=Date.now();state.healthPromise=null;if(state.view==='command')render();}).catch(()=>{state.healthPromise=null;});}if((state.view==='command'||state.view==='ai')&&!state.ai.statusPromise&&Date.now()-(state.ai.checkedAt||0)>10000){state.ai.statusPromise=aiStatus().then(s=>{state.ai.status=s;state.ai.checkedAt=Date.now();state.ai.statusPromise=null;if(state.view==='command'||state.view==='ai')render();}).catch(()=>{state.ai.statusPromise=null;});}}
function field(label,name,value='',type='text'){return `<div class="field"><label for="f-${name}">${label}</label>${type==='textarea'?`<textarea id="f-${name}" name="${name}">${e(value)}</textarea>`:`<input id="f-${name}" name="${name}" type="${type}" value="${e(value)}" ${['title','name'].includes(name)?'required maxlength="200"':''}>`}</div>`;}
function select(label,name,values,value){return `<div class="field"><label for="f-${name}">${label}</label><select id="f-${name}" name="${name}">${options(values,value)}</select></div>`;}
function openEditor(kind,id){if(kind==='opportunity'){const row=state.data.opportunities.find(r=>r.id===id)||{};state.editing={kind,collection:'opportunities',id};document.querySelector('#modalTitle').textContent=row.id?'编辑商业机会':'记录商业机会';document.querySelector('#modalEyebrow').textContent='PERSONAL OS';document.querySelector('#modalBody').innerHTML=opportunityFields(row,{field,select})+'<p id="formError" role="alert" class="overdue"></p>';modal.showModal();document.querySelector('#modalBody input').focus();return;}const collection={project:'projects',task:'tasks',item:'items',inbox:'inbox',ledger:'ledger'}[kind];const row=state.data[collection].find(r=>r.id===id);const r=row||{};state.editing={kind,collection,id};document.querySelector('#modalTitle').textContent=(row?'编辑':'新建')+{project:'项目',task:'任务',item:'收藏',inbox:'收件',ledger:'收支'}[kind];document.querySelector('#modalEyebrow').textContent='PERSONAL OS';const pid=r.projectId||(state.view==='project'?state.detail:'');let fields=field(kind==='project'?'项目名称':'标题',kind==='project'?'name':'title',r.name||r.title);if(kind==='ledger')fields+=select('类型','type',{expense:'支出',income:'收入'},r.type||'expense')+field('金额（元）','amount',r.amount===undefined?'':(r.amount/100).toFixed(2))+field('日期','date',r.date||today(),'date')+field('备注','note',r.note,'textarea');else if(kind==='project')fields+=select('所属领域','area',AREAS,r.area||(AREAS[state.detail]?state.detail:'work'))+field('描述','description',r.description,'textarea');else {fields+=select('关联项目','projectId',projects(),pid)+field('备注','note',r.note,'textarea');if(kind==='task')fields+=field('截止日期','dueDate',r.dueDate,'date')+select('状态','status',{todo:'待开始',in_progress:'进行中',done:'已完成'},r.status||'todo');else fields+=field('来源链接（可选）','url',r.url,'url');}document.querySelector('#modalBody').innerHTML=fields+'<p id="formError" role="alert" class="overdue"></p>';modal.showModal();document.querySelector('#modalBody input').focus();}
function download(data){const url=URL.createObjectURL(new Blob([JSON.stringify({app:'personal-os',exportedAt:new Date().toISOString(),data},null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=`personal-os-${today()}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function restore(data, metadata={}) {
  const clean=normalize(data);
  pendingRestore=clean;
  const dialog=document.querySelector('#restoreModal');
  const date=metadata.exportedAt ? new Date(metadata.exportedAt).toLocaleString('zh-CN') : '未记录';
  document.querySelector('#restoreBody').innerHTML=`<p class="note">${e(metadata.name||'最近一次恢复点')}</p><p class="muted">导出时间：${e(date)}${metadata.sourceVersion?` · 数据版本：${e(metadata.sourceVersion)} → 4`:''}</p><table class="backup-table"><caption>恢复前后记录数量</caption><thead><tr><th scope="col">内容</th><th scope="col">当前</th><th scope="col">恢复后</th></tr></thead><tbody>${backupComparison(state.data,clean).map(row=>`<tr><th scope="row">${row.label}</th><td>${row.current??'无法读取'}</td><td>${row.incoming}</td></tr>`).join('')}</tbody></table><p>恢复会替换全部已保存记录，不会合并。替换前的数据会保留为最近恢复点。</p>${Object.keys(state.journalDrafts).length?'<p class="overdue">已有每日记录草稿会保留。恢复后请核对草稿，再决定是否保存。</p>':''}<div class="actions"><button type="button" class="button button-quiet" id="exportBeforeRestore" ${state.data?'':'disabled'}>先导出当前数据</button></div><p id="restoreError" role="alert" class="overdue"></p>`;
  document.querySelector('#exportBeforeRestore').onclick=()=>{download(state.data);toast('已发起当前数据的备份下载');};
  dialog.showModal();
}
document.querySelector('#restoreForm').addEventListener('submit',async event=>{
  if(event.submitter?.value==='cancel')return;
  event.preventDefault();
  if(!pendingRestore)return;
  const button=document.querySelector('#restoreConfirm');button.disabled=true;
  try {
    state.data=await store.save(pendingRestore,{backup:true});
    document.querySelector('#restoreModal').close();route();toast('备份已恢复，替换前的数据已保留为恢复点');
  } catch(error) { document.querySelector('#restoreError').textContent=`恢复失败：${error.message}`; }
  finally { button.disabled=false; }
});
document.querySelector('#restoreModal').addEventListener('close',()=>{pendingRestore=null;});
document.addEventListener('click',async event=>{
  const el=event.target.closest('[data-action]');if(!el)return;
  const {action,id}=el.dataset;
  try{
    if(action==='download-team-config'){
      const response=await fetch('/api/v3/integrations/workspace-config',{cache:'no-store'}),json=await response.json();
      if(!response.ok||!json.ok||!json.result?.mcpServers)throw Error('连接配置暂不可用，请检查开发版数据服务。');
      const url=URL.createObjectURL(new Blob([JSON.stringify(json.result,null,2)],{type:'application/json'}));
      const link=document.createElement('a');link.href=url;link.download='personal-os-mausbot.mcp.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);toast('已导出工作台工具配置，可在 MausBot 中导入。');return;
    }
    if(action==='check-connections'){state.connectionsCheckedAt=0;render();return;}
    if(action==='ledger-refresh'){await loadLedger(state);render();return;}
    if(action==='ledger-create'){
      const title=document.querySelector('#ledgerTitle')?.value??'';
      const goal=document.querySelector('#ledgerGoal')?.value??'';
      await ledgerAction(state,'create',null,{title,goal});
      render();return;
    }
    if(action.startsWith('ledger-')){
      const operation={dispatch:'dispatch',sync:'sync',approve:'approve',reject:'reject',retry:'retry',orchestrate:'orchestrate',finalize:'finalize'}[action.slice(7)];
      if(operation){await ledgerAction(state,operation,id);render();return;}
    }
    if(action.startsWith('agent-')){
      if(state.ai.busy)return toast('正在处理，请稍候。');
      state.ai.busy=true;
      try{
        if(action==='agent-plan'){
          state.ai.agentGoal=document.querySelector('#agentGoal').value;
          state.ai.agentDocument=document.querySelector('#agentDocument').value;
          toast('正在读取文档并生成计划…');
          await agentRequest('plan',{goal:state.ai.agentGoal,document:state.ai.agentDocument});
        }else if(action==='agent-approve'||action==='agent-reject'){
          const run=state.ai.runs.find(r=>r.id===id);
          await agentRequest('decide',{id,planHash:run.planHash,approve:action==='agent-approve'});
        }
        state.ai.runs=(await agentRequest('runs')).runs;
      }finally{state.ai.busy=false;render();}
      return;
    }
    if(action==='ai-open'){location.hash='ai';return;}
    if(action==='ai-send'||action==='ai-brief'){
      const text=(action==='ai-brief'?BRIEF_PROMPT:(document.querySelector('#aiInput')?.value||'')).trim();
      if(!text)return toast('先输入问题。');if(state.ai.busy)return;
      state.ai.model=document.querySelector('#aiModel')?.value||state.ai.status?.model;state.ai.draft='';state.ai.busy=true;state.ai.messages.push({role:'user',content:text});render();
      try{const res=await aiChat(state.ai.messages.map(m=>({role:m.role,content:m.content})),buildAiContext(state,today),fetch,state.ai.model);state.ai.messages.push({role:'assistant',content:res.reply,model:res.model,at:new Date().toISOString()});}
      catch(error){state.ai.messages.push({role:'assistant',content:'',error:error.message,at:new Date().toISOString()});toast('AI 请求失败：'+error.message);}
      state.ai.busy=false;render();return;
    }
    if(action==='ai-clear'){state.ai.messages=[];render();return;}
    if(action==='wechat-refresh'){state.wechat=null;render();return refreshWechat();}
    if(action==='social-refresh')return refreshSocial();
    if(action==='social-start'||action==='social-stop'){
      const route=action==='social-start'?'/api/v1/social/scan/start':'/api/v1/social/scan/stop';
      const response=await fetch(route,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
      if(!response.ok)throw Error(`服务返回 ${response.status}`);
      await refreshSocial();toast(action==='social-start'?'已开始本机只读观察':'已停止观察并清除本次记录');return;
    }
    if(action==='social-reply'){
      const item=state.social?.events?.find(row=>row.id===id);if(!item)return;
      const response=await fetch('/api/v1/social/conversation/open',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({platform:item.platform,conversation:item.conversation})});
      const result=await response.json();if(!response.ok||!result.ok)throw Error(result.message||`服务返回 ${response.status}`);
      state.replying={platform:item.platform,label:item.label,conversation:item.conversation,text:''};render();document.querySelector('#socialReply')?.focus();return;
    }
    if(action==='social-cancel'){state.replying=null;render();return;}
    if(action==='social-send'){
      const draft=state.replying;if(!draft)return;
      const message=draft.text.trim();if(!message)return toast('先输入回复内容。');
      if(!confirm(`即将通过${draft.label}向「${draft.conversation}」发送以下内容：\n\n${message}\n\n确认发送？`))return;
      const response=await fetch('/api/v1/social/messages/send',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({platform:draft.platform,conversation:draft.conversation,text:message})});
      const result=await response.json();
      if(!response.ok)throw Error(`服务返回 ${response.status}`);
      if(result.state==='sent'||result.state==='uncertain')state.replying=null;
      render();toast(result.message||'发送状态未知');return;
    }
    if(action==='discard-draft'){if(confirm('放弃这一天的草稿，回到已保存的记录？')){draftStore.remove(state.journalDate);delete state.journalDrafts[state.journalDate];unsavedDrafts.delete(state.journalDate);delete state.draftErrors[state.journalDate];render();toast('已放弃草稿');}return;}
    if(action==='journal-task')return await commit(d=>journalToTask(d,id,createId('t')),'下一步已生成任务，可安排日期和项目');
    if(action.startsWith('add-')||action.startsWith('edit-'))return openEditor(action.split('-')[1],id);
    if(action==='toggle')return await commit(d=>{const t=d.tasks.find(t=>t.id===id);setTaskStatus(t,el.checked?'done':'todo');},'任务状态已保存');
    if(['delete-task','delete-item','delete-inbox','delete-ledger'].includes(action)){
      if(confirm('删除这条记录？删除前会自动保留恢复点。')){const next=structuredClone(state.data);const collection={'delete-task':'tasks','delete-item':'items','delete-inbox':'inbox','delete-ledger':'ledger'}[action];next[collection]=next[collection].filter(t=>t.id!==id);state.data=await store.save(next,{backup:true});render();toast('记录已删除');}return;
    }
    if(action==='archive')return await commit(d=>{const p=d.projects.find(p=>p.id===id);p.archived=!p.archived;},'项目状态已更新，任务和资料仍保留');
    if(action==='process')return await commit(d=>{const r=d.inbox.find(r=>r.id===id);r.processed=!r.processed;},'收件状态已更新');
    if(action.startsWith('convert-'))return await commit(d=>convertToTask(d,action.slice(8),id),'已生成任务，可在任务页安排日期');
    if(action==='export'){download(state.data);return toast(Object.keys(state.journalDrafts).length?'已下载已保存记录；每日草稿未包含，请先保存草稿':'已发起备份下载');}
    if(action==='import')return document.querySelector('#backupFile').click();
    if(action==='recovery')return await restore(store.recovery());
  }catch(error){render();toast(`操作未保存：${error.message}`);}
});
form.addEventListener('submit',async event=>{if(event.submitter?.value==='cancel')return;event.preventDefault();const {kind,collection,id}=state.editing;let values=Object.fromEntries(new FormData(form));for(const key of Object.keys(values))values[key]=values[key].trim();try{if(kind==='opportunity')values=readOpportunityForm(values);if(kind==='ledger')values.amount=cents(values.amount);await commit(d=>{const row=d[collection].find(r=>r.id===id);if(row){if(kind==='task')setTaskStatus(row,values.status);Object.assign(row,values,{updatedAt:new Date().toISOString()});}else {const created={id:createId(kind),createdAt:today(),...values};if(kind==='task'&&values.status==='done')created.completedAt=new Date().toISOString();d[collection].unshift(created);}},'已保存');modal.close();}catch(error){document.querySelector('#formError').textContent=`保存失败：${error.message}`;}});
document.addEventListener('change',async event=>{const el=event.target;if(el.id==='financeMonth'){if(/^\d{4}-(0[1-9]|1[0-2])$/.test(el.value)){state.financeMonth=el.value;render();}return;}if(el.id==='journalDate'||el.id==='reviewDate'){if(validDate(el.value)){state[el.id]=el.value;if(el.id==='journalDate')navigate('journal/'+el.value);else render();}return;}if(el.dataset.filter){state[el.dataset.filter]=el.type==='checkbox'?el.checked:el.value;render();}if(el.id==='backupFile'&&el.files[0]){try{if(el.files[0].size>MAX_BACKUP_BYTES)throw Error('备份文件超过 10MB');const parsed=readBackup(await el.files[0].text());restore(parsed.data,{...parsed,name:el.files[0].name});}catch(error){toast(`无法恢复：${error.message}`);}finally{el.value='';}}});
document.addEventListener('input',event=>{if(event.target.id==='aiInput'){state.ai.draft=event.target.value;return;}if(event.target.id==='socialReply'&&state.replying){state.replying.text=event.target.value;return;}if(event.target.closest('#journalForm')){state.journalDrafts[state.journalDate]=Object.fromEntries(new FormData(document.querySelector('#journalForm')));unsavedDrafts.add(state.journalDate);try{draftStore.save(state.journalDate,state.journalDrafts[state.journalDate]);unsavedDrafts.delete(state.journalDate);delete state.draftErrors[state.journalDate];document.querySelector('#journalSaveState').textContent='草稿已保留在本机 · 尚未正式保存';}catch(error){state.draftErrors[state.journalDate]=error.message;document.querySelector('#journalSaveState').textContent=`草稿未能保留：${error.message}。请勿关闭页面。`;}document.querySelector('#discardDraft').hidden=false;}if(event.target.id==='search'){const pos=event.target.selectionStart;state.query=event.target.value;render();const input=document.querySelector('#search');input.focus();input.setSelectionRange(pos,pos);}});
document.addEventListener('submit',async event=>{
  if(event.target.id!=='journalForm')return;
  event.preventDefault();
  const date=event.target.dataset.date;
  const values={...Object.fromEntries(new FormData(event.target)),date};
  try{
    const next=structuredClone(state.data);saveJournal(next,values);
    draftStore.check(date);state.data=await store.save(next);try{draftStore.remove(date);}catch(error){toast(`记录已保存，但草稿未清除：${error.message}`);render();return;}delete state.journalDrafts[date];unsavedDrafts.delete(date);delete state.draftErrors[date];render();toast('每日记录已保存');
  }catch(error){toast(`保存失败：${error.message}`);}
});
window.addEventListener('beforeunload',event=>{if(unsavedDrafts.size){event.preventDefault();event.returnValue='';}});
document.addEventListener('toggle',event=>{if(event.target.classList?.contains('local-conversation'))state.ai.localOpen=event.target.open;},true);
window.addEventListener('hashchange',route);
document.addEventListener('keydown',event=>{if(event.target.id==='aiInput'&&event.key==='Enter'&&(event.ctrlKey||event.metaKey)){event.preventDefault();document.querySelector('[data-action="ai-send"]')?.click();}});
window.addEventListener('storage',event=>{if(event.key===null||event.key?.startsWith(DRAFT_PREFIX))toast('其他窗口的草稿已变化。若当前有编辑，请先复制内容，再刷新核对。');});
window.addEventListener('storage',event=>{if(event.key==='personal-os.v1')toast('其他窗口已更新数据，请刷新后继续编辑。');});
document.querySelector('.nav').innerHTML=workspaceNav();
const nav=document.createElement('nav');nav.className='mobile-nav';nav.innerHTML=workspaceNav(true);document.body.append(nav);
document.querySelector('#dataInfo').onclick=()=>navigate('settings');
try{const loaded=draftStore.load();state.journalDrafts=loaded.drafts;if(loaded.errors.length)toast('部分草稿无法读取，原始内容已保留；请勿清除站点数据。');}catch(error){toast(`无法读取草稿：${error.message}`);}
try{state.data=await store.load();route();}catch(error){app.innerHTML=head('暂时无法读取本机数据','原数据没有被替换。请先导出原始数据，再检查或恢复。')+`<p class="overdue">${e(error.message)}</p><button class="button" id="rawBackup">导出原始数据</button>${btn('从备份文件恢复','import','',true)}<input id="backupFile" type="file" accept=".json,application/json" hidden>`;document.querySelector('#rawBackup').onclick=()=>{try{download({raw:localStorage.getItem('personal-os.v1')});}catch(err){toast(err.message);}};}
const hadWorkspaceController=!!navigator.serviceWorker?.controller;
function showUpdateNotice(){const banner=document.querySelector('#updateNotice');if(banner)banner.hidden=false;}
if('serviceWorker' in navigator){
 navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'}).then(registration=>{
  registration.update().catch(()=>{});
  navigator.serviceWorker.addEventListener('controllerchange',()=>{if(hadWorkspaceController)showUpdateNotice();});
  if(registration.waiting)showUpdateNotice();
 }).catch(()=>{});
}
document.querySelector('#refreshWorkspace')?.addEventListener('click',()=>location.reload());

