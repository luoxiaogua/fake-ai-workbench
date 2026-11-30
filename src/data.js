import {validateOpportunity} from './opportunities.js';
import {validateEntry} from './finance.js';
import { seed } from './seed.js';
import {validDate} from './review.js';
export const AREAS = {work:'工作', study:'学习', life:'生活', finance:'财务', interest:'兴趣'};
export const createId = (prefix) => `${prefix}-${globalThis.crypto.randomUUID()}`;
export const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; };
const KEY = 'personal-os.v1'; // Keep the original key so existing installations migrate in place.
export function normalize(input) {
  if (!input || typeof input !== 'object' || (input.schemaVersion !== undefined && ![1,2,3,4].includes(input.schemaVersion))) throw Error('不支持的数据版本');
  const result = {schemaVersion:4, projects:[], tasks:[], items:[], inbox:[], journals:[], ledger:[], opportunities:[]};
  const string = (value, fallback='', max=20000) => { if (value === undefined) return fallback; if (typeof value !== 'string' || value.length > max) throw Error('字段格式或长度不正确'); return value; };
  for (const kind of Object.keys(result).slice(1)) {
    const rows = input[kind] ?? (['inbox','journals','ledger','opportunities'].includes(kind) ? [] : null);
    if (!Array.isArray(rows) || rows.length > 20000) throw Error('数据集合不完整或过大');
    const ids = new Set();
    result[kind] = rows.map(row => {
      if (!row || typeof row !== 'object') throw Error('记录格式不正确');
      const id = string(row.id,'',100);
      if (!/^[\w-]+$/.test(id) || ids.has(id)) throw Error('记录编号无效或重复');
      ids.add(id);
      if (kind === 'opportunities') return validateOpportunity({...row,id});
      if (kind === 'ledger') return validateEntry({...row,id});
      if (kind === 'journals') {
        const date=string(row.date);
        if (!validDate(date) || id!==`day-${date}`) throw Error('每日记录日期或编号不正确');
        const energy=string(row.energy,'normal');
        if (!['low','normal','high'].includes(energy)) throw Error('精力状态不正确');
        return {id,date,energy,wins:string(row.wins),blockers:string(row.blockers),next:string(row.next,'',200),updatedAt:string(row.updatedAt)};
      }
      const nameKey = kind === 'projects' ? 'name' : 'title';
      const title = string(row[nameKey],'',200).trim();
      if (!title) throw Error('名称不能为空');
      const obj = {id, [nameKey]:title, createdAt:string(row.createdAt), updatedAt:string(row.updatedAt)};
      if (kind === 'projects') {
        Object.assign(obj,{description:string(row.description), area:string(row.area, id==='p-reading'?'study':id==='p-health'?'life':'work'), archived:row.archived === true, color:string(row.color,'green')});
        if (!AREAS[obj.area]) throw Error('领域不正确');
      } else {
        obj.projectId = string(row.projectId);
        if (kind === 'tasks') {
          Object.assign(obj,{dueDate:string(row.dueDate), status:string(row.status,'todo'), priority:string(row.priority,'medium'), sourceId:string(row.sourceId), note:string(row.note),completedAt:string(row.completedAt)});
          if (obj.completedAt && (!/^\d{4}-\d{2}-\d{2}T/.test(obj.completedAt) || isNaN(Date.parse(obj.completedAt)) || obj.status!=='done')) throw Error('任务完成时间不正确');
          if (!['todo','in_progress','done'].includes(obj.status)) throw Error('任务状态不正确');
          if (obj.dueDate && (!/^\d{4}-\d{2}-\d{2}$/.test(obj.dueDate) || isNaN(Date.parse(obj.dueDate)) || new Date(obj.dueDate).toISOString().slice(0,10)!==obj.dueDate)) throw Error('任务日期不正确');
        } else {
          Object.assign(obj,{note:string(row.note),url:string(row.url),processed:row.processed===true});
          if (obj.url && !/^https?:\/\//i.test(obj.url)) throw Error('链接仅支持 http 或 https');
          if (obj.url) { try { new URL(obj.url); } catch { throw Error('链接格式不正确'); } }
        }
      }
      return obj;
    });
  }
  const ids = new Set(result.projects.map(p=>p.id));
  for (const row of [...result.tasks,...result.items,...result.inbox]) if (row.projectId && !ids.has(row.projectId)) throw Error('存在找不到所属项目的记录');
  return result;
}
export class LocalStorageAdapter {
  constructor(storage=globalThis.localStorage,{initialData=seed}={}) { this.storage=storage; this.initialData=initialData; this.snapshot=undefined; }
  async load() {
    this.snapshot=this.storage.getItem(KEY);
    // Fail visibly instead of silently replacing corrupt or inaccessible user data.
    return normalize(this.snapshot === null ? this.initialData : JSON.parse(this.snapshot));
  }
  async save(data, {backup=false}={}) {
    const clean=normalize(data);
    const current=this.storage.getItem(KEY);
    if (current !== this.snapshot) throw Error('其他窗口已更新数据，请刷新后再操作');
    if (backup) this.storage.setItem(KEY+'.recovery',current ?? JSON.stringify(normalize(this.initialData)));
    const serialized=JSON.stringify(clean);
    this.storage.setItem(KEY,serialized);
    this.snapshot=serialized;
    return clean;
  }
  recovery() { const raw=this.storage.getItem(KEY+'.recovery'); if (!raw) throw Error('暂无恢复点'); return normalize(JSON.parse(raw)); }
}
export function convertToTask(data, kind, id) {
  const source=data[kind].find(r=>r.id===id);
  if (!source) throw Error('来源已不存在');
  if (data.tasks.some(t=>t.sourceId===id)) throw Error('此内容已经生成任务');
  data.tasks.unshift({id:createId('t'),title:source.title,projectId:source.projectId,dueDate:'',status:'todo',priority:'medium',sourceId:id,note:[source.note,source.url].filter(Boolean).join('\n'),createdAt:today()});
  if (kind==='inbox') source.processed=true;
}
export const adapterContracts = Object.freeze({data:['load()','save(data)'], connectors:['list()','invoke(id, action, payload)'], ai:['complete({task, context, permissions})'],sync:['push({collection, recordIds})','pull({collections, cursor})']});
