// A routing decision is advice until MausBot resolves an exact available instance.
import {DomainError} from './database.mjs';
export function recommendModel({role='research',complexity='simple',privateData=true,image=false}={}, {cloud}={}) {
  if(!['chief','research','coding','hr','learning'].includes(role) || !['simple','complex'].includes(complexity) || typeof privateData!=='boolean' || typeof image!=='boolean') throw new DomainError('invalid_routing_request');
  if(role==='chief') return {
    provider:'agent',model:null,purpose:'orchestration',requiresConfiguration:true,requiresMausbotConfiguration:true,
    candidateEngines:privateData?[]:['codex','claude-code'],
    reason:privateData?'local_tool_engine_required':'tool_capable_chief_required',
    blocked:privateData,localOnly:privateData,toolExecutionVerified:false,executionVerified:false,
    note:privateData?'Do not send private goal or context to a cloud chief. An independently verified local tool engine is required.':'Select an exact tool-capable native engine in MausBot. An API chat connection is not an orchestration engine.'
  };
  // API/Ollama recommendations are for analysis only. They never imply MCP or agent tools.
  const analysis={purpose:'analysis',toolExecutionVerified:false,requiresToolCapableChief:true,executionVerified:false};
  if(image) return {...analysis,provider:'ollama',model:'qwen3-vl:8b-instruct',reason:'image_input'};
  if(privateData) return {...analysis,provider:'ollama',model:'qwen3:14b',reason:'private_data_stays_local'};
  if(complexity==='complex'||role==='coding') return {...analysis,provider:'cloud',model:cloud?.configured?cloud.model:null,reason:'complex_task_requires_configured_cloud_instance',requiresConfiguration:!cloud?.configured,requiresMausbotConfiguration:true};
  return {...analysis,provider:'ollama',model:'qwen3:14b',reason:'simple_text_task'};
}
