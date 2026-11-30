import http from 'node:http';
import {spawn,execFileSync} from 'node:child_process';
import {MausbotConnection,mausbotRuntimeOptions} from './mausbot-connection.mjs';
import {MausbotChat} from './mausbot-chat.mjs';
import {ExpertRegistry} from './expert-registry.mjs';
import {CloudAi} from './cloud-ai.mjs';
import {BridgeStore} from './bridge-store.mjs';
import {timingSafeEqual,randomBytes} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync,existsSync,watch} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {join,dirname,resolve,basename,sep} from 'node:path';
import {Repository,DomainError} from './database.mjs';
import {createAiProvider} from './ai.mjs';
import {AgentRuntime,DOCUMENTS} from './agent.mjs';
import {Ledger} from './ledger.mjs';
import {ProviderStore} from './providers.mjs';
import {ProjectsStore} from './projects.mjs';
import {KnowledgeIndex} from './knowledge.mjs';
import {autoProposeFromTask} from './auto-proposal.mjs';
import {BotRegistry} from './bot-registry.mjs';
import {Orchestrator} from './orchestrator.mjs';
import {knowledgeGraph} from './obsidian.mjs';
import {KnowledgeCenter} from './knowledge-center.mjs';
import {generateProposal} from './knowledge-proposals.mjs';
import {applyApprovedProposal} from './knowledge-writer.mjs';
import {WorkstreamStore} from './workstream.mjs';
import {BotProfileStore} from './bot-profiles.mjs';
import {GroupChatStore} from './group-chat.mjs';
import {engineStatus,listSessions as listEngineSessions,createSession as createEngineSession,sendMessage as sendEngineMessage,snapshot as engineSnapshot,cancel as cancelEngineTurn,decidePermission as decideEnginePermission,renameSession as renameEngineSession,deleteSession as deleteEngineSession,modelOptions as engineModelOptions} from './engine-service.mjs';

const TASK_KNOWLEDGE=/^\/api\/v3\/ledger\/tasks\/([A-Za-z0-9_-]{1,100})\/knowledge-candidate$/;
import {randomUUID} from 'node:crypto';

const TASK_ID=/^\/api\/v3\/ledger\/tasks\/([A-Za-z0-9_-]{1,100})$/;
const TASK_ACTION=/^\/api\/v3\/ledger\/tasks\/([A-Za-z0-9_-]{1,100})\/(dispatch|approve|sync|retry|orchestrate|finalize|cancel|reopen|reassign|stage)$/;
const PROJECT_ID=/^\/api\/v3\/projects\/([A-Za-z0-9_-]{1,100})$/;
const PROJECT_ACTION=/^\/api\/v3\/projects\/([A-Za-z0-9_-]{1,100})\/archive$/;
const ASSET_ID=/^\/api\/v3\/assets\/([A-Za-z0-9_-]{1,100})$/;
const ASSET_ACTION=/^\/api\/v3\/assets\/([A-Za-z0-9_-]{1,100})\/delete$/;
const ASSET_REVIEW=/^\/api\/v3\/assets\/([A-Za-z0-9_-]{1,100})\/review$/;
const ASSET_USE=/^\/api\/v3\/assets\/([A-Za-z0-9_-]{1,100})\/use$/;
const TASK_PROJECT=/^\/api\/v3\/ledger\/tasks\/([A-Za-z0-9_-]{1,100})\/project$/;
const TASK_EVIDENCE=/^\/api\/v3\/ledger\/tasks\/([A-Za-z0-9_-]{1,100})\/evidence$/;
const BOT_ID=/^\/api\/v3\/bots\/([A-Za-z0-9_-]{1,120})$/;
const BOT_STATUS=/^\/api\/v3\/bots\/([A-Za-z0-9_-]{1,120})\/status$/;
const ORCH_RUN=/^\/api\/v3\/orchestrator\/runs\/([A-Za-z0-9_-]{1,120})$/;
const INBOX_ID=/^\/api\/v3\/knowledge\/inbox\/([A-Za-z0-9_-]{1,100})$/;
const INBOX_ANALYZE=/^\/api\/v3\/knowledge\/inbox\/([A-Za-z0-9_-]{1,100})\/analyze$/;
const PROPOSAL_ID=/^\/api\/v3\/knowledge\/proposals\/([A-Za-z0-9_-]{1,100})$/;
const PROPOSAL_REVIEW=/^\/api\/v3\/knowledge\/proposals\/([A-Za-z0-9_-]{1,100})\/review$/;
const PROPOSAL_EDIT=/^\/api\/v3\/knowledge\/proposals\/([A-Za-z0-9_-]{1,100})\/edit$/;
const PROPOSAL_APPLY=/^\/api\/v3\/knowledge\/proposals\/([A-Za-z0-9_-]{1,100})\/apply$/;
const WORKSTREAM_ITEM=/^\/api\/v3\/workstream\/items\/([A-Za-z0-9_-]{1,120})$/;
const BOT_PROFILE=/^\/api\/v3\/bot-profiles\/([A-Za-z0-9_-]{1,120})$/;
const GROUP_ID=/^\/api\/v3\/groups\/([A-Za-z0-9_-]{1,120})$/;
const GROUP_SEND=/^\/api\/v3\/groups\/([A-Za-z0-9_-]{1,120})\/send$/;
const KNOWLEDGE_OBJECT=/^\/api\/v3\/knowledge\/objects\/([A-Za-z0-9_-]{1,100})$/;
const KNOWLEDGE_OBJECT_USE=/^\/api\/v3\/knowledge\/objects\/([A-Za-z0-9_-]{1,100})\/use$/;

function recordAutoProposal(options,runId,taskId){
 try{
  const proposal=autoProposeFromTask(options.projects,options.ledger.get(taskId));
  if(proposal){options.ledger.event(runId,'knowledge.candidate',{assetId:proposal.id,title:proposal.title});return proposal;}
 }catch{/* best-effort: never fail a completed task because a candidate could not be stored */}
 return null;
}

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function mausbotPid(){
 try{
  const output=execFileSync('netstat',['-ano'],{encoding:'utf8',timeout:5000});
  const line=output.split(/\r?\n/).find(row=>/:18819\s/.test(row)&&/LISTENING/i.test(row));
  const pid=line?Number(line.trim().split(/\s+/).at(-1)):null;
  return Number.isSafeInteger(pid)&&pid>0?pid:null;
 }catch{return null;}
}
async function restartMausbot(options){
 const root=options.rootDir;
 if(!root)throw new DomainError('mausbot_restart_unavailable',503);
 const pid=mausbotPid();
 if(pid){try{execFileSync('taskkill',['/PID',String(pid),'/T','/F'],{timeout:10000});}catch{}}
 await sleep(1200);
 const cli=join(root,'tooling','mausbot','node_modules','.pnpm','openmausbot@0.1.161','node_modules','openmausbot');
 const dataDir=options.mausbotDataDir??join(root,'.m2-01-mausbot-data');
 const hiddenScript=join(root,'scripts','start-mausbot-hidden.vbs');
 const portableScript=join(root,'scripts','start-mausbot.mjs');
 let child;
 if(existsSync(portableScript)){
  child=spawn(process.execPath,[portableScript],{cwd:root,detached:true,stdio:'ignore',windowsHide:true});
 }else if(existsSync(hiddenScript)){
  child=spawn('wscript.exe',[hiddenScript],{cwd:root,detached:true,stdio:'ignore',windowsHide:true});
 }else{
  child=spawn(process.execPath,['cli.js','serve','--local','--no-open','--data-dir',dataDir,'--port','18819'],{
   cwd:cli,detached:true,stdio:'ignore',windowsHide:true,
   env:{...process.env,OPENMAUS_OPENAI_COMPAT_IDLE_TIMEOUT_MS:'90000'},
  });
 }
 child.unref();
 for(let i=0;i<60;i+=1){
  await sleep(500);
  try{const response=await fetch('http://127.0.0.1:18819/api/bots',{signal:AbortSignal.timeout(1500)});if(response.ok)return {restarted:true,pid};}catch{}
 }
 throw new DomainError('mausbot_restart_failed',503);
}

async function waitForAssistantReply(options,threadId,timeoutMs=150000){
 const intervalMs=Number.isSafeInteger(options.orchestrationPollMs)&&options.orchestrationPollMs>=10?options.orchestrationPollMs:2500;
 const deadline=Date.now()+timeoutMs;
 while(Date.now()<deadline){
  await new Promise(resolve=>setTimeout(resolve,intervalMs));
  try{
   const messages=await options.mausbot.threadMessages(threadId);
   const assistant=messages.filter(message=>message?.role==='bot'&&message?.kind==='text'&&typeof message.text==='string'&&message.text.trim()).at(-1);
   if(assistant&&(assistant.turnSucceeded===true||assistant.turnTerminal===true))return {text:assistant.text,turnId:assistant.turnId??null};
  }catch{/* keep polling; MausBot may still be starting the turn */}
 }
 throw new DomainError('orchestrate_timeout',504);
}

/** Strict plan parser: two complementary subtasks, each naming a real active expert; prose or fences are refused. */
function parseExpertPlan(text,experts){
 if(typeof text!=='string')return null;
 const start=text.indexOf('{'),end=text.lastIndexOf('}');
 if(start<0||end<=start)return null;
 let payload;try{payload=JSON.parse(text.slice(start,end+1));}catch{return null;}
 if(!Array.isArray(payload?.subtasks)||payload.subtasks.length!==2)return null;
 const byName=new Map(experts.map(expert=>[expert.name,expert]));
 const subtasks=[];
 for(const raw of payload.subtasks){
  const title=typeof raw?.title==='string'?raw.title.trim().slice(0,200):'';
  const goal=typeof raw?.goal==='string'?raw.goal.trim().slice(0,2000):'';
  const expertName=typeof raw?.expert==='string'?raw.expert.trim():'';
  if(!title||!goal||!byName.has(expertName))return null;
  subtasks.push({title,goal,expert:expertName,expertRequestId:byName.get(expertName).requestId});
 }
 return {subtasks,summaryFocus:typeof payload.summaryFocus==='string'?payload.summaryFocus.slice(0,500):''};
}

function childSummary(details){
 return details.map(detail=>({id:detail.task.id,title:detail.task.title,status:detail.task.status,expert:detail.task.expertRequestId,runs:detail.runs.map(run=>({attempt:run.attemptNo,status:run.status,turnId:run.turnId})),artifacts:detail.artifacts.map(artifact=>artifact.kind)}));
}

async function orchestrateTask(options,taskId){
 const ticket=options.ledger.get(taskId);
 const task=ticket.task;
 if(options.ledger.children(taskId).length)throw new DomainError('task_already_orchestrated',409);
 if(task.approvalRequired&&!options.ledger.approved(taskId)){
  if(task.status==='awaiting_approval')throw new DomainError('approval_pending',409);
  const gate=options.ledger.requestApproval(taskId);
  if(gate?.approval)return {dispatch:'awaiting_approval',approval:gate.approval,task:options.ledger.task(taskId)};
 }
 if(!['draft','approved','failed','unknown'].includes(task.status))throw new DomainError('task_not_orchestratable',409);
 const bots=await options.mausbotChat.bots();
 const chief=bots.find(candidate=>candidate.chief===true)??bots[0];
 if(!chief)throw new DomainError('no_expert_available',503);
 const experts=(options.experts?.list?.()??[]).filter(expert=>expert.state==='active'&&expert.botId&&bots.some(bot=>bot.id===expert.botId));
 if(experts.length<2)throw new DomainError('not_enough_experts',409);
 if(!options.mausbot?.createBotThread)throw new DomainError('mausbot_unavailable',503);
 const thread=await options.mausbot.createBotThread(chief.id,`编排: ${task.title}`);
 const requestId=randomUUID().replace(/-/g,'');
 const run=options.ledger.startRun(taskId,{botId:chief.id,threadId:thread.threadId,requestId});
 const prompt=['你是主协调 Bot。请把下面的目标拆成恰好 2 个互补子任务，分别交给两位不同的专家。','要求：子任务必须严格围绕目标本身，不得更换研究对象、品类或行业；每个子任务要能独立执行并产出可核验结果。','可用专家：'+experts.map(expert=>expert.name).join('、'),'只输出 JSON，不要解释、不要代码块，格式：','{"subtasks":[{"title":"...","goal":"...","expert":"专家名"},{"title":"...","goal":"...","expert":"专家名"}],"summaryFocus":"..."}','目标：'+task.goal].join('\n');
 try{
  const receipt=await options.mausbotChat.send({confirm:true,botId:chief.id,taskId:thread.threadId,requestId,text:prompt});
  options.ledger.recordSend(run.id,{requestId,messageId:receipt.messageId,source:receipt.source??'native'});
  const text=receipt.source==='cloud'&&typeof receipt.reply==='string'?receipt.reply:(await waitForAssistantReply(options,thread.threadId)).text;
  const plan=parseExpertPlan(text,experts);
  if(!plan){
   options.ledger.finishRun(run.id,{status:'failed',errorCode:'orchestrate_plan_invalid',artifacts:[{kind:'plan_raw',content:{text:String(text).slice(0,4000)}}]});
   throw new DomainError('orchestrate_plan_invalid',502);
  }
  options.ledger.event(run.id,'orchestrate.plan',plan);
  const children=[];
  const toolRule='\n要求：先调用 personal-os-workspace 的只读工具（workspace_status / list_projects / list_tasks）核实工作区可用数据；不得编造实时报价或链接，数据不足要明确说明。';
  for(const subtask of plan.subtasks){
   const child=options.ledger.createTask({title:subtask.title,goal:subtask.goal+toolRule,parentId:taskId,expertRequestId:subtask.expertRequestId,approvalRequired:false});
   options.ledger.updateTask(child.id,'approved');
   const started=await dispatchTask(options,child.id,{});
   children.push({id:child.id,title:child.title,expert:subtask.expert,dispatch:started.dispatch,runId:started.run?.id??null});
  }
  options.ledger.event(run.id,'orchestrate.dispatched',{children:children.map(child=>({id:child.id,expert:child.expert}))});
  return {dispatch:'started',plan,children};
 }catch(error){
  if(error.code!=='orchestrate_plan_invalid'){try{options.ledger.finishRun(run.id,{status:'failed',errorCode:error.code??'orchestrate_failed'});}catch{}}
  throw error;
 }
}

async function finalizeTask(options,taskId){
 const children=options.ledger.children(taskId);
 if(!children.length)throw new DomainError('no_child_tasks',409);
 const parentRun=options.ledger.latestRun(taskId);
 if(!parentRun)throw new DomainError('task_not_orchestrated',409);
 if(parentRun.status==='completed')return {status:'completed',detail:options.ledger.get(taskId)};
 for(const child of children)await syncTask(options,child.id);
 const refreshed=children.map(child=>options.ledger.get(child.id));
 const pending=refreshed.filter(item=>!['completed','failed','cancelled'].includes(item.task.status));
 if(pending.length)return {status:'running',pending:pending.map(item=>item.task.id),children:childSummary(refreshed)};
 const failed=refreshed.filter(item=>item.task.status!=='completed');
 if(failed.length){
  options.ledger.finishRun(parentRun.id,{status:'failed',errorCode:'child_task_failed',artifacts:[{kind:'collaboration',content:{children:childSummary(refreshed)}}]});
  return {status:'failed',children:childSummary(refreshed),detail:options.ledger.get(taskId)};
 }
 const expertsByName=new Map((options.experts?.list?.()??[]).map(expert=>[expert.requestId,expert.name]));
 const parts=refreshed.map(item=>({title:item.task.title,expert:expertsByName.get(item.task.expertRequestId)??item.task.expertRequestId,expertRequestId:item.task.expertRequestId,reply:(item.artifacts.find(artifact=>artifact.kind==='reply')?.content?.text??'').slice(0,6000),tools:item.artifacts.find(artifact=>artifact.kind==='execution')?.content?.tools??[]}));
 const bots=await options.mausbotChat.bots();
 const chief=bots.find(candidate=>candidate.chief===true)??bots[0];
 if(!chief)throw new DomainError('no_expert_available',503);
 const thread=await options.mausbot.createBotThread(chief.id,`汇总: ${options.ledger.task(taskId)?.title??taskId}`);
 const requestId=randomUUID().replace(/-/g,'');
 const prompt=['你是主协调 Bot。请把两位专家的成果合并成一份带来源的简报：','- 每条结论注明来自哪位专家（使用专家名称，不要只写编号）；','- 保留每位专家的工具证据要点（如调用了哪些工具、是否失败）；','- 只使用给出的专家成果，不要编造未出现的内容。','专家成果：',JSON.stringify(parts)].join('\n');
 const receipt=await options.mausbotChat.send({confirm:true,botId:chief.id,taskId:thread.threadId,requestId,text:prompt});
 options.ledger.recordSend(parentRun.id,{requestId,messageId:receipt.messageId,source:receipt.source??'native'});
 const text=receipt.source==='cloud'&&typeof receipt.reply==='string'?receipt.reply:(await waitForAssistantReply(options,thread.threadId)).text;
 options.ledger.finishRun(parentRun.id,{status:'completed',executionState:'collaboration',artifacts:[
  {kind:'summary',content:{text:String(text).slice(0,24000),sources:parts.map(part=>({title:part.title,expert:part.expert,tools:part.tools}))}},
  {kind:'collaboration',content:{children:childSummary(refreshed)}}]});
 const candidate=recordAutoProposal(options,parentRun.id,taskId);
 return {status:'completed',summary:String(text).slice(0,2000),children:childSummary(refreshed),detail:options.ledger.get(taskId),...(candidate?{candidateAsset:{id:candidate.id,title:candidate.title,reviewStatus:candidate.reviewStatus}}:{})};
}

async function resolveTaskBot(options,task){
 if(task.expertRequestId){
  const expert=options.experts?.get?.(task.expertRequestId);
  if(!expert)throw new DomainError('expert_not_found',404);
  if(expert.state!=='active'||!expert.botId)throw new DomainError('expert_not_active',409);
  return {botId:expert.botId,expert};
 }
 if(!options.mausbotChat)throw new DomainError('mausbot_unavailable',503);
 const bots=await options.mausbotChat.bots();
 const bot=bots.find(candidate=>candidate.chief===true)??bots[0];
 if(!bot)throw new DomainError('no_expert_available',503);
 return {botId:bot.id,bot};
}

async function dispatchTask(options,taskId,body){
 const ticket=options.ledger.get(taskId);
 const task=ticket.task;
 if(['running','completed','cancelled'].includes(task.status))throw new DomainError('task_already_dispatched',409);
 if(task.status==='awaiting_approval'&&!options.ledger.approved(taskId))throw new DomainError('approval_pending',409);
 if(task.approvalRequired&&!options.ledger.approved(taskId)){
  const gate=options.ledger.requestApproval(taskId);
  if(gate?.approval)return {dispatch:'awaiting_approval',task:options.ledger.task(taskId),approval:gate.approval};
 }
 const {botId}=await resolveTaskBot(options,task);
 if(!options.mausbot?.createBotThread)throw new DomainError('mausbot_unavailable',503);
 let thread;
 try{thread=await options.mausbot.createBotThread(botId,`任务: ${task.title}`);}
 catch{throw new DomainError('task_thread_unavailable',503);}
 const requestId=randomUUID().replace(/-/g,'');
 const run=options.ledger.startRun(taskId,{botId,threadId:thread.threadId,requestId});
 const message=[`[Personal OS 任务 ${task.id}]`,`目标：${task.goal}`,'请直接执行任务并给出可核验的结果；你的工具调用与回复会记录到任务账本。'].join('\n');
 try{
  const receipt=await options.mausbotChat.send({confirm:true,botId,taskId:thread.threadId,requestId,text:message});
  options.ledger.recordSend(run.id,{requestId,messageId:receipt.messageId,source:receipt.source??'native'});
  if(receipt.source==='cloud'&&typeof receipt.reply==='string'){
   // The offline fallback answers synchronously; record it as a completed run with a reply artifact.
   options.ledger.finishRun(run.id,{status:'completed',executionState:'answered',artifacts:[{kind:'reply',content:{text:receipt.reply.slice(0,24000),source:'cloud'}}]});
   recordAutoProposal(options,run.id,taskId);
  }
 }catch(error){
  options.ledger.finishRun(run.id,{status:'failed',errorCode:error.code??'send_failed'});
  throw error;
 }
 return {dispatch:'started',task:options.ledger.task(taskId),run:options.ledger.latestRun(taskId)};
}

async function syncTask(options,taskId){
 const ticket=options.ledger.get(taskId);
 const pending=ticket.runs.filter(run=>['running','unknown'].includes(run.status));
 for(const run of pending){
  try{
   const execution=await options.mausbotChat.execution(run.botId,run.threadId);
   options.ledger.event(run.id,'execution.state',{state:execution?.state??'unknown',runId:execution?.runId??null});
   if(execution?.state==='running')continue;
   const messages=await options.mausbot.threadMessages(run.threadId);
   const assistant=messages.filter(message=>message?.role==='bot'&&message?.kind==='text'&&typeof message.text==='string'&&message.text.trim()).at(-1);
   const digest=messages.filter(message=>message?.digest).at(-1)?.digest;
   const turnId=assistant?.turnId??digest?.turnId??execution?.runId??null;
   const completed=assistant?.turnSucceeded===true||execution?.state==='completed';
   const failed=execution?.state==='failed'||assistant?.turnSucceeded===false;
   const artifacts=[];
   if(assistant)artifacts.push({kind:'reply',content:{text:String(assistant.text).slice(0,24000),turnId}});
   if(digest)artifacts.push({kind:'execution',content:{tools:Array.isArray(digest.tools)?digest.tools.slice(0,50):[],usage:digest.usage??null,turnId:digest.turnId??null}});
   if(completed){options.ledger.finishRun(run.id,{status:'completed',executionState:execution?.state??'completed',turnId,artifacts});recordAutoProposal(options,run.id,taskId);}
   else if(failed)options.ledger.finishRun(run.id,{status:'failed',executionState:execution?.state??'failed',turnId,errorCode:'execution_failed',artifacts});
  }catch(error){options.ledger.event(run.id,'ledger.sync_failed',{error:error.code??'sync_failed'});}
 }
 return options.ledger.get(taskId);
}

export function createApi(repository,token,options={}) {
  if(!token)throw Error('token required');
  const ai=createAiProvider(options);
  const fallbackRoot=dirname(dirname(fileURLToPath(import.meta.url)));
  const dataDir=resolve(options.rootDir??fallbackRoot,'data','personal-os-v3');
  const fileRoot=resolve(options.rootDir??fallbackRoot);  const bots=new BotRegistry(join(dataDir,'bots.sqlite'));
  const orchestrator=new Orchestrator(join(dataDir,'orchestrator.sqlite'));
  const kamc=new KnowledgeCenter(join(dataDir,'kamc.sqlite'));
  const workstream=new WorkstreamStore(join(dataDir,'workstream.sqlite'));
  const botProfiles=new BotProfileStore(join(dataDir,'bot-profiles.sqlite'));
  const groups=new GroupChatStore(join(dataDir,'group-chat.sqlite'));
  async function runGroupChat(groupId, text) {
    const group = groups.get(groupId);
    if (!group) throw new DomainError('group_not_found', 404);
    if (groups.run(groupId)?.status === 'running') throw new DomainError('group_run_in_progress', 409);
    groups.startRun(groupId);
    groups.addMessage(groupId, {role: 'system', text: `02 已将消息派发给：${group.memberIds.length} 位成员`});
    let members = [];
    try {
      const roster = await options.mausbotChat?.bots?.() ?? [];
      members = group.memberIds.map(id => roster.find(bot => bot.id === id) ?? {id, name: id}).map(bot => ({...bot, profile: botProfiles.get(bot.id)}));
    } catch {
      members = group.memberIds.map(id => ({id, name: id, profile: botProfiles.get(id)}));
    }
    try {
      for (const member of members) {
        let session = null;
        try {
          session = await createEngineSession({title: `群聊 · ${group.name}`, hidden: true, ...(member.profile?.engineModel ? {model: member.profile.engineModel} : {})});
          const prompt = `你是 FAKE Bot「${member.name}」。职责：${member.profile?.oneJob || member.title || '按角色提供帮助'}。工作方式：${member.profile?.persona || '简洁、专业'}。边界：${member.profile?.boundaries || '不越权、不伪造证据'}。\n这是群聊，请只针对用户这条消息给出你的专业回应，最多 300 字，不要重复其他人的话。\n用户：${text}`;
          await sendEngineMessage(session.sessionId, prompt);
          const deadline = Date.now() + 45_000;
          let reply = '';
          while (Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 1200));
            const data = engineSnapshot(session.sessionId);
            if (!data) break;
            if (data.pendingPermission) break;
            if (data.status !== 'running') {
              reply = String([...(data.messages ?? [])].reverse().find(message => message.role === 'assistant' && String(message.text ?? '').trim())?.text ?? '').trim();
              break;
            }
          }
          groups.addMessage(groupId, {role: 'assistant', botId: member.id, botName: member.name, text: reply || `${member.name} 暂时没有返回内容。`, status: reply ? 'done' : 'empty'});
        } catch (error) {
          groups.addMessage(groupId, {role: 'system', text: `${member.name} 执行失败：${String(error?.message ?? error).slice(0, 300)}`});
        } finally {
          if (session) { try { deleteEngineSession(session.sessionId); } catch { /* archived best-effort */ } }
        }
      }
      groups.finishRun(groupId, 'completed');
    } catch (error) {
      groups.finishRun(groupId, 'failed', String(error?.message ?? error));
    }
  }
  return http.createServer(async(req,res)=>{
   const reply=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
   try{
    const port=req.socket.localPort;
    if(![`127.0.0.1:${port}`,`localhost:${port}`].includes(req.headers.host)||req.headers.origin)throw new DomainError('forbidden_origin',403);
    const actual=Buffer.from(req.headers.authorization??''),expected=Buffer.from('Bearer '+token);
    if(actual.length!==expected.length||!timingSafeEqual(actual,expected))throw new DomainError('unauthorized',401);
    const path=new URL(req.url,'http://localhost').pathname;
    if(req.method==='GET'&&path==='/api/v3/engine/status')return reply(200,{ok:true,result:await engineStatus()});
    if(req.method==='GET'&&path==='/api/v3/engine/sessions')return reply(200,{ok:true,result:{sessions:listEngineSessions()}});
    if(req.method==='GET'&&path==='/api/v3/engine/model-options')return reply(200,{ok:true,result:{options:await engineModelOptions()}});
    if(req.method==='GET'&&path==='/api/v3/engine/conversation'){
      const sessionId=new URL(req.url,'http://localhost').searchParams.get('sessionId')??'';
      const data=engineSnapshot(sessionId);
      if(!data)throw new DomainError('session_not_found',404);
      return reply(200,{ok:true,result:data});
    }
    if(req.method==='GET'&&path==='/api/v3/bots'){
      const status=new URL(req.url,'http://localhost').searchParams.get('status')??undefined;
      return reply(200,{ok:true,result:{bots:bots.list({status})}});
    }
    if(req.method==='GET'&&BOT_ID.test(path)){
      const bot=bots.get(BOT_ID.exec(path)[1]);
      if(!bot)throw new DomainError('bot_not_found',404);
      return reply(200,{ok:true,result:{bot}});
    }
    if(req.method==='GET'&&path==='/api/v3/orchestrator/runs')return reply(200,{ok:true,result:{runs:orchestrator.listRuns()}});
    if(req.method==='GET'&&ORCH_RUN.test(path)){
      const run=orchestrator.getRun(ORCH_RUN.exec(path)[1]);
      if(!run)throw new DomainError('run_not_found',404);
      return reply(200,{ok:true,result:run});
    }
    if(req.method==='GET'&&path==='/api/v3/ledger/tasks'){
      if(!options.ledger)throw new DomainError('ledger_unavailable',503);
      const query=new URL(req.url,'http://localhost').searchParams;
      return reply(200,{ok:true,result:{tasks:options.ledger.list({status:query.get('status')??undefined,limit:Number(query.get('limit')??50)})}});
    }
    if(req.method==='GET'&&TASK_ID.test(path)){
      if(!options.ledger)throw new DomainError('ledger_unavailable',503);
      return reply(200,{ok:true,result:options.ledger.get(TASK_ID.exec(path)[1])});
    }
    if(req.method==='GET'&&path==='/api/v3/ledger/activity'){
      if(!options.ledger)throw new DomainError('ledger_unavailable',503);
      const limit=Number(new URL(req.url,'http://localhost').searchParams.get('limit')??30);
      return reply(200,{ok:true,result:{events:options.ledger.activity(limit)}});
    }
    if(req.method==='GET'&&path==='/api/v3/projects'){
      if(!options.projects)throw new DomainError('projects_unavailable',503);
      const tasks=options.ledger?options.ledger.list({limit:100}):[];
      const counts={};
      for(const task of tasks)if(task.projectId)counts[task.projectId]=(counts[task.projectId]??0)+1;
      return reply(200,{ok:true,result:{projects:options.projects.list().map(project=>({...project,taskCount:counts[project.id]??0}))}});
    }
    if(req.method==='GET'&&PROJECT_ID.test(path)){
      if(!options.projects)throw new DomainError('projects_unavailable',503);
      const [,projectId]=PROJECT_ID.exec(path);
      const detail=options.projects.get(projectId);
      const tasks=options.ledger?options.ledger.list({limit:100}).filter(task=>task.projectId===projectId):[];
      const taskIds=new Set(tasks.map(task=>task.id));
      const activity=options.ledger?options.ledger.activity(100).filter(event=>event.taskId&&taskIds.has(event.taskId)).slice(0,15):[];
      return reply(200,{ok:true,result:{...detail,tasks,activity}});
    }
    if(req.method==='GET'&&path==='/api/v3/assets'){
      if(!options.projects)throw new DomainError('projects_unavailable',503);
      const query=new URL(req.url,'http://localhost').searchParams;
      return reply(200,{ok:true,result:{assets:options.projects.assets({projectId:query.get('project')||null,evidenceStatus:query.get('status')||null,reviewStatus:query.get('review')||null,q:query.get('q')||null})}});
    }
    if(req.method==='GET'&&path==='/api/v3/files/read'){
      const rel=String(new URL(req.url,'http://localhost').searchParams.get('path')??'').replace(/\\/g,'/');
      if(!/^(?:research|docs|logs)\/[A-Za-z0-9._/-]+\.md$/i.test(rel))throw new DomainError('file_not_allowed',400);
      const absolute=resolve(fileRoot,rel);
      if(!absolute.startsWith(fileRoot+sep))throw new DomainError('file_not_allowed',400);
      if(!existsSync(absolute))throw new DomainError('file_not_found',404);
      const content=readFileSync(absolute,'utf8');
      if(content.length>2_000_000)throw new DomainError('file_too_large',413);
      return reply(200,{ok:true,result:{path:rel,content,size:Buffer.byteLength(content)}});
    }
    if(req.method==='GET'&&path==='/api/v3/groups')return reply(200,{ok:true,result:{groups:groups.list()}});
    if(req.method==='GET'&&GROUP_ID.test(path)){
      const group=groups.get(GROUP_ID.exec(path)[1]);
      if(!group)throw new DomainError('group_not_found',404);
      return reply(200,{ok:true,result:{group,messages:groups.messages(group.id),run:groups.run(group.id)}});
    }
    if(req.method==='GET'&&path==='/api/v3/knowledge/inbox'){
      const status=new URL(req.url,'http://localhost').searchParams.get('status')??null;
      return reply(200,{ok:true,result:{items:kamc.listInbox({status})}});
    }
    if(req.method==='GET'&&INBOX_ID.test(path)){
      const item=kamc.getInbox(INBOX_ID.exec(path)[1]);
      if(!item)throw new DomainError('inbox_not_found',404);
      return reply(200,{ok:true,result:{item,proposals:kamc.listProposals().filter(proposal=>proposal.inboxId===item.id)}});
    }
    if(req.method==='GET'&&path==='/api/v3/knowledge/proposals'){
      const status=new URL(req.url,'http://localhost').searchParams.get('status')??'pending';
      return reply(200,{ok:true,result:{proposals:kamc.listProposals({status:status==='all'?null:status})}});
    }
    if(req.method==='GET'&&PROPOSAL_ID.test(path)){
      const proposal=kamc.getProposal(PROPOSAL_ID.exec(path)[1]);
      if(!proposal)throw new DomainError('proposal_not_found',404);
      return reply(200,{ok:true,result:{proposal}});
    }
    if(req.method==='GET'&&path==='/api/v3/knowledge/audit')return reply(200,{ok:true,result:{events:kamc.listAudit()}});
    if(req.method==='GET'&&path==='/api/v3/knowledge/objects/search'){
      const query=new URL(req.url,'http://localhost').searchParams.get('q')??'';
      return reply(200,{ok:true,result:{query,objects:kamc.searchKnowledgeObjects(query)}});
    }
    if(req.method==='GET'&&path==='/api/v3/knowledge/objects'){      const query=new URL(req.url,'http://localhost').searchParams;
      return reply(200,{ok:true,result:{objects:kamc.listKnowledgeObjects({lifecycle:query.get('lifecycle'),status:query.get('status'),type:query.get('type')}),vault:{name:basename(process.env.KNOWLEDGE_OBSIDIAN_DIR??'knowledge-vault'),path:process.env.KNOWLEDGE_OBSIDIAN_DIR??'knowledge-vault'}}});
    }
    if(req.method==='GET'&&KNOWLEDGE_OBJECT.test(path)){
      const object=kamc.getKnowledgeObject(KNOWLEDGE_OBJECT.exec(path)[1]);
      if(!object)throw new DomainError('knowledge_object_not_found',404);
      return reply(200,{ok:true,result:{object,links:kamc.listObjectLinks(object.id),versions:kamc.listVersions(object.id),vault:{name:basename(process.env.KNOWLEDGE_OBSIDIAN_DIR??'knowledge-vault'),path:process.env.KNOWLEDGE_OBSIDIAN_DIR??'knowledge-vault'}}});
    }
    if(req.method==='GET'&&path==='/api/v3/knowledge/radar/cases')return reply(200,{ok:true,result:{cases:kamc.listRadarCases()}});
    if(req.method==='GET'&&path==='/api/v3/bot-profiles')return reply(200,{ok:true,result:{profiles:botProfiles.list()}});
    if(req.method==='GET'&&BOT_PROFILE.test(path)){
      const profile=botProfiles.get(BOT_PROFILE.exec(path)[1]);
      return reply(200,{ok:true,result:{profile}});
    }
    if(req.method==='GET'&&path==='/api/v3/workstream')return reply(200,{ok:true,result:workstream.active()});
    if(req.method==='GET'&&path==='/api/v3/knowledge/graph'){
      const projects=options.projects?options.projects.list():[];
      const assets=options.projects?options.projects.assets({reviewStatus:'approved'}):[];
      const mode=new URL(req.url,'http://localhost').searchParams.get('mode')??'assets';
      return reply(200,{ok:true,result:knowledgeGraph(process.env.KNOWLEDGE_OBSIDIAN_DIR??'knowledge-vault',{projects,assets,objects:kamc.listKnowledgeObjects(),links:kamc.listObjectLinks(),mode:['assets','sources','all','knowledge'].includes(mode)?mode:'assets'})});
    }
    if(req.method==='GET'&&path==='/api/v3/knowledge/search'){
      if(!options.knowledge)throw new DomainError('knowledge_unavailable',503);
      const query=new URL(req.url,'http://localhost').searchParams;
      return reply(200,{ok:true,result:{query:query.get('q')??'',results:options.knowledge.search(query.get('q')??'',{projectId:query.get('project')||null,limit:Number(query.get('limit')??8)})}});
    }
    if(req.method==='GET'&&path==='/api/v3/mausbot/context'){
      if(!options.mausbotChat?.context)throw new DomainError('mausbot_unavailable',503);
      const botId=new URL(req.url,'http://localhost').searchParams.get('botId');
      return reply(200,{ok:true,result:await options.mausbotChat.context(botId)});
    }    if(req.method==='GET'&&path==='/api/v3/providers'){
      if(!options.providers)throw new DomainError('providers_unavailable',503);
      return reply(200,{ok:true,result:options.providers.status()});
    }
    if(req.method==='GET'&&path==='/api/v3/mausbot/events'){
      if(!options.mausbotChat)throw new DomainError('mausbot_unavailable',503);
      const query=new URL(req.url,'http://localhost').searchParams;
      return reply(200,{ok:true,result:{events:options.mausbotChat.events(query.get('botId'),query.get('threadId'),Number(query.get('after')??0))}});
    }
    if(req.method==='GET'&&path==='/api/v3/mausbot/experts'){
      if(!options.experts)throw new DomainError('expert_registry_unavailable',503);
      return reply(200,{ok:true,result:{experts:options.experts.list()}});
    }
    if(req.method==='GET'&&path==='/api/v3/mausbot/models'){
      if(!options.mausbot?.modelCatalog)throw new DomainError('mausbot_unavailable',503);
      const instances=await options.mausbot.modelCatalog();
      return reply(200,{ok:true,result:{instances:instances.map(instance=>({instanceId:instance.instanceId,displayName:instance.displayName,driverKind:instance.driverKind,state:instance.snapshot?.state??'unknown',reason:instance.snapshot?.reason??'',models:(instance.models?.options??[]).map(model=>({id:model.id,label:model.label??model.id,contextWindow:model.contextWindow??null}))}))}});
    }
    if(req.method==='GET'&&path==='/api/v3/mausbot/bots'){
      if(!options.mausbotChat)throw new DomainError('mausbot_unavailable',503);
      return reply(200,{ok:true,result:{bots:await options.mausbotChat.bots(),endpoint:options.mausbot?.endpoint}});
    }
    if(req.method==='GET'&&path==='/api/v3/mausbot/conversation'){
      if(!options.mausbotChat)throw new DomainError('mausbot_unavailable',503);
      return reply(200,{ok:true,result:await options.mausbotChat.conversation(new URL(req.url,'http://localhost').searchParams.get('botId'))});
    }
    if(req.method==='GET'&&path==='/api/v3/cloud/config'){
      if(!options.cloud)throw new DomainError('cloud_not_configured',503);
      return reply(200,{ok:true,result:options.cloud.status()});
    }
    if(req.method==='GET'&&path==='/api/v3/integrations/workspace-config'){
      if(!options.workspaceConfig)throw new DomainError('integration_not_configured',503);
      return reply(200,{ok:true,result:options.workspaceConfig});
    }
    if(req.method==='GET'&&path==='/api/v3/health')return reply(200,{ok:true,apiVersion:3,storage:'sqlite',databaseVersion:1,build:'workspace-v5.5-engines'});
    if(req.method==='GET'&&path==='/api/v3/integrations/status'){
      const [localAi,mausbot]=await Promise.all([ai.status(),options.mausbot?.status()??Promise.resolve({installed:false,connected:false,state:'not_configured'})]);
      return reply(200,{ok:true,result:{checkedAt:new Date().toISOString(),build:'workspace-v5.5-engines',api:{connected:true},localAi:{available:localAi.available===true,model:localAi.model??null,models:localAi.models??[]},mausbot,bridge:options.bridge?.status()??{shared:false,pendingDrafts:0}}});
    }
    if(req.method==='GET'&&path==='/api/v3/ai/status')return reply(200,{ok:true,ai:await ai.status()});
    if(req.method==='GET'&&path==='/api/v3/agent/runs'&&options.agent)return reply(200,{ok:true,runs:options.agent.list(),documents:DOCUMENTS});
    if(req.method==='GET'&&path==='/api/v3/bridge/status'&&options.bridge)return reply(200,{ok:true,result:options.bridge.status()});
    if(req.method==='GET'&&path==='/api/v3/bridge/drafts'&&options.bridge)return reply(200,{ok:true,result:options.bridge.drafts()});
    if(req.method==='GET'&&path==='/api/v3/bridge/orders'&&options.bridge){
      const query=new URL(req.url,'http://localhost').searchParams;
      return reply(200,{ok:true,result:options.bridge.orders({offset:Number(query.get('offset')??0),limit:Number(query.get('limit')??25)})});
    }
    if(req.method==='GET'&&path==='/api/v3/snapshot')return reply(200,{ok:true,result:repository.load()});
    if(req.method==='GET'&&/^\/api\/v3\/imports\/[a-f0-9]{64}$/.test(path))return reply(200,{ok:true,result:repository.exportSource(path.split('/').at(-1))});
    if(req.method!=='POST'||!(path==='/api/v3/ledger/tasks'||TASK_ACTION.test(path)||TASK_PROJECT.test(path)||TASK_EVIDENCE.test(path)||TASK_KNOWLEDGE.test(path)||path==='/api/v3/projects'||path==='/api/v3/projects/import'||PROJECT_ACTION.test(path)||path==='/api/v3/assets'||path==='/api/v3/assets/propose'||ASSET_ACTION.test(path)||ASSET_REVIEW.test(path)||ASSET_USE.test(path)||['/api/v3/mausbot/send','/api/v3/mausbot/respond','/api/v3/mausbot/context/config','/api/v3/mausbot/recover','/api/v3/mausbot/bot-state','/api/v3/mausbot/bot-model','/api/v3/knowledge/reindex','/api/v3/legacy/import','/api/v3/mausbot/conversations','/api/v3/mausbot/experts/state','/api/v3/providers/save','/api/v3/providers/remove','/api/v3/providers/mode','/api/v3/providers/activate','/api/v3/providers/test','/api/v3/providers/benchmark','/api/v3/providers/billing','/api/v3/providers/schedule','/api/v3/providers/discover','/api/v3/cloud/config','/api/v3/cloud/test','/api/v3/cloud/chat','/api/v3/snapshot','/api/v3/import/preview','/api/v3/import/commit','/api/v3/ai/chat','/api/v3/agent/plan','/api/v3/agent/decide','/api/v3/bridge/share','/api/v3/bridge/revoke','/api/v3/bridge/receipt','/api/v3/bridge/orders','/api/v3/engine/session','/api/v3/engine/send','/api/v3/engine/cancel','/api/v3/engine/permission','/api/v3/engine/session/rename','/api/v3/engine/session/delete','/api/v3/knowledge/inbox','/api/v3/knowledge/radar/cases','/api/v3/knowledge/radar/import','/api/v3/workstream/items','/api/v3/bot-profiles','/api/v3/bot-create','/api/v3/groups','/api/v3/bots','/api/v3/orchestrator/runs'].includes(path)||BOT_STATUS.test(path)||INBOX_ANALYZE.test(path)||PROPOSAL_REVIEW.test(path)||PROPOSAL_EDIT.test(path)||PROPOSAL_APPLY.test(path)||KNOWLEDGE_OBJECT_USE.test(path)||WORKSTREAM_ITEM.test(path)||BOT_PROFILE.test(path)||GROUP_SEND.test(path)))throw new DomainError('not_found',404);
    if(!req.headers['content-type']?.startsWith('application/json'))throw new DomainError('json_required',415);
    let size=0,chunks=[];
    for await(const chunk of req){size+=chunk.length;if(size>12*1024*1024)throw new DomainError('payload_too_large',413);chunks.push(chunk);}
    const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(!body||typeof body!=='object'||Array.isArray(body))throw new DomainError('invalid_body');
    let result;
    if(path==='/api/v3/groups'){
      const group=groups.create(body);
      result={group};
    }
    else if(GROUP_SEND.test(path)){
      const groupId=GROUP_SEND.exec(path)[1];
      const group=groups.get(groupId);
      if(!group)throw new DomainError('group_not_found',404);
      const text=typeof body.text==='string'?body.text.trim().slice(0,8000):'';
      if(!text)throw new DomainError('message_required',400);
      if(groups.run(groupId)?.status==='running')throw new DomainError('group_run_in_progress',409);
      groups.addMessage(groupId,{role:'user',text});
      runGroupChat(groupId,text).catch(()=>{});
      result={group:groups.get(groupId),messages:groups.messages(groupId),run:groups.run(groupId)};
    }
    else if(path==='/api/v3/knowledge/inbox'){
      result={item:kamc.createInbox(body)};
    }
    else if(path==='/api/v3/workstream/items'){
      result={item:workstream.createItem(body)};
    }
    else if(path==='/api/v3/bot-profiles'){
      if(!body.botId)throw new DomainError('invalid_bot',400);
      result={profile:botProfiles.save(String(body.botId),body.profile??body)};
    }
    else if(path==='/api/v3/bot-create'){
      if(!options.mausbot?.createBot)throw new DomainError('mausbot_unavailable',503);
      const name=typeof body.name==='string'?body.name.trim():'';
      if(!name)throw new DomainError('invalid_bot_name',400);
      const bot=await options.mausbot.createBot(name);
      const profile=botProfiles.save(bot.id,body.profile??{oneJob:body.oneJob??'',persona:body.persona??'',boundaries:body.boundaries??'',memoryScope:body.memoryScope??'project'});
      result={bot,profile};
    }
    else if(BOT_PROFILE.test(path)){
      result={profile:botProfiles.save(BOT_PROFILE.exec(path)[1],body.profile??body)};
    }
    else if(WORKSTREAM_ITEM.test(path)){
      result={item:workstream.updateItem(WORKSTREAM_ITEM.exec(path)[1],body.patch??body)};
    }
    else if(path==='/api/v3/knowledge/radar/cases'){
      result={case:kamc.importRadarCase(body)};
    }
    else if(path==='/api/v3/knowledge/radar/import'){
      result=kamc.importRadarReport(body);
    }
    else if(KNOWLEDGE_OBJECT_USE.test(path)){
      result={object:kamc.markKnowledgeObjectUsed(KNOWLEDGE_OBJECT_USE.exec(path)[1])};
    }
    else if(INBOX_ANALYZE.test(path)){
      const item=kamc.getInbox(INBOX_ANALYZE.exec(path)[1]);
      if(!item)throw new DomainError('inbox_not_found',404);
      const existing=kamc.listProposals({status:'pending'}).find(proposal=>proposal.inboxId===item.id);
      if(existing)result={proposal:existing,engine:'existing'};
      else{
        kamc.setInboxStatus(item.id,'analyzing');
        const generated=await generateProposal(item,{knowledge:options.knowledge??null,projects:options.projects?options.projects.list():[]});
        result={proposal:kamc.createProposal({...generated,inboxId:item.id}),engine:generated.engine??'rules'};
      }
    }
    else if(PROPOSAL_REVIEW.test(path)){
      result={proposal:kamc.reviewProposal(PROPOSAL_REVIEW.exec(path)[1],{decision:body.decision,note:body.note})};
    }
    else if(PROPOSAL_EDIT.test(path)){
      result={proposal:kamc.updateProposal(PROPOSAL_EDIT.exec(path)[1],body.patch??body)};
    }
    else if(PROPOSAL_APPLY.test(path)){
      const proposal=kamc.getProposal(PROPOSAL_APPLY.exec(path)[1]);
      if(!proposal)throw new DomainError('proposal_not_found',404);
      result=await applyApprovedProposal(kamc,proposal,{vaultDir:process.env.KNOWLEDGE_OBSIDIAN_DIR??'knowledge-vault'});
      try{options.knowledge?.rebuild();}catch{/* index refresh is best-effort */}
    }
    else if(path==='/api/v3/bots'){
      if(body.confirm!==true)throw new DomainError('confirmation_required');
      result={bot:bots.create(body.bot??body)};
    }
    else if(BOT_STATUS.test(path)){
      if(body.confirm!==true)throw new DomainError('confirmation_required');
      result={bot:bots.setStatus(BOT_STATUS.exec(path)[1],String(body.status??''))};
    }
    else if(path==='/api/v3/orchestrator/runs'){
      if(body.confirm!==true)throw new DomainError('confirmation_required');
      result=await orchestrator.createRun(String(body.goal??''),typeof body.model==='string'?body.model:null);
    }
    else if(path==='/api/v3/engine/session'){
      const model=typeof body.model==='string'&&body.model.trim()&&body.model.length<=200?body.model.trim():null;
      result=await createEngineSession({title:typeof body.title==='string'&&body.title.trim()?body.title.trim().slice(0,200):'02 主控会话',...(model?{model}:{})});
    }
    else if(path==='/api/v3/engine/send'){
      result=await sendEngineMessage(String(body.sessionId??''),String(body.text??''));
    }
    else if(path==='/api/v3/engine/cancel'){
      result=await cancelEngineTurn(String(body.sessionId??''));
    }
    else if(path==='/api/v3/engine/permission'){
      result=await decideEnginePermission(String(body.sessionId??''),String(body.requestId??''),body.decision==='allow'?'allow':'reject');
    }
    else if(path==='/api/v3/engine/session/rename'){
      result=renameEngineSession(String(body.sessionId??''),String(body.title??''));
    }
    else if(path==='/api/v3/engine/session/delete'){
      result=deleteEngineSession(String(body.sessionId??''));
    }
    else if(path.startsWith('/api/v3/providers/')){
      if(!options.providers)throw new DomainError('providers_unavailable',503);
      if(body.confirm!==true)throw new DomainError('confirmation_required');
      if(path==='/api/v3/providers/save')result=options.providers.save(body.provider??body);
      else if(path==='/api/v3/providers/remove')result=options.providers.remove(String(body.id??''));
      else if(path==='/api/v3/providers/mode')result=options.providers.setMode(body.mode);
      else if(path==='/api/v3/providers/activate')result=options.providers.setActive(String(body.id??''));
      else if(path==='/api/v3/providers/test')result=await options.providers.test(String(body.id??''));
      else if(path==='/api/v3/providers/benchmark')result=await options.providers.benchmark();
      else if(path==='/api/v3/providers/billing')result=await options.providers.billing(String(body.id??''));
      else if(path==='/api/v3/providers/schedule')result=options.providers.setSchedule(body.minutes);
      else if(path==='/api/v3/providers/discover')result=await options.providers.discoverModels({baseUrl:body.baseUrl,apiKey:body.apiKey,id:body.id});
      else throw new DomainError('not_found',404);
    }
    else if(path==='/api/v3/mausbot/respond'){
      if(!options.mausbotChat)throw new DomainError('mausbot_unavailable',503);
      if(body.confirm!==true)throw new DomainError('confirmation_required');
      result=await options.mausbotChat.respond({botId:body.botId,taskId:body.taskId,requestId:body.requestId,behavior:body.behavior??'answer',message:body.message,confirm:true});
    }
    else if(path==='/api/v3/mausbot/recover'){
      if(body.confirm!==true)throw new DomainError('confirmation_required');
      result=await restartMausbot(options);
    }    else if(path==='/api/v3/mausbot/context/config'){
      if(!options.mausbotChat?.setContextConfig)throw new DomainError('mausbot_unavailable',503);
      if(body.confirm!==true)throw new DomainError('confirmation_required');
      result=await options.mausbotChat.setContextConfig({compactAt:body.compactAt,autoCompact:body.autoCompact});
    }
    else if(path==='/api/v3/knowledge/reindex'){
      if(!options.knowledge)throw new DomainError('knowledge_unavailable',503);
      if(body.confirm!==true)throw new DomainError('confirmation_required');
      result=options.knowledge.rebuild();
    }
    else if(path==='/api/v3/legacy/import'){
      if(!options.projects)throw new DomainError('projects_unavailable',503);
      if(body.confirm!==true)throw new DomainError('confirmation_required');
      const data=body.data;
      if(!data||typeof data!=='object'||Array.isArray(data))throw new DomainError('invalid_legacy_data');
      const labels={tasks:'任务',items:'收藏',inbox:'收件箱',journals:'每日记录',ledger:'收支账本',opportunities:'商业机会'};
      const archived={};
      let projectsResult=null;
      if(Array.isArray(data.projects))projectsResult=options.projects.importLegacy(data.projects);
      for(const [collection,label] of Object.entries(labels)){
        const rows=Array.isArray(data[collection])?data[collection]:[];
        if(!rows.length)continue;
        const provenance='legacy:v1:'+collection;
        if(options.projects.assetByProvenance(provenance)){archived[collection]={skipped:true,count:rows.length};continue;}
        const bodyText=JSON.stringify({collection,count:rows.length,exportedAt:new Date().toISOString(),rows:rows.slice(0,2000)});
        options.projects.saveAsset({
          title:'旧版数据归档：'+label+'（'+rows.length+' 条）',
          body:bodyText.slice(0,190000),
          kind:'dataset',
          evidenceStatus:'fact',
          reviewStatus:'approved',
          author:'legacy-import',
          provenance,
          tags:['旧版数据'],
        });
        archived[collection]={imported:true,count:rows.length};
      }
      try{options.knowledge?.rebuild();}catch{}
      result={projects:projectsResult,archived};
    }
    else if(path==='/api/v3/projects'){
      if(!options.projects)throw new DomainError('projects_unavailable',503);
      if(body.confirm!==true)throw new DomainError('confirmation_required');
      result=options.projects.save(body.project??body);
    }
    else if(path==='/api/v3/projects/import'){
      if(!options.projects)throw new DomainError('projects_unavailable',503);
      if(body.confirm!==true)throw new DomainError('confirmation_required');
      result=options.projects.importLegacy(body.projects);
    }
    else if(PROJECT_ACTION.test(path)){
      if(!options.projects)throw new DomainError('projects_unavailable',503);
      if(body.confirm!==true)throw new DomainError('confirmation_required');
      const [,projectId]=PROJECT_ACTION.exec(path);
      result=options.projects.archive(projectId);
    }
    else if(path==='/api/v3/assets/propose'){
      if(!options.projects)throw new DomainError('projects_unavailable',503);
      if(body.confirm!==true)throw new DomainError('confirmation_required');
      result=options.projects.proposeAsset(body.asset??body);
    }
    else if(ASSET_REVIEW.test(path)){
      if(!options.projects)throw new DomainError('projects_unavailable',503);
      if(body.confirm!==true)throw new DomainError('confirmation_required');
      const [,assetId]=ASSET_REVIEW.exec(path);
      result=options.projects.reviewAsset(assetId,{approve:body.approve===true,note:body.note});
      try{options.knowledge?.rebuild();}catch{/* index refresh is best-effort */}
    }
    else if(ASSET_USE.test(path)){
      if(!options.projects)throw new DomainError('projects_unavailable',503);
      if(body.confirm!==true)throw new DomainError('confirmation_required');
      const [,assetId]=ASSET_USE.exec(path);
      result=options.projects.markAssetUsed(assetId);
    }    else if(path==='/api/v3/assets'){
      if(!options.projects)throw new DomainError('projects_unavailable',503);
      if(body.confirm!==true)throw new DomainError('confirmation_required');
      result=options.projects.saveAsset(body.asset??body);
    }
    else if(ASSET_ACTION.test(path)){
      if(!options.projects)throw new DomainError('projects_unavailable',503);
      if(body.confirm!==true)throw new DomainError('confirmation_required');
      const [,assetId]=ASSET_ACTION.exec(path);
      result=options.projects.deleteAsset(assetId);
    }
    else if(TASK_PROJECT.test(path)){
      if(!options.ledger)throw new DomainError('ledger_unavailable',503);
      if(body.confirm!==true)throw new DomainError('confirmation_required');
      const [,taskId]=TASK_PROJECT.exec(path);
      const projectId=body.projectId??null;
      if(projectId!==null&&(!options.projects||!options.projects.find(projectId)))throw new DomainError('project_not_found',404);
      options.ledger.setProject(taskId,projectId);
      result={task:options.ledger.task(taskId)};
    }    else if(TASK_KNOWLEDGE.test(path)){
      if(!options.projects)throw new DomainError('projects_unavailable',503);
      if(body.confirm!==true)throw new DomainError('confirmation_required');
      const [,taskId]=TASK_KNOWLEDGE.exec(path);
      const asset=autoProposeFromTask(options.projects,options.ledger.get(taskId));
      if(!asset)throw new DomainError('no_knowledge_candidate',409);
      result={asset};
    }    else if(TASK_EVIDENCE.test(path)){
      if(!options.ledger)throw new DomainError('ledger_unavailable',503);
      if(body.confirm!==true)throw new DomainError('confirmation_required');
      const [,taskId]=TASK_EVIDENCE.exec(path);
      result={evidence:options.ledger.addEvidence(taskId,body.evidence??body)};
    }
    else if(path==='/api/v3/ledger/tasks'){      if(!options.ledger)throw new DomainError('ledger_unavailable',503);
      if(body.confirm!==true)throw new DomainError('confirmation_required');
      result=options.ledger.createTask({title:body.title,goal:body.goal,projectId:body.projectId,expertRequestId:body.expertRequestId,approvalRequired:body.approvalRequired,taskType:body.taskType,risk:body.risk,devPhase:body.devPhase,gates:body.gates,auditor:body.auditor});
    }
    else if(TASK_ACTION.test(path)){
      if(!options.ledger)throw new DomainError('ledger_unavailable',503);
      if(body.confirm!==true)throw new DomainError('confirmation_required');
      const [,taskId,action]=TASK_ACTION.exec(path);
      if(action==='dispatch')result=await dispatchTask(options,taskId,body);
      else if(action==='approve'){
       const approval=options.ledger.decide(taskId,{approvalId:typeof body.approvalId==='string'?body.approvalId:'',approve:body.approve===true,note:body.note});
       result={approval,task:options.ledger.task(taskId)};
      }
      else if(action==='sync')result=await syncTask(options,taskId);
      else if(action==='orchestrate')result=await orchestrateTask(options,taskId);
      else if(action==='finalize')result=await finalizeTask(options,taskId);
      else if(action==='cancel')result={task:options.ledger.cancel(taskId,{reason:body.reason})};
      else if(action==='reopen')result={task:options.ledger.reopen(taskId)};
      else if(action==='reassign')result={task:options.ledger.reassign(taskId,body.expertRequestId??null)};
      else if(action==='stage')result={task:options.ledger.setStage(taskId,{taskType:body.taskType,devPhase:body.devPhase,gates:body.gates,auditor:body.auditor,auditNote:body.auditNote})};
      else {
       const latest=options.ledger.latestRun(taskId);
       if(latest&&!['failed','unknown','interrupted','cancelled'].includes(latest.status))throw new DomainError('run_not_retryable',409);
       options.ledger.updateTask(taskId,options.ledger.approved(taskId)?'approved':'draft');
       result=await dispatchTask(options,taskId,body);
      }
    }
    else if(path==='/api/v3/mausbot/conversations'){
      if(!options.mausbot)throw new DomainError('mausbot_unavailable',503);
      if(body.confirm!==true)throw new DomainError('confirmation_required');
      if(typeof body.botId!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(body.botId))throw new DomainError('invalid_bot');
      try{result=await options.mausbot.createBotThread(body.botId,typeof body.title==='string'?body.title:'新的对话',{select:true});}
      catch{throw new DomainError('thread_create_failed',503);}
    }
    else if(path==='/api/v3/mausbot/send'){
      if(!options.mausbotChat)throw new DomainError('mausbot_unavailable',503);
      result=await options.mausbotChat.send(body);
    }
    else if(path==='/api/v3/mausbot/bot-state'){
      if(!options.mausbot)throw new DomainError('mausbot_unavailable',503);
      if(body.confirm!==true)throw new DomainError('confirmation_required');
      const state=String(body.state??'');
      if(!['active','paused','archived'].includes(state))throw new DomainError('invalid_bot_state',400);
      const botId=String(body.botId??'');
      await options.mausbot.controlBot(botId,{paused:state!=='active',hidden:state==='archived'});
      result={botId,state};
    }
    else if(path==='/api/v3/mausbot/bot-model'){
      if(!options.mausbot)throw new DomainError('mausbot_unavailable',503);
      if(body.confirm!==true)throw new DomainError('confirmation_required');
      if(!/^[A-Za-z0-9_-]{1,100}$/.test(String(body.botId??'')))throw new DomainError('invalid_bot',400);
      const bot=await options.mausbot.setBotModel(String(body.botId),{instanceId:body.instanceId,model:body.model});
      result={bot};
    }
    else if(path==='/api/v3/mausbot/experts/state'){
      if(!options.experts||!options.mausbot)throw new DomainError('expert_registry_unavailable',503);
      if(body.confirm!==true)throw new DomainError('confirmation_required');
      const expert=options.experts.get(String(body.requestId??''));
      if(!expert)throw new DomainError('expert_intent_not_found',404);
      const target=body.state;
      if(!['paused','active','archived'].includes(target))throw new DomainError('invalid_expert_state');
      if(!expert.botId||typeof expert.botId!=='string')throw new DomainError('expert_bot_missing',409);
      const previous=expert.state;
      const allowed=target==='active'?previous==='paused':target==='paused'?previous==='active':['active','paused'].includes(previous);
      if(!allowed)throw new DomainError('invalid_expert_transition',409);
      try{
       if(target==='archived'){
        // Hide the native Bot only when this role slot is its last live role; a shared Bot stays usable elsewhere.
        const shared=options.experts.list().some(row=>row.botId===expert.botId&&row.requestId!==body.requestId&&['active','paused'].includes(row.state));
        await options.mausbot.controlBot(expert.botId,shared?{}:{hidden:true});
       }
       else await options.mausbot.controlBot(expert.botId,target==='paused'?{paused:true}:{paused:false,hidden:false});
      }
      catch{throw new DomainError('mausbot_control_failed',503);}
      try{result=options.experts.setState({requestId:body.requestId,state:target});}
      catch(error){try{await options.mausbot.controlBot(expert.botId,previous==='paused'?{paused:true}:{paused:false,hidden:previous==='archived'});}catch{}throw error;}
    }
    else if(path.startsWith('/api/v3/cloud/')){
      if(!options.cloud)throw new DomainError('cloud_not_configured',503);
      result=path.endsWith('/config')?options.cloud.save(body):await options.cloud.chat(body,path.endsWith('/test'));
    }
    else if(path.startsWith('/api/v3/bridge/')){
      if(!options.bridge)throw new DomainError('bridge_unavailable',503);
      if(body.confirm!==true)throw new DomainError('confirmation_required');
      result=path.endsWith('/share')?options.bridge.publish(body):path.endsWith('/revoke')?options.bridge.clear():path.endsWith('/orders')?options.bridge.createOrder(body):options.bridge.receipt(body);
    }
    else if(path.startsWith('/api/v3/agent/')){
      if(!options.agent)throw new DomainError('agent_unavailable',503);
      result=path.endsWith('/plan')?await options.agent.plan(body):options.agent.decide(body);
    }
    else if(path.endsWith('/snapshot'))result=repository.save('personal',body.data,body.baseRevision,{backup:body.backup===true});
    else if(path.endsWith('/preview')){const {data,...summary}=repository.preview(body.bundle);result=summary;}
    else if(path.endsWith('/ai/chat')){
      const msgs=body.messages;
      if(!Array.isArray(msgs)||!msgs.length||msgs.length>30)throw new DomainError('invalid_messages',400);
      const clean=msgs.filter(m=>m.role==='user'||m.role==='assistant').map(m=>({role:m.role,content:String(m.content??'').slice(0,4000)}));
      if(!clean.length)throw new DomainError('invalid_messages',400);
      if(JSON.stringify(body.context??{}).length>65536)throw new DomainError('context_too_large',400);
      let model;
      if(typeof body.model==='string'&&body.model.trim()){if(!/^[\w. :-]{1,100}$/.test(body.model))throw new DomainError('invalid_model',400);model=body.model.trim();}
      try{result=await ai.chat(clean,body.context??{},model);}
      catch(e){throw new DomainError(e.code??'ai_failed',e.code==='ai_unavailable'?503:502);}
    }
    else {if(body.confirm!==true)throw new DomainError('confirmation_required');result=repository.commit(body.bundle,body.digest);}
    reply(200,{ok:true,result});
   }catch(e){reply(e.status??400,{ok:false,error:{code:e.code??'invalid_request'}});}
  });
 }

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const root=dirname(dirname(fileURLToPath(import.meta.url))),dir=resolve(process.env.PERSONAL_OS_DATA_DIR??join(root,'data','personal-os-v3'));
  mkdirSync(dir,{recursive:true});
  const tokenPath=join(dir,'api-token');let token;
  try{token=readFileSync(tokenPath,'utf8').trim();}catch(e){if(e.code!=='ENOENT')throw e;token=randomBytes(32).toString('hex');writeFileSync(tokenPath,token,{flag:'wx',mode:0o600});}
  const repo=new Repository(join(dir,'main.sqlite'));
  const agent=new AgentRuntime(join(dir,'agent.sqlite'),root,createAiProvider());
  const bridge=new BridgeStore(join(dir,'bridge.sqlite'),{sourcePort:Number(process.env.PERSONAL_OS_WEB_PORT??4185)});
  const port=Number(process.env.PERSONAL_OS_API_PORT??4188);
  if(!Number.isInteger(port)||port<1024||port>65535)throw Error('invalid_api_port');
  const mausbot=new MausbotConnection(root,mausbotRuntimeOptions(root));
  const providers=new ProviderStore(join(dir,'providers.json'),{cloudConfigPath:join(dir,'cloud-config.json')});
  const projects=new ProjectsStore(join(dir,'projects.sqlite'));
  const knowledge=new KnowledgeIndex(join(dir,'knowledge.sqlite'),{projectsPath:join(dir,'projects.sqlite'),docsDir:join(root,'docs'),obsidianDir:process.env.KNOWLEDGE_OBSIDIAN_DIR??'knowledge-vault'});
  let obsidianWatcher=null, obsidianTimer=null;
  const obsidianDir=process.env.KNOWLEDGE_OBSIDIAN_DIR??'knowledge-vault';
  if(existsSync(obsidianDir)){
    try{
      obsidianWatcher=watch(obsidianDir,{recursive:true},()=>{
        clearTimeout(obsidianTimer);
        obsidianTimer=setTimeout(()=>{try{knowledge.rebuild();}catch{}},1200);
      });
    }catch{/* vault watching is best-effort */}
  }
  try{if(knowledge.count()===0)knowledge.rebuild();}catch{}
  const cloud=new CloudAi(join(dir,'cloud-config.json'),{providers});
  const mausbotChat=new MausbotChat(mausbot,join(dir,'mausbot-chat.sqlite'),cloud);
  const experts=new ExpertRegistry(join(dir,'experts.sqlite'),{roster:()=>mausbotChat.bots()});
  const ledger=new Ledger(join(dir,'ledger.sqlite'));
  const workspaceConfig={mcpServers:{'personal-os-workspace':{command:process.execPath,args:[join(root,'server','workspace-mcp.mjs')],env:{PERSONAL_OS_DATA_DIR:dir,PERSONAL_OS_WEB_PORT:String(process.env.PERSONAL_OS_WEB_PORT??4185)}}}};
  const server=createApi(repo,token,{agent,bridge,mausbot,mausbotChat,experts,workspaceConfig,cloud,ledger,providers,projects,knowledge,rootDir:root,mausbotDataDir:resolve(process.env.PERSONAL_OS_MAUSBOT_DATA_DIR??join(root,'.m2-01-mausbot-data'))});server.listen(port,'127.0.0.1');
  // Background provider benchmark: enabled by default every 10 minutes, configurable in settings (0 = off).
  const benchmarkTimer=setInterval(async()=>{
   try{
    const state=providers.read();
    if(!state.autoBenchmarkMinutes||state.providers.length===0)return;
    const last=state.lastBenchmarkAt?Date.parse(state.lastBenchmarkAt):0;
    if(Number.isFinite(last)&&Date.now()-last<state.autoBenchmarkMinutes*60000)return;
    await providers.benchmark();
   }catch{/* keep the service alive; the next tick retries */}
  },60000);
  benchmarkTimer.unref?.();
  for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>server.close(()=>{try{obsidianWatcher?.close();clearTimeout(obsidianTimer);}catch{}kamc.close();workstream.close();botProfiles.close();groups.close();mausbot.close();experts.close();mausbotChat.close();bridge.close();agent.close();repo.close();ledger.close();process.exit(0);}));
 }
