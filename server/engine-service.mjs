import {mkdirSync, readFileSync, writeFileSync, readdirSync, existsSync, renameSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DshEngine, domainMcp} from './dsh-engine.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DATA_DIR = join(ROOT, 'data', 'personal-os-v3', 'engine');
mkdirSync(DATA_DIR, {recursive: true});

let engine = null;
const sessions = new Map();

function sessionPath(id) {
  return join(DATA_DIR, `${id}.json`);
}

function persist(session) {
  try {
    writeFileSync(sessionPath(session.id), JSON.stringify({
      id: session.id,
      title: session.title,
      cwd: session.cwd,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt ?? new Date().toISOString(),
      status: session.status,
      messages: session.messages,
      events: session.events.slice(-200),
      hidden: session.hidden === true,
      model: session.model ?? null,
      configOptions: session.configOptions ?? [],
    }), 'utf8');
  } catch { /* transcript persistence must not break a live turn */ }
}

function loadPersisted() {
  try {
    for (const file of readdirSync(DATA_DIR)) {
      if (!file.endsWith('.json')) continue;
      try {
        const record = JSON.parse(readFileSync(join(DATA_DIR, file), 'utf8'));
        if (!record?.id) continue;
        sessions.set(record.id, {
          id: record.id,
          title: record.title ?? '02 主控会话',
          cwd: record.cwd ?? ROOT,
          createdAt: record.createdAt ?? new Date().toISOString(),
          status: 'idle',
          messages: Array.isArray(record.messages) ? record.messages : [],
          events: Array.isArray(record.events) ? record.events : [],
          pending: null,
          hidden: record.hidden === true,
          model: record.model ?? null,
          configOptions: Array.isArray(record.configOptions) ? record.configOptions : [],
        });
      } catch { /* skip a corrupt transcript */ }
    }
  } catch { /* first run */ }
}
loadPersisted();

function getEngine() {
  if (!engine) {
    engine = new DshEngine({
      onEvent: event => {
        try { engine?.applyUpdate(event); } catch { /* never break the ACP stream */ }
        const session = event.sessionId ? sessions.get(event.sessionId) : null;
        if (session) {
          if (event.type === 'permission_request') {
            session.pendingPermission = {requestId: event.requestId, sessionId: event.sessionId, request: event.request};
            session.status = 'waiting_approval';
          }
          if (event.type === 'turn_end' || event.type === 'turn_error') {
            session.pendingPermission = null;
            if (session.status === 'waiting_approval') session.status = 'idle';
            persist(session);
          }
        }
        if (event.type === 'engine_exit') {
          for (const item of sessions.values()) item.status = 'idle';
        }
      },
    });
  }
  return engine;
}

export async function engineStatus() {
  try {
    const instance = getEngine();
    await instance.start();
    return {ok: true, engine: 'dsh-acp', model: instance.model, sessions: sessions.size};
  } catch (error) {
    return {ok: false, engine: 'dsh-acp', error: String(error?.message ?? error), sessions: sessions.size};
  }
}

const INTERNAL_SESSION_TITLE = /^(专家 ·|02 任务规划|02 任务汇总|KAMC 材料分析)/;
export function choosePermissionOption(options = [], decision = 'allow') {
  const wantsAllow = decision === 'allow' || decision === 'always';
  const wantsAlways = decision === 'always';
  const wantsRejectAlways = decision === 'reject_always';
  return wantsAllow
    ? (wantsAlways ? (options.find(option => option.kind === 'allow_always') ?? options.find(option => option.kind === 'allow_once')) : (options.find(option => option.kind === 'allow_once') ?? options.find(option => option.kind === 'allow_always')))
    : (wantsRejectAlways ? (options.find(option => option.kind === 'reject_always') ?? options.find(option => option.kind === 'reject_once')) : (options.find(option => option.kind === 'reject_once') ?? options.find(option => option.kind === 'reject_always')));
}
export function listSessions() {
  return [...sessions.values()]
    .filter(session => !session.hidden && !INTERNAL_SESSION_TITLE.test(String(session.title ?? '')))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .map(session => ({id: session.id, title: session.title, createdAt: session.createdAt, updatedAt: session.updatedAt ?? session.createdAt, status: session.status, messageCount: session.messages.length, model: session.model ?? null}));
}

export async function createSession({title = '02 主控会话', hidden = false, model = null} = {}) {
  const instance = getEngine();
  const result = await instance.newSession({cwd: ROOT, mcpServers: [domainMcp], title, ...(model ? {model} : {})});
  const session = instance.getSession(result.sessionId);
  sessions.set(result.sessionId, {id: result.sessionId, title, hidden: hidden === true, cwd: ROOT, createdAt: session.createdAt, status: 'idle', messages: [], events: [], pending: null, model: result.model ?? model ?? null, configOptions: result.configOptions ?? []});
  persist(sessions.get(result.sessionId));
  return {sessionId: result.sessionId, title, model: result.model ?? model ?? null, configOptions: result.configOptions ?? []};
}

export async function modelOptions() {
  const instance = getEngine();
  await instance.start();
  const existing = [...sessions.values()].find(session => Array.isArray(session.configOptions) && session.configOptions.length);
  if (existing) return existing.configOptions;
  const probe = await createSession({title: 'DSH 模型选项探测', hidden: true});
  const result = probe.configOptions ?? [];
  try { deleteSession(probe.sessionId); } catch { /* hide probe even if archive fails */ }
  return result;
}

export async function ensureSession(sessionId) {
  const session = sessions.get(sessionId);
  if (!session) throw Object.assign(new Error('session_not_found'), {code: 'session_not_found', status: 404});
  const instance = getEngine();
  await instance.start();
  if (!instance.getSession(sessionId)) {
    await instance.resumeSession(sessionId, {cwd: session.cwd, mcpServers: [domainMcp], title: session.title, ...(session.model ? {model: session.model} : {})});
    const resumed = instance.getSession(sessionId);
    if (resumed) {
      resumed.messages = session.messages;
      resumed.events = session.events;
    }
  }
  return {session, instance};
}

export async function sendMessage(sessionId, text) {
  const {session, instance} = await ensureSession(sessionId);
  if (session.pendingPermission) throw Object.assign(new Error('permission_pending'), {code: 'permission_pending', status: 409});
  if (session.status === 'running') throw Object.assign(new Error('session_busy'), {code: 'session_busy', status: 409});
  if (typeof text !== 'string' || !text.trim() || text.length > 8000) throw Object.assign(new Error('invalid_message'), {code: 'invalid_message', status: 400});
  const local = {role: 'user', id: 'user-' + Date.now(), text: text.trim(), at: new Date().toISOString()};
  const firstUser = !session.messages.some(message => message.role === 'user');
  if (firstUser && (!session.title || session.title === '02 主控会话')) session.title = text.trim().replace(/\s+/g, ' ').slice(0, 28);
  session.updatedAt = new Date().toISOString();
  session.messages.push(local);
  persist(session);
  const turn = instance.prompt(sessionId, text.trim()).then(() => {
    const live = instance.getSession(sessionId);
    if (live) {
      session.messages = live.messages;
      session.events = live.events;
      session.pending = null;
      session.status = 'idle';
      persist(session);
    }
  }).catch(error => {
    session.status = 'idle';
    session.pending = null;
    session.messages.push({role: 'assistant', id: 'error-' + Date.now(), text: `执行失败：${String(error?.message ?? error)}`, at: new Date().toISOString(), error: true});
    persist(session);
  });
  session.status = 'running';
  session.pending = {role: 'assistant', id: 'assistant-pending', text: '正在处理…', at: new Date().toISOString(), streaming: true};
  session.turn = turn;
  persist(session);
  return {accepted: true, sessionId};
}

export function snapshot(sessionId) {  const session = sessions.get(sessionId);
  if (!session) return null;
  const live = engine?.getSession(sessionId);
  const messages = live && live.messages.length ? live.messages : session.messages;
  const pending = live?.pending ?? session.pending;
  const events = live?.events?.length ? live.events : session.events;
  return {
    sessionId: session.id,
    title: session.title,
    model: session.model ?? null,
    configOptions: session.configOptions ?? [],
    status: session.pendingPermission ? 'waiting_approval' : (live?.status ?? session.status),
    messages,
    pending,
    pendingPermission: session.pendingPermission ?? null,
    events,
  };
}

export async function decidePermission(sessionId, requestId, decision) {
  const session = sessions.get(sessionId);
  if (!session) throw Object.assign(new Error('session_not_found'), {code: 'session_not_found', status: 404});
  const pending = session.pendingPermission;
  if (!pending || pending.requestId !== requestId) throw Object.assign(new Error('permission_not_found'), {code: 'permission_not_found', status: 404});
  const options = Array.isArray(pending.request?.options) ? pending.request.options : [];
  const wantsAllow = decision === 'allow' || decision === 'always';
  const wantsAlways = decision === 'always';
  const wantsRejectAlways = decision === 'reject_always';
  const preferred = choosePermissionOption(options, decision);
  const instance = getEngine();
  const resolved = instance.resolvePermission(requestId, preferred?.optionId ?? null);
  if (!resolved) throw Object.assign(new Error('permission_expired'), {code: 'permission_expired', status: 409});
  session.pendingPermission = null;
  session.status = 'running';
  persist(session);
  return {resolved: true, decision: wantsAllow ? (wantsAlways ? 'always' : 'allow') : (wantsRejectAlways ? 'reject_always' : 'reject'), optionId: preferred?.optionId ?? null};
}

export async function cancel(sessionId) {
  const {session, instance} = await ensureSession(sessionId);
  await instance.cancel(sessionId);
  session.status = 'idle';
  session.pending = null;
  session.pendingPermission = null;
  persist(session);
  return {cancelled: true};
}

export function renameSession(sessionId, title) {
  const session = sessions.get(sessionId);
  if (!session) throw Object.assign(new Error('session_not_found'), {code: 'session_not_found', status: 404});
  const clean = String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!clean) throw Object.assign(new Error('invalid_session_title'), {code: 'invalid_session_title', status: 400});
  session.title = clean;
  session.updatedAt = new Date().toISOString();
  persist(session);
  return {sessionId, title: clean};
}

/** Archive locally; the DSH session log remains recoverable outside this UI. */
export function deleteSession(sessionId) {
  const session = sessions.get(sessionId);
  if (!session) throw Object.assign(new Error('session_not_found'), {code: 'session_not_found', status: 404});
  const archiveDir = join(DATA_DIR, 'archive');
  mkdirSync(archiveDir, {recursive: true});
  const source = sessionPath(sessionId);
  if (existsSync(source)) {
    try { renameSync(source, join(archiveDir, `${sessionId}-${Date.now()}.json`)); } catch { /* keep going: hide from UI */ }
  }
  sessions.delete(sessionId);
  return {deleted: true, sessionId};
}

export async function disposeEngine() {
  await engine?.dispose();
  engine = null;
}
