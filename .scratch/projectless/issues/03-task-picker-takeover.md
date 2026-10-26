Type: task
Status: claimed

## Comments

- 2026-10-26：完成（commit 见 git log·工单03）。关键事实修正：hero 自己渲染关闭态 chip（含「选择工作区」占位），槽位只负责打开的菜单——接管面比重影原奏更窄。菜单 = 工作区行（委托原生 onPick，选中行打勾）+ 分隔线 + 【无工作区】（点击走 startProjectlessSession：读设置→远程 sessions.create({cwd: 根/日期})→openSession）+ 分隔线 + 添加工作区（官方 remote：directoryPicker.pick + workspaces.create，不走 directoryFlow 镜像——槽镜像随原生注册消亡，remote 是同结果的官方面）。fuse：props 缺 onPick 时工作区行禁用并标注「菜单已降级」，projectless/add 行不受影响；open 时拉取 settings 决定【无工作区】可用态。client-selftest 50→66 全绿。
Blocked by: 01

# 工作区菜单接管：【无工作区】项

## 内容

占用 `conversation.hero.workspace`（single 槽）重画选择器：

- 关闭态 chip：显示当前选中（`selectedId` 对应的工作区名；无归属/无工作区时显示占位「选择工作区」或「无工作区」）。
- 菜单：工作区列表（注入的客户端 workspaces 服务，形状以核查 4f18bbb5 结论为准）+ 【无工作区】行 + 「添加工作区…」。
- 选中真实工作区 → 原样调用官方 `onPick(workspaceId)`，切换逻辑零重写。
- 【无工作区】→ 功能未启用（根为空）时置灰并提示先去设置；启用则按工单 01 的 stub 规则经远程 `sessions.create({cwd: 根/日期})` 创建/复用占位会话并打开它。
- 「添加工作区…」优先镜像原生 `conversation.hero.workspace.directoryFlow`（上游同款）；镜像不可用则退化为 `directoryPicker` + `workspaces.create` 官方动词。
- 保险丝：props 形状对不上 → 极简兜底菜单（列表 + 【无工作区】），不抛错、不画丢。
- 视觉：官方 primitives 或与现有客户端半同源的复刻标记 + `--dsw-alias-*` 令牌（以核查 4f18bbb5 的组件形态结论定实现方式）。

## 验收

- client-selftest：菜单渲染、选中委托 onPick 原参数、【无工作区】未启用置灰、fuse 触发路径。
- service-contract-check：钉 props 形状（`{open, anchorRef, selectedId, onPick, onClose}`）。
