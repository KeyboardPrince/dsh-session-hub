# 无项目会话（Projectless sessions）— 实现规格

Status: confirmed-by-user（2026-10-26 grilling Q1–Q10 定案，用户于「先试试呗，大不了回退代码」放行实现）

一句话：在 dsh 空白新对话页，「选择工作区」菜单尾部多一项【无工作区】；选中后直接在正常输入框打第一句话，发送时后台生成话题名、在默认存储路径下建 `<YYYY-MM-DD>/<话题名>/`、建一个 cwd 指向该目录的会话（**不建工作区**），消息发出后跳进正常聊天界面。

## 产品决策（全部经用户拍板）

1. 顺序：先做无项目会话；「进行中的工作区浮动置顶」单独立项。
2. 落地验证后，从 profile 依赖移除 `dsh-codexlike-projectless`（它现在只是 dependencies 里的死重，不在 bundles 里）。
3. 默认存储路径的设置入口在 dsh【设置】-【通用设置】（`settings.general.item` 官方加座）：路径框 + 浏览…（官方 `directoryPicker`）+ 保存 + 当前生效路径。
4. 目录树：`根/当天日期(本地 YYYY-MM-DD)/会话标题/`；重名追加 `_2`、`_3`；Windows 非法字符净化、UTF-8 240 字节截断、去尾部点/空格（沿用上游已验证规则，见上游 index.js:42-97）。话题由首条消息经宿主原生标题服务生成，失败兜底「未命名会话」。
5. 根目录默认空＝功能整体关闭；修改只影响之后落定的会话，已有目录与会话原地不动。
6. 入口＝接管 `conversation.hero.workspace`（single 槽）在菜单尾部加【无工作区】；选中真实工作区委托原生 `onPick(workspaceId)`；原生 Ctrl+N / 新建按钮完全不变。
7. 边界：只有从入口创建的才是无项目会话；历史未分组会话不自动纳入。
8. 删除：删除无项目会话时，其工作文件夹（`根/日期/标题`，仅当日志会话目录之外的那个 cwd）**空则顺手清、非空保留并在结果中告知路径**；日期分组目录本身不清。
9. 侧边栏呈现：落「未分组」（与上游一致，上游 client.js:221-224）。
10. 首发输入框为插件自画的迷你 composer（占用 `conversation.composer` chain 槽），v1 **含模型选择**（用户确认升级），不含附件、权限/预设选择（用默认值，进会话后可改）。

## 已核实的宿主事实（0.2.1-rc.3，全部直读 asar）

- 宿主对 cwd-only 会话完全自洽：`sessions.create` 的 wire schema 原生含可选 `cwd`（与 `workspaceId` 互斥，CM:113-125、TY:227-233）；cwd 目录不存在会被 `mkdir(recursive)` 静默创建（AG:565-581）；cwd 模式不挂工作区（CM:140-147）、可复用谓词只排除 archived（CM:132-133）。
- prompt 链路无任何 workspace 校验（CM:302-350）；唯一拦截是客户端 UI 的 `inert` 禁用（CV:17886：`sessionId===void 0 || hero&&chipTitle===void 0`）——无归属 blank 会话的 chip 必然落到占位「选择工作区」（CV:17835-17850、17705-17714）。
- `conversation.hero.workspace`（single/root）props = `{open, anchorRef, selectedId, onPick, onClose}`（CV:19946-19949、17864-17878）；原生占用者额外注入 `createWorkspace`、`hooks.directoryFlow`（CW:5329-5337、5217-5220）。
- `conversation.composer`（chain/session）owner = `{sessionId, session, pendingInteraction}`，select 抛错按拒绝处理，命中者收 `{...ownerProps, matched}`（CV:19930-19933、17913-17921；RD:1188-1231）。原生占用者只认 pendingInteraction，blank 会话全不命中 → fallback。
- `settings.general.item`（list/root，replaceRisk none）是「设置所属插件」的官方加座（slot 树声明原文），宿主自己的 developer-tools 行即此挂法（CV:1079-1100）。
- workspace rename 只改显示标题，**不改路径、不迁移会话**（registry 无改路径方法，header.cwd deep-frozen；核查报告 50d6dfff）→ 「先发后改名」路线排除，迷你 composer 为唯一架构。
- 注册表 bootstrap 一次性（`state.initialized` 置位后不再自动补建，WS:126-129、646-651）→ 日期目录不会在重启后变成工作区。
- 目录选择器：`ctx.remote.directoryPicker.pick`（dsh-api-workspace-controller/lib/types/directory-picker.js:63-74）。
- sessionTitle 服务存在且可注入（`inject:["sessionTitle"]`，dsh-session-title 提供）；provider 契约 `{id, automatic, generate}`，`generate({session,messages,route?,currentTitle?,signal})` 返回 `{title,messageSeqs,model?}`；config 必填 fallbackMaxWords/fallbackMaxBytes/maxTitleBytes。
- `session.rename`（wire `session/rename`，`{sessionId,title}`→`{title,seq}`）写入 `session/title` 且 `source:{kind:'user'}`；**改过名的会话自动起名直接让位**（dsh-session-title/lib/types/index.js:358-359），first-prompt 另要求无父会话+首条消息+无既有标题（:364）→ 先 rename 再发首条消息，标题永久钉住。
- 程序化发送正规路径 = 远程 `session.prompt`（`{requestId,sessionId,mode:'queue'|'steer',content,clientTimeZone?}`→`{accepted:true}`），客户端经注入 `sessions` 服务 `using(sessionId,{source},ref=>ref.binding.session.prompt(...))`；`conversation.sendSession` 需要会话绑定对象与 conversation 内部草稿注册表，弃用。
- 导航 = `uiWorkspace.openSession(sessionId)`（内部 `replaceMain(...,"reveal")`）；工作区列表 = `workspaces` 服务 `list.getSnapshot()` → `{items,pinnedSessionIds,archivedSessionIds,phase}`，item 含 `workspaceId`、`sessionIds`。
- 槽位占用 = `ctx.slots.inject(slotName,()=>ctx.slots.register(descriptor,component))`（slots 服务由 dsh-client-ui-renderer 提供）；component 为 React 函数组件；single 占用者收渲染点 props（+inject 钩子），chain 占用者收 `{sessionId,session,pendingInteraction,matched}`；descriptor 字段 name/priority/select/children/inject/locale/store。

## 兼容护栏（防上游式猝死）

- 全部走官方座位：`settings.general.item`、`conversation.hero.workspace`（接管，用户拍板）、`conversation.composer`（chain）、`sessions.create cwd`、sessionTitle 服务、`directoryPicker`。**零函数指纹、零核心组件覆写、零版本哈希校验**。
- 菜单保险丝：接管组件发现 props 形状对不上时，退化为能用的极简兜底菜单（列表 + 【无工作区】），选择器永不画丢。
- 输入框接管的匹配条件：`blank && cwd 在已知根目录之一之下 && 未挂任何工作区`；匹配不到原样回落官方输入框。
- `service-contract-check.mjs` 扩展：直读 asar 钉住 hero.workspace props、composer chain owner、session.create cwd 动词、sessionTitle 提供者形状——宿主升级时测试先红。

## 失败分支矩阵（实现前逐条落测试）

| 分支 | 处置 |
|---|---|
| 话题生成失败/超时 | 兜底「未命名会话」，流程继续 |
| 建目录失败（权限/同名文件占用/非法路径） | 返回明确错误；stub 保留可重试 |
| sessions.create 失败 | 同上 |
| 真会话已建、消息发送失败/未知 | 真会话与目录保留，如实报告；stub 退场以「真会话已建成」为准 |
| 根目录被外部删除/变成文件 | 首发报错并提示重新设置 |
| 根目录修改/清空时有残留 stub | 匹配条件用「根目录历史」（state 内 `projectlessRoots`，封顶 20 条）；清空根目录时尽力清扫旧 stub（空白会话，安全） |

## 术语

见 GLOSSARY.md「无项目会话」「无项目根目录」。
