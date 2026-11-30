import {validDate} from './review.js';

export const STAGES = {discover:'发现机会',demand:'验证需求',pilot:'试单交易',economics:'单位经济性',repeatability:'可复制性',assetization:'资产化'};
export const VALIDATION = {unvalidated:'待验证',testing:'验证中',supported:'证据支持',rejected:'证据不支持'};
export const DIMENSIONS = {pain:'痛点强度',payment:'付费意愿',repeatability:'可重复性',capital:'低资金可行性',scalability:'可扩展性'};
export function validateOpportunity(row) {
  const text=(key,max=20000)=>{const value=row[key]??'';if(typeof value!=='string'||value.length>max)throw Error('商业机会字段格式或长度不正确');return value;};
  const title=text('title',200).trim();if(!title)throw Error('机会名称不能为空');
  const stage=row.stage??'discover',validation=row.validation??'unvalidated';
  if(!Object.hasOwn(STAGES,stage)||!Object.hasOwn(VALIDATION,validation))throw Error('机会阶段或验证状态无效');
  const scores={};
  for(const key of Object.keys(DIMENSIONS)) {
    const value=row.scores?.[key]??null;
    if(value!==null&&(!Number.isInteger(value)||value<1||value>5))throw Error('评分必须为 1–5 分或未评估');
    scores[key]=value;
  }
  const nextDate=text('nextDate',10);if(nextDate&&!validDate(nextDate))throw Error('验证日期无效');
  return {id:row.id,title,stage,validation,scores,nextDate,...Object.fromEntries(['painPoint','customers','solution','businessModel','evidence','nextAction','stageNotes','createdAt','updatedAt'].map(key=>[key,text(key)]))};
}
export function opportunityScore(row) {
  const values=Object.values(row.scores);return values.length===5&&values.every(v=>Number.isInteger(v)&&v>=1&&v<=5)?values.reduce((a,b)=>a+b,0):null;
}
export function opportunityFields(row,{field,select}) {
  return field('机会名称','title',row.title)+field('具体客户痛点','painPoint',row.painPoint,'textarea')+field('目标客户 / 采购决策人','customers',row.customers,'textarea')+field('拟议解决方案','solution',row.solution,'textarea')+field('商业模式 / 收费与成本假设','businessModel',row.businessModel,'textarea')+select('当前阶段','stage',STAGES,row.stage||'discover')+select('验证状态（针对当前阶段）','validation',VALIDATION,row.validation||'unvalidated')+field('证据记录（日期、来源、观察结果与反证）','evidence',row.evidence,'textarea')+field('阶段记录 / 进入下一阶段的依据','stageNotes',row.stageNotes,'textarea')+'<p class="muted">五项等权评分：1 分很弱，3 分一般，5 分很强。低资金可行性越高，所需资金越少；未知请保留未评估。评分是判断，不代替证据。</p>'+Object.entries(DIMENSIONS).map(([key,label])=>select(label,'score_'+key,{'':'未评估',1:'1 · 很弱',2:'2 · 较弱',3:'3 · 一般',4:'4 · 较强',5:'5 · 很强'},row.scores?.[key]===null||row.scores?.[key]===undefined?'':String(row.scores[key]))).join('')+field('下一步验证行动 / 判断标准','nextAction',row.nextAction,'textarea')+field('验证行动日期','nextDate',row.nextDate,'date');
}
export function readOpportunityForm(values) {
  const scores={};for(const key of Object.keys(DIMENSIONS)){const value=values['score_'+key];scores[key]=value===''?null:Number(value);delete values['score_'+key];}return {...values,scores};
}
export function opportunitiesView(state,{e,head,btn,empty,today}) {
  const rows=(state.data.opportunities||[]).filter(row=>!state.opportunityStage||row.stage===state.opportunityStage).sort((a,b)=>(opportunityScore(b)??-1)-(opportunityScore(a)??-1));
  const count=state.data.opportunities.length;
  return head('商业机会发现与验证',`${count} 个机会 · 用客户证据推进判断，从发现到资产化`,btn('记录机会','add-opportunity'))+
    `<section class="panel"><h2>验证路径</h2><p>${Object.values(STAGES).map(e).join(' → ')}</p><label for="opportunityStage">按阶段筛选</label><select id="opportunityStage" data-filter="opportunityStage"><option value="">全部阶段</option>${Object.entries(STAGES).map(([key,label])=>`<option value="${key}" ${state.opportunityStage===key?'selected':''}>${label} · ${state.data.opportunities.filter(r=>r.stage===key).length}</option>`).join('')}</select><p class="muted">阶段由你依据证据手动更新；编辑时保留阶段依据。未评分不会按零分计入总分。</p></section>`+
    (rows.length?`<div class="opportunity-list">${rows.map(row=>`<article class="panel opportunity-card"><div class="page-head"><div><h2>${e(row.title)}</h2><p>${e(STAGES[row.stage])} · ${e(VALIDATION[row.validation])} · ${opportunityScore(row)===null?'评分未完整':opportunityScore(row)+' / 25 分'}</p></div>${btn('编辑 / 推进验证','edit-opportunity',row.id,true)}</div><dl>${[['客户痛点',row.painPoint],['目标客户',row.customers],['解决方案',row.solution],['商业模式',row.businessModel],['证据与反证',row.evidence],['阶段依据',row.stageNotes]].map(([label,value])=>`<div><dt>${label}</dt><dd>${e(value||'待补充')}</dd></div>`).join('')}</dl><p class="muted">${Object.entries(DIMENSIONS).map(([key,label])=>`${label} ${row.scores[key]??'—'}`).join(' · ')}</p><div class="opportunity-next"><strong>下一步验证</strong><p>${e(row.nextAction||'尚未安排')}</p>${row.nextDate?`<p class="${row.nextDate<today()?'overdue':'muted'}">行动日期：${e(row.nextDate)}${row.nextDate<today()?' · 已到期，请复核':''}</p>`:''}</div></article>`).join('')}</div>`:empty('当前没有机会。先记录一个客户痛点，再安排最小验证行动。'));
}
