// Calendar helpers use local calendar dates; no UTC slicing for day boundaries.
export function dateKey(date=new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
}
export function validDate(value) {
  return typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0,10)===value;
}
export function weekRange(value) {
  if(!validDate(value)) throw Error('请选择有效日期');
  const date=new Date(`${value}T12:00:00`);
  date.setDate(date.getDate()-((date.getDay()+6)%7));
  const start=dateKey(date);
  date.setDate(date.getDate()+6);
  return {start,end:dateKey(date)};
}
export function setTaskStatus(task,status,now=new Date().toISOString()) {
  if(status==='done'&&task.status!=='done') task.completedAt=now;
  if(status!=='done') task.completedAt='';
  task.status=status;
  task.updatedAt=now;
}
export function weeklySummary(data,selected,current=dateKey()) {
  const {start,end}=weekRange(selected);
  const inside=day=>day>=start&&day<=end;
  const active=t=>!data.projects.find(p=>p.id===t.projectId)?.archived;
  return {
    start,end,
    completed:data.tasks.filter(t=>t.status==='done'&&t.completedAt&&inside(dateKey(new Date(t.completedAt)))),
    unknownCompleted:data.tasks.filter(t=>t.status==='done'&&!t.completedAt).length,
    journals:data.journals.filter(j=>inside(j.date)).sort((a,b)=>b.date.localeCompare(a.date)),
    due:data.tasks.filter(t=>t.status!=='done'&&active(t)&&t.dueDate&&inside(t.dueDate)).sort((a,b)=>a.dueDate.localeCompare(b.dueDate)),
    overdue:data.tasks.filter(t=>t.status!=='done'&&active(t)&&t.dueDate&&t.dueDate<current).length,
  };
}
export function saveJournal(data,values,now=new Date().toISOString()) {
  if(!validDate(values.date)) throw Error('记录日期不正确');
  if(![values.wins,values.blockers,values.next].some(v=>v?.trim())) throw Error('请至少写下一项内容');
  const existing=data.journals.find(j=>j.date===values.date);
  const record={id:`day-${values.date}`,date:values.date,energy:values.energy||'normal',wins:values.wins.trim(),blockers:values.blockers.trim(),next:values.next.trim(),updatedAt:now};
  if(existing)Object.assign(existing,record);else data.journals.unshift(record);
}
export function journalToTask(data,id,taskId,current=dateKey()) {
  const journal=data.journals.find(j=>j.id===id);
  if(!journal?.next.trim())throw Error('请先保存记录并填写下一步');
  if(data.tasks.some(t=>t.sourceId===id))throw Error('这一天的下一步已经转为任务');
  data.tasks.unshift({id:taskId,title:journal.next,projectId:'',note:`来自 ${journal.date} 的每日记录`,dueDate:'',status:'todo',sourceId:id,createdAt:current,completedAt:''});
}
