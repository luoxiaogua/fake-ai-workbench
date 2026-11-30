import {LocalStorageAdapter} from './data.js';
import {buildCloudContext,cloudRequest} from './cloud-client.js';
const $=selector=>document.querySelector(selector),e=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const store=new LocalStorageAdapter(globalThis.localStorage,{initialData:{projects:[],tasks:[],items:[]}});
let config=null,data={projects:[],tasks:[]},busy=false;
function notice(text,error=false){$('#message').textContent=text;$('#message').className=error?'error':'';}
async function guarded(action){if(busy)return;busy=true;document.querySelectorAll('button').forEach(b=>b.disabled=true);try{await action();}catch(error){notice(error.message,true);}finally{busy=false;document.querySelectorAll('button').forEach(b=>b.disabled=false);}}
function showStatus(){
  $('#config-status').textContent=!config?.configured?'尚未配置':config.lastTest?.ok?'测试调用成功':config.lastTest?'最近测试失败':'配置已保存 · 尚未测试调用';
  $('#destination').textContent=config?.configured?`${new URL(config.baseUrl).host} · ${config.model}`:'请先保存 API 地址和模型';
}
async function loadConfig(){
  config=await cloudRequest('config');$('#base-url').value=config.baseUrl;$('#cloud-model').value=config.model;$('#api-key').value='';showStatus();$('#cloud-consent').checked=false;
}
function preview(){
  $('#cloud-consent').checked=false;
  const context=buildCloudContext(data,$('#cloud-project').value);
  $('#payload-preview').textContent=JSON.stringify({message:$('#cloud-question').value,context},null,2);
}
$('#config-form').onsubmit=event=>{event.preventDefault();guarded(async()=>{
  if(!config)throw Error('请先点击“重新读取配置”，确认当前服务已连接。');
  try{config=await cloudRequest('config',{baseUrl:$('#base-url').value,model:$('#cloud-model').value,apiKey:$('#api-key').value,baseRevision:config.revision,confirm:true});}
  finally{$('#api-key').value='';}
  $('#cloud-consent').checked=false;showStatus();notice('云模型配置已保存，尚未发送请求。可点击测试连接。');
});};
$('#reload-config').onclick=()=>guarded(async()=>{await loadConfig();notice('已读取配置，API Key 不会返回页面。');});
$('#test-cloud').onclick=()=>guarded(async()=>{
  if(!config?.configured)throw Error('请先保存云模型配置。');
  notice('正在发送不含业务数据的测试消息…');
  try{await cloudRequest('test',{allowCloud:true,configRevision:config.revision});notice('云模型已返回文本，测试调用成功。');}
  finally{await loadConfig();}
});
$('#cloud-form').addEventListener('input',preview);
$('#cloud-form').onsubmit=event=>{event.preventDefault();guarded(async()=>{
  if(!config?.configured)throw Error('请先保存云模型配置。');
  if(!$('#cloud-consent').checked)throw Error('请先核对内容预览，再确认本次发送。');
  if($('#cloud-project').value)data=await store.load();
  const context=buildCloudContext(data,$('#cloud-project').value);
  const body={message:$('#cloud-question').value,context,allowCloud:true,configRevision:config.revision};
  // If another tab changed the business data after preview, require a fresh review.
  if($('#payload-preview').textContent!==JSON.stringify({message:body.message,context},null,2)){preview();throw Error('项目内容已更新，请重新核对预览并确认。');}
  $('#cloud-consent').checked=false;notice('云模型正在分析…');
  const result=await cloudRequest('chat',body);
  $('#cloud-answer').textContent=result.reply;$('#answer-meta').textContent=`${result.model} · ${new Date().toLocaleString('zh-CN')} · ${result.done?'返回完成':'已返回文本，请检查内容是否完整'}`;$('#cloud-result').hidden=false;
  notice('已收到分析结果。结果未自动写入项目或任务。');
});};
// Consent changes are not content changes; do not clear the checkbox when it is checked.
$('#cloud-consent').addEventListener('input',event=>event.stopPropagation());
await guarded(async()=>{
  await loadConfig();
  try{data=await store.load();}catch{notice('业务数据暂不可读，仍可配置云模型并只发送问题。请勿清除原有站点数据。',true);}
  $('#cloud-project').innerHTML='<option value="">不附带项目，只发送问题</option>'+data.projects.filter(p=>!p.archived).map(p=>`<option value="${e(p.id)}">${e(p.name)}</option>`).join('');preview();
});
