import {readFileSync,writeFileSync,renameSync,mkdirSync,unlinkSync} from 'node:fs';
import {dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DomainError} from './database.mjs';
import {AI_SYSTEM_PROMPT,CONTEXT_HEADER} from './ai.mjs';

export function validateCloudConfig(input,previous=null){
  if(typeof input?.baseUrl!=='string'||input.baseUrl.length>500)throw new DomainError('cloud_invalid_url');
  let url;try{url=new URL(input.baseUrl.trim());}catch{throw new DomainError('cloud_invalid_url');}
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)throw new DomainError('cloud_invalid_url');
  const baseUrl=url.href.replace(/\/+$/,'');
  if(/\/(chat\/completions|responses)$/.test(url.pathname))throw new DomainError('cloud_base_url_required');
  if(typeof input.model!=='string'||!input.model.trim()||input.model.length>200||/[\x00-\x1f]/.test(input.model))throw new DomainError('cloud_invalid_model');
  if(input.apiKey!==undefined&&typeof input.apiKey!=='string')throw new DomainError('cloud_invalid_key');
  const apiKey=input.apiKey?.trim()||(previous?.baseUrl===baseUrl?previous.apiKey:'');
  if(!apiKey||apiKey.length>4096||/[\x00-\x20\x7f]/.test(apiKey))throw new DomainError(previous&&previous.baseUrl!==baseUrl?'cloud_new_endpoint_requires_key':'cloud_key_required');
  return {baseUrl,model:input.model.trim(),apiKey};
}

export function cleanCloudContext(context={}){
  if(!context||typeof context!=='object'||Array.isArray(context))throw new DomainError('cloud_invalid_context');
  if(Object.keys(context).length===0)return {};
  if(Object.keys(context).some(key=>!['project','tasks'].includes(key)))throw new DomainError('cloud_invalid_context');
  const p=context.project;
  if(!p||typeof p.id!=='string'||typeof p.name!=='string'||!Array.isArray(context.tasks)||context.tasks.length>50)throw new DomainError('cloud_invalid_context');
  const field=(value,max)=>{if(typeof value!=='string'||value.length>max)throw new DomainError('cloud_invalid_context');return value;};
  return {project:{id:field(p.id,100),name:field(p.name,200),description:field(p.description??'',8000)},tasks:context.tasks.map(t=>({title:field(t.title,200),status:field(t.status,30),dueDate:field(t.dueDate??'',30),note:field(t.note??'',8000)}))};
}

/** Turns already exchanged in one conversation, trimmed for a bounded cloud context. */
export function cleanCloudHistory(history=[]){
  if(!Array.isArray(history))throw new DomainError('cloud_invalid_history');
  const clean=[];let total=0;
  for(const item of history.slice(-20)){
    if(!item||typeof item!=='object'||Array.isArray(item))continue;
    const role=item.role==='assistant'?'assistant':item.role==='user'?'user':null;
    const content=typeof item.content==='string'?item.content.trim().slice(0,4000):'';
    if(!role||!content)continue;
    if(total+content.length>12000)break;
    total+=content.length;clean.push({role,content});
  }
  return clean;
}

export class CloudAi {
  constructor(path,{fetcher=fetch,timeoutMs=90000,providers=null}={}){this.path=path;this.fetcher=fetcher;this.timeoutMs=timeoutMs;this.providers=providers;this.lastTest=null;this.running=false;}
  read(){
    if(this.providers){
      try{return this.providers.activeConfig();}
      catch(error){if(error.code==='cloud_not_configured')return null;throw error;}
    }
    let raw;try{raw=JSON.parse(readFileSync(this.path,'utf8'));}catch(error){if(error.code==='ENOENT')return null;throw new DomainError('cloud_config_unreadable',503);}
    try{if(typeof raw.revision!=='string'||!/^[a-f0-9-]{36}$/.test(raw.revision))throw Error();return {...validateCloudConfig(raw),revision:raw.revision};}catch{throw new DomainError('cloud_config_unreadable',503);}
  }
  status(){
    if(this.providers){
      const store=this.providers.status();
      const config=store.providers.find(provider=>provider.id===store.activeId)??null;
      return {configured:!!config,mode:store.mode,baseUrl:config?.baseUrl??'',model:config?.model??'',hasKey:!!config?.hasKey,revision:store.revision,lastTest:null,providers:store.providers};
    }
    const config=this.read();
    return {configured:!!config,baseUrl:config?.baseUrl??'',model:config?.model??'',hasKey:!!config?.apiKey,revision:config?.revision??null,lastTest:this.lastTest?.revision===config?.revision?this.lastTest:null};
  }
  save(input){
    if(this.providers){
      if(input.confirm!==true)throw new DomainError('confirmation_required');
      const state=this.providers.read();
      if(input.baseRevision!==state.revision)throw new DomainError('cloud_config_conflict',409);
      const active=state.providers.find(provider=>provider.id===this.providers.active(state)?.id);
      if(!active)throw new DomainError('cloud_not_configured',503);
      this.providers.save({id:active.id,name:active.name,kind:active.kind,baseUrl:input.baseUrl,model:input.model,apiKey:input.apiKey||active.apiKey,priceIn:active.priceIn,priceOut:active.priceOut,priority:active.priority,enabled:active.enabled,notes:active.notes});
      this.lastTest=null;
      return this.status();
    }
    if(input.confirm!==true)throw new DomainError('confirmation_required');
    const previous=this.read();
    if(input.baseRevision!==(previous?.revision??null))throw new DomainError('cloud_config_conflict',409);
    const config={...validateCloudConfig(input,previous),revision:randomUUID()};
    mkdirSync(dirname(this.path),{recursive:true});
    const temp=this.path+'.'+randomUUID()+'.tmp';
    try{writeFileSync(temp,JSON.stringify(config),{flag:'wx',mode:0o600});renameSync(temp,this.path);}
    catch{try{unlinkSync(temp);}catch{}throw new DomainError('cloud_config_save_failed',503);}
    this.lastTest=null;return this.status();
  }
  async request(config,payload){
    const started=Date.now();
    let response;
    try{response=await this.fetcher(config.baseUrl+'/chat/completions',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json',Authorization:'Bearer '+config.apiKey},body:JSON.stringify(payload),signal:AbortSignal.timeout(this.timeoutMs)});}
    catch(error){throw new DomainError(error.name==='TimeoutError'?'cloud_timeout':'cloud_unreachable',503);}
    if(!response.ok)throw new DomainError(({401:'cloud_auth_failed',403:'cloud_auth_failed',404:'cloud_endpoint_or_model_missing',429:'cloud_rate_limited'})[response.status]??'cloud_upstream_failed',502);
    let body;try{body=await response.json();}catch{throw new DomainError('cloud_invalid_response',502);}
    const answer=body?.choices?.[0]?.message?.content;
    if(typeof answer!=='string'||!answer.trim())throw new DomainError('cloud_empty_response',502);
    const usage=body.usage??null;
    const result={provider:'cloud',model:config.model,reply:answer.slice(0,8000).split(config.apiKey).join('[已隐藏密钥]'),done:body.choices[0].finish_reason==='stop',finishReason:String(body.choices[0].finish_reason??'unknown')};
    return {result,usage,latencyMs:Date.now()-started};
  }
  async chat({message,context={},history=[],allowCloud,configRevision},test=false){
    if(allowCloud!==true)throw new DomainError('cloud_consent_required');
    const config=this.read();if(!config)throw new DomainError('cloud_not_configured',503);
    if(configRevision!==config.revision)throw new DomainError('cloud_config_conflict',409);
    if(this.running)throw new DomainError('cloud_busy',409);
    if(!test&&(typeof message!=='string'||!message.trim()||message.length>4000))throw new DomainError('invalid_messages');
    const clean=test?{}:cleanCloudContext(context);
    if(JSON.stringify(clean).length>65536)throw new DomainError('context_too_large');
    const prior=test?[]:cleanCloudHistory(history);
    const cloudSystem=AI_SYSTEM_PROMPT.replace('本地分析助手','分析助手').replace('你只能基于附带的"工作台只读快照"作答；','你可以分析用户问题及明确附带的项目数据；');
    const payloadFor=cfg=>({model:cfg.model,stream:false,messages:[{role:'system',content:cloudSystem},...(Object.keys(clean).length?[{role:'system',content:CONTENT_HEADER+'\n'+JSON.stringify(clean)}]:[]),...prior,{role:'user',content:test?'连接测试：请只回复 OK。':message.trim()}]});
    // With a provider store, try the active provider first and fall back along the priority list.
    const candidates=this.providers
      ?this.providers.candidates().map(candidate=>({...candidate,providerId:candidate.id??candidate.providerId??null,providerName:candidate.name??candidate.providerName??null}))
      :[{...config,providerId:null}];
    if(!candidates.length)throw new DomainError('cloud_not_configured',503);
    this.running=true;
    let lastError=null;
    try{
      for(const candidate of candidates){
        try{
          const {result,usage,latencyMs}=await this.request(candidate,payloadFor(candidate),{test});
          const current=this.read();if(current?.revision!==config.revision)throw new DomainError('cloud_config_conflict',409);
          if(this.providers&&candidate.providerId){const provider=this.providers.find(candidate.providerId);this.providers.record(candidate.providerId,{ok:true,latencyMs,usage,cost:provider?this.providers.estimateCost(provider,usage):0});}
          const enriched={...result,providerId:candidate.providerId??null,providerName:candidate.providerName??null,latencyMs,usage,historyIncluded:prior.length,contextIncluded:Object.keys(clean).length>0};
          if(test)this.lastTest={revision:config.revision,at:new Date().toISOString(),ok:true,model:candidate.model};
          return enriched;
        }catch(error){
          lastError=error;
          if(this.providers&&candidate.providerId){
            const provider=this.providers.find(candidate.providerId);
            this.providers.record(candidate.providerId,{ok:false,latencyMs:0,cost:0});
            if(provider&&!provider.enabled)break;
          }
          if(!this.providers)break;
        }
      }
      if(test&&this.read()?.revision===config.revision)this.lastTest={revision:config.revision,at:new Date().toISOString(),ok:false,code:lastError?.code??'cloud_failed'};
      throw lastError??new DomainError('cloud_failed',502);
    }finally{this.running=false;}
  }
}
