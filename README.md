# dsh-session-hub

一个 DeepSeek Harness（DSH）插件：**会话管理中枢**。当前两项能力：**永久删除会话**，以及
**按最近活动排侧边栏的工作区**（见「工作区排序」）。

- 会话行 → 菜单最下方（`order: 500`，在官方 `archive` 400 之后）新增「删除会话」
- 点击后弹出二次确认弹窗，确认后日志目录、投影缓存与回退快照被**就地销毁**
- 删除父会话时，其子代理子会话被**级联**一起销毁（仍在运行的子会话被跳过，稍后可单独删）
- 删除范围于 2026-10-25 扩到第三个产物：dsh-rewind-plugin 的回退快照（见「快照删除的契约依据」）

删除是**不可恢复的**：`rm -rf`，字节直接消失。确认弹窗的文案就是这么写的（「将被彻底清除，无法恢
复」）——这句话在过去几个版本里曾经与行为不一致（那时是移进回收站），现在一致了。

> **回收站端点仍然保留，但不再被删除写入，也没有界面入口。** 宿主侧的 `restore` / `purgeTrash` /
> `emptyTrash` / `cleanTrash` 与 `list` 里的 `trash` 字段都还在，它们操作 `<DSH_HOME>\.dsh-session-hub-trash\`
> 里由 `meta.json` 描述的条目；只是现在的删除**不放东西进去**。保留它们是为了将来想接回「可恢复」
> 形态时能直接接上。历史上确实有真人在界面里用过移动形态，那些存量条目（8 条，26 MB）已按用户
> 同意清空（见「一份已清除的历史残留」）。

## 为什么需要插件来做文件系统删除

DSH **没有任何删除会话的 API**。`sessionController`、`sessionPersistence`、`sessionQuery`、
`workspaceRegistry` 都只有 archive / unarchive / pin / rename / fork。持久化后端自己的 README
写得很直白：

> **Nothing deletes session files** — logs accumulate under `root` until removed externally;
> the seam has no deletion API.

所以「真的删除」只能由插件自己做，而且必须做全——一个会话不止一个文件。

## 删除到底动了什么

`destroySession()` 把三个物理产物**就地销毁**：

| 产物 | 路径 | 处置 |
|---|---|---|
| 会话目录 | `<DSH_HOME>\sessions\--<project-key>--\<encoded-id>\` | `rm -rf` |
| 投影缓存 | `<DSH_HOME>\storages\session_projcache\sessions\<id>.json` | `rm` |
| 回退快照 | `<DSH_HOME>\rewind-snapshots\<id>\` | `rm -rf`（仅当存在） |

第三个来自 **dsh-rewind-plugin**（对话回退插件）：它在「回退对话和文件」时把被改写的工作区文件
备份成按会话一人一份的目录。它**不属于宿主**，但它的目录与会话同生共死——会话没了，快照就是
打不开的纯占盘（实测曾积到 245 MB，其中 205 MB 属于已删会话）。删除因此连它一起清：目录名就是
会话 id 经 rewind 插件自己的 `safeSessionId` 转义后的结果，而本插件的 `isSessionId` 只放行同一
字符类，所以原名即目录名。快照的去重引用是**会话内相对**的（rewind 插件源码原话：没有跨会话
悬空可言），整目录删除正是它自己 `clearSession` 的做法。没装 rewind 插件时目录不存在，
`removeIfPresent` 如实返回 false，删除照常成功——**不按插件版本探测，只按存在性**。

先定位（`findSessionDirs()` 扫过所有 project 目录，不硬编码 project key），再逐个
`removeIfPresent()`（`rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 })`）。

同时释放注册表引用：`unarchiveSession` + `unpinSession` + 对每个工作区 `detachSession`。

**不碰** `attachments\`（内容寻址、无引用计数、可能被别的会话共享）。

### 为什么会「感觉没删干净」——以及它曾经是真的

2026-10 的一个真实发现：用户觉得删除只是「让行不显示了」，查磁盘后发现**会话日志与缓存确实删
干净了**（41 个目录与 41 个缓存一一对应，无孤儿），真正的泄漏在 `rewind-snapshots\`——245 MB
里有 205 MB 属于 11 个早已删除的会话。这不是「隐藏代替删除」，是删除范围当时没盖住第三个产物；
上表第三行就是修法。存量孤儿快照已按用户确认一次清掉（238 MB → 40 MB，只剩活会话的）。

### 删除后还要复查一次（缓存复活竞态）

`detachEntered` 发出 `session/disposed`，而投影缓存服务对它的回答是一次**异步** flush：在真实机器上
实测，那次 flush 在我们 `rm` **之后 84 ms** 又把缓存文件写回了原路径。所以只做到上面的 `rm`，每删
一个**活着的**会话就会在磁盘上留下一个永远没人认领的孤儿缓存。

现在的流程是 **flush → 驱逐 → 删除 → 等一个宽限窗口 → 复查并再删一次**，复查结果如实回应在
`revived` / `revivedDirs` / `revivedCache` 三个字段里。宽限窗口默认 300 ms，只在**真的驱逐过**会话时
才付这个等待（冷会话不可能复活，不付）。

复查有**两处**，不止主路径：幂等分支（要删的文件早已不在、第二次点击的那条陈旧行）同样先驱逐，
同样会招来那次迟到的 flush，所以它同样要等窗口并复查——而且**复查的不止缓存**：目录扫描发生在
驱逐之前，一个 dispose 监听器可以在那之后重新写回一个日志目录，`dirs.length === 0` 的判断看不见
它，所以幂等复查要重新扫描、把目录和缓存一起清掉。这是 2026-10 审计修掉的第二个真 bug：
修之前，删掉一个会话再清理它的陈旧行——一个最常见的操作顺序——本身就会留下孤儿缓存（第二轮
审计又补上了目录这一半：只清缓存会留一个空目录）。

**这是治标，不是治本。** 竞态窗口还在：flush 若晚于复查落地，孤儿仍然回来。治本要在宿主那个
`session/disposed` 监听器里做（写完 dispose 之后的缓存本身就是错的），但那不属于本插件。
`host-selftest` 用一个会真的迟到的假 flush（第 40 ms 写回，窗口 120 ms）钉住了这两条路径。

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

`detachEntered` 会发出 `session/disposed`，而销毁时的 flush 可能**把日志目录与缓存在原路径重新写回
来**。所以流程是：

**flush → 驱逐 → 删除日志与缓存 → 复查 → 释放注册表引用**

`evictFromLiveStore()` 在驱逐前先调 `store.flush(session)`，把会话缓冲的内容落盘，之后删掉的文件才不
会被写回。如果顺序反了，`rm` 之后原路径会被 dispose 时的 flush 重新创建成一个**空洞的目录**——症状是
行消失了但磁盘上多出一个空会话目录。这条顺序对永久删除比对移动更重要：移动至少把字节留在了回收站，
删除一个被复活的目录就是**纯残留**。即便如此，异步的投影缓存 flush 仍然可能晚于我们的 `rm`，所以有
上一节那个复查（见「删除后还要复查一次」）。

### 归档成员资格必须释放

既然归档只是"换个分区显示"，把 id 留在归档集合里就会在**归档视图**里永远留一行。所以
`unarchiveSession` 和 `unpinSession` **都要调用**（`releaseRegistryReferences`）。

上一版恰好反着做：它**保留**归档成员资格并把它当成隐藏手段，于是行在归档视图里活着——
这就是"点击删除归档也没用"。

### 子代理：行菜单拒绝，级联清理

这两件事不矛盾，是两件不同的事。

**行菜单硬拒绝。** 侧边栏对 `origin === "subagent"` 的行**永不渲染**（上面 `sessionVisible` 第一行），
所以本插件的菜单行不可能出现在它们上面。但**路由是直接可达的**，只在 UI 里做的防线不算防线。

better-sidebar 的每个侧边对话（Side Chat）线程都是 `origin: 'subagent'` 的持久化子会话
（`dsh-better-sidebar/src/sidechat-routes.ts:309-313`：`origin: 'subagent'` + `parentSession` +
标题前缀 `Side: `）。单独删掉它会让那个侧边标签页变成**永远打不开的孤儿**。

所以宿主端**硬拒绝**从 `.delete` 路由直接删这类会话，返回 `409 subagent-session` 并带上父会话 id。
判定读的是会话 header（先查 `ctx.sessions.get(id).header`，回退到 `ctx.sessionPersistence.list()` 的
`{ header, revision, sizeBytes }` 快照）。**只在读到明确的 `origin === 'subagent'` 时才拒绝**——
header 读不出来时照常删除，存储故障绝不会变成误拦。

**父会话删除时级联带上子会话。** 这是 B6 那个真实缺口：`listDescendants` 由父日志的
`subagentCatalog` 投影驱动，**看不见**父会话已经不在的那些孤儿，而只读探针在真实 home 里数出
12 个 subagent 会话中有 **11 个已经是孤儿**——父会话早就没了，子会话还占着盘。

所以 `purgeSession()` 在**驱逐之前**收集 descendants（父一旦离开 store，内存投影就没了，部分列表
只会把子会话丢在盘上），回退到对持久化 header 图做**有界 BFS**（`origin === 'subagent' &&
parentSession ∈ 已见集合`，上限 8 轮 / 512 个）——这是唯一能看见孤儿的视角。然后每个子会话走同一个
`destroySession()`；**单个子会话失败只记录，父会话的删除照常完成**。级联结果在 `cascaded` 数组里，
每项是 `{ sessionId, removed, removedDirs }` 或 `{ sessionId, removed: false, reason }`。

**级联的子会话也过运行闸**（2026-10 审计补的）：父会话不运行、但某个子会话还在跑时，那个子会话
被跳过（`cascaded` 里记 `removed: false`，reason 是「仍在运行」）而不是被 `rm`——销毁运行中代理的
日志会撕裂它的写入。父会话照常删除；子会话停下来之后可以单独再删。

**子代理行在界面上仍然看不见。** 侧边栏不渲染子代理行，所以那些行在 UI 里根本无从清理。历史上
批量管理弹窗里的列表走宿主 API，孤儿行还带「孤儿」徽章，能勾选清理；那个入口回退之后，孤儿只剩
删除父会话时的级联能带走。**2026-10-26 起另有一条兜底**：管理端点新增 `listOrphans`（列出父已
不在的全部存盘子代理会话）与 `sweepOrphans`（把同一批孤儿用与行删除完全相同的引擎销毁，支持
`dryRun: true` 预览）。判定与 `list` 的 `orphan` 字段同源（父 id 不在持久化 id 集合里，且只有
`origin === 'subagent'` 且父 id 明确才算——父还在的子代理不是孤儿），两个视图永远不会对「什么
算孤儿」产生分歧；存储读不出来时按「无孤儿」处理，故障不会变成误删。真实磁盘上积的 11 个孤儿
（6 MB，前级联时代的遗留）已用同口径手工清掉。

### 三个曾经被写错、现已纠正的结论

1. ❌「客户端的**常驻引用**把行复活了」——**错**。`projectList()`（client.js:3543-3546）只为
   `subagentAddress(id) !== undefined` 的**子代理**行重新注入；`ids` 只由 `items` 构成。
2. ❌「刷新救不回这一行」——**错**。`mergeOrderedBaseline`（client.js:556-580）只保留新基线里
   存在的 id，**拉取不可能复活**任何行。
3. ❌「**先归档**就能让行消失」——**错**，而且这是我自己上一版引入的回归。归档视图用的是
   `case "only"`，归档的行在那里**照样渲染**。归档是搬家，不是删除。

### 顺带修好的三个坑

1. **绝不能调用 `uiWorkspace.startSession()` 来「离开」被删的会话。** 它的官方契约是
   *"Start a New Session flow and navigate to its Session"* —— 它就是 Ctrl+N 的「新会话」动作，
   实现链路是 `startSession → openWorkspace → connectWorkspace → reuseOrCreateBlank →
   sessions.create()`。用它收尾会让「删掉一行」变成「凭空多出一个空白会话」。
   现在的做法是跳到**另一个已存在的会话**（优先同一工作目录，且从不选已归档的），目录里没有别的
   行时可以用已存在的空白会话兜底；绝不会新建。
2. **必须主动通知浏览器。** 客户端删除一行只有一条路径：`api-session/removed` 转发
   （session-controller client.js:3618 → `handleSessionRemoved` → `remove` 变更）。驱逐确实会
   经 `detachEntered` → `emitDisposed` → `session/disposed` 走到同一条链路，但**只在
   `entry.announced === true` 时才发**（`if (entry.announced) this.emitDisposed(entry)`），而且
   幂等分支（文件早已不在）根本不驱逐。所以 `destroySession` 的两个返回分支都**无条件**再发一次
   `ctx.emit('api-session/removed', sessionId)`：这是补齐 `announced === false` 那一类会话，而不是
   重复劳动。
   注意这一步**必要但不充分**——宿主只要还持有该会话，下一次拉取就会把它加回来。
3. **必须解除工作区成员资格。** `workspaceRegistry` 的 `sessionIds` getter 会按 header 索引过滤，
   但那个索引 `sessionPaths` 是**启动时**从 `listStoredHeaders()` 建的，运行期只增不减；
   `reportFilteredCandidates()` 对这种残留 id 只打一条警告、**从不修剪**。宿主现在会调用
   `detachSession`。

**归档成员资格同样必须释放。** 它不是隐藏手段（归档视图照样渲染），留着只会让行在「已归档」分区
里永远存在。宿主侧现在调 `unarchiveSession` + `unpinSession`。

## 安全设计

- **不可恢复，界面上唯一的安全网是确认弹窗**：删除 = `rm -rf` 会话目录 + `rm` 投影缓存 +
  `rm -rf` 回退快照目录（若存在）。没有撤销，没有回收站落点。行菜单上那一项在 `shell.overlay`
  里打开一个确认弹窗（带会话标题），用户点「确认删除」才会发出请求。因此**文案与行为必须一致**：
  弹窗写「将被彻底清除，无法恢复」，宿主就真的销毁。
  历史上这两者曾经不一致（宿主移进回收站，文案说永久删除），现在这条由变红锚点
  「回退成先移进回收站」钉住。
- **拒绝子代理会话**（含每个侧边对话 Side Chat 线程）：宿主端硬拒绝，返回 `409 subagent-session`
  并带上父会话 id。侧边栏对 `origin === "subagent"` 的行永不渲染，所以菜单到不了它们上面；但路由
  可达，**只在 UI 里做的防线不算防线**。单独删掉一个侧边对话会让 better-sidebar 的标签页变成永远
  打不开的孤儿。判定只在读到**明确**的 `origin === 'subagent'` 时才拒绝——header 读不出来时照常
  删除，存储故障不会变成误拦。
  （**父会话**删除时会级联销毁它自己的子会话，见上文「子代理」一节；那条路径不经过这个拒绝。）
- **拒绝运行中的会话**：用 harness 自己的准入水闸 `workspace/session-activity` 判定（运行中的回合、
  后台任务、子代理、定时提醒），回退到 `agents.get(id).status === 'running'`。删运行中的会话会让
  下一个写入批次**静默复活**日志，因此硬拒绝并返回 409。永久删除之下这条尤其重要：复活出来的是一
  个字节已经没了的空会话。
- **驱逐宿主内存里的会话**：删除前先 `flush`，再经 `SessionStore.liveEntryFor` +
  `detachEntered` 把会话移出宿主内存。`detachEntered` 是全代码库唯一的 `store.delete` 点，并会
  自动发出 `session/disposed`，所以浏览器是通过 harness 自己的通路被告知的。不驱逐的话，目录并集
  （磁盘 ∪ 内存）会一直把行列回来。**这两个方法不在 cordis 服务目录里**，所以 `evictFromLiveStore`
  检测不到就如实返回 `{ evicted: false, reason: 'no-eviction-api' }`，界面据此改口（见下）。
- **不暴露未鉴权端点**：路由走 `connection.fetch.register`，位于 Connection 的 `/api` 之内，
  Host/Origin 栅栏与浏览器会话 cookie 在处理器运行前就已应用；插件从不接触 token。
  （裸 `webServer.register` 在 DSH 里**没有**任何鉴权，破坏性操作绝不能用它。）
- **路径穿越防护**：`sessionId` 先经白名单校验，再按持久化后端自己的 `encodeSegment` 转义；保留下来
  的回收站端点里，条目 id 也必须落在 `trashRoot()` 之下才允许操作。这道栅栏**不能只靠
  `isSessionId`**：它的字符类 `^[A-Za-z0-9._-]+$` 接受点，于是 `'..'` 与 `'.'` 都能通过，拼到回收站
  根上就会塌回 `<DSH_HOME>` 本身——那就是对真个 harness home 的递归删除。所以 `trashEntryFor` 自己
  再查一次前缀包含关系，而且**必须查在这里**：`restore` 与 `purgeTrash` 都从这个门口解析 id。测试钉
  的是 `'..'` 与 `'.'`（`'../../evil'` 在 `isSessionId` 就被挡下，断言它其实测的是另一道闸）。
  **这道栅栏是回退时被刻意保住的东西**：回退 `client.js` 到移动形态之前时，`index.js` 没有跟着回退，
  就是因为回退它会把这道栅栏一起丢掉。
- **标签/备注/优先级不写进会话日志**：它们存在 `<DSH_HOME>\.dsh-session-hub\state.json`。写进日志会让
  模型在下一轮读到，从而改变对话本身的含义——那是 UI 状态，不是对话内容。
- **宿主端点比界面多**：`deleteMany` / `annotate` / `settings` / `cleanTrash` / `restore` /
  `purgeTrash` / `emptyTrash` 与 `list` 的 `trash` 字段**都还活着，但没有任何界面调用方**——上一版的
  「会话管理」设置页与后来的批量管理弹窗都被回退了。回收站那一组（`restore` / `purgeTrash` /
  `emptyTrash` / `cleanTrash` / `trash`）现在也不再有写入者：删除不往回收站放东西了。保留它们是有意
  识的——用户抱怨的一直是界面不是 API，将来接回「可恢复」形态时这些端点直接可用。测试仍然覆盖它们
  （条目由测试自己按 `meta.json` 的形状造，不再靠删除顺带产生）。
  2026-10-26 新增的 `listOrphans` / `sweepOrphans` 同属这组「有端点、无界面」的能力：界面当前
  没有入口调用它们，用 `/api/dsh-session-hub.api` 直接 POST 可用（`sweepOrphans` 记得先带
  `dryRun: true` 看一眼名单）。

## 结构

```
package.json        清单：dsh.bundle.patch + dsh.client
cordis.patch.yml    插入宿主行
index.js            宿主半：永久删除引擎 + 级联清理（含运行闸）+ 复查 + /api 路由
client.js           客户端半：一行菜单项 + 确认弹窗（869 行，plain JS，无构建步骤）
locale/{zh,en}.json 插件卡片的中文/英文标题与描述
icon.svg            插件图标
test/               十个自测套件 + 两个工具模块（guard.mjs 护栏、read-shipped.mjs 直读 asar）
.scratch/           决策工单（dsh-session-hub/、hardening/、session-management/）+ 变红验证工具（一次性探针用完即删）
```

客户端半是**纯 JavaScript、无需构建**：宿主直接原样把 `client.js` 发给浏览器。它不 import 任何
Harness 客户端包——菜单行、弹窗的标记与 CSS 都是从官方 primitives 复刻的，类名改到
`dshsessionhub-` 前缀，颜色只用 `--dsw-alias-*` 主题令牌。

界面一共两件东西，都注册在官方槽位上：会话行菜单里的一行（`sidebar.workspaces.session.menu.item`，
`dsh-session-hub.delete` order 500，排在官方 `archive` 400 之后，`replaceRisk` 是 `none`），以及
`shell.overlay` 里的确认弹窗（`dsh-session-hub.confirm`）。**弹窗必须注册在 `shell.overlay` 而不是菜单行
里面**：菜单行随菜单卸载，把弹窗挂在它下面会让弹窗在菜单关闭的同一刻消失。所以打开弹窗的请求放在
插件自己的 store 里，由菜单行的 `onSelect` 写进去，弹窗再从 store 读——请求因此比那一行活得久。

## 已回退的界面

会话行菜单里的「批量管理…」（`order: 450`）与它打开的弹窗（会话页签的批量移入、回收站页签的
恢复 / 彻底删除 / 清空）**已整体回退**，`client.js` 从 1508 行回到 869 行，只剩一行菜单项与确认
弹窗。宿主侧的 `restore` / `purgeTrash` / `emptyTrash` / `deleteMany` / `annotate` / `settings` /
`cleanTrash` 端点与 `.dsh-session-hub\state.json` **全部保留未删**——它们是可用代码，删掉宿主是更大更险
的改动。代价必须如实说出：这些端点现在**没有任何界面调用方**，而且自永久删除回归后，回收站那一组
连**写入者**都没有了。

回退同时删掉了 17 条只守这套弹窗的变红锚点（选中的清空、批量 settle、占用大小、孤儿/运行中徽章、
回收站行的恢复按钮、标题回退、副标题、全选、页签、两处确认……），因为没有对应实现可注入了。
留下的是本插件另一条独立的回归线：收尾必须查目录成员资格、必须发移除中继、`settings.section`
不得复活。

## 一个被回退取消的产品决策（为什么现在是永久删除）

删除语义在这条线上摇摆过三次，记录在这里以免第四次把它摇回去：

1. 最初的目标就是**永久删除 + 确认弹窗**（`dfac224` 之前）。
2. 用户报告「点击删除会归档，点击删除归档也没用」，修复驱逐之后语义被改成**移进回收站**
   （`b8c865f`）。当时否决永久删除的理由有两条：① 用户最初的硬需求里有「撤销」；② **没有界面的
   回收站严格劣于永久删除**——文件只进不出，是用户点名不可接受的「理论上正确但没用」。
3. 界面回退（`2b83ef8`）把回收站的界面入口删掉了，于是第 ② 条**成了现状**：说销毁不销毁、占着盘、
   还没有恢复入口。否决永久删除的前提被回退自己取消了，所以语义回到永久删除。

**代价也要如实说：这一版没有撤销。** 将来若要接回「可恢复」形态，宿主端的回收站端点与
`meta.json` 形状都还在，测试里 `seedTrashEntry` 就是它的夹具——把 `destroySession` 换回搬运、给端点
找一个入口即可，不需要重新发明。

## 数据来源的一个坑

**会话标题不在会话日志里。** 解压真实的 `session.v4.jsonl.zstd` 第一行，键只有
`type, version, id, createdAt, cwd, isSeeded, delegationDepth, agentPreset`（subagent 另有
`parentSession, origin`）。**没有 title 字段。** 标题是客户端从日志事件折出来的，只存在于
`sessions.list.byId[id].displayTitle`。确认弹窗不自己去查这张表：菜单行从 owner props 直接拿到
`displayTitle`，只用于在弹窗里告诉用户「删的是哪一条」——行本来就带着它，省掉一次按 id 关联。
**标题不再随请求发给宿主**：它曾经只是为了写回收站的 `meta.json`，而永久删除没有 manifest。

## 哪些部分没有经过真实的界面验证

必须说清楚：**写这个插件的人和跑它的机器都没有浏览器控制权。** 上面那一整套测试驱动的是
`client.js` 的**渲染描述符树**（桩 React + 桩 fetch）与宿主的**真实文件系统**，不是真实的 DSH
界面。所以下面这些是**经过测试但从未被真人点过**的：

- **菜单项的位置与文案**：`dsh-session-hub.delete`（order 500）排在官方 `archive`（400）之后，按 shell
  的排序规则应该是菜单最下面那一项；它在真实菜单里的间距、分隔线（这行带 `separatorBefore`）与
  危险色**没有人看过**。
- 弹窗的**焦点环、Escape 层级、Tab 陷阱**：有实现也有单测（`useModalLayer`），但真实浏览器里的
  手感没有人验证过。
- **工作区排序的实际观感**：排序逻辑有 25 项单测（含变红验证），但**排序真的出现在侧边栏里**这件事
  没有人看过。特别是「悬停时冻结」依赖官方的行标记 `data-row-key`，而客户端插件拿不到侧边栏的
  React 引用，只能从 `document` 上读——如果那个标记改名了，冻结会静默失效（排序退化成实时更新），
  而单测里的桩不会发现。

**已经由真实文件系统验证过的**是另一侧：`e2e-real-home.mjs` 在真实 `DSH_HOME` 里建一个发明的
会话、真的把它删掉，断言它的目录与缓存**都从磁盘上消失了**、**回收站里没有它的条目**，并逐字节
比对全部其余真实会话目录、缓存文件与 `workspace.json` 没被碰过。宿主侧的行为是实测的，客户端侧
的**呈现**不是。

如果你愿意试一次：**重启 DSH**（客户端半改动要刷新页面，宿主半改动必须重启），然后看会话行菜单
最下面那一项「删除会话」，以及点它之后弹出的确认弹窗。**注意这一版是 `rm -rf`，删下去就没有
了**——请只在专门创建的测试会话上试。任何一处不对，把看到的现象告诉我，我按根因改。

## 工作区排序（按最近活动）

侧边栏的工作区分组不再按登记顺序显示，而是按**最近活动**排。两个核实过的事实决定了它的形态。

**为什么不能照搬 WorkBuddy 的纯时间排序。** WorkBuddy 5.9.2 的排序键是「置顶 → 最近活动时间 →
原始下标」，状态只做标签和筛选、不参与排序；它能做到「进行中的任务自然置顶」，是因为它的
`lastActivityAt` 在**每轮结束时**刷新（`main/conversations.js` 的 `touchActivity()`）。DSH 没有这个
时点：会话的列表时间戳是 `max(createdAt, lastPromptAt)`，而 `lastPromptAt` **只在你亲手发消息时
推进**——宿主与投影两处都只认这一种事件（`dsh-api-session-controller/lib/index.js:3001`、
`lib/types/list.js:31`，条件都是 `type === 'user/message'` 且 `source.kind === 'user'`）。照搬纯时间
排序会得到相反的效果：你发一句话让 agent 跑半小时，那个工作区的时间戳停在你按发送的那一刻，期间你
在别的工作区打一句话就把它超过去。所以这里是四层：**刚创建的空工作区 → 有会话正在运行的工作区 →
其余按最近活动 → 空工作区**（层内保持官方原来的相对顺序，稳定排序）。

**为什么顺序不落盘。** `storages\workspace.json` 里的工作区顺序是官方的权威顺序，改它要调
`insertBefore`，而那是一次 `fsync` 加 `rename` 的整文件写、被 await、没有批处理
（`dsh-storage-json/lib/index.js:11-37`）。一个持续变化的派生顺序不该去覆盖持久状态，所以插件只改
**视图顺序**（客户端模型的 `installOrder`）：不写盘，官方拖放仍作用在那份持久数组上，只是它的效果
会被下一次重排盖掉——这就是「替代手动拖放」的实际含义。宿主每次推流基线或确认重排都会重置视图
顺序，所以插件每次收到通知都重新安装一次，而不是装一次。

三条边界：

- **只有默认视图可见的会话参与排序。** 子代理会话侧边栏从不渲染，归档会话被搬进了归档视图，两者
  都不参与——否则一个已归档的会话能让它所在的工作区继续留在最前面（见 GLOSSARY「幽灵条目」）。
- **排序不写任何时间戳**，也不碰归档集合与 pin 集合；它只是读。
- **宿主模型不再暴露 `installOrder` 时安静退回官方顺序**，只在控制台说一次。`installOrder` 是
  **内部方法、不是公开 API**，宿主升级后它可能消失——这是本功能唯一的脆弱点，代价被限制为
  「排序失效」，删除能力不受影响。

鼠标悬停在工作区/会话行上、或有菜单和弹窗打开时，排序**冻结**，免得行在你点击的瞬间移走；菜单关闭
不产生指针事件，所以冻结期间用 250 ms 的轮询收尾（只在真的有待应用的顺序时才跑）。悬停判定读的是
官方的行标记 `data-row-key`。

## 测试

```powershell
node test/guard-check.mjs                 # 自测护栏本身（含清扫的安全边界），21 项
node test/host-selftest.mjs               # 假 DSH_HOME：永久删除、级联、级联运行闸、复查、幂等 reap、快照、孤儿清扫，109 项
node test/client-selftest.mjs             # 桩 React 驱动：菜单行与确认弹窗，40 项
node test/path-resolution-check.mjs       # 对真实磁盘验证路径推导，10 项
node test/e2e-real-home.mjs               # 对真实 home 跑真代码（销毁 + 断言回收站里没有它），24 项
node test/service-contract-check.mjs      # 对 asar 里的真源校验契约，33 项
node test/settle-check.mjs                # 删除后收尾逻辑的回归测试，16 项
node test/catalog-refresh-check.mjs       # 目录并集机制与收尾契约，10 项
node test/host-catalog-union-check.mjs    # 宿主并集 + 驱逐顺序 + 缓存复活竞态，37 项
node test/delete-visibility-check.mjs     # 两个视图的可见性规则，14 项
node test/workspace-order-check.mjs       # 工作区排序：四层、稳定性、宽限、冻结、降级，25 项
```

## 快照删除的契约依据（对另一个插件的源码核实）

「删除连 `rewind-snapshots\<id>\` 一起清」不是拍脑袋，是对 dsh-rewind-plugin 0.19.0 源码逐条
核实过的：

- 目录按会话一人一份：`SnapshotStore.sessionDir(sessionId)` = `join(root, safeSessionId(id))`，
  `root` 默认 `<dsh-home>/rewind-snapshots`。
- 整目录删除正是它自己的清理原语：`clearSession()` 对有内容的目录直接
  `rm(sessionDir, { recursive: true, force: true })`。
- 跨会话无共享：`pruneStale` 的注释写明「只删整会话目录（去重引用是会话内相对的，不会产生
  跨会话悬空）」。
- 它自带的自动清理默认**关闭**（`DEFAULT_CLEANUP_CONFIG = { enabled: false, maxAgeDays: 30 }`），
  且只按「闲置天数」清，不会主动清孤儿——所以已删会话的快照会永远留着，除非删除方带走它。

共 **316 项，全绿**（`run-all.mjs` 末行 `ALL GREEN`）。`service-contract-check` 里守
`startSession` 契约的那条在 2026-10-25 曾因宿主更新（签名从 `startSession(workspaceId)` 变为
`startSession(workspaceId, options)`、`reuseOrCreateBlank` 并入 `createNamed`）失配过一轮，
正则已跟上新源码。此前一直是红的 `path-resolution-check.mjs`
现在 10/10：那个红来自一份真人删除留下的孤儿缓存，用户同意清空回收站时一并删掉了它（见下节）。

`service-contract-check.mjs` 通过 `test/read-shipped.mjs` **直接从 `app.asar`
读真源码**——它断言的全是本插件不拥有的代码（哪个服务发布哪个方法、可见性过滤器拿归档 id 怎么办、
会话从哪里离开宿主 store）。早期版本读的是临时目录里的解包副本，临时目录一清测试就挂，那是个和被测
代码无关的脆弱点，已消除。

每个回归套件都做过**变红验证**——把旧实现或错误实现放回去，确认它真的抓得住这个 bug，而不是碰巧通过。
表中的每个数字都是实测的，可以一次复现：`node .scratch/redverify-all.mjs`（33 个变异）与
`node .scratch/redverify-extra.mjs`（4 个），各自做「注入 → 跑 → 还原 → 再跑」，末行分别打印
`caught=33 missed=0` 与 `caught=4 missed=0`。判定是**每个变异单独注入**时做的；一次注入多个变异会
互相掩盖，所以不能合并跑。

`.scratch/check-anchors.mjs` 另外校验锚点本身：每个变异必须**恰好命中一次**。命中 0 次说明锚点已
随代码腐烂，命中 >1 次更危险——`String.replace` 只替第一处，变异会静静注入到别处而报告仍写「已捕获」。
当前是 `29/29 anchors match exactly once`。

**一个必须知道的坑**：这台机器上 `core.autocrlf=true`，所以 `git checkout <rev> -- <file>` 会把
LF 改成 CRLF，而锚点是用 `\n` 写的——一次回退就能让一批多行锚点**假死**，报告却说覆盖率腐烂了。
发现这类全表同时失效时，先跑 `node .scratch/fix-eol.mjs <file...>` 归一化行尾，再判断锚点是否真的死了。

**注入得分 → 还原得分**（只列真正抓到该变异的套件；同一变异下得分没变的套件不列，否则一行
`10/10 → 10/10` 会让人以为那里也有覆盖）：

| 变异（把什么放回去） | 抓到它的套件 | 注入后 | 还原后 |
|---|---|---|---|
| 不驱逐活会话，只删文件 | `host-catalog-union-check.mjs` | 24/37 | 37/37 |
| 　同上 | `host-selftest.mjs` | 94/102 | 102/102 |
| 把驱逐挪到删文件之后（顺序反了） | `host-catalog-union-check.mjs` | 27/37 | 37/37 |
| 　同上 | `host-selftest.mjs` | 96/102 | 102/102 |
| 保留归档成员资格（把归档当隐藏手段） | `host-selftest.mjs` | 100/102 | 102/102 |
| 　同上 | `host-catalog-union-check.mjs` | 36/37 | 37/37 |
| `isLive` 只查 `agents` | `host-catalog-union-check.mjs` | 36/37 | 37/37 |
| 　同上 | `host-selftest.mjs` | 101/102 | 102/102 |
| 去掉 subagent 拒绝（路由可直接删子会话） | `host-selftest.mjs` | 97/102 | 102/102 |
| 去掉回收站条目路径栅栏（路径穿越） | `host-selftest.mjs` | 101/102 | 102/102 |
| 不级联清理子代理子会话 | `host-selftest.mjs` | 93/102 | 102/102 |
| 不回退到 header 图，只看 `listDescendants` | `host-selftest.mjs` | 93/102 | 102/102 |
| 回收站放进 `sessions/` 之内 | `host-selftest.mjs` | 90/102 | 102/102 |
| 恢复时重新推导 project key（不用 manifest 原路径） | `host-selftest.mjs` | 101/102 | 102/102 |
| **删除只清目录不清缓存（磁盘泄漏）** | `host-catalog-union-check.mjs` | 34/37 | 37/37 |
| 　同上 | `host-selftest.mjs` | 99/102 | 102/102 |
| **去掉删除后的复查·主路径（孤儿缓存回来了）** | `host-selftest.mjs` | 100/102 | 102/102 |
| 　同上 | `host-catalog-union-check.mjs` | 34/37 | 37/37 |
| **去掉删除后的复查·幂等分支（第二次点击泄漏）** | `host-selftest.mjs` | 101/102 | 102/102 |
| **复查不清缓存只清目录** | `host-selftest.mjs` | 100/102 | 102/102 |
| **幂等复查不清目录（第二次点击留空目录）** | `host-selftest.mjs` | 100/102 | 102/102 |
| **级联不查子会话是否运行（销毁运行中代理的日志）** | `host-selftest.mjs` | 99/102 | 102/102 |
| **回退成先移进回收站（文案与行为又不一致）** | `host-selftest.mjs` | 99/102 | 102/102 |
| 　同上 | `e2e-real-home.mjs` | 22/23 | 23/23 |
| 批量删除遇错即中断整批 | `host-selftest.mjs` | 崩溃（4 项 FAIL） | 102/102 |
| 清空标签/备注/优先级后仍留一行状态 | `host-selftest.mjs` | 99/102 | 102/102 |
| 保留期清理忽略时间窗口 | `host-selftest.mjs` | 99/102 | 102/102 |
| 孤儿判定过度标记（凡 subagent 皆孤儿） | `host-selftest.mjs` | 101/102 | 102/102 |
| 客户端收尾又去 `archiveSession`（上一版的真实回归） | `delete-visibility-check.mjs` | 12/14 | 14/14 |
| 不看目录成员资格，无条件报成功 | `settle-check.mjs` | 10/16 | 16/16 |
| 行没消失却不给任何提示（通知不弹） | `client-selftest.mjs` | 37/40 | 40/40 |
| 设置页又回来了（复活已删页面的回归） | `client-selftest.mjs` | 崩溃（1 项 FAIL） | 40/40 |
| 改回先归档（把归档当隐藏手段） | `service-contract-check.mjs` | 32/33 | 33/33 |
| 宿主删除路径上又调 `registry.archiveSession` | `service-contract-check.mjs` | 32/33 | 33/33 |
| 收尾完全不动目录（不拉取） | `catalog-refresh-check.mjs` | 6/10 | 10/10 |
| 　同上 | `delete-visibility-check.mjs` | 12/14 | 14/14 |
| 收尾不发移除中继 | `catalog-refresh-check.mjs` | 9/10 | 10/10 |

其中「保留期清理忽略时间窗口」在改成永久删除后**曾经一度失去覆盖**——删除不再往回收站放条目，
`cleanTrash` 无从可扫。修法是让测试**自己造**条目（`host-selftest.mjs` 的 `seedTrashEntry()`），
而不是放弃这条断言。这是那次改动里最容易做错的一步。

加粗的七条是永久删除形态自带的变异。「去掉删除后的复查」是**两处独立的代码**——主删除路径和
幂等分支（文件早已不在时的第二次点击）各有一次复查——所以拆成两个变异：`String.replace` 只替
第一处，一个合并锚点会让另一处漏网而报告仍写「已捕获」。「复查不清缓存只清目录」和「幂等复查
不清目录」守的是复查本身的完整性：两处复查各自都要把缓存**和**目录清干净，少一半就漏。「级联
不查子会话是否运行」守的是本次审计修掉的真 bug：级联删除的子会话若还在运行，直接 `rm` 会撕裂
它的日志写入。

回退掉「批量管理」弹窗时，另外 17 条只守那套弹窗的变异（占用大小、孤儿/运行中徽章、回收站行的
恢复按钮、标题回退、副标题、全选、页签、两处确认……）**一并删除**，因为没有对应实现可注入了。
锚点保持在仓库里而不删，只会让 `check-anchors` 常红，把真正的腐烂淹掉。

两种**断言自己的毛病**曾经让上面几行漏网，值得单独记（这两种毛病本身比任何一个 bug 都更该记住）。
下面两条的例子都属于已回退的弹窗代码，但教训适用于任何仍在写的断言：

- **只断言「控件在」而不断言「行为发生」**。这一条在删除设置页时又犯了一次：`row subtitle` 断言原先
  写的是 `text.includes('C:/work')`，而 `text` 是整棵渲染树的 JSON——它同时也含未渲染的行对象本身，
  而后对象里就带着 `cwd`，所以**即使副标题一行都不渲染，断言照样全绿**。修法是按
  `className === 'dshsessionhub-row-sub'` 取出**已渲染的节点**再断言（标题回退那条同理）。
- **断言的对象恰好也是变异会保留的对象**。孤儿徽章原先只被断言「出现了」，而弹窗夹具里唯一的子代理
  行恰好就是孤儿，于是「凡 subagent 皆孤儿」也一样过。修法是加一个**父仍在的子代理**作对照
  （`client-selftest.mjs` 夹具里的 `session-child`，父是 `session-test`）。

- **数量相等不等于一一对应**。这一条是刚刚在 `path-resolution-check.mjs` 上真遇到的：它原来断言
  `cacheFiles.length === dirsExpected`，而磁盘上同时存在**一个孤儿缓存**（会话目录已销毁，缓存被宿主
  的异步 dispose flush 写回原路径）和**一个幻影目录**（red-verify 变异把合成会话改名成 `.bak` 后泄漏
  在真实 home 里），两者**恰好抵消**，于是那条确实有缺陷的机器上报出 `23 vs 23` 全绿。改成集合比较
  （`CACHE WITHOUT DIR`）后它立刻红了并点名了肇事者。计数断言把两类相反的错误抹平，是比漏测更糟的
  东西——它会主动掩盖缺陷。同一个泄漏的根治在 `test/guard.mjs` 的 `sweepSyntheticResidue`：按合成标记
  清扫，而不是只删测试自己种下的那几个精确路径。

还有一条**必须诚实说明**：`path-resolution-check.mjs` 对「回收站放进 `sessions/`」这个变异**不敏感**。
它检查的是真实磁盘上路径推导的对错，不检查回收站放在哪。而且自从删除改为就地销毁，**没有任何东西
再把会话放进回收站**，所以 `e2e-real-home` 对这个变异也不再敏感（实测 23/23）；回收站布局现在只影响
保留下来的回收站端点，由 `host-selftest` 单独守（注入后 90/102）。

### 一份已清除的历史残留（曾经唯一一个红）

`path-resolution-check.mjs` 一度在这台机器上是 **9/10**，断言 `no projection cache outlives its
session directory`（点名 `CACHE WITHOUT DIR: ["session-60c9e168-..."]`）。根因不在本插件，但由
**旧版**本插件触发：

- **证据**：会话 `session-60c9e168-566b-4662-960b-a72af98cd6d2` 的目录已在回收站里
  （`meta.json.trashedAt = 1791860999644`，即 2026-10-13T03:09:59.644Z），但它的投影缓存
  `storages\session_projcache\sessions\session-60c9e168-....json`（2 726 258 B）的 mtime 是
  **03:09:59.728Z——搬运之后 84ms 被重新写出**。
- **机制**：`dsh-session-projection-cache/lib/index.js:316-320` 监听 `session/disposed` 后调
  `flushSoft(session, "detach")`，而 `flushSoft`(:331) → `write`(:266) → `put`(:270) 是异步的。
  本插件在搬运**之前**驱逐（顺序是对的），驱逐触发的 disposed 监听器于是**来得及在缓存被搬走之后
  把它又写回原路径**。所以旧版每删一个**活着的**会话，就在磁盘上留一份孤儿缓存（本例 2.7 MB）。
- **已经治标（本次改动）**：`destroySession` 在删除之后等一个宽限窗口再复查并删掉复活的缓存，
  见「删除后还要复查一次」一节。**新删除不再增加残留。**
- **历史那份残留已清除**：用户同意清空回收站后，8 条存量条目（26 MB）被删除，那份孤儿缓存
  （2.7 MB）也被删掉——注意它在 `storages\session_projcache\sessions\` 的**原路径**上，**不在回收站
  目录下**，所以清空回收站本身治不了它，必须单独删这个文件。这条红因此从 9/10 变 10/10，全套第一次
  `ALL GREEN`。
- **仍然没有治本**：竞态窗口本身还在宿主那一侧（写完 dispose 之后的缓存就是错的），但不属于本
  插件能改的范围。若宿主把窗口拉得比 300 ms 还长，孤儿会回来。

三行值得单独说：

- **必须驱逐，不能靠归档。** 归档视图用的是 `case "only"`，归档的行在那里照样渲染——归档是搬家，
  不是删除。这是本插件上一版的真实回归，也是用户报告的「点击删除会归档」。去掉驱逐后
  `host-catalog-union-check` 从 37/37 掉到 24/37。
- **`isLive` 必须同时查 `ctx.sessions` 和 `ctx.agents`**。只查 agent 会漏掉「挂在 store 里但
  没有 agent」的会话，于是宿主会报 `wasLive: false`。
- **`settle` 必须按目录成员资格判断成功**。驱逐之后 id 就该离开目录；如果它没离开，界面必须
  如实报告失败，而不是假装删掉了（无条件报成功会让 `settle-check` 掉到 10/16）。

`delete-visibility-check.mjs` 的 CONTROL D 从**结构上**证明归档救不了这一行：同一个 id 不可能
同时满足 `default`（要 `!archived`）与 `only`（要 `archived`）。

`e2e-real-home.mjs` 会**在真实 harness home 里**创建一个专门发明的会话 id（不可能与真实会话冲突），
真的把它销毁，断言它的目录与缓存都从磁盘消失、回收站里没有它的条目，并逐字节比对其余全部真实会话
目录、缓存文件与 `workspace.json` **不变**。

## 与同类插件的对比

注册表里有四千多个插件，做「会话删除」的主要是这三家。下面的内容来自**直读它们仓库里的源码**
（`raw.githubusercontent.com`）与各自的 registry 页，**否定结论一律用穷尽 grep 建立**，不靠 README
没写就当成没有；确实无法建立的格子写 `unverified`。

| | dsh-session-hub（本插件） | lsz-asd/dsh-plugin-session-delete | hkkz9522/dsh-session-manager | dream12347/dsh-session-manager |
|---|---|---|---|---|
| 版本 / star | 本地开发中 | v0.3.1 / 40–41★ | v0.6.3 / 41★ | v0.2.2 / 73★ |
| 删除语义 | **永久删除**（就地 `rm -rf`，不可恢复） | 永久 `rm -rf` | 永久 `rm` | `rename` 进回收站（有 `TRASH_LIMIT = 10`，最旧自动清除） |
| 撤销 | **无**（回收站端点保留但删除不再写入，也没有界面） | **无** | **无** | 有（限 10 条） |
| 批量删除 | 有（串行、逐条报错、失败不中断整批）**无界面** | **无**（只支持单会话） | 有（id 去重、上限 200、逐条 success/skipped/failed） | 有 |
| 占用大小 | **有**（`sizeBytes` 在宿主 `list` API 里；弹窗已回退，现在无界面显示） | **无** | **无**（host/client 都没有 `sizeBytes`） | **无** |
| 搜索 | **无界面**（宿主有 `annotate`/`list` API，但上一版的设置页被删了） | **无** | 有（标题/id/备注/标签，**从不读聊天记录**） | **无**（130KB client 里 `search` 零命中） |
| 标签 / 备注 / 优先级 | **无界面**（宿主 API 与 `state.json` 都还在，只是没有入口了） | **无** | 有（标签≤20×32 字、备注 2000 字、优先级 1–5、收藏、稍后复审） | **无** |
| 孤儿 subagent 清理 | **级联 + 宿主可见**（`listDescendants` 回退到 header 图 BFS；弹窗回退后无 UI 列表） | **无**（零 `subagent`/`origin`/`parentSession` 引用） | **主动排除**（列表过滤 `origin !== 'subagent'`，删除 `subagent-skip`）→ 孤儿永远清不掉 | 可逐个清理孤儿，**不级联** |
| 投影缓存处理 | **一起销毁**，且**删除后复查并再删一次复活的缓存**（宿主异步 dispose flush 的竞态） | 不涉及 | 不涉及 | **无**（grep `projcache`/`projection` 只剩一句 type-only 注释） |
| 界面位置 | 会话行菜单**一行**（slot，order 500）：删除会话；批量管理弹窗已回退 | 会话行菜单项——**用 MutationObserver 按标题文本注入 DOM，不是 slot 注册** | 会话头部 + 侧边栏底部面板 + Plugins 设置项（**无 `settings.section` 页**） | 头部 + `settings.section`（id `dsh-delete-session`，order 60）+ stats/pause/continue/fork |
| 构建步骤 | **无**（纯 JS `client.js`） | 无 | 无 | **有**（`pnpm build` = `tsdown && tsc`，`lib/` 是提交产物，改源码必须重建并提交） |

**本插件独有的一格**是这一组**同时**成立：删除父会话时**级联销毁孤儿 subagent 子会话**（用有界
header 图 BFS 看见 `listDescendants` 看不见的孤儿）、**投影缓存一起销毁**并**复查宿主异步 dispose
flush 复活的缓存**、日志目录**离开目录并集**（驱逐 `SessionStore`，两个视图同时消失）、注册表引用
（archive / pin / workspace 成员）全部释放、点击陈旧行**幂等自愈**。三家没有一家同时有这几项——
`lsz-asd` 同样永久删除但既不级联也不管投影缓存；`hkkz9522` 有批量但**主动无视 subagent**，孤儿永远
清不掉；`dream12347` 有回收站但没有字节级大小，也没有任何缓存处理。

**现在落后的一项要说清楚：撤销。** 改成永久删除之后，本插件与 `dream12347`（回收站限 10 条）相比
少了恢复能力，与 `lsz-asd` 打平。宿主侧的回收站端点与 `meta.json` 形状都还在，所以这不是能力缺失
而是入口缺失——想接回「可恢复」形态，把 `destroySession` 换回搬运、给端点找一个界面即可。为什么
现在选永久删除，见上文「一个被回退取消的产品决策」。

**另外落后的一项还有标签/备注/优先级**：宿主 API、`state.json` 与 8 条自测都还在，但界面随设置页
一起删掉了（按用户要求）。删的时候先试的是「把编辑器塞进表格单元格」，在 720px 内容列里必然溢出——
那是**位置错了，不是功能错了**。

代价也要说清楚：本插件的产品成熟度最低（没有手动移动工作区、没有收藏、没有 stats）——工作区顺序
现在由最近活动决定，但那是**派生顺序**，官方拖放仍然只能改持久顺序，而且会被下一次重排覆盖。行菜单
操作**故意拒绝运行中与 subagent-origin 的会话**，所以「清理一个正在跑的 Side Chat」不是一键操作——
这是防线的代价，不是漏做。

准确性提醒：

- `lsz-asd` 注册表页自称的「会话行菜单项」实际是 DOM 注入，比 slot 注册脆弱。
- star 数在 GitHub API 与 registry 页之间不一致（40/41 与 41/40），两值并列报告。
- `https://awesome-dsh-plugin.com/plugins.json`（4508 条）拉取时被 fetch 工具截断，三个 slug 落在
  被保留的部分之外，所以元数据改用各插件的 registry 页。

## 规划

本插件的决策过程（含被否决的备选与未决问题）见 `.scratch/dsh-session-hub/map.md`；
术语定义见 `GLOSSARY.md`。

复现上面那两张表只要四条命令（都在 `.scratch/` 里，已随仓库提交）：

```powershell
node .scratch/run-all.mjs          # 跑 test/ 下全部套件（十个文件），末行 ALL GREEN
node .scratch/redverify-all.mjs    # 33 个变异逐个注入，末行 caught=33 missed=0
node .scratch/redverify-extra.mjs  # 另外 4 个收尾类变异，末行 caught=4 missed=0
node .scratch/check-anchors.mjs    # 37 个锚点是否各自恰好命中一次
```

`.scratch/check-anchors.mjs` 是给变红验证自身的护栏：它**直接 import 上面两个脚本的 `MUTATIONS`**
（单一来源，抄一份就会漂），断言每个注入锚点在源码里**恰好命中一次**（`37/37`）。命中 0 次是锚点
腐烂，命中 2 次更险——`String.replace` 只替第一个，变异会静静注入到别处，而报告仍然写「已捕获」。
两种情况都算失败，都不计入 `caught`。

这个护栏**自己会腐烂**，而且长这样：回退掉界面后，23 条 client.js 锚点里有 17 条随着被删的代码
一起死了，`check-anchors` 报 `20/39`——但同一份报告在**回退前的 HEAD 上就已经是 `33/39`**（6 条早
已腐烂）。锚点表跟真实代码的关系是**约定**，不是编译期约束；所以它必须每次跟着代码一起动，而且
`check-anchors` 的红必须先分清是「代码变了」还是「锚点烂了」。这台机器上还有第三个来源：`core.autocrlf=true`
会把回退出来的文件写成 CRLF，让多行锚点整批假死——先跑 `node .scratch/fix-eol.mjs <file...>`
归一化行尾，再判断。

一次性探针脚本与 asar dump 从不进仓库，用完即删（2026-10-22 一次清掉 248 个）。它们的价值在打印出来的
那一刻就用完了，`.scratch/.gitignore` 保证新产生的那些也留在版本库外。

## 改名与路线图

2026-10-26 由 `dsh-purge` 改名为 **`dsh-session-hub`**（卡片标题「会话管理」）：插件将长成会话与
工作区的组织中枢，不再只有「清除」一个职责。本次迁移是**纯改名**，行为零变化——包名、路由
（`/api/dsh-session-hub.*`）、菜单/弹窗 id、CSS 前缀（`dshsessionhub-`）、状态目录
（`.dsh-session-hub`）、环境变量（`DSH_SESSION_HUB_REAP_MS`）、全部测试断言与文档已同步。

路线图（按序独立提交）：

1. ~~**进行中的工作区浮动置顶**~~ **已实现，2026-10-27**：落点是「按最近活动排序」，见「工作区排序」。
   原计划有两处与落地不符，都记在这里：一是**没有替代手动拖放**——拖放改的是 `workspace.json` 的持久
   顺序，本功能只改视图顺序，两者并存，拖放的效果会被下一次重排覆盖；二是**多了一层「运行中」**，因为
   实测发现 DSH 的会话时间戳只在用户发消息时推进，「进行中自然置顶」在 DSH 不成立。原计划记的
   「宿主 `groupByWorkspace()` 按工作区数组原序生成组、之后无排序，组序只能由客户端补丁干预」这一条
   仍然准确，且已复核（`dsh-client-ui-workspace/lib/client.js:1028`）。
2. 后续再评估回收站形态是否接回（端点已就位）。

> **已撤回（2026-10-27）：无项目会话。** 2026-10-26 曾完整实现（`根/YYYY-MM-DD/会话名/` 目录树、
> 工作区菜单里的【无工作区】、迷你首发输入框，commits `853aa32`…`1a491cb`；含 inject 门禁崩溃修复的快照
> 是 `3d48dbf`），2026-10-27 决定不做，
> 相关文件整体恢复成加功能前的版本。撤回原因：实现必须接管工作区菜单与对话输入框两处宿主接缝，
> rc.3 的 inject 门禁（`cannot get property "remote.directoryPicker" without inject`）就足以让客户端
> 条目加载失败、整个界面打不开；而插件的核心能力「永久删除会话」并不依赖它。决策记录留在
> `.scratch/projectless/`，代码在 git 历史里可随时取回。
