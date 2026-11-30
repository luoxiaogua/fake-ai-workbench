import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,relative,isAbsolute} from 'node:path';
import {computeReadyState} from '../src/ready-state.js';
export {computeReadyState};

export function localMausbotEndpoint(value='http://127.0.0.1:8799'){
 const url=new URL(value);
 if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw Error('invalid_mausbot_endpoint');
 return url.origin;
}
export function mausbotRuntimeOptions(root){
 try{const config=JSON.parse(readFileSync(join(root,'mausbot-runtime.json'),'utf8'));return {endpoint:localMausbotEndpoint(config.endpoint)};}
 catch(error){if(error.code==='ENOENT')return {};throw error;}
}

export const EXECUTION_TOOL_NAMES=Object.freeze(['create_bot','list_available_models','send_bot_message','wait_for_conversation']);
const WORKSPACE_TOOL_NAMES=Object.freeze(['prepare_expert','verify_expert','workspace_status','list_projects','list_tasks','list_work_orders','propose_task','recommend_model']);
const SAFE_EXECUTION_PROBE='list_available_models';

export function inspectExecutionTools(tools=[]){
 const interfaceAvailable=Array.isArray(tools);
 const catalog=interfaceAvailable?tools:[];
 const names=new Set(catalog.map(tool=>typeof tool==='string'?tool:tool?.name).filter(name=>typeof name==='string'&&name.length>0));
 const missingTools=EXECUTION_TOOL_NAMES.filter(name=>!names.has(name));
 const toolsAvailable=missingTools.length===0;
 const safeProbeAvailable=names.has(SAFE_EXECUTION_PROBE);
 return {interfaceAvailable,toolsAvailable,missingTools,safeProbeAvailable,discoveredToolCount:names.size,
  engineVerified:false,workspaceToolsVerified:false,workspaceAttachmentVerified:false,ready:false,
  reason:!interfaceAvailable?'mcp_tool_interface_unavailable':!toolsAvailable?'missing_execution_tools':!safeProbeAvailable?'safe_execution_probe_unavailable':'execution_not_verified',
  message:!interfaceAvailable?'MCP 工具接口不可用。':!toolsAvailable?`缺少执行工具：${missingTools.join('、')}。`:!safeProbeAvailable?'未发现可安全执行的只读验证工具，无法确认引擎执行能力。':'已发现工具目录，但尚未通过真实执行验证。'};
}

function parseToolPayload(response){
 if(response?.isError)return null;
 const content=Array.isArray(response?.content)?response.content:[];
 const text=content.find(item=>item?.type==='text')?.text;
 if(typeof text!=='string')return null;
 try{
  const payload=JSON.parse(text);
  return payload&&typeof payload==='object'&&!Array.isArray(payload)?payload:null;
 }catch{return null;}
}

export async function verifyExecutionProbe(client,tools=[]){
 const inspection=inspectExecutionTools(tools);
 if(!inspection.interfaceAvailable||!inspection.safeProbeAvailable)return {...inspection,engineVerified:false};
 try{
  const response=await client.request('tools/call',{name:SAFE_EXECUTION_PROBE,arguments:{}});
  const payload=parseToolPayload(response);
  if(!payload||!Array.isArray(payload.instances))return {...inspection,engineVerified:false,reason:'execution_probe_failed',message:'只读工具调用失败，无法验证引擎执行能力。'};
  const instanceCount=payload.instances.filter(instance=>instance&&typeof instance==='object').length;
  const availableInstanceCount=payload.instances.filter(instance=>instance?.snapshot?.state==='available').length;
  if(!availableInstanceCount)return {...inspection,engineVerified:false,reason:'no_available_engine_instance',message:'只读工具调用成功，但没有发现可用的执行引擎实例。',executionEvidence:{probe:SAFE_EXECUTION_PROBE,instanceCount,availableInstanceCount}};
  return {...inspection,engineVerified:true,reason:'execution_probe_verified',message:'原生只读工具调用已通过，执行引擎可用。',executionEvidence:{probe:SAFE_EXECUTION_PROBE,instanceCount,availableInstanceCount}};
 }catch{return {...inspection,engineVerified:false,reason:'execution_probe_failed',message:'只读工具调用失败，无法验证引擎执行能力。'};}
}

const WORKSPACE_TOOL_EVIDENCE=new RegExp('(?:^|_)('+WORKSPACE_TOOL_NAMES.join('|')+')$');
/** A Bot counts as workspace-attached only when the mount is on for THAT Bot and one of its real turns
 * recorded a successful workspace tool call; a registered server alone is not attachment evidence. */
export async function verifyBotWorkspaceAttachment({endpoint,botId,threadId,fetcher=fetch,timeoutMs=4000,serverName='personal-os-workspace'}={}){
 const denied=(reason,message)=>({workspaceAttachmentVerified:false,botAttachmentVerified:false,reason,message,evidence:null});
 if(typeof endpoint!=='string'||!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(endpoint.replace(/\/+$/,''))||typeof botId!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(botId)||typeof threadId!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(threadId))return denied('bot_attachment_invalid','挂载核验参数无效。');
 const base=endpoint.replace(/\/+$/,'');
 const get=async path=>{const response=await fetcher(base+path,{signal:AbortSignal.timeout(timeoutMs),redirect:'error'});if(!response?.ok)throw Error('bot_attachment_http');const payload=await response.json();return payload&&typeof payload==='object'?payload:null;};
 try{
  const bot=await get(`/api/bots/${encodeURIComponent(botId)}`);
  if(bot?.bot?.id!==botId)return denied('bot_attachment_bot_missing','当前 Bot 不存在，无法核验工作区挂载。');
  const mounted=await get(`/api/bots/${encodeURIComponent(botId)}/mcp-servers`);
  const server=Array.isArray(mounted?.servers)?mounted.servers.find(entry=>entry?.name===serverName):null;
  if(!server||server.enabled!==true||server.on!==true)return denied('bot_workspace_not_mounted','当前 Bot 未启用 Personal OS 工作区工具。');
  const thread=await get(`/api/threads/${encodeURIComponent(threadId)}/messages`);
  const findEvidence=async messages=>{
   const tools=Array.isArray(messages)?messages.flatMap(message=>Array.isArray(message?.digest?.tools)?message.digest.tools:[]):[];
   return tools.findLast(tool=>typeof tool?.name==='string'&&WORKSPACE_TOOL_EVIDENCE.test(tool.name)&&tool.failed===0)??null;
  };
  let evidence=await findEvidence(Array.isArray(thread?.messages)?thread.messages:[]);
  let evidenceThread=threadId;
  // A fresh conversation must not revoke readiness: recent threads of the same Bot still prove the mount works.
  if(!evidence){
   const recent=Array.isArray(bot?.bot?.tasks)?bot.bot.tasks:null;
   if(recent){
    const candidates=recent.filter(task=>typeof task?.threadId==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(task.threadId)&&task.threadId!==threadId).sort((a,b)=>(Number(b.updatedAt)||0)-(Number(a.updatedAt)||0)).slice(0,8);
    for(const candidate of candidates){
     try{
      const other=await get(`/api/threads/${encodeURIComponent(candidate.threadId)}/messages`);
      evidence=await findEvidence(Array.isArray(other?.messages)?other.messages:[]);
      if(evidence){evidenceThread=candidate.threadId;break;}
     }catch{/* keep looking; a deleted thread is not evidence */}
    }
   }
  }
  if(!evidence)return denied('bot_workspace_tool_evidence_missing','Bot 已挂载工作区工具，但尚无成功调用事件。');
  return {workspaceAttachmentVerified:true,botAttachmentVerified:true,reason:'bot_workspace_verified',message:'当前 Bot 已挂载并成功调用 Personal OS 工作区工具。',evidence:{server:serverName,botId,threadId:evidenceThread,tool:evidence.name.slice(0,100),count:Number.isSafeInteger(evidence.count)?evidence.count:null}};
 }catch{return denied('bot_attachment_probe_failed','Bot 工作区挂载核验失败。');}
}

export async function verifyWorkspaceTools(root,{spawnProcess=spawn,timeoutMs=4000,totalTimeoutMs=25000,removeDir=rmSync,mkdtemp=mkdtempSync}={}){
 let client,child,dataDir,cleanupOk=false,cleanupError=null,cleanupAttempted=false,result;
 const withCleanup=(value)=>({...value,tempDir:(dataDir?{created:true}:{created:false}),cleanup:{attempted:cleanupAttempted,ok:(cleanupAttempted?cleanupOk:true),error:(cleanupAttempted&&!cleanupOk?'cleanup_failed':null)}});
 const fail=(reason,message)=>({workspaceToolsVerified:false,workspaceAttachmentVerified:false,botAttachmentVerified:false,toolCount:0,missingTools:[],reason:reason,message:message});
 try{
  dataDir=mkdtemp(join(tmpdir(),'personal-os-workspace-verify-'));
  result=await new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>reject(Error('workspace_probe_timeout')), totalTimeoutMs);
   timer.unref?.();
   (async()=>{
    child=spawnProcess(process.execPath,[join(root,'server','workspace-mcp.mjs')],{cwd:root,windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,PERSONAL_OS_DATA_DIR:dataDir,PERSONAL_OS_WEB_PORT:'4185'}});
    child.on('error',()=>reject(Error('workspace_process_failed')));
    client=new StdioClient(child,{timeoutMs});await client.connect();
    const listing=await client.request('tools/list',{});
    if(!Array.isArray(listing?.tools))throw Error('workspace_tools_unavailable');
    const names=new Set(listing.tools.map(tool=>tool?.name).filter(name=>typeof name==='string'));
    const missingTools=WORKSPACE_TOOL_NAMES.filter(name=>!names.has(name));
    if(missingTools.length)throw Error('workspace_tools_unavailable');
    const healthResponse=await client.request('tools/call',{name:'workspace_status',arguments:{}});
    if(healthResponse?.isError)throw Error('workspace_status_call_failed');
    const payload=parseToolPayload(healthResponse);
    if(!payload||typeof payload.shared!=='boolean'||!Number.isSafeInteger(payload.projectCount))throw Error('workspace_probe_failed');
    resolve({workspaceToolsVerified:true,workspaceAttachmentVerified:false,botAttachmentVerified:false,toolCount:listing.tools.length,missingTools:[],reason:'workspace_tools_verified',message:'Personal OS 工作区工具已通过隔离只读调用验证；尚未验证 Bot 挂载。'});
   })().then(resolve,reject);
  });
 }catch(error){
  if(error.message==='workspace_probe_timeout'||error.message==='workspace_process_failed')throw error;
  let reason='workspace_verification_failed';
  let message='Personal OS 工作区工具只读验证失败。';
  if(error.message==='workspace_tools_unavailable'){reason='workspace_tools_unavailable';message='Personal OS 工作区工具目录不完整。';}
  else if(error.message==='workspace_status_call_failed'){reason='workspace_status_call_failed';message='workspace_status 工具调用失败。';}
  else if(error.message==='workspace_probe_failed'){reason='workspace_probe_failed';message='workspace_status 返回了缺少必要字段的响应。';}
  else if(error.message==='workspace_probe_timeout'){reason='workspace_probe_timeout';message='Personal OS 工作区子进程验证超时。';}
  else if(error.message==='workspace_process_failed'){reason='workspace_process_failed';message='Personal OS 工作区子进程无法启动。';}
  result=fail(reason,message);
 }finally{
  client?.close();
  if(child&&child.exitCode===null)await Promise.race([new Promise(resolve=>child.once('exit',resolve)),new Promise(resolve=>setTimeout(resolve,1000))]);
  if(dataDir){cleanupAttempted=true;try{removeDir(dataDir,{recursive:true,force:true,maxRetries:10,retryDelay:50});cleanupOk=true;}catch(e){cleanupOk=false;cleanupError=e;}}
 }
 return withCleanup(result);
}

// Local stdio transport. No shell interpolation; no user-supplied executable path.
export class StdioClient {
 constructor(child,{timeoutMs=4000}={}){
  this.child=child;this.timeoutMs=timeoutMs;this.pending=new Map();this.next=1;
  this.lines=createInterface({input:child.stdout});child.stderr.resume();
  this.lines.on('line',line=>{
   let msg;try{if(Buffer.byteLength(line)>1024*1024)throw Error();msg=JSON.parse(line);}catch{this.fail('invalid_mcp_response');return;}
   if(!msg||typeof msg!=='object'||Array.isArray(msg)){this.fail('invalid_mcp_response');return;}
   const request=this.pending.get(msg.id);if(!request)return;
   this.pending.delete(msg.id);clearTimeout(request.timer);
   msg.error?request.reject(Error('mcp_request_failed')):request.resolve(msg.result);
  });
  child.on('error',()=>this.fail('mcp_process_failed'));child.on('exit',()=>this.fail('mcp_process_exited'));
 }
 fail(code){for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(Error(code));}this.pending.clear();}
 request(method,params){const id=this.next++;return new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{this.pending.delete(id);reject(Error('mcp_timeout'));},this.timeoutMs);
  this.pending.set(id,{resolve,reject,timer});
  this.child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n',error=>{if(error){const p=this.pending.get(id);if(p){clearTimeout(p.timer);this.pending.delete(id);p.reject(Error('mcp_write_failed'));}}});
 });}
 async connect(){const init=await this.request('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'personal-os',version:'0.3.0'}});if(!['2024-11-05','2025-03-26','2025-06-18','2025-11-25'].includes(init?.protocolVersion))throw Error('invalid_mcp_initialize');this.child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');}
 close(){this.fail('mcp_closed');this.lines.close();this.child.stdin.destroy();if(this.child.exitCode===null)this.child.kill();}
}

export class MausbotConnection {
 constructor(root,{spawnProcess=spawn,workspaceSpawnProcess=spawn,workspaceVerifier=verifyWorkspaceTools,attachmentVerifier=verifyBotWorkspaceAttachment,timeoutMs=2000,read=readFileSync,idleMs=20000,endpoint}={}){this.root=root;this.endpoint=localMausbotEndpoint(endpoint);this.supportsJobs=true;this.spawnProcess=spawnProcess;this.workspaceSpawnProcess=workspaceSpawnProcess;this.workspaceVerifier=workspaceVerifier;this.attachmentVerifier=attachmentVerifier;this.timeoutMs=timeoutMs;this.read=read;this.inflight=null;this.session=null;this.client=null;this.active=0;this.idleMs=idleMs;this.idleTimer=null;}
 status(){if(!this.inflight)this.inflight=this.inspect().finally(()=>{this.inflight=null;});return this.inflight;}
 /** Pause/resume or hide one Bot through MausBot's own owner API; never touches another process or config file. */
 async controlBot(botId,{paused,hidden}={}){
  if(typeof botId!=='string'||! /^[A-Za-z0-9_-]{1,100}$/.test(botId))throw Error('invalid_bot');
  const control=async(path,method,body)=>{const response=await fetch(this.endpoint+path,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(5000),redirect:'error'});if(!response.ok)throw Error('mausbot_control_failed');};
  if(typeof paused==='boolean')await control('/api/paused','POST',{kind:'bot',id:botId,paused});
  if(typeof hidden==='boolean')await control('/api/bots/'+encodeURIComponent(botId),'PATCH',{hidden});
  return {ok:true};
 }
 /** A fresh thread per task keeps long-running work out of the main conversation's context. */
 async pausedState(){
  const response=await fetch(this.endpoint+'/api/paused',{signal:AbortSignal.timeout(5000),redirect:'error'});
  if(!response.ok)throw Error('mausbot_paused_state_failed');
  const payload=await response.json().catch(()=>null);
  return Array.isArray(payload?.bots)?payload.bots.filter(value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(value)):[];
 }
 async modelCatalog(){
  const response=await fetch(this.endpoint+'/api/instances',{signal:AbortSignal.timeout(8000),redirect:'error'});
  if(!response.ok)throw Error('mausbot_model_catalog_failed');
  const payload=await response.json().catch(()=>null);
  if(!Array.isArray(payload?.instances))throw Error('mausbot_invalid_reply');
  return payload.instances;
 }
 async setBotModel(botId,{instanceId,model}={}){
  if(typeof botId!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(botId))throw Error('invalid_bot');
  if(typeof instanceId!=='string'||!instanceId.trim()||typeof model!=='string'||!model.trim())throw Error('invalid_model_selection');
  const response=await fetch(this.endpoint+'/api/bots/'+encodeURIComponent(botId)+'/model',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({instanceId:instanceId.trim(),model:model.trim()}),signal:AbortSignal.timeout(15000),redirect:'error'});
  const payload=await response.json().catch(()=>null);
  if(!response.ok)throw Object.assign(Error(payload?.error??'mausbot_model_update_failed'),{code:'mausbot_model_update_failed',detail:payload?.error??null});
  return payload?.bot??payload;
 }
 async createBot(name){
   const clean=typeof name==='string'?name.trim().slice(0,100):'';
   if(!clean)throw Object.assign(Error('invalid_bot_name'),{code:'invalid_bot_name'});
   const response=await fetch(this.endpoint+'/api/bots',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:clean}),signal:AbortSignal.timeout(15000),redirect:'error'});
   const payload=await response.json().catch(()=>null);
   if(!response.ok)throw Object.assign(Error('mausbot_bot_create_failed'),{code:'mausbot_bot_create_failed',detail:payload?.error??null});
   const bot=payload?.bot??payload;
   if(!bot?.id||typeof bot.id!=='string')throw Object.assign(Error('mausbot_invalid_reply'),{code:'mausbot_invalid_reply'});
   return bot;
  }
 async createBotThread(botId,title,{select=false}={}){
  if(typeof botId!=='string'||! /^[A-Za-z0-9_-]{1,100}$/.test(botId))throw Error('invalid_bot');
  const clean=typeof title==='string'?title.trim().slice(0,120):'';
  const response=await fetch(this.endpoint+'/api/bots/'+encodeURIComponent(botId)+'/tasks',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:clean||'Personal OS task',select:select===true}),signal:AbortSignal.timeout(8000),redirect:'error'});
  if(!response.ok)throw Error('mausbot_thread_failed');
  let payload;try{payload=await response.json();}catch{throw Error('mausbot_thread_failed');}
  const threadId=payload?.task?.threadId;
  if(typeof threadId!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(threadId))throw Error('mausbot_thread_failed');
  return {threadId};
 }
 /** Read the owner configuration (compaction settings etc.). Loopback owner API needs no token. */
 async config(){
  const response=await fetch(this.endpoint+'/api/config',{signal:AbortSignal.timeout(8000),redirect:'error'});
  if(!response.ok)throw Object.assign(Error('mausbot_config_failed'),{code:'mausbot_config_failed'});
  return response.json();
 }
 /** Patch only the allowed context settings; callers pass a narrow object. */
 async patchConfig(patch){
  const response=await fetch(this.endpoint+'/api/config',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(patch),signal:AbortSignal.timeout(10000),redirect:'error'});
  const payload=await response.json().catch(()=>null);
  if(!response.ok)throw Object.assign(Error('mausbot_config_failed'),{code:'mausbot_config_failed',detail:payload?.error??null});
  return payload;
 }
 /** Answer a pending question/options card in a thread. Owner HTTP API is trusted from loopback. */
 async respond(threadId,{requestId,behavior='answer',message=''}={}){
  if(!/^[A-Za-z0-9_-]{1,100}$/.test(String(threadId??''))||typeof requestId!=='string'||!requestId)throw Object.assign(Error('invalid_respond_target'),{code:'invalid_respond_target'});
  if(!['answer','allow','deny'].includes(behavior))throw Object.assign(Error('invalid_behavior'),{code:'invalid_behavior'});
  const response=await fetch(`${this.endpoint}/api/threads/${encodeURIComponent(threadId)}/respond`,{
   method:'POST',headers:{'Content-Type':'application/json'},redirect:'error',
   body:JSON.stringify({requestId,behavior,message:String(message??'').slice(0,4000)}),
   signal:AbortSignal.timeout(20000),
  });
  let payload=null;try{payload=await response.json();}catch{}
  if(!response.ok)throw Object.assign(Error(`mausbot_respond_failed_${response.status}`),{code:'mausbot_respond_failed',status:response.status,detail:payload?.error??null});
  return payload??{ok:true};
 } async threadMessages(threadId){
  if(typeof threadId!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(threadId))throw Error('invalid_thread');
  const response=await fetch(`${this.endpoint}/api/threads/${encodeURIComponent(threadId)}/messages`,{signal:AbortSignal.timeout(5000),redirect:'error'});
  if(!response.ok)throw Error('mausbot_thread_unavailable');
  const text=await response.text();if(text.length>4*1024*1024)throw Error('mausbot_thread_too_large');
  let payload;try{payload=JSON.parse(text);}catch{throw Error('mausbot_thread_invalid');}
  if(!Array.isArray(payload?.messages))throw Error('mausbot_thread_invalid');
  return payload.messages;
 }
 async runtimeEvents(threadId){
  if(typeof threadId!=='string'||! /^[A-Za-z0-9_-]{1,100}$/.test(threadId))throw Error('invalid_thread');
  const response=await fetch(`${this.endpoint}/api/threads/${encodeURIComponent(threadId)}/events?limit=100`,{signal:AbortSignal.timeout(3000),redirect:'error'});
  if(!response.ok)throw Error('runtime_events_unavailable');
  const text=await response.text();if(text.length>4*1024*1024)throw Error('runtime_events_too_large');
  const payload=JSON.parse(text);if(!Array.isArray(payload.entries))throw Error('invalid_runtime_events');
  return payload.entries.filter(e=>e.kind==='runtime'&&e.data?.threadId===threadId).map(e=>e.data).filter(e=>typeof e.eventId==='string'&&typeof e.type==='string').map(e=>({eventId:e.eventId.slice(0,200),threadId,type:e.type.slice(0,80),at:String(e.createdAt??'').slice(0,60),...typeof e.turnId==='string'?{turnId:e.turnId.slice(0,100)}:{},...typeof e.ok==='boolean'?{ok:e.ok}:{}}));
 }
 async call(name,args={}){
  if(!['list_bots','get_bot_messages','send_bot_message','wait_for_conversation'].includes(name))throw Error('unsupported_workspace_tool');
  clearTimeout(this.idleTimer);this.active++;
  let client,session;
  try{
   if(!this.session)this.session=this.openClient();
   session=this.session;client=await session;
   const response=await client.request('tools/call',{name,arguments:args});
   if(response?.isError){const message=response.content?.filter(c=>c.type==='text').map(c=>c.text).join(' ')??'';throw Error(/paired|403|must come from the desktop app/i.test(message)?'mausbot_pairing_required':'upstream_failed');}
    const payload=parseToolPayload(response);if(!payload||typeof payload!=='object'||Array.isArray(payload))throw Error();
   return payload;
  }catch(error){if(this.session===session)this.close();throw Error(error.message==='mausbot_pairing_required'?'mausbot_pairing_required':'mausbot_unavailable');}
  finally{this.active--;if(this.active===0&&this.session){this.idleTimer=setTimeout(()=>this.close(),this.idleMs);this.idleTimer.unref?.();}}
 }
 close(){clearTimeout(this.idleTimer);this.client?.close();this.client=null;this.session=null;}
 async openClient(){
  const packageDir=join(this.root,'tooling','mausbot','node_modules','openmausbot');
  try{
   const meta=JSON.parse(this.read(join(packageDir,'package.json'),'utf8'));
   const entry=typeof meta.bin==='string'?meta.bin:meta.bin?.openmausbot;
   if(meta.name!=='openmausbot'||typeof entry!=='string')throw Error();
   const executable=resolve(packageDir,entry),rel=relative(packageDir,executable);
   if(rel.startsWith('..')||isAbsolute(rel))throw Error();
   const child=this.spawnProcess(process.execPath,[executable,'mcp'],{cwd:this.root,windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,OPENMAUSBOT_URL:this.endpoint,OMB_PORT:new URL(this.endpoint).port,OMB_DATA_DIR:join(this.root,'data','mausbot'),OPENMAUSBOT_MCP_TIMEOUT_MS:'7000'}});
   const client=new StdioClient(child,{timeoutMs:8500});this.client=client;await client.connect();
   child.once('exit',()=>{if(this.client===client)this.close();});
   return client;
  }catch{throw Error('mausbot_unavailable');}
 }
 async inspect(){
  const empty=(installed,state,reason,message)=>({installed,connected:false,version:'unknown',url:this.endpoint,
   interfaceAvailable:false,toolsAvailable:false,engineVerified:false,workspaceToolsVerified:false,workspaceAttachmentVerified:false,ready:false,
   state,reason,message,execution:{interfaceAvailable:false,toolsAvailable:false,missingTools:[],safeProbeAvailable:false,discoveredToolCount:0,
    engineVerified:false,workspaceToolsVerified:false,workspaceAttachmentVerified:false,ready:false,reason,message}});
  const packageDir=join(this.root,'tooling','mausbot','node_modules','openmausbot');let meta;
  try{meta=JSON.parse(this.read(join(packageDir,'package.json'),'utf8'));}catch(e){return e.code==='ENOENT'?empty(false,'not_installed','install_required','尚未安装项目内 MausBot 运行包。'):empty(true,'installation_invalid','installation_invalid','MausBot 运行包配置无效。');}
  const base={installed:true,connected:false,version:String(meta.version??'unknown'),url:this.endpoint,
   interfaceAvailable:false,toolsAvailable:false,engineVerified:false,workspaceToolsVerified:false,workspaceAttachmentVerified:false,ready:false,
   reason:'mausbot_unavailable',message:'无法连接 MausBot。',execution:{interfaceAvailable:false,toolsAvailable:false,missingTools:[],safeProbeAvailable:false,discoveredToolCount:0,
    engineVerified:false,workspaceToolsVerified:false,workspaceAttachmentVerified:false,ready:false,reason:'mausbot_unavailable',message:'无法连接 MausBot。'}};
  if(meta.name!=='openmausbot')return {...base,state:'installation_invalid',reason:'installation_invalid',message:'MausBot 运行包配置无效。'};
  const entry=typeof meta.bin==='string'?meta.bin:meta.bin?.openmausbot;
  if(typeof entry!=='string')return {...base,state:'installation_invalid',reason:'installation_invalid',message:'MausBot 运行包配置无效。'};
  const executable=resolve(packageDir,entry),rel=relative(packageDir,executable);
  if(rel.startsWith('..')||isAbsolute(rel))return {...base,state:'installation_invalid',reason:'installation_invalid',message:'MausBot 运行包配置无效。'};
  let client;
  try{
   const child=this.spawnProcess(process.execPath,[executable,'mcp'],{cwd:this.root,windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,OPENMAUSBOT_URL:this.endpoint,OMB_PORT:new URL(this.endpoint).port,OMB_DATA_DIR:join(this.root,'data','mausbot'),OPENMAUSBOT_MCP_TIMEOUT_MS:'3000'}});
   client=new StdioClient(child,{timeoutMs:this.timeoutMs});await client.connect();
   const tools=await client.request('tools/list',{});
   if(!Array.isArray(tools?.tools)||!tools.tools.some(t=>t.name==='get_system_health'))return {...base,state:'unsupported_interface',reason:'mcp_tool_interface_unavailable',message:'MausBot MCP 工具接口不可用。'};
   const health=await client.request('tools/call',{name:'get_system_health',arguments:{}});
   let payload;try{payload=JSON.parse(health?.content?.find(c=>c.type==='text')?.text??'null');}catch{}
   if(health?.isError||payload?.ok===false||payload?.error)return {...base,state:'unavailable',reason:'health_check_failed',message:'MausBot 健康检查失败。'};
   const nativeConnected=payload?.status==='connected'&&payload?.app==='openmausbot'&&payload?.endpoint===base.url;
   if(!health?.content?.length||!payload||typeof payload!=='object'||!(payload.ok===true||payload.status==='ok'||payload.status==='healthy'||nativeConnected))return {...base,state:'unverified',reason:'health_unverified',message:'MausBot 接口已有响应，但健康状态尚未通过核验。'};
   const execution=await verifyExecutionProbe(client,tools.tools);
   let workspace;
   try{workspace=await this.workspaceVerifier(this.root,{spawnProcess:this.workspaceSpawnProcess});}
   catch{workspace={workspaceToolsVerified:false,workspaceAttachmentVerified:false,botAttachmentVerified:false,reason:'workspace_verification_failed',message:'Personal OS 工作区工具只读验证失败。'};}
   const workspaceToolsVerified=workspace?.workspaceToolsVerified===true;
   const attachment=await this.verifyBotAttachment(client,execution,workspaceToolsVerified);
   const workspaceAttachmentVerified=attachment.workspaceAttachmentVerified===true;
   const readyState=computeReadyState({interfaceAvailable:execution.interfaceAvailable,toolsAvailable:execution.toolsAvailable,engineVerified:execution.engineVerified,workspaceToolsVerified,workspaceAttachmentVerified});
   const ready=readyState.ready;
   let state='connected',reason=readyState.reason,message=readyState.message;
   if(!execution.toolsAvailable){reason=execution.reason;message=execution.message;}
   else if(!execution.engineVerified){reason=execution.reason;message=execution.message;}
   else if(!workspaceToolsVerified){reason=workspace?.reason??'workspace_verification_failed';message=workspace?.message??'Personal OS 工作区工具只读验证失败。';}
   else if(ready){state='ready';reason='ready';message='当前连接满足执行条件。';}
   const finalExecution={...execution,workspaceToolsVerified,workspaceAttachmentVerified,ready,reason,message,
    engineReason:execution.reason,workspaceReason:workspace?.reason??'workspace_verification_failed',attachmentReason:attachment.reason};
   return {...base,connected:true,interfaceAvailable:execution.interfaceAvailable,toolsAvailable:execution.toolsAvailable,
    engineVerified:execution.engineVerified,workspaceToolsVerified,workspaceAttachmentVerified,ready,state,reason,message,
    verifiedBy:'mcp_health_and_read_only_probes',toolCount:tools.tools.length,execution:finalExecution,
    workspaceVerification:{workspaceToolsVerified,workspaceAttachmentVerified,botAttachmentVerified:attachment.botAttachmentVerified===true,reason:workspace?.reason??'workspace_verification_failed',message:workspace?.message??'Personal OS 工作区工具只读验证失败。',attachmentReason:attachment.reason,attachmentMessage:attachment.message,attachmentEvidence:attachment.evidence??null}};
  }catch{return {...base,state:'unavailable',reason:'mausbot_unavailable',message:'无法连接 MausBot。'};}finally{client?.close();}
 }
  async verifyBotAttachment(client,execution,workspaceToolsVerified){
   const none={workspaceAttachmentVerified:false,botAttachmentVerified:false,reason:'bot_attachment_not_checked',message:'尚未核验 Bot 工作区挂载。',evidence:null};
   if(workspaceToolsVerified!==true||execution?.engineVerified!==true)return {...none,reason:'bot_attachment_prerequisites_missing',message:'引擎或工作区工具未验证，暂不核验 Bot 挂载。'};
   try{
    const botsResponse=await client.request('tools/call',{name:'list_bots',arguments:{}});
    const botsPayload=parseToolPayload(botsResponse);
    const bots=Array.isArray(botsPayload?.bots)?botsPayload.bots:[];
    const bot=bots.find(candidate=>candidate?.chiefOfStaff===true)??bots[0];
    const threadId=String(bot?.activeTaskId??bot?.threadId??'');
    if(!bot?.id||!threadId)return {...none,reason:'bot_attachment_no_bot',message:'尚无可核验挂载的 Bot。'};
    return await this.attachmentVerifier({endpoint:this.endpoint,botId:bot.id,threadId});
   }catch{return {...none,reason:'bot_attachment_probe_failed',message:'Bot 工作区挂载核验失败。'};}
  }}
