const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const KEY='personal-os.mausbot-composer.v1';
const errors={mausbot_pairing_required:'MausBot 要求先配对此工作台。请在原生桌面端完成程序连接授权，再重试；草稿会保留。',not_found:'工作台服务需要更新：请重启数据服务后刷新本页。',mausbot_unavailable:'暂时无法连接 MausBot。请确认原服务仍在运行；也可打开原生页面检查登录。',mausbot_invalid_reply:'MausBot 返回了无法确认的结果，请刷新后重试。',request_id_conflict:'这条消息的重试内容不一致，请保留现有草稿并检查原生对话。',invalid_message:'请输入 1–8000 字的消息，并选择有效的机器人。',unauthorized:'工作台数据服务身份验证未通过，请检查服务后刷新。',invalid_expert_state:'专家状态参数无效。',invalid_expert_transition:'不能从这个状态执行该操作，请刷新后重试。',expert_state_conflict:'专家状态刚被其他窗口更改，请刷新后重试。',expert_bot_missing:'这位专家还没有绑定真实 Bot，无法暂停或归档。',mausbot_control_failed:'MausBot 暂时无法执行该操作，状态未改变，请稍后重试。',expert_intent_not_found:'找不到这位专家的登记记录，请刷新后重试。'};
export function messagesMarkup(messages,assistantName='MausBot',bots=[]){
 return messages.map(m=>{
  const text=String(m.text??'');
  const linked=m.role==='assistant'?bots.filter(b=>!b.chief&&(text.includes(b.id)||(b.name.length>1&&text.includes(b.name)))).slice(0,4):[];
  return `<article class="maus-message ${m.role==='user'?'is-user':'is-assistant'}"><small>${m.role==='user'?'你':escape(assistantName)}</small><div>${escape(text)}</div>${linked.length?`<nav class="maus-message-links" aria-label="相关专家">${linked.map(b=>`<button type="button" data-maus-linked-bot="${escape(b.id)}">与 ${escape(b.name)} 对话 ↗</button>`).join('')}</nav>`:''}</article>`;
 }).join('');
}
export function expertCardsMarkup(experts=[],bots=[],rosterReady=true){
 // One native Bot is one expert card, and a live role always outranks a retired duplicate of the same Bot.
 const rank=expert=>['active','paused'].includes(expert?.state)?1:0;
 const unique=experts.filter((expert,index,list)=>{
  if(!expert?.botId)return true;
  const peers=list.filter(other=>other?.botId===expert.botId);
  const best=peers.reduce((a,b)=>rank(b)>rank(a)||(rank(b)===rank(a)&&list.indexOf(b)<list.indexOf(a))?b:a);
  return expert===best;
 });
 return unique.slice(0,8).map(e=>{
  const live=rosterReady&&['active','paused'].includes(e.state)&&bots.some(b=>b.id===e.botId&&b.name.normalize('NFKC').trim().replace(/\s+/g,' ')===e.name);
  const label=!rosterReady?'正在同步':e.state==='archived'?'已归档':e.state==='paused'?'已暂停':live?(e.origin==='reused'?'已复用':'已登记'):e.state==='active'?'需重新核对':e.state==='unknown'?'创建结果待核对':'正在创建 / 待核验';
  const actions=live?`${e.state==='paused'?`<button type="button" class="button button-quiet" data-maus-expert-action="active" data-maus-expert-request="${escape(e.requestId)}">恢复</button>`:`<button type="button" class="button button-quiet" data-maus-expert-action="paused" data-maus-expert-request="${escape(e.requestId)}">暂停</button>`}<button type="button" class="button button-quiet" data-maus-expert-action="archived" data-maus-expert-request="${escape(e.requestId)}">归档</button>`:'';
  return `<details class="maus-expert-card"><summary><strong>${escape(e.name)}</strong><span>${label}</span></summary><p>${escape(e.goal)}</p><dl><dt>职责</dt><dd>${escape(e.responsibilities)}</dd><dt>交付</dt><dd>${escape(e.deliverables)}</dd><dt>边界</dt><dd>${escape(e.boundaries)}</dd></dl><small>${e.privacy==='localOnly'?'仅限本地处理':'仅使用已授权材料'} · 模型与工具就绪情况待验证</small>${live?`<button type="button" class="button button-quiet" data-maus-expert-bot="${escape(e.botId)}">与专家对话</button>`:''}${actions}</details>`;
 }).join('');
}
export function mountMausbotPanel(root,{state={},fetcher=fetch,storage=localStorage}={}){
 let alive=true,poll,teamRun=null,expertRun=null,conversationRun=null,sequence=0,controller;
 const $=s=>root.querySelector(s);
 state.bots??=[];state.messages??=[];state.draft??='';state.drafts??={};
 if(!state.composerLoaded){
  try{
   const saved=JSON.parse(storage.getItem(KEY)??'null');
   if(saved&&typeof saved.draft==='string'){
    state.draft=saved.draft;state.pending=saved.pending??null;
    state.drafts=saved.drafts&&typeof saved.drafts==='object'&&!Array.isArray(saved.drafts)?saved.drafts:{};
    if(saved.selected)state.selected=saved.selected;
    if(state.pending?.botId)state.selected=state.pending.botId;
   }
  }catch{}
  state.composerLoaded=true;
 }
 const save=()=>{try{storage.setItem(KEY,JSON.stringify({draft:state.draft,drafts:state.drafts,selected:state.selected,pending:state.pending??null}));}catch{state.error='当前草稿无法保存，请复制消息后再离开页面。';}};
 const request=async(path,body,signal)=>{
  let response,json;
  try{
   const timeout=AbortSignal.timeout(12000);
   response=await fetcher('/api/v3/mausbot/'+path,{...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{cache:'no-store'}),signal:signal?AbortSignal.any([signal,timeout]):timeout});
   json=await response.json();
  }catch{if(signal?.aborted)throw Error('superseded');throw Error('mausbot_unavailable');}
  if(!response.ok||json.ok!==true)throw Error(errors[json.error?.code]?json.error.code:response.status===404?'not_found':'mausbot_unavailable');
  return json.result;
 };
 const paint=()=>{
  if(!alive)return;
  const bot=state.bots.find(b=>b.id===state.selected);
  const teamHTML=state.bots.map(b=>`<button type="button" data-maus-bot="${escape(b.id)}" class="maus-bot ${state.selected===b.id?'selected':''}" aria-pressed="${state.selected===b.id}" ${state.pending?'disabled':''}><span>${escape(b.name)}</span><small>${b.chief?'主协调 · ':''}${escape(b.title||b.model||'专家')}${b.busy?' · 工作中':''}</small></button>`).join('')||'<p class="muted">正在连接本机 MausBot…</p>';
  if($('#maus-bots').innerHTML!==teamHTML)$('#maus-bots').innerHTML=teamHTML;
  const cards=$('#maus-experts');
  if(cards){const html=state.expertError?`<p class="muted">${escape(state.expertError)}</p>`:expertCardsMarkup(state.experts,state.bots,state.teamLoaded===true);if(cards.innerHTML!==html)cards.innerHTML=html;}
  $('#maus-name').textContent=bot?.name??'MausBot';
  $('#maus-model').textContent=bot?[bot.instanceId,bot.model].filter(Boolean).join(' / '):'本机服务 · 原生会话';
  const execution=state.conversation?.execution;
  const executionLabel={idle:'当前空闲',running:'正在执行',completed:'执行完成',failed:'执行失败',stalled:'执行停滞','needs-input':'等待你的操作'};
  $('#maus-activity').textContent=state.loadingConversation?'正在打开对话…':execution?.available?`已同步 · ${executionLabel[execution.state]??'执行状态未知'}`:execution?'对话已同步 · 执行状态暂不可用':state.conversation?.busy?'正在回复…':state.conversation?'已连接 · 对话已同步':state.error?'连接暂不可用，可点击重试':'正在连接…';
  $('#maus-error').textContent=state.error??'';
  const messages=$('#maus-messages');
  const html=messagesMarkup(state.messages,bot?.name,state.bots.filter(b=>b.id!==state.selected))||(!bot&&!state.error?'<div class="maus-welcome"><h2>正在连接本机 MausBot…</h2><p>正在同步专家名单和当前对话。</p></div>':state.loadingConversation?'<div class="maus-welcome"><h2>正在打开对话…</h2><p>正在读取这位专家的消息。</p></div>':state.error?'<div class="maus-welcome"><h2>暂时无法连接对话</h2><p>草稿已保留。点击“重新连接”，或在原生页面继续。</p></div>':`<div class="maus-welcome"><h2>${escape(bot?.name??'MausBot')}，准备就绪</h2><p>直接说说你想解决什么。已有专家会接着当前对话为你工作。</p></div>`);
  if(messages.innerHTML!==html){const nearBottom=messages.scrollHeight-messages.scrollTop-messages.clientHeight<80;const top=messages.scrollTop;messages.innerHTML=html;messages.scrollTop=state.scrollToLatest||nearBottom||!Number.isFinite(top)?messages.scrollHeight:top;state.scrollToLatest=false;}
  messages.setAttribute?.('aria-busy',String(!!state.loadingConversation));
  if($('#maus-input').value!==state.draft)$('#maus-input').value=state.draft;
  $('#maus-input').placeholder=`给 ${bot?.name??'MausBot'} 发消息…`;
  $('#maus-input').readOnly=!!state.pending;$('#maus-input').disabled=!state.selected;
  $('#maus-send').disabled=!!state.sending||!state.conversation||state.loadingConversation||!state.draft.trim();
  $('#maus-send').textContent=state.sending?'正在发送…':state.pending?'重试这条消息':'发送';
 };
 function loadConversation({force=false}={}){
  if(!alive||!state.selected)return Promise.resolve();
  if(!force&&conversationRun)return conversationRun;
  const selected=state.selected,ticket=++sequence;
  controller?.abort();controller=new AbortController();
  const signal=controller.signal;
  state.loadingConversation=!state.conversation;paint();
  const run=(async()=>{
   try{
    const conversation=await request('conversation?botId='+encodeURIComponent(selected),undefined,signal);
    if(!alive||ticket!==sequence||selected!==state.selected)return;
    if(conversation.botId!==selected||!Array.isArray(conversation.messages)||!conversation.taskId)throw Error('mausbot_invalid_reply');
    state.conversation=conversation;state.messages=conversation.messages;
    state.error=state.pending?'上次发送结果待核对。重试会使用原消息编号，避免重复发送。':'';
   }catch(error){
    if(!alive||ticket!==sequence||error.message==='superseded')return;
    state.conversation=null;state.error=errors[error.message]??'连接暂不可用，请重新连接。';
   }finally{
    if(alive&&ticket===sequence){state.loadingConversation=false;conversationRun=null;paint();}
   }
  })();
  conversationRun=run;return run;
 }
 function selectBot(botId,{focus=false}={}){
  if(!alive||state.pending||!state.bots.some(b=>b.id===botId))return;
  if(state.selected)state.drafts[state.selected]=state.draft;
  state.selected=botId;state.draft=typeof state.drafts[botId]==='string'?state.drafts[botId]:'';
  state.conversation=null;state.messages=[];state.error='';state.scrollToLatest=true;
  save();paint();loadConversation({force:true});
  if(focus)$('#maus-input').focus();
 }
 function refreshExperts(){
  if(expertRun)return expertRun;
  expertRun=request('experts').then(result=>{if(!alive)return;if(!Array.isArray(result.experts))throw Error();state.experts=result.experts;state.expertError='';}).catch(()=>{if(alive){state.experts=[];state.expertError='专家登记暂不可用，已有专家对话不受此项影响。';}}).finally(()=>{expertRun=null;paint();});
  return expertRun;
 }
 function refreshTeam(){
  if(teamRun)return teamRun;
  teamRun=(async()=>{
   try{
    const result=await request('bots');if(!alive)return;
    if(!Array.isArray(result.bots))throw Error('mausbot_invalid_reply');state.bots=result.bots;state.teamLoaded=true;
    if(/^http:\/\/127\.0\.0\.1(?::\d+)?$/.test(result.endpoint??''))root.querySelectorAll?.('a[data-maus-native]').forEach(link=>{link.href=result.endpoint+'/';});
    if(!state.selected||!state.bots.some(b=>b.id===state.selected)){
     if(state.pending){state.error='待核对消息对应的专家暂不在名单中，请先在原生页面核对。';state.conversation=null;return;}
     const next=state.bots.find(b=>b.chief)?.id??state.bots[0]?.id;
     if(next){if(!state.selected&&state.draft)state.drafts[next]=state.draft;selectBot(next);}
     else {state.conversation=null;state.error='MausBot 暂无可用机器人，请在原生页面完成设置。';}
    }else if(!conversationRun)loadConversation();
   }catch(error){if(alive){state.teamLoaded=false;state.error=errors[error.message]??'暂时无法读取专家名单。';}}
   finally{teamRun=null;paint();}
  })();return teamRun;
 }
 function refreshAll(){refreshExperts();return refreshTeam();}
 $('#maus-input').addEventListener('input',event=>{state.draft=event.target.value;if(state.selected)state.drafts[state.selected]=state.draft;save();$('#maus-send').disabled=!!state.sending||!state.conversation||state.loadingConversation||!state.draft.trim();});
 $('#maus-input').addEventListener('keydown',event=>{if(event.key==='Enter'&&(event.ctrlKey||event.metaKey)&&!event.isComposing){event.preventDefault();$('#maus-form').requestSubmit?.();}});
 $('#maus-bots').addEventListener('click',event=>{const button=event.target.closest('[data-maus-bot]');if(button)selectBot(button.dataset.mausBot,{focus:true});});
 $('#maus-messages').addEventListener('click',event=>{const button=event.target.closest('[data-maus-linked-bot]');if(button)selectBot(button.dataset.mausLinkedBot,{focus:true});});
 $('#maus-experts')?.addEventListener('click',event=>{
  const action=event.target.closest('[data-maus-expert-action]');
  if(action&&!event.target.closest('[data-maus-expert-bot]')){
   if(state.expertBusy)return;
   state.expertBusy=true;state.expertError='';paint();
   request('experts/state',{confirm:true,requestId:action.dataset.mausExpertRequest,state:action.dataset.mausExpertAction})
    .then(()=>refreshExperts())
    .catch(error=>{state.expertError=errors[error.message]??'专家状态更新失败，请重试。';})
    .finally(()=>{state.expertBusy=false;paint();});
   return;
  }
  const button=event.target.closest('[data-maus-expert-bot]');if(button)selectBot(button.dataset.mausExpertBot,{focus:true});
 });
 $('#maus-refresh').addEventListener('click',()=>{if(state.selected)loadConversation({force:true});refreshAll();});
 $('#maus-focus')?.addEventListener('click',()=>{const expanded=root.classList.toggle('is-expanded');$('#maus-focus').textContent=expanded?'退出专注':'专注模式';$('#maus-focus').setAttribute('aria-pressed',String(expanded));});
 $('#maus-expert').addEventListener('click',()=>{if(state.pending)return;selectBot(state.bots.find(b=>b.chief)?.id??state.selected,{focus:true});state.draft='我想请你根据需求安排合适的专家，我的目标是：';state.drafts[state.selected]=state.draft;save();paint();});
 $('#maus-form').addEventListener('submit',async event=>{
  event.preventDefault();if(state.sending||!state.conversation||state.loadingConversation||!state.draft.trim())return;
  state.pending??={requestId:crypto.randomUUID(),botId:state.selected,taskId:state.conversation.taskId,text:state.draft};
  if(state.pending.botId!==state.selected)return;
  state.sending=true;state.error='';save();paint();
  try{
   const result=await request('send',{...state.pending,confirm:true});
   if(result.accepted!==true||result.requestId!==state.pending.requestId)throw Error('mausbot_invalid_reply');
   const accepted=state.pending;state.pending=null;state.draft='';state.drafts[accepted.botId]='';state.error='';state.scrollToLatest=true;save();
  }catch(error){state.error=(errors[error.message]??'发送结果待核对。')+' 草稿已保留，重试会使用原消息编号。';}
  finally{state.sending=false;paint();if(alive&&!state.pending)loadConversation({force:true});}
 });
 paint();refreshAll();poll=setInterval(refreshAll,5000);
 return ()=>{alive=false;sequence++;controller?.abort();clearInterval(poll);};
}
