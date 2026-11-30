window.__ModuleLoader__.load({
  id: '@fake/dsh-02-bundle',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const PANEL_ID = 'fake-02-home';
    const ADMIN_ID = 'fake-admin';
    const styles = {
      page: { minHeight: '100%', overflow: 'auto', padding: '48px 32px 64px', color: 'var(--dsw-alias-label-primary, #e9eaf0)' },
      inner: { maxWidth: 980, margin: '0 auto' },
      kicker: { fontSize: 10, letterSpacing: '0.22em', color: 'var(--dsw-alias-label-tertiary, #8a8f9c)', marginBottom: 14 },
      title: { fontSize: 30, lineHeight: 1.2, margin: '0 0 12px', letterSpacing: '-0.02em' },
      lead: { fontSize: 14, lineHeight: 1.8, color: 'var(--dsw-alias-label-secondary, #b5bac6)', margin: '0 0 26px' },
      card: { border: '1px solid var(--dsw-alias-border-l2, rgba(255,255,255,.1))', background: 'var(--dsw-alias-bg-secondary, rgba(255,255,255,.03))', borderRadius: 16, padding: 20, marginBottom: 14 },
      cardTitle: { fontSize: 15, margin: '0 0 8px' },
      cardText: { fontSize: 13, lineHeight: 1.8, color: 'var(--dsw-alias-label-secondary, #b5bac6)', margin: '0 0 14px' },
      actions: { display: 'flex', gap: 10, flexWrap: 'wrap' },
      primary: { appearance: 'none', border: '1px solid transparent', borderRadius: 10, padding: '10px 16px', background: 'var(--dsw-alias-button-primary-bg, #d8bd93)', color: 'var(--dsw-alias-button-primary-label, #171106)', fontSize: 13, fontWeight: 600, cursor: 'pointer' },
      secondary: { appearance: 'none', border: '1px solid var(--dsw-alias-border-l2, rgba(255,255,255,.12))', borderRadius: 10, padding: '10px 16px', background: 'transparent', color: 'var(--dsw-alias-label-primary, #e9eaf0)', fontSize: 13, cursor: 'pointer' },
      small: { appearance: 'none', border: '1px solid var(--dsw-alias-border-l2, rgba(255,255,255,.12))', borderRadius: 8, padding: '6px 10px', background: 'transparent', color: 'var(--dsw-alias-label-primary, #e9eaf0)', fontSize: 12, cursor: 'pointer' },
      tab: { appearance: 'none', border: '1px solid transparent', borderRadius: 8, padding: '7px 12px', background: 'transparent', color: 'var(--dsw-alias-label-secondary, #b5bac6)', fontSize: 13, cursor: 'pointer' },
      tabActive: { appearance: 'none', border: '1px solid var(--dsw-alias-border-l2, rgba(255,255,255,.12))', borderRadius: 8, padding: '7px 12px', background: 'var(--dsw-alias-bg-tertiary, rgba(255,255,255,.06))', color: 'var(--dsw-alias-label-primary, #e9eaf0)', fontSize: 13, cursor: 'pointer' },
      row: { borderTop: '1px solid var(--dsw-alias-border-l2, rgba(255,255,255,.08))', padding: '12px 0', display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start' },
      rowMain: { minWidth: 0, flex: 1 },
      name: { fontSize: 13, fontWeight: 600, marginBottom: 4 },
      meta: { fontSize: 11, lineHeight: 1.7, color: 'var(--dsw-alias-label-tertiary, #8a8f9c)' },
      body: { fontSize: 12, lineHeight: 1.7, whiteSpace: 'pre-wrap', color: 'var(--dsw-alias-label-secondary, #b5bac6)', marginTop: 8 },
      empty: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary, #8a8f9c)', padding: '12px 0' },
      error: { fontSize: 12, color: 'var(--dsw-alias-label-danger, #e08585)', marginTop: 10 },
    };

    async function request(path, options = {}) {
      const response = await fetch(path, { headers: { 'content-type': 'application/json' }, ...options });
      const payload = await response.json().catch(() => null);
      if (!response.ok || payload?.ok === false) throw new Error(payload?.error?.code ?? `HTTP ${response.status}`);
      return payload;
    }

    function useManagement() {
      const [tab, setTab] = React.useState('assets');
      const [review, setReview] = React.useState('pending');
      const [overview, setOverview] = React.useState(null);
      const [assets, setAssets] = React.useState([]);
      const [tasks, setTasks] = React.useState([]);
      const [projects, setProjects] = React.useState([]);
      const [detail, setDetail] = React.useState(null);
      const [message, setMessage] = React.useState('');
      const load = React.useCallback(async () => {
        setMessage('');
        try {
          setOverview(await request('/fake-admin/overview'));
          if (tab === 'assets') setAssets((await request('/fake-admin/assets?review=' + review)).assets ?? []);
          if (tab === 'tasks') setTasks((await request('/fake-admin/tasks')).tasks ?? []);
          if (tab === 'projects') setProjects((await request('/fake-admin/projects')).projects ?? []);
        } catch (error) { setMessage(String(error.message ?? error)); }
      }, [tab, review]);
      React.useEffect(() => { load(); }, [load]);
      const reviewAsset = async (id, approve) => {
        try { await request('/fake-admin/assets/review', { method: 'POST', body: JSON.stringify({ id, approve, note: approve ? 'owner approved' : 'owner rejected' }) }); await load(); }
        catch (error) { setMessage(String(error.message ?? error)); }
      };
      const openTask = async id => {
        try { setDetail((await request('/fake-admin/tasks/' + encodeURIComponent(id))).detail); }
        catch (error) { setMessage(String(error.message ?? error)); }
      };
      return { tab, setTab, review, setReview, overview, assets, tasks, projects, detail, openTask, reviewAsset, load, message };
    }

    function HomePanel() {
      const [message, setMessage] = React.useState('');
      const openNew = () => {
        try {
          const pending = ctx.uiWorkspace.startSession(undefined, { agentPreset: 'fake-02' });
          if (pending && typeof pending.catch === 'function') pending.catch(error => setMessage(String(error?.message ?? error)));
        } catch (error) { setMessage(String(error?.message ?? error)); }
      };
      const back = () => { try { ctx.layout.selectPanel(null); } catch (error) { setMessage(String(error)); } };
      return h('section', { style: styles.page },
        h('div', { style: styles.inner },
          h('div', { style: styles.kicker }, 'FAKE · PERSONAL OPERATING SYSTEM'),
          h('h1', { style: styles.title }, '02 主控'),
          h('p', { style: styles.lead }, '这里是你和 02 的工作台。长期对话、专家调度、任务与证据、知识沉淀由 FAKE 领域层管理；聊天、会话历史、Agent Teams 和插件由 DSH 提供。'),
          h('div', { style: styles.card },
            h('h2', { style: styles.cardTitle }, '继续工作'),
            h('p', { style: styles.cardText }, '打开左侧最近会话即可继续历史对话；需要新的主控对话时，用 FAKE 02 preset 新建。'),
            h('div', { style: styles.actions },
              h('button', { type: 'button', style: styles.primary, onClick: openNew }, '新建 02 主控会话'),
              h('button', { type: 'button', style: styles.secondary, onClick: back }, '回到当前会话')
            )
          ),
          h('div', { style: styles.card },
            h('h2', { style: styles.cardTitle }, '管理入口'),
            h('p', { style: styles.cardText }, '在左侧打开 FAKE 管理，审核资料、查看任务与项目；审批动作只在这里执行，不开放给 Agent。'),
            h('div', { style: styles.meta }, '02 preset · session history · Agent Teams · MCP · 知识审核')
          ),
          message ? h('p', { style: styles.error }, message) : null
        )
      );
    }

    function AdminPanel() {
      const m = useManagement();
      const tabButton = (key, label) => h('button', { type: 'button', style: m.tab === key ? styles.tabActive : styles.tab, onClick: () => m.setTab(key) }, label);
      const content = () => {
        if (m.tab === 'assets') {
          return h('div', {},
            h('div', { style: { display: 'flex', gap: 8, marginBottom: 10 } },
              ['pending', 'approved', 'rejected', 'all'].map(value => h('button', { key: value, type: 'button', style: m.review === value ? styles.tabActive : styles.tab, onClick: () => m.setReview(value) }, value === 'pending' ? '待审' : value === 'approved' ? '已通过' : value === 'rejected' ? '已拒绝' : '全部')),
              h('button', { type: 'button', style: styles.small, onClick: m.load }, '刷新')
            ),
            m.assets.length === 0 ? h('div', { style: styles.empty }, '没有资料') : m.assets.map(asset => h('div', { key: asset.id, style: styles.row },
              h('div', { style: styles.rowMain },
                h('div', { style: styles.name }, asset.title),
                h('div', { style: styles.meta }, `${asset.evidenceStatus} · ${asset.reviewStatus} · ${asset.kind}`),
                h('div', { style: styles.body }, String(asset.body ?? '').slice(0, 200))
              ),
              asset.reviewStatus === 'pending' ? h('div', { style: { display: 'flex', gap: 6 } },
                h('button', { type: 'button', style: styles.small, onClick: () => m.reviewAsset(asset.id, true) }, '批准'),
                h('button', { type: 'button', style: styles.small, onClick: () => m.reviewAsset(asset.id, false) }, '拒绝')
              ) : null
            ))
          );
        }
        if (m.tab === 'tasks') {
          return h('div', {},
            h('div', { style: { marginBottom: 10 } }, h('button', { type: 'button', style: styles.small, onClick: m.load }, '刷新')),
            m.tasks.length === 0 ? h('div', { style: styles.empty }, '没有任务') : m.tasks.map(task => h('div', { key: task.id, style: styles.row },
              h('div', { style: styles.rowMain },
                h('div', { style: styles.name }, task.title),
                h('div', { style: styles.meta }, `${task.status} · ${task.taskType} · risk ${task.risk}`),
                h('div', { style: styles.meta }, String(task.goal ?? '').slice(0, 200))
              ),
              h('button', { type: 'button', style: styles.small, onClick: () => m.openTask(task.id) }, '查看')
            )),
            m.detail ? h('div', { style: { ...styles.card, marginTop: 14 } },
              h('h3', { style: styles.cardTitle }, m.detail.task?.title ?? '任务详情'),
              h('div', { style: styles.meta }, `${m.detail.task?.status} · evidence ${m.detail.evidence?.length ?? 0}`),
              (m.detail.evidence ?? []).map(item => h('div', { key: item.id, style: { fontSize: 12, marginTop: 8 } }, `证据 ${item.id} · ${item.name}`))
            ) : null
          );
        }
        return h('div', {},
          h('div', { style: { marginBottom: 10 } }, h('button', { type: 'button', style: styles.small, onClick: m.load }, '刷新')),
          m.projects.length === 0 ? h('div', { style: styles.empty }, '没有项目') : m.projects.map(project => h('div', { key: project.id, style: styles.row },
            h('div', { style: styles.rowMain },
              h('div', { style: styles.name }, project.name),
              h('div', { style: styles.meta }, `${project.domain} · ${project.stage} · ${project.status}`)
            )
          ))
        );
      };
      return h('section', { style: styles.page },
        h('div', { style: styles.inner },
          h('div', { style: styles.kicker }, 'FAKE · OWNER CONSOLE'),
          h('h1', { style: styles.title }, 'FAKE 管理'),
          h('p', { style: styles.lead }, '这里执行 owner-only 管理动作：资料审核、任务与证据查看、项目查看。Agent 不能代为批准。'),
          m.overview ? h('div', { style: { ...styles.meta, marginBottom: 12 } }, `项目 ${m.overview.projects} · 任务 ${m.overview.tasks} · 待审资料 ${m.overview.pendingAssets} · 已通过 ${m.overview.approvedAssets}`) : null,
          h('div', { style: { display: 'flex', gap: 6, marginBottom: 14 } }, tabButton('assets', '资料库'), tabButton('tasks', '任务'), tabButton('projects', '项目')),
          m.message ? h('div', { style: styles.error }, m.message) : null,
          content()
        )
      );
    }

    function PanelIcon(props) {
      const size = props && props.size ? props.size : 18;
      return h('svg', { viewBox: '0 0 32 32', width: size, height: size, 'aria-hidden': true },
        h('rect', { x: 1, y: 1, width: 30, height: 30, rx: 8, fill: 'var(--dsw-alias-bg-secondary, #14171d)', stroke: 'var(--dsw-alias-border-l2, rgba(255,255,255,.12))' }),
        h('text', { x: 16, y: 21, textAnchor: 'middle', fontSize: 13, fontWeight: 700, fill: 'var(--dsw-alias-label-primary, #d8bd93)' }, props?.id === ADMIN_ID ? '管' : '02')
      );
    }
    let ctx;
    return {
      inject: ['slots', 'uiWorkspace', 'layout'],
      apply(clientCtx) {
        ctx = clientCtx;
        clientCtx.slots.inject('sidebar.panellist', () => clientCtx.slots.register({
          name: 'sidebar.panellist', id: PANEL_ID, order: 1, label: 'FAKE 02',
        }, PanelIcon));
        clientCtx.slots.inject('main', () => clientCtx.slots.register({ name: 'main', key: PANEL_ID }, HomePanel));
        clientCtx.slots.inject('sidebar.panellist', () => clientCtx.slots.register({
          name: 'sidebar.panellist', id: ADMIN_ID, order: 2, label: 'FAKE 管理',
        }, PanelIcon));
        clientCtx.slots.inject('main', () => clientCtx.slots.register({ name: 'main', key: ADMIN_ID }, AdminPanel));
        clientCtx.effect(() => {
          const timer = setTimeout(() => { try { clientCtx.layout.selectPanel(PANEL_ID); } catch {} }, 900);
          return () => clearTimeout(timer);
        }, 'fake-02:open-home');
      },
    };
  },
});
