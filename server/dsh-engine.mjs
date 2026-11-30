import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Readable, Writable} from 'node:stream';
import {client, ndJsonStream, methods, PROTOCOL_VERSION} from '../integrations/acp-sdk/package/dist/acp.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const BUNDLED_DSH = join(ROOT, 'runtime', 'deepseek');
const EXE = process.env.FAKE_DSH_EXE ?? (existsSync(join(BUNDLED_DSH, 'DeepSeek Harness.exe'))
  ? join(BUNDLED_DSH, 'DeepSeek Harness.exe')
  : join(BUNDLED_DSH, 'DeepSeek Harness.exe'));
const BIN = process.env.FAKE_DSH_BIN ?? (existsSync(join(BUNDLED_DSH, 'resources', 'app.asar'))
  ? join(BUNDLED_DSH, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
  : join(BUNDLED_DSH, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'));
const OVERLAY = process.env.FAKE_ACP_OVERLAY ?? `${ROOT}/integrations/fake-acp/acp-overlay.yml`;
const DEFAULT_MODEL = process.env.FAKE_DSH_MODEL ?? '["deepseek-account","deepseek-flash"]';

/** One long-lived ACP engine process serving several FAKE conversations. */
export class DshEngine {
  constructor({cwd = ROOT, onEvent = () => {}, model = DEFAULT_MODEL} = {}) {
    this.cwd = cwd;
    this.onEvent = onEvent;
    this.model = model;
    this.child = null;
    this.agent = null;
    this.ready = null;
    this.closed = null;
    this.stderr = '';
    this.sessions = new Map();
    this.permissionResolvers = new Map();
  }

  emit(event) {
    try { this.onEvent(event); } catch { /* listeners must not break the engine */ }
  }

  async start() {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      this.child = spawn(EXE, [BIN, '--profile', 'acp', '--patch', OVERLAY], {
        cwd: this.cwd,
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
          DSH_PERMISSION_MODE: process.env.FAKE_DSH_PERMISSION_MODE ?? 'workspace-write',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      this.child.stderr.on('data', chunk => { this.stderr += chunk.toString(); });
      this.child.on('exit', code => {
        this.emit({type: 'engine_exit', code, stderr: this.stderr.slice(-2000)});
        for (const resolve of this.permissionResolvers.values()) resolve({outcome: {outcome: 'cancelled'}});
        this.permissionResolvers.clear();
        this.agent = null;
        this.ready = null;
        this.closeResolve?.();
      });
      const stream = ndJsonStream(Writable.toWeb(this.child.stdin), Readable.toWeb(this.child.stdout));
      this.closePromise = new Promise(resolve => { this.closeResolve = resolve; });
      this.connected = new Promise((resolve, reject) => {
        this.connectResolve = resolve;
        this.connectReject = reject;
      });
      const app = client({name: 'FAKE-02'})
        .onNotification(methods.client.session.update, ctx => {
          const update = ctx.params?.update;
          if (!update) return;
          const sessionId = ctx.params.sessionId;
          this.emit({type: 'session_update', sessionId, update});
        })
        .onRequest(methods.client.session.requestPermission, ctx => {
          const requestId = randomUUID();
          const sessionId = ctx.params?.sessionId;
          this.emit({type: 'permission_request', sessionId, requestId, request: ctx.params});
          return new Promise(resolve => {
            this.permissionResolvers.set(requestId, resolve);
            setTimeout(() => {
              if (this.permissionResolvers.delete(requestId)) resolve({outcome: {outcome: 'cancelled'}});
            }, 300_000);
          });
        });
      this.connection = app.connectWith(stream, async agent => {
        this.agent = agent;
        const init = await agent.request(methods.agent.initialize, {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: {},
        });
        this.connectResolve?.(init);
        await this.closePromise;
        return init;
      }).catch(error => {
        this.connectReject?.(error);
        this.emit({type: 'engine_error', message: String(error?.message ?? error)});
      });
      await Promise.race([
        this.connected,
        new Promise((_, reject) => setTimeout(() => reject(new Error('acp_engine_start_timeout')), 60_000)),
      ]);
    })();
    return this.ready;
  }

  async newSession({cwd = this.cwd, mcpServers = [], title = '', model = this.model} = {}) {
    await this.start();
    if (!this.agent) throw new Error('acp_engine_unavailable');
    const response = await this.agent.request(methods.agent.session.new, {cwd, mcpServers});
    const session = {id: response.sessionId, cwd, title, model: model || this.model, configOptions: response.configOptions ?? [], createdAt: new Date().toISOString(), status: 'idle', messages: [], events: [], pending: null};
    this.sessions.set(session.id, session);
    const modelOption = response.configOptions?.find(option => option.id === 'model');
    if (modelOption && session.model) {
      try {
        await this.agent.request(methods.agent.session.setConfigOption, {sessionId: session.id, configId: 'model', value: session.model});
      } catch (error) {
        this.emit({type: 'config_error', sessionId: session.id, message: String(error?.message ?? error)});
      }
    }
    this.emit({type: 'session_created', sessionId: session.id, title});
    return {sessionId: session.id, configOptions: response.configOptions ?? [], model: session.model};
  }

  async resumeSession(sessionId, {cwd = this.cwd, mcpServers = [], title = '', model = this.model} = {}) {
    await this.start();
    if (!this.agent) throw new Error('acp_engine_unavailable');
    await this.agent.request(methods.agent.session.resume, {sessionId, cwd, mcpServers});
    const session = {id: sessionId, cwd, title, model: model || this.model, createdAt: new Date().toISOString(), status: 'idle', messages: [], events: [], pending: null};
    this.sessions.set(session.id, session);
    if (model) {
      try { await this.agent.request(methods.agent.session.setConfigOption, {sessionId, configId: 'model', value: model}); }
      catch (error) { this.emit({type: 'config_error', sessionId, message: String(error?.message ?? error)}); }
    }
    this.emit({type: 'session_resumed', sessionId});
    return {sessionId};
  }

  getSession(sessionId) {
    return this.sessions.get(sessionId) ?? null;
  }

  async prompt(sessionId, text) {
    await this.start();
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('session_not_found');
    if (session.status === 'running') throw new Error('session_busy');
    session.status = 'running';
    session.pending = {role: 'assistant', id: 'assistant-' + Date.now(), text: '', at: new Date().toISOString(), streaming: true};
    session.messages.push({role: 'user', id: 'user-' + Date.now(), text, at: new Date().toISOString()});
    this.emit({type: 'turn_start', sessionId});
    try {
      const response = await this.agent.request(methods.agent.session.prompt, {
        sessionId,
        prompt: [{type: 'text', text}],
      });
      const pending = session.pending;
      if (pending) {
        pending.streaming = false;
        if (pending.text) session.messages.push(pending);
      }
      session.pending = null;
      session.status = 'idle';
      this.emit({type: 'turn_end', sessionId, stopReason: response?.stopReason ?? 'end_turn'});
      return response;
    } catch (error) {
      session.status = 'idle';
      session.pending = null;
      this.emit({type: 'turn_error', sessionId, message: String(error?.message ?? error)});
      throw error;
    }
  }

  async cancel(sessionId) {
    await this.start();
    await this.agent.request(methods.agent.session.cancel, {sessionId});
    const session = this.sessions.get(sessionId);
    if (session) session.status = 'idle';
  }

  resolvePermission(requestId, optionId) {
    const resolve = this.permissionResolvers.get(requestId);
    if (!resolve) return false;
    this.permissionResolvers.delete(requestId);
    resolve(optionId ? {outcome: {outcome: 'selected', optionId}} : {outcome: {outcome: 'cancelled'}});
    return true;
  }

  async listSessions() {
    await this.start();
    const response = await this.agent.request(methods.agent.session.list, {});
    return response?.sessions ?? [];
  }

  applyUpdate(event) {
    const session = this.sessions.get(event.sessionId);
    if (!session) return;    const update = event.update;
    if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
      if (!session.pending) session.pending = {role: 'assistant', id: update.messageId ?? 'assistant-' + Date.now(), text: '', at: new Date().toISOString(), streaming: true};
      session.pending.text += update.content.text;
      session.pending.streaming = true;
    }
    if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      const id = update.toolCallId ?? 'tool-' + Date.now();
      let tool = session.events.find(item => item.type === 'tool' && item.id === id);
      if (!tool) { tool = {type: 'tool', id, title: update.title ?? id, status: update.status ?? 'in_progress', content: []}; session.events.push(tool); }
      if (update.title) tool.title = update.title;
      if (update.status) tool.status = update.status;
      if (Array.isArray(update.content)) tool.content = update.content;
    }
    session.events.push({type: 'update', update});
    if (session.events.length > 500) session.events.splice(0, session.events.length - 500);
  }

  snapshot(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    return {
      sessionId: session.id,
      title: session.title,
      cwd: session.cwd,
      status: session.status,
      messages: [...session.messages, ...(session.pending ? [session.pending] : [])],
      events: session.events,
      pending: session.pending,
    };
  }

  async dispose() {
    try { await this.agent?.request(methods.agent.session.close, {sessionId: ''}).catch(() => {}); } catch {}
    this.closeResolve?.();
    this.child?.kill();
    this.child = null;
    this.agent = null;
    this.ready = null;
  }
}

export const domainMcp = {
  name: 'fake_domain',
  command: process.execPath,
  args: [`${ROOT}/server/workspace-mcp.mjs`],
  env: [
    {name: 'PERSONAL_OS_DATA_DIR', value: `${ROOT}/data/personal-os-v3`},
    {name: 'PERSONAL_OS_WEB_PORT', value: '4185'},
  ],
};
