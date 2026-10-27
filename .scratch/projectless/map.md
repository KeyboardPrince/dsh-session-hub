# projectless — map

> **已撤回（2026-10-27）。** 功能完整落地过（commits `853aa32`…`1a491cb`），用户随后决定不做，相关
> 代码与测试已恢复成加功能前的版本。撤回主因：实现要接管工作区菜单与对话输入框两处宿主接缝，rc.3 的
> inject 门禁（客户端读 `remote.directoryPicker` 直接抛 `cannot get property … without inject`）令
> 客户端条目加载失败、整个界面打不开。本目录仅作为决策记录保留，工单状态不再维护。

## Destination

dsh-session-hub 长成会话与工作区组织中枢的第二步：无项目会话（README 路线图第 2 项）。规格见 [spec.md](./spec.md)，全部产品决策经 2026-10-26 grilling 定案。

## Notes

- 上游参考：`dsh-codexlike-projectless` v1.1.0（MIT，engines 钉 rc.2，在 rc.3 上已停用）。交互思路可借鉴，实现不照搬——它的深钩子（函数指纹、核心槽组件覆写、版本哈希）正是它在 rc.3 死掉的死因。
- 宿主版本 0.2.1-rc.3；rc.2→rc.3 差异无 changelog 可查，因此实现只依赖逐行核实过的接缝（见 spec「已核实的宿主事实」）。
- 上游对照结论：它把首发体验做全（附件/选模型）靠的正是被我们排除的深钩子；它防漂移靠「版本不匹配就拒绝运行」。我们有意更保守。
- 宿主半改动需重启应用，客户端半改动需刷新页面（README 既有结论）；开发期反复重启是常态。

## Decisions so far

- 2026-10-26 Q1：先做无项目会话，浮动置顶单独立项。
- 2026-10-26 Q2：新功能落地验证后从 profile 依赖移除 `dsh-codexlike-projectless`。
- 2026-10-26 Q3：WorkBuddy 式默认存储路径，设置入口在【设置】-【通用设置】。
- 2026-10-26 Q4：目录树 `根/日期/会话名/`（两级，日期本地时区），重名 `_2`/`_3`，非法字符净化。
- 2026-10-26 Q5：根目录默认空＝功能关闭；改路径不影响已有会话。
- 2026-10-26 Q6+Q10：入口＝接管工作区菜单加【无工作区】；候选的「侧边栏按钮」「同排小按钮」被用户否决（要放进菜单里）。
- 2026-10-26 Q7：只有入口创建的算无项目会话；原生新建不变；历史未分组不纳入。
- 2026-10-26 Q8：删除时空文件夹顺手清、非空保留并告知路径。
- 2026-10-26 Q9：侧边栏落「未分组」（上游同款）。
- 2026-10-26 核查：workspace rename 不迁移会话（50d6dfff）→「先发后改名」排除，迷你 composer 坐实。
- 2026-10-26 核查（4f18bbb5）：标题绑定定案 `session.rename`（写入 source:user，自动起名对改过名会话直接让位，first-prompt 与 fallback 都不覆盖）；程序化发送走远程 `session.prompt`（注入 `sessions` 服务 `using()+binding.prompt`，conversation.sendSession 属内部对象路径弃用）；导航 `uiWorkspace.openSession(id)`；工作区列表 = `workspaces` 服务 `list.getSnapshot()` 的 `{items,phase}`；槽位占用 = `ctx.slots.inject(name,()=>ctx.slots.register(descriptor, React 函数组件))`，single 收渲染点 props，chain 收 `{sessionId,session,pendingInteraction,matched}`。
- 2026-10-26 实现：迷你 composer v1 含模型选择（用户确认升级）；「先发后改名」若要复活需宿主官方支持，不押注。
- 2026-10-26 落地：五张工单全部完成（commits 853aa32 / 82384f4 / 3278300 / b6ed405 / 591d5db / 1868dea）。十套件 ALL GREEN（host 127 / client 92 / e2e 35）；变红 14/14；锚点 39/39（顺修改名遗留死锚点 `dsh-purge.confirm`）。已重装进 profile（applied）。
- 2026-10-26 验证边界：宿主半需重启 DSH、客户端半需刷新页面后才生效；真实界面的呈现（设置行、【无工作区】、迷你输入框、目录落盘）未由实现者亲眼验证——待用户验收。Q2 的旧依赖移除按定案在验收后执行（pnpm 日志已再证 rc.3 不兼容警告存在）。

## Not yet specified

- 失败分支矩阵的逐条测试化（工单 01/04 承接）。
- 客户端 `sessions.using` 的 source 实参形状（实现工单 04 时对照 dsh-client-ui-conversation 的现成调用点确认）。

## Out of scope

- 进行中的工作区浮动置顶（路线图第 1 项，单独立项）。
- 回收站形态接回（路线图第 3 项）。
- 无项目专属分组视图、历史未分组收纳、批量操作、草稿续写（Q9/边界定案，将来另议）。
