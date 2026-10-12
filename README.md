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

### 修复：把会话从宿主内存里驱逐出去

侧边栏的**每一个视图都渲染同一个目录**（`list.ids`），只是按归档集合过滤
（`dsh-client-ui-workspace/lib/client.js:357-367`）：

```js
function sessionVisible(session, current, archived, archivedFilter) {
  if (session.origin === "subagent") return false
  if (session.blank && session.id !== current) return false
  switch (archivedFilter) {
    case "default": return !archived.has(session.id)   // 已归档 → 不渲染
    case "show":    return true
    case "only":    return  archived.has(session.id)   // 已归档 → 渲染！
  }
}
```

**归档不是隐藏，是换一个位置显示。** 同一个 id 不可能同时满足 `default`（要 `!archived`）和
`only`（要 `archived`），所以**归档成员资格救不了这一行**——它只是把行搬进「已归档」分区。
这正是你看到的两个症状：点删除，行跑到归档里；去归档里再删，行还在原地。

**行要同时从两个视图消失，唯一的条件是它离开目录本身。**

而目录是「磁盘 ∪ 内存」的并集（`dsh-session-query/lib/index.js:95-116`
`SessionCorpus.listSessions()`），内存那一轮跑在后面并按 id 覆盖：

```js
for (const header of persisted) records.set(header.id, { ... })   // 磁盘
for (const session of this._ctx.sessions.list()) {                 // 宿主内存
    records.set(session.id, { header, live: true, ... })          // 后写覆盖，按 id 赢
}
```

所以只删文件不够：会话还活着，每次拉取都会被重新列出。**必须让它离开 `SessionStore`。**

`SessionStore` 上有两个公开方法（服务目录没列，但没有 `#` 私有标记），而且它们就是 harness
自己的移除路径：

```js
liveEntryFor(session) {                       // 取出 store entry，不在就抛
  const entry = attachments.get(session)
  if (entry === void 0 || this.store.get(entry.id) !== entry) throw ...
  return entry
}
detachEntered(entry) {
  if (this.store.get(entry.id) !== entry) return
  this.store.delete(entry.id)                 // ← 全代码库唯一的移除点
  attachments.delete(entry.session)
  if (entry.announced) this.emitDisposed(entry)   // ← 自动发出 session/disposed
}
```

所以：`ctx.sessions.get(id)` → `liveEntryFor` → `detachEntered`。三行就完成驱逐，而且
`emitDisposed` 会自动走宿主原本那条 `session/disposed` → `api-session/removed` 链路，
浏览器因此通过**harness 自己的通路**被告知，而不是靠插件手搓事件。

### 顺序：先驱逐，再删文件

`detachEntered` 会发出 `session/disposed`，而销毁时的 flush 可能**把日志目录重新写回来**。
所以流程是：

**flush → 驱逐 → 删日志与缓存 → 释放注册表引用**

`evictFromLiveStore()` 在驱逐前先调 `store.flush(session)`，把会话缓冲的内容落盘，
之后删掉的文件才不会被写回。

### 归档成员资格必须释放

既然归档只是"换个分区显示"，把 id 留在归档集合里就会在**归档视图**里永远留一行。所以
`unarchiveSession` 和 `unpinSession` **都要调用**（`releaseRegistryReferences`）。

上一版恰好反着做：它**保留**归档成员资格并把它当成隐藏手段，于是行在归档视图里活着——
这就是"点击删除归档也没用"。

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

### 三个曾经被写错、现已纠正的结论

1. ❌「客户端的**常驻引用**把行复活了」——**错**。`projectList()`（client.js:3543-3546）只为
   `subagentAddress(id) !== undefined` 的**子代理**行重新注入；`ids` 只由 `items` 构成。
2. ❌「刷新救不回这一行」——**错**。`mergeOrderedBaseline`（client.js:556-580）只保留新基线里
   存在的 id，**拉取不可能复活**任何行。
3. ❌「**先归档**就能让行消失」——**错**，而且这是我自己上一版引入的回归。归档视图用的是
   `case "only"`，归档的行在那里**照样渲染**。归档是搬家，不是删除。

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

**归档成员资格同样必须释放。** 它不是隐藏手段（归档视图照样渲染），留着只会让行在「已归档」分区
里永远存在。宿主侧现在调 `unarchiveSession` + `unpinSession`。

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
- **驱逐宿主内存里的会话**：删除前先 `flush`，再经 `SessionStore.liveEntryFor` +
  `detachEntered` 把会话移出宿主内存。`detachEntered` 是全代码库唯一的 `store.delete` 点，并会
  自动发出 `session/disposed`，所以浏览器是通过 harness 自己的通路被告知的。不驱逐的话，目录并集
  （磁盘 ∪ 内存）会一直把行列回来。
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
test/               十个离线自测 + 一个对真实 home 的 e2e
.scratch/           wayfinder 地图与决策工单
```

客户端半是**纯 JavaScript、无需构建**：宿主直接原样把 `client.js` 发给浏览器。它不 import 任何
Harness 客户端包——菜单行与弹窗的标记与 CSS 是从官方 primitives 复刻的，类名改到 `dshpurge-` 前缀，
颜色只用主题令牌。

## 测试

```powershell
node test/guard-check.mjs                 # 自测护栏本身，9 项
node test/host-selftest.mjs               # 假 DSH_HOME，32 项
node test/client-selftest.mjs             # 桩 React 驱动，40 项
node test/path-resolution-check.mjs       # 对真实磁盘验证路径推导，10 项
node test/e2e-real-home.mjs               # 对真实 home 跑真代码，19 项
node test/service-contract-check.mjs      # 对 asar 里的真源校验契约，33 项
node test/settle-check.mjs                # 删除后收尾逻辑的回归测试，16 项
node test/catalog-refresh-check.mjs       # 目录并集机制与收尾契约，10 项
node test/host-catalog-union-check.mjs    # 宿主并集 + 驱逐顺序，30 项
node test/delete-visibility-check.mjs     # 两个视图的可见性规则，14 项
```

共 **213 项**。`service-contract-check.mjs` 通过 `test/read-shipped.mjs` **直接从 `app.asar`
读真源码**——它断言的全是本插件不拥有的代码（哪个服务发布哪个方法、可见性过滤器拿归档 id 怎么办、
会话从哪里离开宿主 store）。早期版本读的是临时目录里的解包副本，临时目录一清测试就挂，那是个和被测
代码无关的脆弱点，已消除。

每个回归套件都做过**变红验证**——把旧实现或错误实现放回去，确认它真的抓得住这个 bug，而不是碰巧通过：

| 套件 | 现在 | 退回错误实现 |
|---|---|---|
| `host-catalog-union-check.mjs`（不驱逐） | 30/30 | 20/30 |
| `host-selftest.mjs`（不驱逐） | 32/32 | 27/32 |
| `e2e-real-home.mjs`（不驱逐） | 19/19 | 16/19 |
| `service-contract-check.mjs`（改回先归档） | 33/33 | 32/33 |
| `host-selftest.mjs`（保留归档成员资格） | 32/32 | 30/32 |
| `e2e-real-home.mjs`（保留归档成员资格） | 19/19 | 18/19 |
| `delete-visibility-check.mjs`（客户端又去归档） | 14/14 | 12/14 |
| `settle-check.mjs`（无条件报成功） | 16/16 | 10/16 |
| `host-selftest.mjs`（去掉 subagent 防线） | 32/32 | 29/32 |
| `host-catalog-union-check.mjs`（`isLive` 只查 agents） | 30/30 | 29/30 |
| `catalog-refresh-check.mjs`（旧机制） | 10/10 | 6/10 |
| `client-selftest.mjs`（通知不弹） | 40/40 | 37/40 |

三行值得单独说：

- **必须驱逐，不能靠归档。** 归档视图用的是 `case "only"`，归档的行在那里照样渲染——归档是搬家，
  不是删除。这是本插件上一版的真实回归，也是用户报告的「点击删除会归档」。去掉驱逐后
  `host-catalog-union-check` 从 30/30 掉到 20/30。
- **`isLive` 必须同时查 `ctx.sessions` 和 `ctx.agents`**。只查 agent 会漏掉「挂在 store 里但
  没有 agent」的会话，于是宿主会报 `wasLive: false`。
- **`settle` 必须按目录成员资格判断成功**。驱逐之后 id 就该离开目录；如果它没离开，界面必须
  如实报告失败，而不是假装删掉了（无条件报成功会让 `settle-check` 掉到 10/16）。

`delete-visibility-check.mjs` 的 CONTROL D 从**结构上**证明归档救不了这一行：同一个 id 不可能
同时满足 `default`（要 `!archived`）与 `only`（要 `archived`）。

`e2e-real-home.mjs` 会**在真实 harness home 里**创建一个专门发明的会话 id（不可能与真实会话冲突），
删除它，并断言其余全部真实会话目录、缓存文件与 `workspace.json` **逐字节不变**。

`e2e-real-home.mjs` 会**在真实 harness home 里**创建一个专门发明的会话 id（不可能与真实会话冲突），
删除它，并断言其余全部真实会话目录、缓存文件与 `workspace.json` **逐字节不变**。

## 规划

本插件的决策过程（含被否决的备选与未决问题）见 `.scratch/dsh-purge/map.md`；
术语定义见 `GLOSSARY.md`。
