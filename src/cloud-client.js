export const CLOUD_ERRORS={cloud_invalid_url:'请输入 HTTPS API 基础地址，不包含密钥、查询参数或片段。',cloud_base_url_required:'请输入基础地址，例如服务商提供的 /v1 地址，不要填写 /chat/completions。',cloud_invalid_model:'请输入服务商支持的模型 ID。',cloud_key_required:'请输入 API Key。',cloud_new_endpoint_requires_key:'API 地址已更换，请重新输入该服务商的 API Key。',cloud_config_conflict:'配置已在其他窗口更新，请重新读取配置后再操作。',cloud_config_unreadable:'本机云模型配置无法读取，请保留原文件并检查。',cloud_config_save_failed:'配置未能保存，请检查本机数据目录的写入权限。',cloud_not_configured:'请先保存云模型配置。',cloud_consent_required:'请确认本次发送的内容和目的地。',cloud_auth_failed:'鉴权失败，请检查 API Key 与账号权限。',cloud_endpoint_or_model_missing:'未找到接口或模型，请核对基础地址与模型 ID。',cloud_rate_limited:'请求受限或额度不足，请查看服务商控制台。',cloud_upstream_failed:'服务商返回错误，请稍后重试。',cloud_unreachable:'无法连接服务商，请检查当前运行环境的网络、DNS 和代理。',cloud_timeout:'云模型响应超时，请稍后重试。',cloud_invalid_response:'接口未返回兼容的 JSON，请检查基础地址。',cloud_empty_response:'接口没有返回文本，请核对模型兼容性。',cloud_busy:'已有一个云端请求正在处理，请稍候。',context_too_large:'项目上下文过大，请改为只发送问题。'};

export function buildCloudContext(data,projectId){
  if(!projectId)return {};
  const project=data.projects.find(p=>p.id===projectId&&!p.archived);
  if(!project)throw Error('所选项目已变化，请重新选择。');
  return {project:{id:project.id,name:project.name,description:project.description||''},tasks:data.tasks.filter(t=>t.projectId===projectId&&t.status!=='done').slice(0,50).map(t=>({title:t.title,status:t.status,dueDate:t.dueDate||'',note:t.note||''}))};
}

export async function cloudRequest(action,body,fetcher=fetch){
  let response,json;
  try{
    response=await fetcher('/api/v3/cloud/'+action,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(100000)}:{cache:'no-store',signal:AbortSignal.timeout(5000)});
    json=await response.json();
  }catch{throw Error('无法读取本机云模型服务，请先启动开发版数据服务。');}
  if(!response.ok||!json.ok)throw Error(CLOUD_ERRORS[json.error?.code]||'请求未完成，请检查配置与服务状态。');
  return json.result;
}
