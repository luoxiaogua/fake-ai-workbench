export const seed = {
  projects: [
    { id: 'p-os', name: 'Personal OS', description: '搭建个人工作台与 AI 操作入口', color: 'green', createdAt: '2026-10-28' },
    { id: 'p-reading', name: '年度阅读计划', description: '整理阅读清单，沉淀可复用的知识', color: 'gold', createdAt: '2026-10-23' },
    { id: 'p-health', name: '健康与运动', description: '建立稳定的运动和恢复节奏', color: 'blue', createdAt: '2026-10-20' }
  ],
  tasks: [
    { id: 't-1', title: '完成工作台 V0.1 首个闭环', projectId: 'p-os', dueDate: '2026-11-02', status: 'in_progress', priority: 'high', createdAt: '2026-10-29' },
    { id: 't-2', title: '梳理 Windows 主数据服务需求', projectId: 'p-os', dueDate: '2026-11-05', status: 'todo', priority: 'medium', createdAt: '2026-10-29' },
    { id: 't-3', title: '整理待读书单', projectId: 'p-reading', dueDate: '2026-11-08', status: 'todo', priority: 'low', createdAt: '2026-10-27' },
    { id: 't-4', title: '完成本周两次力量训练', projectId: 'p-health', dueDate: '2026-11-01', status: 'done', priority: 'medium', createdAt: '2026-10-25' }
  ],
  items: [
    { id: 'b-1', title: 'Building a Second Brain — PARA 方法笔记', url: 'https://fortelabs.com/blog/para/', note: '项目、领域、资源、归档的组织框架，适合参考到工作台知识架构。', projectId: 'p-os', createdAt: '2026-10-28' },
    { id: 'b-2', title: 'Atomic Habits — 微习惯设计', url: '', note: '把行动拆成足够小的步骤，用环境设计降低启动阻力。', projectId: 'p-health', createdAt: '2026-10-25' }
  ]
};

