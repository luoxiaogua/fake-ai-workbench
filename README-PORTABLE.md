# FAKE 工作台 · 便携版

## 启动

1. 解压到本机目录，例如：

```text
D:\FAKE
```

2. 双击：

```text
Start FAKE.cmd
```

首次启动会自动创建 `data`、`logs` 并启动：

```text
page  127.0.0.1:4185
API   127.0.0.1:4188
MausBot 127.0.0.1:18819
```

Electron 会按顺序等待这些服务就绪；某个服务掉线时，运行中的看门狗会尝试自动拉起。

## 首次配置

这个包**不包含**任何 API Key、Dashboard Token、Bot 数据、浏览器资料或历史数据库。

首次打开后：

1. 进入 **设置 → 模型 / Provider**；
2. 填写自己的模型服务地址、模型名和 API Key；
3. 如需原生 Bot / 群聊，确认 MausBot 已启动；
4. 如需 DSH 02 引擎，使用内置的 DSH 运行时并在界面完成登录/授权。

模型 Key 只建议填写在自己的设备上，不要提交到 Git 或再次打包外传。

## 不包含的内容

- `.env`
- API Token
- `providers.json` / `cloud-config.json`
- 聊天、Bot、知识库和项目数据库
- 浏览器配置、登录态和 Cookie
- 日志、备份和用户研究文件

## 目录

```text
desktop/electron/   Electron 外壳
runtime/node/       内置 Node
runtime/python/     内置 Python（页面静态服务）
runtime/deepseek/   内置 DSH 引擎
tooling/mausbot/    MausBot 依赖
server/             Personal OS API
src/                工作台前端
data/               首次启动后生成
logs/               运行日志
```

## 排查

启动异常时查看：

```text
logs/desktop-supervisor.log
logs/page-desktop.err.log
logs/api-desktop.err.log
logs/mausbot-hidden.err.log
```

如果 4185/4188/18819 被其他程序占用，FAKE 会复用已存在的服务；建议先关闭旧实例。

## 注意

这是本地工作台，不是交易执行器。不要把它直接连接到未经验证的实盘交易系统；交易账户、密钥和资金操作必须单独做安全隔离。
