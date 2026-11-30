// Personal OS · 共享纯状态计算：MausBot 连接的全局 ready 为 fail-closed 判断。
// 浏览器 UI（src/team-view.js）与 Node 验证脚本（scripts/verify-agent-runtime.mjs）
// 复用同一套判断，避免出现多套不同的 ready 标准。本模块不依赖 Node API，
// 可在浏览器模块中安全加载。

export const READY_PRECONDITIONS=Object.freeze([
  'interfaceAvailable',
  'toolsAvailable',
  'engineVerified',
  'workspaceToolsVerified',
  'workspaceAttachmentVerified'
]);

// 任意必需前置状态为 false、缺失或与 ready=true 矛盾时，ready 必须为 false。
export function computeReadyState(state={}){
  const preconditions={};
  for(const key of READY_PRECONDITIONS){
    preconditions[key]=state[key]===true;
  }
  const missing=READY_PRECONDITIONS.filter(key=>preconditions[key]!==true);
  const ready=missing.length===0;
  return {
    ready,
    preconditions:Object.freeze(preconditions),
    missingPreconditions:missing,
    reason:ready?'ready':missing.length?missing[0]:'execution_unverified',
    message:ready?'所有必需前置状态均已满足。':missing.length?`前置状态未全部满足：${missing.join('、')}。`:'执行状态尚未通过核验。'
  };
}
