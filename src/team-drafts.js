// Stable task IDs make receiving the same result safe across retries and reloads.
export async function receiveDraft(repository,draft){
  if(draft.status!=='pending'&&draft.status!=='received')throw Error('draft_not_pending');
  if(typeof draft.id!=='string'||!/^[a-f0-9-]{36}$/.test(draft.id))throw Error('invalid_draft');
  const data=await repository.load(),id=`task-maus-${draft.id}`;
  const existing=data.tasks.find(t=>t.id===id);
  if(existing){
    if(existing.sourceId!==`maus-${draft.id}`||existing.title!==draft.title||existing.note!==draft.note||existing.projectId!==draft.projectId)throw Error('existing_task_changed');
    return existing;
  }
  if(draft.projectId&&!data.projects.some(p=>p.id===draft.projectId))throw Error('project_missing_in_browser');
  const next=structuredClone(data),at=new Date().toISOString();
  const task={id,title:draft.title,note:draft.note,projectId:draft.projectId,sourceId:`maus-${draft.id}`,status:'todo',priority:'medium',dueDate:'',completedAt:'',createdAt:at,updatedAt:at};
  next.tasks.push(task);await repository.save(next);
  const saved=(await repository.load()).tasks.find(t=>t.id===id);
  if(!saved||saved.sourceId!==task.sourceId||saved.title!==task.title||saved.note!==task.note||saved.projectId!==task.projectId)throw Error('browser_readback_failed');
  return saved;
}
