# 研究：插件清单、中文文案与客户端产物交付

Type: research
Status: resolved

## Question

插件要能被 `install_bundle` 装上、在「插件」页显示中文标题与描述、并且在浏览器里真的跑起来。需要把交付形态钉死。

需要确定：

1. plain-JS 客户端插件如何注册本地化字符串（含中文词典）？给出确切的 `ctx.locale.register(...)` 签名（两个重载都要）与可粘贴片段，并说明第三方插件该用哪一个。
2. 同时含宿主半与客户端半的 bundle，`package.json` 的确切形状：`dsh.bundle.patch`、`dsh.client.platform` / `immediately` / `inject`、`exports`（含 `./client`）、`files`、`meta.title`、`meta.description`、`icon`。逐字段注解。
3. 客户端产物怎么编写与交付：模块必须导出什么？lazy factory 的 id 是什么？React 从哪来（浏览器模块表）？plain-JS 客户端半是否**完全不需要**构建步骤？
4. `dsh.client.inject` 的语义（「只决定激活顺序」）——渲染进 `sidebar.workspaces.session.menu.item` 需要声明什么？`ctx.slots` 是否总是存在？
5. `meta.title` / `meta.description` 与 `locale/en.json`、`locale/zh.json` 的关系：哪个优先？要让插件卡片显示中文需要写什么？
6. 验证步骤：如何确认客户端产物真的被服务并被注册？关于 HMR 重建客户端插件 bundle 的说明（例如需要 `pnpm run dev:web` 监听器）意味着新装插件的客户端代码**是否立即生效**？

## Context

- 模板：`C:\Users\Administrator\AppData\Local\Temp\dsh-refs\templates\decoration\`（四个文件）。
- 真实范例 bundle：`C:\Users\Administrator\AppData\Local\Temp\dshpkgs\dsh-experimental-voice-input-bundle\`（宿主 + 客户端 + locale 齐全）。
- 参考：`C:\Users\Administrator\AppData\Local\Temp\dsh-refs\references\ui-plugin.md`、`host-plugin.md`、`practices.md`；`...\dshpkgs\dsh-client-locale\`。
- 中文词典范例：`C:\Users\Administrator\AppData\Local\Temp\pkg-uiworkspace\lib\client.js` 约 3900–3960 行。
- 研究成果请写在**本工单的 `## Answer`** 里。

由 research 子代理并行解决。

## Answer

**清单**：一个包同时是 bundle 与 client 插件完全合法（官方模板与已装的 `@local/dsh-skills-panel` 都是这个形态），patch 插入的行 `name` 指向**自己**。硬要求：

- `dsh.bundle.patch` — bundle 的判定条件，没有它只会被当作普通依赖装上。
- `dsh.client.platform: "web"` — 必填，否则整包被跳过。
- `exports["./client"]` — 机器硬要求；声明了 `dsh.client` 却没有它 → 抛错。
- `exports["./package.json"]` 与 `exports["./locale/*.json"]` — **非可选**。缺前者拿不到图标与回退文案；缺后者 `ERR_PACKAGE_PATH_NOT_EXPORTED` 被当作「可选缺失」**静默吞掉**，只会看到英文且**没有任何报错**。
- `dsh.client.immediately` — **只影响启动预取分层**，不是「立即激活」。
- `dsh.client.inject` — **只决定依赖 factory 先到达**，不排序激活（`entries.start()` 是 `Promise.all` 并发）。它是「必须先到的 factory」边，不是激活 gate。成员用**裸包名**，不要子路径。slot 注册**完全不依赖**它。

**关键纠正**：`package.json` 顶层的 `meta` 字段在 DSH 里**根本不被读取**。`readPluginMeta` 只读 `manifest.name` / `manifest.description`，而 `meta.title`/`meta.description` **只来自 `locale/*.json`**。所以中文卡片靠 `locale/en.json` + `locale/zh.json` 里的 `meta` 块，不是 `package.json`。

**两条独立的中文通道，别混**：
- **插件卡片**标题/描述 → `locale/{en,zh}.json` 的 `meta.{title,description}`（走 `resolveText`，**不经过命名空间字典**）。
- **插件自己渲染的 UI**（菜单项、弹窗）→ `ctx.locale.register(ns, locale, dict)` + `slots.register({ locale: ns })`（走命名空间字典）。插值语法是 `{name}`。

`locale/en.json` 是入口：它不存在则整个 locale 目录都不读。

**客户端产物**：plain-JS 客户端半**完全不需要构建步骤**——宿主直接 `readFileSync` 原样发给浏览器。模块必须 `window.__ModuleLoader__.load({ id, factory })`，其中 **`id` 必须精确等于包名**。`require('react')` 从页面冻结的 9 项基线模块表取（含 `react`、`react/jsx-runtime`、`react-dom`、`react-dom/client`、cordis 等），不需要自带 React。**不要** require 任何 harness 客户端包。

**验证与 HMR**：`dsh.client` 是图变更 → **立即生效**，无需刷新；改了 `client.js` 则靠 stat 轮询（500ms）触发 rebuilt 帧，但**刷新页面永远可靠**，HMR 只是加速器。

**`ctx.slots` 的 inject 是必须的**：不声明 `inject: ['slots']` 会抛 `cannot get property "slots" without inject`；服务缺失时插件只是不激活（安全降级）。

**本插件的实际选择**：包名用私有的 `@local/dsh-purge` 作用域（与已装的 `@local/dsh-skills-panel` 一致）。`dsh.client.inject` 声明 `["@deepseek-ai/dsh-client-locale", "@deepseek-ai/dsh-client-ui-workspace"]`（真实 factory 依赖），**不**声明 `ui-slots`（它不是启动图里的行，是内核 platform seed，声明它毫无意义）。