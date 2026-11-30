import {ApiRepository,captureLegacyStorage} from './repository.js';
import {COLLECTIONS} from './backup.js';

const escape=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

export class StoragePreparation {
 constructor({storage,source,fetcher=globalThis.fetch,repository}={}){
  this.storage=storage;this.source=source;this.fetcher=fetcher;
  this.repository=repository??new ApiRepository({fetcher});
  this.state={health:'unknown',busy:false,preview:null,error:''};
 }
 capture(){return captureLegacyStorage(this.storage,this.source);}
 async check(){
  this.state.health='checking';
  try{
   const response=await this.fetcher('/api/v3/health',{cache:'no-store',signal:AbortSignal.timeout(5000)});
   const result=await response.json();
   if(!response.ok||result.ok!==true||result.apiVersion!==3||result.storage!=='sqlite')throw Error('unavailable');
   this.state.health='online';
  }catch{this.state.health='offline';}
 }
 async preview(){
  if(this.state.busy)return;
  this.state.busy=true;this.state.error='';this.state.preview=null;
  try{
   const bundle=this.capture();
   if(new TextEncoder().encode(JSON.stringify({bundle})).length>12*1024*1024)throw Error('bundle_too_large');
   const summary=await this.repository.preview(bundle);
   // This is a dry run only. Never call commit or change the active repository.
   this.state.preview={...summary,hasRecovery:Object.hasOwn(bundle.storage,'personal-os.v1.recovery'),capturedAt:new Date().toISOString()};
  }catch(error){
   this.state.error=error.message==='no_saved_legacy_data'?'当前站点还没有已保存的业务数据。演示内容不会作为真实数据自动迁移。':error.message==='bundle_too_large'?'数据包超过预览大小限制，请保留备份后分步处理。':'预览未完成：本机数据服务可能未启动，或源数据需要核对。原始内容仍保留。';
  }finally{this.state.busy=false;}
 }
}

export function storagePanelMarkup(state){
 const labels={unknown:'尚未检查',checking:'正在检查',online:'在线',offline:'离线或版本不匹配'};
 const preview=state.preview;
 return `<h2>存储与迁移准备</h2><p><strong>当前使用：浏览器本地存储</strong></p><p role="status">SQLite 数据服务：${labels[state.health]??labels.unknown}</p>
 <p class="muted">服务状态仅表示接口可达。迁移预览会校验当前站点已保存的数据，不会写入数据库。</p>
 <div class="actions"><button class="button button-quiet" data-storage-action="check" ${state.health==='checking'?'disabled':''}>检查数据服务</button><button class="button button-quiet" data-storage-action="export">导出原始数据包</button><button class="button" data-storage-action="preview" ${state.busy?'disabled':''}>${state.busy?'正在预览…':'预览迁移内容'}</button></div>
 <p class="muted">原始数据包包含已保存业务、每日草稿和恢复点，可能包含私人资料，请妥善保存。它与常规业务 JSON 备份格式不同。</p>
 ${state.error?`<p role="alert" class="overdue">${escape(state.error)}</p>`:''}
 ${preview?`<table class="backup-table"><caption>本次预览：已保存记录数量</caption><thead><tr><th>内容</th><th>记录数</th></tr></thead><tbody>${Object.entries(COLLECTIONS).map(([key,label])=>`<tr><th scope="row">${label}</th><td>${escape(preview.counts[key]??0)}</td></tr>`).join('')}</tbody></table><p>每日草稿：${escape(preview.draftCount)} 份 · 恢复点：${preview.hasRecovery?'已包含':'无'}</p><p class="muted">草稿与恢复点按原文保留，尚未验证其可恢复性。预览之后发生的修改不在本次结果中；后续正式迁移需重新核对。</p>`:''}
 <p class="muted">正式切换尚未开放。此处操作保留现有浏览器数据和运行方式。</p>`;
}

export function mountStoragePanel(parent,controller){
 const panel=document.createElement('section');panel.className='panel';parent.prepend(panel);
 const draw=()=>{panel.innerHTML=storagePanelMarkup(controller.state);};draw();
 panel.addEventListener('click',async event=>{
  const action=event.target.closest('[data-storage-action]')?.dataset.storageAction;
  if(!action)return;
  if(action==='export'){
   try{
    const bundle=controller.capture();
    const url=URL.createObjectURL(new Blob([JSON.stringify({app:'personal-os-storage-bundle',version:1,exportedAt:new Date().toISOString(),bundle},null,2)],{type:'application/json'}));
    const link=document.createElement('a');link.href=url;link.download=`personal-os-raw-${new Date().toISOString().slice(0,10)}.json`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    controller.state.error='';
   }catch{controller.state.error='无法导出当前站点数据，请检查是否已有保存记录或浏览器存储访问受限。';}
   draw();return;
  }
  const pending=action==='check'?controller.check():controller.preview();draw();await pending;draw();
 });
 return panel;
}
