Type: task
Status: claimed

## Comments

- 2026-10-26：完成（commit 591d5db）。实现要点：
  - `startProjectlessSession` 修正：`sessions.create` 返回远程信封 `{ok, value:{sessionId}}`（dsh-api-session-controller/lib/client.js:3321-3358 实读），且必须走注入服务——它自己合并侧边栏 placeholder 行，裸 remote 调用会让行漂到下次刷新。
  - 首发链路 `sendFirstProjectlessMessage`：prepareTopic（宿主兜底名）→ settings 复核根目录 → createDirectory → `sessions.create({cwd})` → `sessions.using(source:'projectlessFirstSend')` 内 `binding.session.rename(topic)`（user pin，自动起名让位）→ 同法 `binding.session.prompt([{type:'text'}], 'queue')`。全部官方 remote，零 conversation 内部对象。
  - 迷你 composer：chain 槽 `select` 只认「blank + cwd 在共享 rootsStore 内 + 非根目录本身」；textarea + 模型下拉（`remote.session.modelCatalog`，`{groups[].id,groups[].models[].id,name,default}` schema 实读）+ Enter/Shift+Enter + IME 守卫（isComposing/keyCode 229）；发送成功→现有 delete 端点退场 stub→`uiWorkspace.openSession`；失败解锁保文本。
  - roots 共享 store：启动拉取、设置行保存回调刷新（onSaved）、菜单打开刷新——修掉「改根后 select 匹配表过期」的设计缺陷（首轮测试抓到的真 bug）。
  - package.json client.inject 增补 dsh-api-session-controller、dsh-client-ui-conversation（sessions/workspaces 服务来源）。
  - client-selftest 66→80 全绿；select 命中表经真实 fetch 桩 + onSaved 刷新路径驱动。待办：变红验证五个变异与 e2e 并入工单 05。
Blocked by: 01, 02, 03

# 输入框接管与首发链路

（原两票合并）迷你 composer 与它驱动的完整首发流程。

## 输入框接管

占用 `conversation.composer`（chain 槽）：

- select：`({session}) =>` 会话为 blank 且 cwd 在已知根目录历史之一之下且未挂任何工作区时返回本组件，否则 null（原生占用者与 fallback 全不受影响）。
- 组件：多行输入 + 模型下拉（`session.modelCatalog` 官方远程，默认当前默认模型）+ 发送按钮；Enter 发送、Shift+Enter 换行；**组词（IME composition）期间回车不上发送**。
- 发送中状态：输入禁用 + 「正在创建会话…」占位；失败解锁、保留文本、显示错误。

## 首发链路（全部官方通路）

发送 → `projectlessPrepareTopic`（宿主，兜底名）→ `projectlessCreateDirectory`（宿主）→ 远程 `sessions.create({cwd})`（不建工作区）→ 标题绑定（`session.rename(topic)` 或 sessionTitle 包装，以核查 4f18bbb5 结论定，判定标准：原生首条起名会不会覆盖改名）→ 首条消息发进真会话（正规路径：conversation.sendSession 或 session.prompt，以核查结论定）→ stub 经现有 delete 端点退场 → `uiWorkspace` 导航到真会话。

## 失败分支矩阵（spec 同款，逐条落测试）

生成失败→兜底名；建目录/create 失败→报错、stub 保留、解锁保文本；发送失败/未知→真会话与目录保留、如实报告、stub 按「真会话已建成」判定退场；根目录外部被删→报错提示重新设置。

## 验收

- client-selftest：select 命中/不命中表（blank+根下+未挂/已挂/非 blank/根外）、组词回车不发送、发送中禁用、失败解锁保文本、全链路顺序断言（桩宿主）、失败分支逐条。
- 变红验证：去重后缀缺失、stub 不退场、失败误清文本、去组词守卫、select 去掉「未挂工作区」条件，五个变异必须被抓住。
- e2e-real-home：真实磁盘完整首发一次，断言目录树、会话日志、标题、未分组归属、stub 消失、其余真实数据逐字节不变。
