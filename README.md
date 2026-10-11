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

## 删除后界面如何收尾

### 修复：先归档，行就立刻消失

侧边栏的可见性规则**本身就是一个归档过滤器**
（`dsh-client-ui-workspace/lib/client.js:357-367`）：

```js
function sessionVisible(session, current, archived, archivedFilter) {
  if (session.origin === "subagent") return false
  if (session.blank && session.id !== current) return false
  switch (archivedFilter) {
    case "default": return !archived.has(session.id)   // 已归档 → 不渲染
    ...
```

**归档的会话在默认视图里根本不渲染。** 所以只要把会话放进注册表的归档集合，它的行就**立刻消失**——
哪怕宿主还在内存里持有这个会话。

这就解决了原始诉求（「点击确认删除就真的删除」，而且**立刻**看不到），不需要重启。

顺序是被注册表本身逼出来的：

- `archiveSession` **拒绝**一个既不在内存、也不在持久化列表里的 id
  （`dsh-workspace/lib/index.js:527` `sessionKnown`），所以它**必须在日志还在的时候调用**——
  也就是在删除**之前**，绝不能之后。
- 归档会**顺便丢掉置顶**（同文件第 536 行），两者在同一笔持久化写入里互斥。

删除流程因此是：**归档 → 删日志与缓存 → 解除工作区成员资格**。

### 为什么之前搞反了

上一版**反着做**：删完之后调 `unarchiveSession` 把归档集合里的成员**移出来**，又调 `detachSession`
摘掉工作区归属。**两件事都让那行更容易被渲染**——你看到的「直接变为未分组」正是这个的直接结果：
归属摘掉了，归档集合也放出来了，行就从工作区分组掉进「未分组」。

**归档成员资格必须保留，不能释放。**

### 宿主端的 subagent 防线

侧边栏对 `origin === "subagent"` 的行**永不渲染**（上面 `sessionVisible` 第一行），所以本插件的
菜单行不可能出现在它们上面。但**路由是直接可达的**，只在 UI 里做的防线不算防线。

better-sidebar 的每个侧边对话（Side Chat）线程都是 `origin: 'subagent'` 的持久化子会话
（`dsh-better-sidebar/src/sidechat-routes.ts:309-313`：`origin: 'subagent'` + `parentSession` +
标题前缀 `Side: `）。删掉它会让那个侧边标签页变成**永远打不开的孤儿**。

所以宿主端现在**硬拒绝**这类会话，返回 `409 subagent-session` 并带上父会话 id。判定读的是会话
header（先查 `ctx.sessions.get(id).header`，回退到 `ctx.sessionPersistence.list()` 的
`{ header, revision, sizeBytes }` 快照）。**只在读到明确的 `origin === 'subagent'` 时才拒绝**——
header 读不出来时照常删除，存储故障绝不会变成误拦。

### 宿主仍持有会话时会发生什么

宿主目录是「磁盘 ∪ 内存」的并集（`dsh-session-query/lib/index.js:95-116`
`SessionCorpus.listSessions()`），内存那一轮跑在后面并按 id 覆盖：

```js
for (const header of persisted) records.set(header.id, { ... })   // 磁盘
for (const session of this._ctx.sessions.list()) {                 // 宿主内存
    records.set(session.id, { header, live: true, ... })          // 后写覆盖，按 id 赢
}
```

所以一个活着的会话**每次拉取都会被重新列出**，与磁盘无关。这是**已知且无法从插件消除的**：
会话离开 `SessionStore` 只有一条路——`SessionStore.enter()` 返回的 disposer
（`dsh-session/lib/index.js:1767` `detachEntered`），它归**创建会话的 fiber** 所有，公开服务上
没有任何驱逐入口。

**但现在这不再影响界面**：归档集合把行过滤掉了。所以 `settle` 判断成功用的是**可见性**而不是
目录成员资格——`rowIsHidden()` 在「id 已归档」**或**「id 已离开目录」时都算成功。只看成员资格
会让每个活着的会话都被误报为失败，这正是上一版多弹一个「需要重启」提示的原因。

### 两个曾经被写错、现已纠正的结论

1. ❌「客户端的**常驻引用**把行复活了」——**错**。`projectList()`（client.js:3543-3546）只为
   `subagentAddress(id) !== undefined` 的**子代理**行重新注入；`ids` 只由 `items` 构成。
2. ❌「刷新救不回这一行」——**错**。`mergeOrderedBaseline`（client.js:556-580）只保留新基线里
   存在的 id，**拉取不可能复活**任何行。
3. ❌「必须重启才能让行消失」——**错**。归档过滤器就能让它消失，见上。

### 顺带修好的两个坑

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
   `detachSession`。

**归档成员资格反过来必须保留。** 归档行是从注册表的归档集合渲染的，而这个集合正是隐藏行的过滤器；
把它释放掉，行就会重新出现。宿主侧**不再**调用 `unarchiveSession`，客户端侧也**不再**调
`uiWorkspace.unarchiveSession()`——那正是上一版「变为未分组」的成因。

## 安全设计

- **不可撤销**：无回收站、无撤销窗口。确认弹窗是唯一的安全网。
- **拒绝子代理会话**（含每个侧边对话 Side Chat 线程）：宿主端硬拒绝，返回 `409 subagent-session`
  并带上父会话 id。侧边栏对 `origin === "subagent"` 的行永不渲染，所以菜单到不了它们上面；但路由
  可达，**只在 UI 里做的防线不算防线**。删掉一个侧边对话会让 better-sidebar 的标签页变成永远
  打不开的孤儿。判定只在读到**明确**的 `origin === 'subagent'` 时才拒绝——header 读不出来时照常
  删除，存储故障不会变成误拦。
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
node test/host-selftest.mjs               # 假 DSH_HOME，27 项
node test/client-selftest.mjs             # 桩 React 驱动，40 项
node test/path-resolution-check.mjs       # 对真实磁盘验证路径推导，10 项
node test/e2e-real-home.mjs               # 对真实 home 跑真代码，17 项
node test/service-contract-check.mjs      # 对 asar 里的真源校验契约，29 项
node test/settle-check.mjs                # 删除后收尾逻辑的回归测试，17 项
node test/catalog-refresh-check.mjs       # 目录并集机制与收尾契约，10 项
node test/host-catalog-union-check.mjs    # 宿主并集 + 归档顺序，25 项
```

共 **184 项**。`service-contract-check.mjs` 通过 `test/read-shipped.mjs` **直接从 `app.asar`
读真源码**——它断言的全是本插件不拥有的代码（哪个服务发布哪个方法、可见性过滤器拿归档 id 怎么办、
会话从哪里离开宿主 store）。早期版本读的是临时目录里的解包副本，临时目录一清测试就挂，那是个和被测
代码无关的脆弱点，已消除。

每个回归套件都做过**变红验证**——把旧实现或错误实现放回去，确认它真的抓得住这个 bug，而不是碰巧通过：

| 套件 | 现在 | 退回错误实现 |
|---|---|---|
| `host-catalog-union-check.mjs`（不做归档优先） | 25/25 | 22/25 |
| `settle-check.mjs`（客户端退回 unarchiveSession） | 17/17 | 15/17 |
| `service-contract-check.mjs`（同上） | 29/29 | 27/29 |
| `host-selftest.mjs`（去掉 subagent 防线） | 27/27 | 24/27 |
| `settle-check.mjs`（只按目录成员资格判成功） | 17/17 | 16/17 |
| `catalog-refresh-check.mjs`（旧机制） | 10/10 | 6/10 |
| `client-selftest.mjs`（通知不弹） | 40/40 | 37/40 |
| `host-catalog-union-check.mjs`（`isLive` 只查 agents） | 25/25 | 24/25 |

两行值得单独说：

- **`isLive` 必须同时查 `ctx.sessions` 和 `ctx.agents`**。只查 agent 会漏掉「挂在 store 里但
  没有 agent」的会话，于是宿主会报 `wasLive: false`，界面就会承诺一个永远不会发生的移除。
- **`settle` 必须按可见性判断成功**。只看目录成员资格会让每个活着的宿主会话都被误报为失败。

`host-catalog-union-check.mjs` 里那条 `KNOWN LIMIT` 用例**预期通过**：它断言的正是那个改不掉的
限制本身（宿主还持有时，目录仍会列出该会话）——把「我们做不到什么」写成测试，比让它悄悄不存在要好。
**但界面已经不受它影响**，因为归档过滤器把行隐藏了。

`e2e-real-home.mjs` 会**在真实 harness home 里**创建一个专门发明的会话 id（不可能与真实会话冲突），
删除它，并断言其余全部真实会话目录、缓存文件与 `workspace.json` **逐字节不变**。

## 规划

本插件的决策过程（含被否决的备选与未决问题）见 `.scratch/dsh-purge/map.md`；
术语定义见 `GLOSSARY.md`。
