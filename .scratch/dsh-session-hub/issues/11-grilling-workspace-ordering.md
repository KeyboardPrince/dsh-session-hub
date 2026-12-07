# 决定：工作区列表动态排序（按最近活动）

Type: grilling
Status: resolved
Blocked by: —

## Question

路线图第 1 条「进行中的工作区浮动置顶」的落点。用户的要求是：侧边栏工作区列表按「最近访问或最近
更新」动态排序，与 WorkBuddy 的优先级呈现机制相同，目的是快速回到正在进行的工作；每个卡片显示
「当前状态」与「最近更新时间」。

九个决策点：排哪一层、运行中算不算权重、用哪个时间戳、顺序落不落盘、界面要不要显示排序依据、
重排时机与跳动防护、空工作区排哪、要不要置顶、归档会话算不算。

## Answer

**九条全部按推荐定案（用户原话「按你推荐」），2026-10-27 实现并变红验证。**

事实核查先行，两条关键事实改变了原计划：

1. **DSH 的会话时间戳只在用户发消息时推进。** `updatedAt = max(header.createdAt, lastPromptAt)`，
   而 `lastPromptAt` 只认 `type === 'user/message'` 且 `source.kind === 'user'` 的事件
   （`dsh-api-session-controller/lib/index.js:3001`、`lib/types/list.js:31`）。WorkBuddy 的
   `lastActivityAt` 则在**每轮结束时**刷新（`main/conversations.js` 的 `touchActivity()`），所以
   WorkBuddy 的「进行中自然置顶」在 DSH 不成立。→ 结论：**必须加「运行中」层**，否则纯时间排序在
   用户点名要用的场景里失效。
2. **工作区顺序是持久顺序。** `storages\workspace.json` 的 id 数组，官方拖放改的就是它，改一次是
   `fsync` + `rename` 的整文件写（`dsh-storage-json/lib/index.js:11-37`）。→ 结论：派生顺序只装进
   客户端模型的视图（`installOrder`），**不落盘**；宿主每次推基线/确认重排都会覆盖它，所以要反复
   重新安装。`installOrder` 是内部方法（`dsh-api-workspace-controller/lib/types/client/model.js:287`），
   宿主改版可能消失，这是本功能唯一的脆弱点——降级为「安静退回官方顺序 + 控制台一条日志」。

定案：只排工作区分组（组内会话行官方已按 `updatedAt` 排，不覆盖用户偏好）；排序键为工作区下参与
排序的会话里最新的 `lastPromptAt`；四层 = 刚创建的空工作区 → 有运行中会话 → 其余按最近活动 →
空工作区，层内稳定保持官方相对顺序；子代理会话与归档会话不参与；不做工作区级置顶；工作区行不加
状态/时间显示（该行没有插件插槽，只能 DOM 注入，风险大于收益）；悬停或菜单/弹窗打开时冻结排序，
关闭后 250 ms 轮询收尾（只认真正有 client rects 的层，避免隐藏节点把顺序永久冻住）。

**与原计划的偏离要记住两处**：一是没有「替代手动拖放」——拖放改持久顺序，本功能只改视图顺序，
两者并存，拖放的效果会被下一次重排覆盖；二是多了一层「运行中」。

**未验证**：排序在真实界面里的观感（无浏览器控制权）。悬停冻结依赖官方的 `data-row-key` 标记，
改名后冻结会静默失效而不报错。

## Comments

- 测试：`test/workspace-order-check.mjs`，25 项；变红验证 7 条新变异全部捕获（`caught=33 missed=0`）。
- 一条变异最初**漏网**（「空工作区参与排序」），因为真实时间戳永远大于 0，tier 3 与 tier 2 在现有
  输入下结果相同——这条分支当时不可证伪。补了一个能区分它的输入（工作区持有 `updatedAt: 0` 的会话）
  之后才真正抓住。教训：不可证伪的分支要么删掉，要么给它一个真实的输入。
