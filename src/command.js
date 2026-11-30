// Personal OS 3.0 · 指挥中心（到家打开的第一屏）
// 聚合模块看板入口 + 本机服务健康状态。AI 入口可见，但未接通时明确标注，不伪造结果。
import {mausbotConnectionState} from './team-view.js';
export async function checkDataService(fetcher = fetch) {
  try {
    const response = await fetcher('/api/v3/health', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw Error(`HTTP ${response.status}`);
    const info = await response.json();
    if(info.ok!==true||info.apiVersion!==3)throw Error('invalid_service');
    return { health: 'online', storage: info.storage || 'sqlite', apiVersion: info.apiVersion };
  } catch {
    return { health: 'offline' };
  }
}

const glyphs={command:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',ai:'<path d="m12 3 2.8 6.2L21 12l-6.2 2.8L12 21l-2.8-6.2L3 12l6.2-2.8Z"/>',projects:'<path d="M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',tasks:'<rect x="4" y="3" width="16" height="18" rx="3"/><path d="m8 12 3 3 5-6"/>',library:'<path d="M4 3h5v18H4zm8 0h5v18h-5zm6 2 3-1 3 15-3 1"/>',apps:'<rect x="3" y="3" width="8" height="8" rx="2"/><path d="M16 3h5v8h-5zM3 16h8v5H3zm15-2v8m-4-4h8"/>',settings:'<circle cx="12" cy="12" r="3"/><path d="m10 3-1 3-3 1-3 3v4l3 3 3 1 1 3h4l1-3 3-1 3-3v-4l-3-3-3-1-1-3Z"/>'};
export const uiIcon=key=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${glyphs[key]||glyphs.apps}</svg>`;
export function workspaceNav(mobile=false){
 const core=[['command','总览'],['ai','AI 专家'],['ledger','任务账本'],['projects','项目'],['tasks','任务'],['library','资料库']];
 if(mobile)return [...core.slice(0,4),['apps','应用']].map(([key,label])=>`<a href="#${key}" data-view="${key}">${uiIcon(key)}<span>${label}</span></a>`).join('');
 return `<div class="nav-group-label">工作空间</div>${core.map(([key,label])=>`<a class="nav-link" href="#${key}" data-view="${key}"><span class="nav-icon">${uiIcon(key)}</span>${label}${key==='ai'?'<span class="nav-beta">BETA</span>':''}</a>`).join('')}<div class="nav-group-label nav-group-secondary">管理</div><a class="nav-link" href="#apps" data-view="apps"><span class="nav-icon">${uiIcon('apps')}</span>应用中心</a><a class="nav-link" href="#settings" data-view="settings"><span class="nav-icon">${uiIcon('settings')}</span>设置与备份</a>`;
}

export function commandView(state,{e,btn,empty,today,taskRow}){
 const d=state.data,projects=d.projects.filter(p=>!p.archived),open=d.tasks.filter(t=>t.status!=='done'&&!d.projects.find(p=>p.id===t.projectId)?.archived);
 const focused=[...open].sort((a,b)=>(a.dueDate||'9999').localeCompare(b.dueDate||'9999')).slice(0,4);
 const overdue=open.filter(t=>t.dueDate&&t.dueDate<today()).length,inProgress=open.filter(t=>t.status==='in_progress').length;
 const aiReady=state.ai?.status?.available===true;
 return `<div class="workspace-heading"><div><div class="eyebrow">YOUR PERSONAL OPERATING SYSTEM</div><h1>少一点切换，多一点推进。</h1><p>把目标、行动和 AI 协作，放在同一个工作空间。</p></div>${btn('＋ 新建任务','add-task')}</div>
 <section class="workspace-hero"><div class="hero-copy"><span class="hero-kicker">从目标到行动</span><h2>把想做的事，<br>变成正在发生的事。</h2><p>你决定方向，专家团队协助拆解、研究与推进。<br>每一份成果，都有清晰的下一步。</p><a class="button button-primary" href="#ai">进入 AI 协作 <span>↗</span></a><span class="hero-note">项目与任务已就绪 · 按需连接专家</span></div><div class="orbit-visual" aria-hidden="true"><div class="orbit-ring ring-one"></div><div class="orbit-ring ring-two"></div><div class="orbit-core">${uiIcon('ai')}</div><div class="orbit-node node-one">研究</div><div class="orbit-node node-two">执行</div><div class="orbit-node node-three">复盘</div><span class="orbit-caption">ONE GOAL. A CONNECTED TEAM.</span></div></section>
 <div class="workspace-metrics"><div><span>待推进任务</span><strong>${open.length}<small>项</small></strong></div><div><span>进行中</span><strong>${inProgress}<small>项</small></strong></div><div><span>活跃项目</span><strong>${projects.length}<small>个</small></strong></div><div><span>需要关注</span><strong class="${overdue?'metric-alert':''}">${overdue}<small>项逾期</small></strong></div></div>
 <div class="workspace-columns"><section class="panel focus-panel"><div class="panel-head"><div><div class="eyebrow">NEXT ACTIONS</div><h2>接下来做什么</h2></div><a class="text-link" href="#tasks">全部任务 ↗</a></div>${focused.map(taskRow).join('')||empty('还没有待推进的任务。添加一件今天能完成的小事。')}</section>
 <section class="panel projects-panel"><div class="panel-head"><div><div class="eyebrow">IN MOTION</div><h2>正在推进的项目</h2></div><a class="text-link" href="#projects">查看全部 ↗</a></div>${projects.slice(0,4).map((p,i)=>{const tasks=d.tasks.filter(t=>t.projectId===p.id),done=tasks.filter(t=>t.status==='done').length,progress=tasks.length?Math.round(done/tasks.length*100):0;return `<a class="project-summary" href="#project/${e(p.id)}"><span class="project-monogram tone-${i%3}">${e(p.name.slice(0,1))}</span><div><strong>${e(p.name)}</strong><small>${tasks.length} 项任务 · ${progress}% 完成</small></div><span class="summary-arrow">↗</span></a>`;}).join('')||empty('创建一个项目，开始积累进展。')}</section></div>
 <div class="workspace-footer"><span><i class="connection-dot ${aiReady?'connected':''}"></i>${aiReady?'本地模型已连接':'本地模型待连接'} · 业务数据保存在当前浏览器</span><a href="#connections">查看连接与待审任务 ↗</a></div>`;
}

export function applicationsView({head}){
 const card=(icon,title,description,href,label='打开')=>`<a class="app-tile" href="${href}"><span class="app-tile-icon">${uiIcon(icon)}</span><h3>${title}</h3><p>${description}</p><span class="app-tile-action">${label} ↗</span></a>`;
 return head('应用中心','按需打开工具，让主工作区保持专注。')+`<section class="application-section"><div class="section-intro"><h2>日常与长期积累</h2><p>已有的业务功能集中在这里，数据保持原样。</p></div><div class="app-catalog">${card('tasks','收件箱','快速收集想法与待整理事项。','#inbox')}${card('projects','我的领域','按工作、学习、生活等领域组织项目。','#areas')}${card('library','每日记录','记录进展、阻塞与下一步。','#journal')}${card('command','每周回顾','查看一周行动与完成情况。','#review')}${card('tasks','收支账本','管理个人收支记录。','#finance')}${card('ai','商业机会','整理假设、证据与验证计划。','#opportunities')}</div></section><section class="application-section legacy-section"><div class="section-intro"><h2>旧版实验区</h2><p>这些原型尚未进入当前主工作流。仅保留历史入口，不自动启动相关服务。</p></div><div class="app-catalog">${card('ai','文档任务原型','早期的固定文档分析与任务草稿试验。','#labs','查看旧原型')}${card('apps','消息接入原型','QQ / 微信接入试验，独立于当前专家团队。','#wechat','查看旧原型')}</div></section>`;
}

export function aiHubView(state,helpers){
 const ready=state.ai?.status?.available;
 return helpers.head('AI 专家','和真实专家对话，让 MausBot 理解目标并组织团队。')+`<section class="maus-workspace" id="maus-workspace" aria-label="MausBot 对话工作区"><aside class="maus-team"><div class="maus-team-head"><span class="eyebrow">YOUR AGENT TEAM</span><h2>我的专家团队</h2><button class="button button-quiet" id="maus-expert" type="button">对话配置专家 ＋</button></div><div id="maus-bots"></div><section id="maus-experts" aria-label="专家创建进度"></section><a class="maus-review-link" href="/team.html">审阅专家交付 ↗</a><a class="maus-review-link" href="/chat.html">全屏对话工作台 ↗</a></aside><div class="maus-conversation"><header class="maus-chat-head"><div><strong id="maus-name">MausBot</strong><small id="maus-model">连接原生对话与专家团队</small></div><div class="actions"><button class="button button-quiet" id="maus-focus" type="button" aria-pressed="false">专注模式</button><button class="button button-quiet" id="maus-refresh" type="button">重新连接</button><a data-maus-native href="http://127.0.0.1:18819/" target="_blank" rel="noopener noreferrer">原生页面 ↗</a></div></header><div class="maus-chat-activity" id="maus-activity" role="status">正在连接…</div><div id="maus-messages" class="maus-messages" role="log" aria-label="当前专家的对话" aria-live="polite"><div class="maus-welcome"><h2>说说你想解决什么。</h2><p>MausBot 会分析目标、澄清关键问题，并创建或复用合适的专家。</p></div></div><p id="maus-error" class="maus-error" role="status"></p><form id="maus-form" class="maus-composer"><label class="sr-only" for="maus-input">给 MausBot 或专家发消息</label><textarea id="maus-input" rows="3" maxlength="8000" placeholder="例如：我想持续研究家具供应链，帮我判断需要哪些专家…"></textarea><div class="maus-compose-footer"><span>发送到所选机器人的当前模型；仅发送你输入的内容。</span><button class="button button-primary" id="maus-send" type="submit" disabled>发送给机器人</button></div></form></div></section><details class="local-conversation" ${state.ai?.localOpen||state.ai?.messages?.length?'open':''}><summary><span>${uiIcon('ai')}本地模型对话</span><span class="local-model-state">${ready?'已连接':'待连接'} · 展开</span></summary><div class="local-conversation-body">${helpers.localView()}</div></details>`;
}
export async function checkConnections(fetcher=fetch){
 try{
  const response=await fetcher('/api/v3/integrations/status',{cache:'no-store',signal:AbortSignal.timeout(9000)});
  const json=await response.json();
  if(!response.ok||json.ok!==true||json.result?.api?.connected!==true||!json.result?.checkedAt)throw Error('invalid_status');
  return json.result;
 }catch{return {checkedAt:new Date().toISOString(),api:{connected:false},localAi:{available:false},mausbot:{state:'unknown',connected:false,interfaceAvailable:false,toolsAvailable:false,engineVerified:false,workspaceToolsVerified:false,workspaceAttachmentVerified:false,ready:false,message:'无法读取 MausBot 连接状态。'},bridge:{shared:false,pendingDrafts:0},error:'status_unavailable'};}
}

export function connectionsView(state,{e,head,btn}){
 const c=state.connections,unknown=!c?.api?.connected;
 const maus=c?.mausbot??{},ai=c?.localAi??{},bridge=c?.bridge??{};
 const nativeUrl=/^http:\/\/127\.0\.0\.1(?::\d+)?$/.test(maus.url??'')?maus.url:null;
 const row=(title,connected,detail,statusText)=>`<article class="connection-card"><div class="connection-card-head"><h2>${title}</h2><span class="connection-badge ${connected?'is-ready':''}">${statusText??(connected?'已连接':'待处理')}</span></div><p>${e(detail)}</p></article>`;
 const mausStatus=unknown?{label:'MausBot 待检查',note:'数据服务未连接，暂时无法核验 MausBot。',connected:false,ready:false}:mausbotConnectionState(maus);
 const mausText=unknown?'数据服务未连接，暂时无法核验 MausBot。':maus.state==='not_installed'?'尚未安装。运行开发目录中的 Connect-Agent-Team.cmd 完成安装与启动。':mausStatus.note;
 const mausReady=!unknown&&mausStatus.ready===true;
 const mausBadge=mausReady?'执行就绪':(!unknown&&mausStatus.connected?'执行未就绪':'待处理');
 return head('连接与运行','查看实际连接结果，再决定下一步。',btn('重新检查','check-connections','',true))+`<div class="connection-grid">${row('工作台数据服务',!unknown,unknown?'请运行 Start-Agent-Team-Dev.cmd，启动开发副本。':'服务已连接。业务主数据仍保存在当前浏览器，未自动迁移。')}${row('本地 Ollama',!unknown&&ai.available,unknown?'等待数据服务连接。':ai.available?`已发现模型 ${ai.model}。模型推理仍以实际请求结果为准。`:'尚未连接。运行 Start-Local-AI.cmd，复用 WSL 中已有的 Qwen 模型。')}${row('MausBot 团队',mausReady,mausText,mausBadge)}${row('项目共享',!unknown&&bridge.shared,unknown?'等待数据服务连接。':bridge.shared?`已共享 ${bridge.projectCount} 个项目、${bridge.taskCount} 项任务；有 ${bridge.pendingDrafts} 份待审草稿。`:'尚未共享项目。在团队工作区选择要交给专家的上下文。')}</div><section class="panel connection-actions"><h2>继续你的工作</h2><p class="muted">在 MausBot 中与主 Bot 对话，在工作台中审阅专家提交的行动。</p><div class="actions"><a class="button button-primary" href="/team.html">审阅团队任务 ↗</a>${btn('导出团队工具配置','download-team-config','',true)}${maus.connected&&nativeUrl?`<a class="button button-quiet" href="${e(nativeUrl)}" target="_blank" rel="noopener noreferrer">打开 MausBot ↗</a>`:''}<a class="button button-quiet" href="/cloud.html">云模型配置与分析 ↗</a><a class="button button-quiet" href="#ai">返回 AI 专家</a></div></section><p class="muted">${c?.checkedAt?'最近检查：'+e(new Date(c.checkedAt).toLocaleString('zh-CN')):'正在检查连接…'}</p>`;
}
