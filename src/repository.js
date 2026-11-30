import {LocalStorageAdapter,normalize} from './data.js';

export class ApiRepository {
 constructor({fetcher=globalThis.fetch,base='/api/v3'}={}){this.fetcher=fetcher;this.base=base;this.revision=null;this.recoveryData=null;}
 async request(path,body){
  const response=await this.fetcher(this.base+path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const result=await response.json();if(!response.ok||!result.ok)throw Error(result.error?.code??'data_service_unavailable');return result.result;
 }
 accept(result){this.revision=result.revision;this.recoveryData=result.recovery;return normalize(result.data);}
 async load(){return this.accept(await this.request('/snapshot'));}
 async save(data,{backup=false}={}){if(this.revision===null)throw Error('load_required');return this.accept(await this.request('/snapshot',{data:normalize(data),baseRevision:this.revision,backup}));}
 recovery(){if(!this.recoveryData)throw Error('暂无恢复点');return normalize(this.recoveryData);}
 preview(bundle){return this.request('/import/preview',{bundle});}
 async commit(bundle,digest){return this.accept(await this.request('/import/commit',{bundle,digest,confirm:true}));}
}

// Selecting an API repository is explicit. Never fall back to another store
// after a server error: that could fork or overwrite the user's data.
export function createRepository({mode='local',storage=globalThis.localStorage,...options}={}){
 if(mode==='local')return new LocalStorageAdapter(storage,options);
 if(mode==='sqlite')return new ApiRepository(options);
 throw Error('unknown_storage_mode');
}

export function captureLegacyStorage(storage,source){
 const captured={};
 for(let i=0;i<storage.length;i++){
  const key=storage.key(i);
  if(key==='personal-os.v1'||key==='personal-os.v1.recovery'||key?.startsWith('personal-os.journal-draft.'))captured[key]=storage.getItem(key);
 }
 if(!captured['personal-os.v1'])throw Error('no_saved_legacy_data');
 return {source,storage:captured};
}
