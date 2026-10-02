# dsh-purge

一个 DeepSeek Harness（DSH）插件：在会话行的「...」菜单里加入**永久删除会话**的能力。

- 普通会话行 → 菜单最下方（`order: 500`，在官方 `archive` 400 之后）新增「删除会话」
- 已归档会话行 → 同一行的文案切换为「删除归档」
- 点击后弹出二次确认弹窗，点「确认删除」才真正执行

两者是**同一个操作**，只是按会话是否归档切换文案。

## 为什么需要插件来做文件系统删除

DSH **没有任何删除会话的 API**。`sessionController`、`sessionPersistence`、`sessionQuery`、
`workspaceRegistry` 都只有 archive / unarchive / pin / rename / fork。持久化后端自己的 README
写得很直白：

> **Nothing deletes session files** — logs accumulate under `root` until removed externally;
> the seam has no deletion API.

所以「真的删除」只能由插件自己做，而且必须做全——一个会话不止一个文件。

## 删除到底删了什么

| 产物 | 路径 | 方式 |
|---|---|---|
| 会话目录 | `<DSH_HOME>\sessions\--<project-key>--\<encoded-id>\` | 文件系统递归删除 |
| 投影缓存 | `<DSH_HOME>\storages\session_projcache\sessions\<id>.json` | 文件系统删除 |
| 归档记录 | `workspace.json` → `global.archivedSessionIds` | `workspaceRegistry.unarchiveSession()` |
| 置顶记录 | `workspace.json` → `global.pinnedSessionIds` | `workspaceRegistry.unpinSession()` |
| 工作区成员 | `workspace.json` → `tables.workspaces.<id>.sessionIds` | 无需处理：注册表按 header 校验并在读时过滤 |

顺序是**注册表 → 缓存 → 会话目录最后**：`archiveSession` 要求会话仍存在，所以归档清理必须在日志删除之前。

**不碰** `attachments\`（内容寻址、无引用计数、可能被别的会话共享）。

## 删除后界面如何收尾，以及一个改不掉的限制

### 根因：宿主的会话目录是「磁盘 ∪ 内存」的并集

DSH 的会话列表不是从磁盘读的单一来源。`dsh-session-query/lib/index.js:95-116`
（`SessionCorpus.listSessions()`）把两个来源合并：

```js
for (const header of persisted) records.set(header.id, { ... })   // 磁盘上的持久化会话
for (const session of this._ctx.sessions.list()) {                 // 宿主内存里活着的会话
    records.set(session.id, { header, live: true, ... })          // 后写覆盖先写，按 id 赢
}
```

内存那一轮**跑在后面并按 id 覆盖**。所以只要会话还挂在宿主的 `SessionStore` 上，**每一次拉取都会
重新列出它，跟磁盘上有没有文件毫无关系**。本插件删掉日志和缓存之后，对一个活着的会话来说
目录里看到的东西没有任何变化——这就是「删除后不会立马消失，必须重启才能不看见会话」的真正原因。

**只有重启能清掉它**，因为新进程的 `SessionStore` 是空的。

### 为什么插件改不掉

一个会话离开 `SessionStore` 只有一条路：`SessionStore.enter()` 返回的那个 disposer
（`dsh-session/lib/index.js:1767 detachEntered`，它执行 `this.store.delete` 并发出
`session/disposed`）。全代码库只有这一处 `this.store.delete(entry.id)`，而 `sessions.enter`
在整个 asar 里**只被调用过一次**——`dsh-agent-loop/lib/index.js:1748`。那个 disposer 归
**创建会话的那个 fiber** 所有；`AgentHandle.dispose()` 同样只交给它的持有者（README 原文：
*"only its holder can tear the agent down"*）。公开的 `ctx.sessions` / `ctx.agents` /
`ctx.sessionController` 上**没有任何**删除或驱逐方法，宿主事件目录里也**不存在**空闲/LRU/超时
驱逐事件。`workspace/session-stop` 只取消回合，不销毁会话。

所以：**插件能删文件，但无法让一个活着的宿主会话变成死的。** 这一条已由两个独立来源交叉验证
（本仓库的 `test/host-catalog-union-check.mjs`，以及一次独立的全代码库排查）。

### 那插件做的是什么

不假装能删掉，而是**说清楚**：

- 宿主在删除前后测量该会话是否仍在本进程内（同时查 `ctx.sessions` 和 `ctx.agents`——**两者不是
  同一个集合**，只查 agent 会漏掉「有会话没 agent」的情况，那会误报"已完成"），把结果作为
  `wasLive` 随响应返回。
- 客户端在 `settle` 之后检查这一行是否真的离开了目录。**留下了**且宿主说 `wasLive` 为真时，
  弹出一个说明：记录已彻底清除、无法恢复，但这一行会**在重启 DSH 后消失**。

已经删干净、宿主也不持有它的会话（绝大多数情况）仍然**立刻消失**，不会有任何提示。

### 两个曾经被写错、现已纠正的结论

之前的注释和测试锁定过两个**错误**的机制，现已按真源更正，并由 CONTROL 用例钉住，防止回退：

1. ❌「客户端的**常驻引用**把行复活了」——**错**。`projectList()`（client.js:3543-3546）只为
   `subagentAddress(id) !== undefined` 的**子代理**行重新注入；`ids` 只由 `items` 构成。普通会话
   根本走不到那两行。
2. ❌「刷新救不回这一行」——**错**。`mergeOrderedBaseline`（client.js:556-580）只保留新基线里
   存在的 id，**拉取不可能复活**任何行。

`catalog-refresh-check.mjs` 的 CONTROL F / G / H 用例分别证明这三点在修复前后都成立。

### 顺带修好的三个坑

1. **绝不能调用 `uiWorkspace.startSession()` 来「离开」被删的会话。** 它的官方契约是
   *"Start a New Session flow and navigate to its Session"* —— 它就是 Ctrl+N 的「新会话」动作，
   实现链路是 `startSession → openWorkspace → connectWorkspace → reuseOrCreateBlank →
   sessions.create()`。用它收尾会让「删掉一行」变成「凭空多出一个空白会话」。
   现在的做法是跳到**另一个已存在的会话**（优先同一工作目录，且从不选已归档的），目录里没有别的
   行时可以用已存在的空白会话兜底；绝不会新建。
2. **必须主动通知浏览器。** 客户端删除一行只有一条路径：`api-session/removed` 转发
   （session-controller client.js:3618 → `handleSessionRemoved` → `remove` 变更）。宿主只在
   `session/disposed` 时自发这个事件，而本插件是直接在文件系统上删除的，永远不会触发它。
   宿主现在在删除后主动 `ctx.emit('api-session/removed', sessionId)`，与控制器自身做法一致。
   注意这一步**必要但不充分**——宿主只要还持有该会话，下一次拉取就会把它加回来。
3. **必须解除工作区成员资格。** `workspaceRegistry` 的 `sessionIds` getter 会按 header 索引过滤，
   但那个索引 `sessionPaths` 是**启动时**从 `listStoredHeaders()` 建的，运行期只增不减；
   `reportFilteredCandidates()` 对这种残留 id 只打一条警告、**从不修剪**。宿主现在会调用
   `detachSession`。（这一条正是你看到「变为未分组」的原因——归属摘掉了，但行还在内存里。）

此外，**归档行是从注册表的归档集合渲染的，而不是只从会话目录**。所以删除归档会话时必须同时释放
那份归档成员资格。宿主侧已在同一次删除里释放（`unarchiveSession` + `detachSession`），客户端侧
再调一次 `uiWorkspace.unarchiveSession()` 把界面那份状态拉齐。

## 安全设计

- **不可撤销**：无回收站、无撤销窗口。确认弹窗是唯一的安全网。
- **拒绝运行中的会话**：用 harness 自己的准入水闸 `workspace/session-activity` 判定（运行中的回合、
  后台任务、子代理、定时提醒），回退到 `agents.get(id).status === 'running'`。删运行中的会话会让
  下一个写入批次**静默复活**日志，因此硬拒绝并返回 409。
- **不暴露未鉴权端点**：路由走 `connection.fetch.register`，位于 Connection 的 `/api` 之内，
  Host/Origin 栅栏与浏览器会话 cookie 在处理器运行前就已应用；插件从不接触 token。
  （裸 `webServer.register` 在 DSH 里**没有**任何鉴权，破坏性操作绝不能用它。）
- **路径穿越防护**：`sessionId` 先经白名单校验，再按持久化后端自己的 `encodeSegment` 转义。

## 结构

```
package.json        清单：dsh.bundle.patch + dsh.client
cordis.patch.yml    插入宿主行
index.js            宿主半：删除引擎 + /api 路由
client.js           客户端半：菜单行 + 确认弹窗（plain JS，无构建步骤）
locale/{zh,en}.json 插件卡片的中文/英文标题与描述
icon.svg            插件图标
test/               七个离线自测 + 一个对真实 home 的 e2e
.scratch/           wayfinder 地图与决策工单
```

客户端半是**纯 JavaScript、无需构建**：宿主直接原样把 `client.js` 发给浏览器。它不 import 任何
Harness 客户端包——菜单行与弹窗的标记与 CSS 是从官方 primitives 复刻的，类名改到 `dshpurge-` 前缀，
颜色只用主题令牌。

## 测试

```powershell
node test/guard-check.mjs                 # 自测护栏本身，9 项
node test/host-selftest.mjs               # 假 DSH_HOME，21 项
node test/client-selftest.mjs             # 桩 React 驱动，40 项
node test/path-resolution-check.mjs       # 对真实磁盘验证路径推导，10 项
node test/e2e-real-home.mjs               # 对真实 home 跑真代码，16 项
node test/service-contract-check.mjs      # 对已装包校验用到的服务契约，18 项
node test/settle-check.mjs                # 删除后收尾逻辑的回归测试，14 项
node test/catalog-refresh-check.mjs       # 目录并集机制与收尾契约，10 项
node test/host-catalog-union-check.mjs    # 宿主并集：把那条限制钉成测试，20 项
```

共 **158 项**。每个回归套件都做过**变红验证**——把旧实现或错误实现放回去，确认它真的抓得住
这个 bug，而不是碰巧通过：

| 套件 | 现在 | 退回错误实现 |
|---|---|---|
| `settle-check.mjs` | 14/14 | 4/14 |
| `service-contract-check.mjs` | 18/18 | 16/18 |
| `catalog-refresh-check.mjs` | 10/10 | 6/10 |
| `client-selftest.mjs`（通知不弹） | 40/40 | 37/40 |
| `host-catalog-union-check.mjs`（`wasLive` 写死 false） | 20/20 | 17/20 |
| `host-catalog-union-check.mjs`（`isLive` 只查 agents） | 20/20 | 19/20 |

最后一行值得单独说：`isLive` **必须同时查 `ctx.sessions` 和 `ctx.agents`**。只查 agent 会漏掉
「挂在 store 里但没有 agent」的会话，于是宿主会报 `wasLive: false`，界面就会承诺一个永远不会
发生的移除。`host-catalog-union-check.mjs` 的 CONTROL F 专门钉住这个形状。

`host-catalog-union-check.mjs` 里那条 `KNOWN LIMIT` 用例**预期通过**，它断言的正是那个改不掉的
限制本身（宿主还持有时，删除后仍会被列出）——把「我们做不到什么」写成测试，比让它悄悄
不存在要好。

`e2e-real-home.mjs` 会**在真实 harness home 里**创建一个专门发明的会话 id（不可能与真实会话冲突），
删除它，并断言其余全部真实会话目录、缓存文件与 `workspace.json` **逐字节不变**。

## 规划

本插件的决策过程（含被否决的备选与未决问题）见 `.scratch/dsh-purge/map.md`；
术语定义见 `GLOSSARY.md`。
