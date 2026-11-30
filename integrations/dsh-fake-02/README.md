# FAKE 02 DSH bundle

这个 bundle 把 FAKE 的 02 主控接入 DeepSeek Harness：

- `preset-fake-02`：固定 02 persona + 长期主控行为准则 + 文件/终端/Web/子 Agent/工作流/计划/压缩等工具；
- `mcp-fake-domain`：stdio 连接 `server/workspace-mcp.mjs`，暴露项目/任务/证据/知识/专家草稿工具；
- `fake-02-ui`：侧栏 `FAKE 02` 首页面板，提供“新建 02 主控会话 / 回到当前会话”；
- `index.js`：高风险 shell guard（git reset/clean/checkout/stash、force push、递归强删、磁盘/关机/注册表删除等）。

## 安装

```text
plugin_manager install_bundle target=./integrations/dsh-fake-02
```

本 bundle 为本地 link，不发布 npm。依赖路径包含当前机器绝对路径，迁移到其他机器时需要改：
- `cordis.patch.yml` 中的 Node 可执行文件、workspace MCP 脚本、数据目录；
- `package.json` 的 `dsh.client.inject` 保持不变即可。

## 验证

1. Plugins 页应显示 `FAKE 02 主控`，行 `fake-02-ui / mcp-fake-domain / preset-fake-02` active；
2. 新会话应能选择 preset `FAKE 02`；
3. 调用领域工具（如列出项目）应有真实返回；
4. 侧栏应出现 `FAKE 02` 入口，点击进入首页面板；
5. 高风险 shell 命令应被 guard 拒绝，普通命令正常。

## 限制

- 首页面板的视觉验证依赖 DSH 页面刷新/浏览器控制；当前仅验证 host 行与 JS 语法。
- 领域写操作目前只有“提议待审资产/任务草稿”，没有正式审批/删除工具。
- 未迁移正式数据；FAKE 仍是业务权威。
