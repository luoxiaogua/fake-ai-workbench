/** Host half of the FAKE 02 bundle: high-risk shell guard + owner management routes. */
import {ProjectsStore} from 'file:///E:/workspace/personal-os-mausbot-dev/server/projects.mjs';
import {Ledger} from 'file:///E:/workspace/personal-os-mausbot-dev/server/ledger.mjs';
import {KnowledgeIndex} from 'file:///E:/workspace/personal-os-mausbot-dev/server/knowledge.mjs';

export const inject = ['tools', 'webServer'];

const DATA_DIR = 'E:/workspace/personal-os-mausbot-dev/data/personal-os-v3';

const RISKS = [
  { pattern: /(?:^|[;|\n]\s*)git\s+(reset|clean|checkout|stash)\b/im, reason: 'FAKE guard: git reset/clean/checkout/stash requires explicit owner approval.' },
  { pattern: /(?:^|[;|\n]\s*)git\s+push\b[^\n]*--force\b/im, reason: 'FAKE guard: force-push requires explicit owner approval.' },
  { pattern: /(?:^|[;|\n]\s*)rm\s+-[a-z]*(r[a-z]*f|f[a-z]*r)/im, reason: 'FAKE guard: recursive force delete requires explicit owner approval.' },
  { pattern: /(?:^|[;|\n]\s*)format\s+[A-Za-z]:/im, reason: 'FAKE guard: disk format requires explicit owner approval.' },
  { pattern: /(?:^|[;|\n]\s*)diskpart\b/im, reason: 'FAKE guard: diskpart requires explicit owner approval.' },
  { pattern: /(?:^|[;|\n]\s*)shutdown\b/im, reason: 'FAKE guard: system shutdown requires explicit owner approval.' },
  { pattern: /(?:^|[;|\n]\s*)reg\s+delete\b/im, reason: 'FAKE guard: registry deletion requires explicit owner approval.' },
];

function json(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
}
function errorResponse(error) {
  return json({ ok: false, error: { code: error?.code ?? 'admin_failed', message: String(error?.message ?? error) } }, error?.status ?? 400);
}

export function apply(ctx) {
  ctx.effect(() => ctx.tools.guard(execution => {
    if (execution.name !== 'pwsh' && execution.name !== 'bash') return undefined;
    const args = execution.arguments;
    const command = args && typeof args === 'object' && typeof args.command === 'string' ? args.command : '';
    if (!command) return undefined;
    for (const risk of RISKS) {
      if (risk.pattern.test(command)) {
        return { reason: risk.reason, info: { name: 'FAKE guard', code: 'FAKE_HIGH_RISK_DENIED' } };
      }
    }
    return undefined;
  }), 'fake-02:high-risk-guard');

  const projects = new ProjectsStore(`${DATA_DIR}/projects.sqlite`);
  const ledger = new Ledger(`${DATA_DIR}/ledger.sqlite`);
  const knowledge = new KnowledgeIndex(`${DATA_DIR}/knowledge.sqlite`, { projectsPath: `${DATA_DIR}/projects.sqlite`, docsDir: `${DATA_DIR}/docs`, obsidianDir: process.env.KNOWLEDGE_OBSIDIAN_DIR ?? 'knowledge-vault' });
  ctx.effect(() => () => {
    try { knowledge.close(); } catch {}
    try { ledger.close(); } catch {}
    try { projects.close(); } catch {}
  }, 'fake-02:domain-stores');

  async function admin(request) {
    const url = new URL(request.url, 'http://fake.local');
    const path = url.pathname.replace(/^\/fake-admin/, '') || '/';
    const method = request.method;
    try {
      if (method === 'GET' && path === '/overview') {
        const assets = projects.assets({});
        return json({ ok: true, projects: projects.list({ limit: 200 }).length, tasks: ledger.list({ limit: 100 }).length, pendingAssets: assets.filter(asset => asset.reviewStatus === 'pending').length, approvedAssets: assets.filter(asset => asset.reviewStatus === 'approved').length });
      }
      if (method === 'GET' && path === '/assets') {
        const review = url.searchParams.get('review') || 'all';
        const rows = review === 'all' ? projects.assets({}) : projects.assets({ reviewStatus: review });
        return json({ ok: true, assets: rows.slice(0, 200) });
      }
      if (method === 'POST' && path === '/assets/review') {
        const body = await request.json();
        const asset = projects.reviewAsset(String(body.id ?? ''), { approve: body.approve === true, note: body.note ?? '' });
        try { knowledge.rebuild(); } catch {}
        return json({ ok: true, asset });
      }
      if (method === 'GET' && path === '/tasks') {
        const status = url.searchParams.get('status') || undefined;
        const projectId = url.searchParams.get('projectId') || null;
        let rows = ledger.list({ status, limit: 100 });
        if (projectId) rows = rows.filter(task => task.projectId === projectId);
        return json({ ok: true, tasks: rows });
      }
      if (method === 'GET' && path.startsWith('/tasks/')) {
        return json({ ok: true, detail: ledger.get(path.slice('/tasks/'.length)) });
      }
      if (method === 'GET' && path === '/projects') {
        return json({ ok: true, projects: projects.list({ limit: 200 }) });
      }
      if (method === 'POST' && path === '/projects') {
        const body = await request.json();
        return json({ ok: true, project: projects.save(body.project ?? body) });
      }
      if (method === 'POST' && path.startsWith('/projects/') && path.endsWith('/archive')) {
        const projectId = path.slice('/projects/'.length, -'/archive'.length);
        return json({ ok: true, project: projects.archive(projectId) });
      }
      return json({ ok: false, error: { code: 'not_found' } }, 404);
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function adminHandler(req, res) {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const init = { method: req.method, headers: req.headers };
      if (req.method !== 'GET' && req.method !== 'HEAD') init.body = Buffer.concat(chunks);
      const request = new Request('http://fake.local' + req.url, init);
      const response = await admin(request);
      const body = Buffer.from(await response.arrayBuffer());
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(body);
    } catch (error) {
      const response = errorResponse(error);
      res.writeHead(response.status, { 'content-type': 'application/json; charset=utf-8' });
      res.end(await response.text());
    }
  }

  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: '/fake-admin', handler: adminHandler }), 'fake-02:admin-route');
}
