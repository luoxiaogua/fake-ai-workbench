const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const API='/api/v3/mausbot';

const state={
  bots:[],
  selected:null,
  conversation:null,
  messages:[],
  sending:false,
  pending:null,
  error:'',
  loading:false,
  pollTimer:null,
  abortController:null,
};

const $=s=>document.querySelector(s);
const $$=s=>Array.from(document.querySelectorAll(s));

function setStatus(text){$('#chat-connection').textContent=text;const activity=$('#chat-activity');if(activity)activity.textContent=text;}
function setError(text){$('#chat-error').textContent=text;$('#chat-error').hidden=!text;}
function setBusy(busy){
  state.sending=busy;
  $('#chat-send').disabled=busy||!state.selected||!state.conversation||state.loading||!$('#chat-input').value.trim();
  $('#chat-send').textContent=busy?'正在发送…':'发送';
  $('#chat-input').disabled=busy||!state.selected;
}

async function api(path,body){
  const res=await fetch(API+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,confirm:true})}:{cache:'no-store'});
  const json=await res.json().catch(()=>({}));
  if(!res.ok||json.ok!==true)throw Error(json.error?.code??'mausbot_unavailable');
  return json.result;
}

function renderBots(){
  const box=$('#chat-bots');
  if(!state.bots.length){box.innerHTML='<p class="muted">暂未发现可用专家，请检查 MausBot 连接。</p>';return;}
  box.innerHTML=state.bots.map(b=>`
    <button type="button" data-bot="${escape(b.id)}" class="bot-item ${state.selected===b.id?'selected':''}" aria-pressed="${state.selected===b.id}">
      <span>${escape(b.name)}</span>
      <small>${b.chief?'主协调 · ':''}${escape(b.title||b.model||'专家')}${b.busy?' · 工作中':''}</small>
    </button>
  `).join('');
}

function renderConversation(){
  const bot=state.bots.find(b=>b.id===state.selected);
  $('#chat-bot-name').textContent=bot?bot.name:'未选择专家';
  $('#chat-bot-info').textContent=bot?[bot.instanceId,bot.model].filter(Boolean).join(' / ')||'本机服务':'请从左侧选择专家';
  setError('');
  const box=$('#chat-messages');
  if(!bot){box.innerHTML='<div class="chat-empty">请从左侧选择一位专家开始对话。</div>';return;}
  if(state.loading){box.innerHTML='<div class="chat-empty">正在打开对话…</div>';return;}
  if(state.error){box.innerHTML=`<div class="chat-error-msg">${escape(state.error)}</div>`;return;}
  if(!state.messages.length){box.innerHTML='<div class="chat-empty">暂无对话，直接发消息开始。</div>';return;}
  box.innerHTML=state.messages.map(m=>`
    <article class="msg ${m.role==='user'?'msg-user':'msg-assistant'}">
      <div class="msg-bubble">${escape(m.text)}</div>
      <div class="msg-meta">${m.role==='user'?'你':escape(bot.name)} · ${m.at?new Date(m.at).toLocaleTimeString('zh-CN'):''}</div>
    </article>
  `).join('');
  box.scrollTop=box.scrollHeight;
}

async function loadBots(){
  state.loading=true;setStatus('正在获取专家列表…');paint();
  let next=null;
  try{
    const result=await api('/bots');
    if(!Array.isArray(result.bots))throw Error('mausbot_invalid_reply');
    state.bots=result.bots.map(b=>({
      id:b.id,name:String(b.name??'Bot').slice(0,100),title:String(b.title??'').slice(0,200),
      chief:b.chiefOfStaff===true,busy:b.busy===true,
      model:String(b.model??b.modelSelection?.model??''),instanceId:String(b.instanceId??b.modelSelection?.instanceId??'')
    }));
    state.error='';
    if(!state.selected||!state.bots.find(b=>b.id===state.selected)){
      next=state.bots.find(b=>b.chief)?.id??state.bots[0]?.id??null;
    }
    setStatus('连接正常');
  }catch(e){
    state.error=e.message==='mausbot_pairing_required'?'MausBot 要求先完成桌面端授权。':(e.message==='mausbot_unavailable'?'暂时无法连接 MausBot，请确认原服务正在运行。':e.message||'获取专家列表失败。');
    setStatus('连接失败');
  }finally{state.loading=false;paint();}
  // Loading the conversation waits for the bot list; do it after the busy flag clears, or the guard drops it.
  if(next)await selectBot(next);
  else if(state.selected)await loadConversation();
}

async function selectBot(botId){
  if(!state.bots.find(b=>b.id===botId))return;
  state.selected=botId;
  state.conversation=null;state.messages=[];state.pending=null;state.error='';
  setBusy(false);paint();
  await loadConversation();
}

async function loadConversation(){
  if(!state.selected||state.loading)return;
  state.loading=true;paint();
  try{
    const conv=await api('/conversation?botId='+encodeURIComponent(state.selected));
    if(!conv.taskId||!Array.isArray(conv.messages))throw Error('mausbot_invalid_reply');
    state.conversation=conv;
    state.messages=conv.messages.filter(m=>['user','assistant','bot'].includes(m.role)&&typeof m.text==='string'&&m.text.trim()).map(m=>({
      id:String(m.id??''),role:m.role==='bot'?'assistant':m.role,text:m.text.slice(0,24000),at:String(m.at??'')
    }));
    state.error='';
    setStatus('对话已加载');
  }catch(e){
    state.conversation=null;state.messages=[];
    state.error=e.message==='mausbot_pairing_required'?'MausBot 要求先完成桌面端授权。':e.message||'加载对话失败。';
    setStatus('加载失败');
  }finally{state.loading=false;paint();}
}

async function sendMessage(){
  if(!state.selected||!state.conversation||state.sending||state.loading||!$('#chat-input').value.trim())return;
  const text=$('#chat-input').value.trim();
  const requestId=crypto.randomUUID();
  state.pending={requestId,botId:state.selected,taskId:state.conversation.taskId,text};
  state.sending=true;state.error='';setBusy(true);paint();
  try{
    const result=await api('/send',{...state.pending});
    if(result.accepted!==true||result.requestId!==requestId)throw Error('mausbot_invalid_reply');
    state.pending=null;$('#chat-input').value='';$('#chat-counter').textContent='0 / 8000';
    state.error='';
    setStatus(result.source==='cloud'?'已收到云端回复':'已发送，等待回复…');
  }catch(e){
    state.error=e.message==='mausbot_pairing_required'?'MausBot 要求先完成桌面端授权。':e.message||'发送失败，草稿已保留。';
    setStatus('发送失败');
  }finally{state.sending=false;setBusy(false);paint();await loadConversation();}
}

async function poll(){
  if(!state.selected||!state.conversation)return;
  try{
    const events=await api('/events?botId='+encodeURIComponent(state.selected)+'&threadId='+encodeURIComponent(state.conversation.taskId)+'&after=0');
    if(Array.isArray(events)){
      const latest=events.findLast(e=>e.type==='turn.completed'||e.type==='turn.started');
      if(latest){
        const label={'turn.started':'正在执行','turn.completed':latest.ok===true?'执行完成':'执行失败'}[latest.type]||'执行中';
        setStatus(label);
        if(latest.type==='turn.completed')await loadConversation();
      }
    }
  }catch{/* 轮询失败不打断对话 */ }
}

function paint(){
  renderBots();renderConversation();
  const input=$('#chat-input');
  input.placeholder=state.selected?'给专家发送消息…':'请先选择专家';
  input.maxLength=8000;
  $('#chat-counter').textContent=(input?input.value.length:0)+' / 8000';
  if(state.error)setError(state.error);
}

function init(){
  $('#chat-bots').addEventListener('click',e=>{const b=e.target.closest('[data-bot]');if(b)selectBot(b.dataset.bot);});
  $('#chat-form').addEventListener('submit',e=>{e.preventDefault();sendMessage();});
  $('#chat-input').addEventListener('input',()=>{$('#chat-counter').textContent=$('#chat-input').value.length+' / 8000';setBusy(state.sending);});
  $('#chat-refresh').addEventListener('click',()=>{state.conversation=null;state.messages=[];loadBots();});
  $('#chat-retry').addEventListener('click',()=>{if(state.pending)sendMessage();else loadConversation();});
  loadBots();
  state.pollTimer=setInterval(poll,5000);
}
init();
