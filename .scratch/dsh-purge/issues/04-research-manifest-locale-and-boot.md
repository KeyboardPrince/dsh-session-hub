# 研究：插件清单、中文文案与客户端产物交付

Type: research
Status: open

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
