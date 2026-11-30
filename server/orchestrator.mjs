import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {DomainError} from './database.mjs';
import {BotRegistry} from './bot-registry.mjs';
import {createSession, sendMessage, snapshot} from './engine-service.mjs';

const ROOT = 'E:/workspace/personal-os-mausbot-dev';
const DATA_DIR = `${ROOT}/data/personal-os-v3`;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const PLAN_PROMPT = goal => `你是 FAKE 主控 02。请把下面的目标拆成 2–3 个可独立执行的专家任务。
不要生成“汇总/最终结论/主控总结”类任务，02 会在所有专家任务结束后统一汇总。
只输出一个 JSON 对象，不要 Markdown 代码块，不要解释：
{"summary":"一句话目标","tasks":[{"title":"任务标题","role":"专家角色 slug，例如 researcher/analyst/auditor","objective":"具体做什么","acceptance":"可验证的验收标准"}]}
目标：${goal}`;

const WORKER_PROMPT = (bot, task) => `你是 FAKE 专家 Bot「${bot.name}」，职责：${bot.goal || bot.role}。
你只负责当前任务，不要越界。
任务：${task.objective}
验收：${task.acceptance}
请调用可用工具完成；结束时用【结果】和【证据】两段汇报，证据必须写工具/数据/文件来源。`;

const AGGREGATE_PROMPT = (goal, results) => `你是 FAKE 主控 02。请汇总下面团队任务的结果。
目标：${goal}
任务结果：
${results.map((item, index) => `${index + 1}. ${item.title} [${item.status}]\n${item.result || item.error || '无结果'}`).join('\n\n')}
请输出：已完成、未完成/风险、证据缺口、下一步建议。不要编造未完成的内容。`;

function parsePlan(text) {
  const cleaned = String(text ?? '').replace(/```(?:json)?/gi, '').trim();
  const first = cleaned.indexOf('{');
  const last = cleaned.lastIndexOf('}');
  if (first < 0 || last <= first) throw new Error('plan_not_json');
  const parsed = JSON.parse(cleaned.slice(first, last + 1));
  if (!Array.isArray(parsed.tasks) || parsed.tasks.length < 1 || parsed.tasks.length > 5) throw new Error('plan_tasks_invalid');
  const tasks = parsed.tasks
    .map((task, index) => ({
      title: String(task.title ?? `任务 ${index + 1}`).slice(0, 200),
      role: String(task.role ?? 'expert').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60) || 'expert',
      objective: String(task.objective ?? '').slice(0, 4000),
      acceptance: String(task.acceptance ?? '有明确结果与证据').slice(0, 2000),
    }))
    .filter(task => !/(汇总|总结|final summary|aggregate|summary)/i.test(task.title) && !['summary', 'lead', 'aggregator'].includes(task.role.toLowerCase()))
    .slice(0, 3);
  if (!tasks.length) throw new Error('plan_no_execution_tasks');
  return {summary: String(parsed.summary ?? '').slice(0, 500), tasks};
}

function fallbackPlan(goal) {
  return {
    summary: goal,
    tasks: [
      {title: '分析目标与约束', role: 'analyst', objective: `分析目标并列出关键约束：${goal}`, acceptance: '给出至少 3 条约束和 1 个可执行建议'},
      {title: '形成执行建议', role: 'researcher', objective: `基于目标给出可执行方案：${goal}`, acceptance: '给出步骤、风险和验证方式'},
    ],
  };
}

export class Orchestrator {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS orch_runs (
        id TEXT PRIMARY KEY, goal TEXT NOT NULL, status TEXT NOT NULL, plan_json TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS orch_tasks (
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL, seq INTEGER NOT NULL, title TEXT NOT NULL,
        role TEXT NOT NULL, objective TEXT NOT NULL, acceptance TEXT NOT NULL,
        bot_id TEXT, status TEXT NOT NULL, result TEXT NOT NULL DEFAULT '', evidence_json TEXT NOT NULL DEFAULT '[]',
        error TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS orch_tasks_run ON orch_tasks(run_id, seq);`);
    const runColumns = this.db.prepare('PRAGMA table_info(orch_runs)').all().map(column => column.name);
    if (!runColumns.includes('model')) this.db.exec("ALTER TABLE orch_runs ADD COLUMN model TEXT NOT NULL DEFAULT ''");
    const staleBefore = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    this.db.prepare("UPDATE orch_runs SET status='failed',summary='运行超过 30 分钟无更新，已标记中断；请重新发起',updated_at=? WHERE status='running' AND updated_at<?")
      .run(new Date().toISOString(), staleBefore);
    this.bots = new BotRegistry(`${DATA_DIR}/bots.sqlite`);
  }

  close() { this.bots.close(); this.db.close(); }

  projectRun(row) {
    if (!row) return null;
    return {
      id: row.id, goal: row.goal, status: row.status, summary: row.summary, model: row.model ?? '',
      plan: JSON.parse(row.plan_json || '{}'), createdAt: row.created_at, updatedAt: row.updated_at,
      tasks: this.db.prepare('SELECT * FROM orch_tasks WHERE run_id=? ORDER BY seq').all(row.id).map(this.projectTask),
    };
  }

  projectTask(row) {
    if (!row) return null;
    return {
      id: row.id, runId: row.run_id, seq: row.seq, title: row.title, role: row.role,
      objective: row.objective, acceptance: row.acceptance, botId: row.bot_id, status: row.status,
      result: row.result, evidence: JSON.parse(row.evidence_json || '[]'), error: row.error,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }

  getRun(runId) {
    return this.projectRun(this.db.prepare('SELECT * FROM orch_runs WHERE id=?').get(runId));
  }

  listRuns() {
    return this.db.prepare('SELECT * FROM orch_runs ORDER BY created_at DESC LIMIT 50').all().map(row => this.projectRun(row));
  }

  async createRun(goal, model = null) {
    const cleanGoal = String(goal ?? '').trim().slice(0, 8000);
    if (!cleanGoal) throw new DomainError('goal_required', 400);
    const selectedModel = typeof model === 'string' && model.trim() && model.length <= 200 ? model.trim() : null;
    let plan;
    let planError = '';
    let plannerSession = null;
    try {
      const planner = await createSession({title: '02 任务规划', ...(selectedModel ? {model: selectedModel} : {})});
      plannerSession = planner.sessionId;
      await sendMessage(plannerSession, PLAN_PROMPT(cleanGoal));
      const response = await this.waitFor(plannerSession, 180_000);
      plan = parsePlan(response.finalText);
    } catch (error) {
      planError = String(error?.message ?? error);
      plan = fallbackPlan(cleanGoal);
    }
    const now = new Date().toISOString();
    const runId = `run-${randomUUID()}`;
    this.db.prepare('INSERT INTO orch_runs(id,goal,status,plan_json,summary,model,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(runId, cleanGoal, 'planned', JSON.stringify(plan), plan.summary, selectedModel ?? '', now, now);
    for (const [index, task] of plan.tasks.entries()) {
      const id = `task-${randomUUID()}`;
      this.db.prepare('INSERT INTO orch_tasks(id,run_id,seq,title,role,objective,acceptance,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
        .run(id, runId, index + 1, task.title, task.role, task.objective, task.acceptance, 'planned', now, now);
    }
    this.executeRun(runId).catch(error => {
      this.db.prepare("UPDATE orch_runs SET status='failed',summary=?,updated_at=? WHERE id=?")
        .run(`执行中断：${String(error?.message ?? error)}`, new Date().toISOString(), runId);
    });
    return {...this.getRun(runId), planError, plannerSession};
  }

  async waitFor(sessionId, timeoutMs = 180_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await sleep(1200);
      const data = snapshot(sessionId);
      if (!data) throw new Error('orchestrator_session_missing');
      if (data.pendingPermission) throw new Error('orchestrator_permission_required');
      if (data.status !== 'running') {
        const assistant = [...data.messages].reverse().find(message => message.role === 'assistant' && typeof message.text === 'string' && message.text.trim());
        const tools = (data.events ?? []).filter(event => event.type === 'tool').map(event => ({title: event.title, status: event.status, id: event.id}));
        return {finalText: assistant?.text ?? '', tools, status: data.status};
      }
    }
    throw new Error('orchestrator_timeout');
  }

  ensureBot(task) {
    const existing = this.bots.findByRole(task.role);
    if (existing) return existing;
    return this.bots.create({
      name: task.role === 'analyst' ? '分析专家' : task.role === 'researcher' ? '研究专家' : `${task.role} 专家`,
      role: task.role,
      goal: task.objective.slice(0, 500),
      persona: '按任务契约独立完成；输出结果与证据；不伪造进度。',
      template: 'expert',
    });
  }

  async executeRun(runId) {
    this.db.prepare("UPDATE orch_runs SET status='running',updated_at=? WHERE id=?").run(new Date().toISOString(), runId);
    const run = this.getRun(runId);
    if (!run) return;
    for (const task of run.tasks) {
      const bot = this.ensureBot(task);
      let sessionId = bot.sessionId;
      if (!sessionId) {
        const created = await createSession({title: `专家 · ${bot.name}`, ...(this.getRun(runId)?.model ? {model: this.getRun(runId).model} : {})});
        sessionId = created.sessionId;
        this.bots.setSession(bot.id, sessionId);
      }
      const claimed = this.db.prepare("UPDATE orch_tasks SET bot_id=?,status='assigned',updated_at=? WHERE id=? AND status='planned'").run(bot.id, new Date().toISOString(), task.id);
      if (claimed.changes !== 1) continue;
      this.db.prepare("UPDATE orch_tasks SET status='running',updated_at=? WHERE id=?").run(new Date().toISOString(), task.id);
      try {
        await sendMessage(sessionId, WORKER_PROMPT(bot, task));
        const output = await this.waitFor(sessionId, 240_000);
        this.db.prepare("UPDATE orch_tasks SET status='delivered',result=?,evidence_json=?,updated_at=? WHERE id=?")
          .run(output.finalText.slice(0, 40_000), JSON.stringify(output.tools.slice(0, 50)), new Date().toISOString(), task.id);
      } catch (error) {
        this.db.prepare("UPDATE orch_tasks SET status='failed',error=?,updated_at=? WHERE id=?")
          .run(String(error?.message ?? error).slice(0, 1000), new Date().toISOString(), task.id);
      }
    }
    const latest = this.getRun(runId);
    if (!latest) return;
    let summary = '';
    try {
      const results = latest.tasks.map(task => ({title: task.title, status: task.status, result: task.result, error: task.error}));
      const session = await createSession({title: '02 任务汇总', ...(latest.model ? {model: latest.model} : {})});
      await sendMessage(session.sessionId, AGGREGATE_PROMPT(latest.goal, results));
      const output = await this.waitFor(session.sessionId, 180_000);
      summary = output.finalText.slice(0, 20_000);
    } catch (error) {
      summary = `汇总失败：${String(error?.message ?? error)}；请查看各任务结果。`;
    }
    this.db.prepare("UPDATE orch_runs SET status='completed',summary=?,updated_at=? WHERE id=?")
      .run(summary, new Date().toISOString(), runId);
  }
}
