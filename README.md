# dsh-purge

一个 DeepSeek Harness（DSH）插件：**把会话移进回收站**。

- 会话行 → 菜单最下方（`order: 500`，在官方 `archive` 400 之后）新增「移到回收站」
- 点击后弹出二次确认弹窗，确认后日志目录与投影缓存被**移动**进回收站
- 删除父会话时，其子代理子会话被**级联**一起移进回收站

删除是**可恢复的**：文件只是被搬到 `<DSH_HOME>\.dsh-purge-trash\`，`meta.json` 里记着原始
绝对路径，所以能原路移回。

> **回收站目前没有界面入口。** 宿主侧的恢复 / 彻底删除 / 清空端点（`restore` / `purgeTrash` /
> `emptyTrash`）与 `meta.json` 都还在，但按用户要求**整块界面已回退掉**（见下方「已回退的界面」），
> 所以现在只能手动在文件管理器里处理回收站。回收站里的条目在超过保留期前不会被自动清除。

## 为什么需要插件来做文件系统删除

DSH **没有任何删除会话的 API**。`sessionController`、`sessionPersistence`、`sessionQuery`、
`workspaceRegistry` 都只有 archive / unarchive / pin / rename / fork。持久化后端自己的 README
写得很直白：

> **Nothing deletes session files** — logs accumulate under `root` until removed externally;
> the seam has no deletion API.

所以「真的删除」只能由插件自己做，而且必须做全——一个会话不止一个文件。

## 删除到底动了什么

「移到回收站」把两个物理产物**移动**到一个条目目录里，不是删除：

| 产物 | 原路径 | 回收站里的位置 |
|---|---|---|
| 会话目录 | `<DSH_HOME>\sessions\--<project-key>--\<encoded-id>\` | `<条目>\session\` |
| 投影缓存 | `<DSH_HOME>\storages\session_projcache\sessions\<id>.json` | `<条目>\projection.json` |

条目目录是 `<DSH_HOME>\.dsh-purge-trash\<14位时间戳>-<3位序号>-<encodeSegment(id)>\`，
里面还有一个 `meta.json` 记着 **原始绝对路径**。

**回收站必须是 `sessions\` 的兄弟目录，不能是它的子目录。** 否则 `findSessionDirs()` 会把回收站
当成一个 project 目录重新找到：幂等分支 `alreadyGone` 不再成立，e2e 的 census 会把回收站里的会话
当成「仍然存在」。这是本插件布局里唯一一个必须靠目录位置（而不是代码判断）来保证的性质。

把回收站挪进 `sessions/` 的变红实测：`host-selftest` 崩溃（11 项 FAIL）、`e2e-real-home` 从 28/28
掉到 18/21。**`path-resolution-check` 仍是 10/10** —— 它校验的是真实磁盘上路径推导的对错，不看
回收站放在哪，所以它**不是**回收站布局的守卫（这一点我实测过，不是推断）。

恢复时**按 `meta.json` 里记的 `originalDir` 原路移回**，不重新推导 project key——后端不暴露这个
信息，而且项目列表改名后推导就会出错。移回后再调 `workspace.attachSession()` 重建注册表里的
header 索引，行才会重新获得工作区分组。

同时释放注册表引用：`unarchiveSession` + `unpinSession` + 对每个工作区 `detachSession`。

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

### 顺序：先驱逐，再移文件

`detachEntered` 会发出 `session/disposed`，而销毁时的 flush 可能**把日志目录在原路径重新写回来**。
所以流程是：

**flush → 驱逐 → 移走日志与缓存 → 释放注册表引用**

`evictFromLiveStore()` 在驱逐前先调 `store.flush(session)`，把会话缓冲的内容落盘，
之后移走的文件才不会被写回。注意这里说的是**移动**：如果顺序反了，`rename` 之后原路径会被
dispose 时的 flush 重新创建成一个**空洞的目录**，而回收站里那份仍然是好的——症状是行消失了但
磁盘上多出一个空会话目录。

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
`trashSession()`；**单个子会话失败只记录，父会话的删除照常完成**。

**子代理行在界面上仍然看不见。** 侧边栏不渲染子代理行，所以那些行在 UI 里根本无从清理。回退掉
批量管理弹窗前，那里的列表走宿主 API，不受渲染过滤器约束，孤儿行还带「孤儿」徽章（判定键是宿主
算出的 `orphan` 标志，**不是** `origin === 'subagent'`——父会话还在的子代理不是孤儿），所以能勾选
清理。**那个入口现在没有了**，孤儿只能靠删除父会话时级联带走。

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
   幂等分支（文件早已不在）根本不驱逐。所以 `trashSession` 的两个返回分支都**无条件**再发一次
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

- **可恢复**：删除 = 移进回收站。日志目录与投影缓存被**移动**到 `<DSH_HOME>\.dsh-purge-trash\`，
  `meta.json` 里记着原始绝对路径，所以能原路移回。行菜单上的那个操作不会销毁任何东西。
  **但回收站现在没有界面入口**——宿主侧的恢复 / 彻底删除端点还在，界面按用户要求回退了，
  所以要恢复只能手动按 `meta.json` 把目录搬回去。
- **拒绝子代理会话**（含每个侧边对话 Side Chat 线程）：宿主端硬拒绝，返回 `409 subagent-session`
  并带上父会话 id。侧边栏对 `origin === "subagent"` 的行永不渲染，所以菜单到不了它们上面；但路由
  可达，**只在 UI 里做的防线不算防线**。单独删掉一个侧边对话会让 better-sidebar 的标签页变成永远
  打不开的孤儿。判定只在读到**明确**的 `origin === 'subagent'` 时才拒绝——header 读不出来时照常
  删除，存储故障不会变成误拦。
  （**父会话**删除时会级联清理它自己的子会话，见上文「子代理」一节；那条路径不经过这个拒绝。）
- **拒绝运行中的会话**：用 harness 自己的准入水闸 `workspace/session-activity` 判定（运行中的回合、
  后台任务、子代理、定时提醒），回退到 `agents.get(id).status === 'running'`。删运行中的会话会让
  下一个写入批次**静默复活**日志，因此硬拒绝并返回 409。回退掉批量弹窗前，那里的「全选」会
  **跳过**运行中的行——批量请求里一条 409 不该让整批半途而废，但也更不该先把用户引到那里。
- **驱逐宿主内存里的会话**：删除前先 `flush`，再经 `SessionStore.liveEntryFor` +
  `detachEntered` 把会话移出宿主内存。`detachEntered` 是全代码库唯一的 `store.delete` 点，并会
  自动发出 `session/disposed`，所以浏览器是通过 harness 自己的通路被告知的。不驱逐的话，目录并集
  （磁盘 ∪ 内存）会一直把行列回来。**这两个方法不在 cordis 服务目录里**，所以 `evictFromLiveStore`
  检测不到就如实返回 `{ evicted: false, reason: 'no-eviction-api' }`，界面据此改口（见下）。
- **不暴露未鉴权端点**：路由走 `connection.fetch.register`，位于 Connection 的 `/api` 之内，
  Host/Origin 栅栏与浏览器会话 cookie 在处理器运行前就已应用；插件从不接触 token。
  （裸 `webServer.register` 在 DSH 里**没有**任何鉴权，破坏性操作绝不能用它。）
- **路径穿越防护**：`sessionId` 先经白名单校验，再按持久化后端自己的 `encodeSegment` 转义；
  回收站条目 id 也必须落在 `trashRoot()` 之下才允许操作。这道栅栏**不能只靠 `isSessionId`**：
  它的字符类 `^[A-Za-z0-9._-]+$` 接受点，于是 `'..'` 与 `'.'` 都能通过，拼到回收站根上就会塌回
  `<DSH_HOME>` 本身——那就是对真个 harness home 的递归删除。所以 `trashEntryFor` 自己再查一次
  前缀包含关系，而且**必须查在这里**：`restore` 与 `purgeTrash` 都从这个门口解析 id。测试钉的是
  `'..'` 与 `'.'`（`'../../evil'` 在 `isSessionId` 就被挡下，断言它其实测的是另一道闸）。
- **标签/备注/优先级不写进会话日志**：它们存在 `<DSH_HOME>\.dsh-purge\state.json`。写进日志会让
  模型在下一轮读到，从而改变对话本身的含义——那是 UI 状态，不是对话内容。
  **注意：这套宿主 API（`deleteMany` / `annotate` / `settings` / `cleanTrash` / `restore` /
  `purgeTrash` / `emptyTrash`）现在没有界面调用方**——上一版的「会话管理」设置页与后来的批量管理
  弹窗都被回退了，宿主端点还在。要么删掉它们，要么给它们一个新的入口。

## 结构

```
package.json        清单：dsh.bundle.patch + dsh.client
cordis.patch.yml    插入宿主行
index.js            宿主半：回收站引擎 + 级联清理 + /api 路由（1322 行）
client.js           客户端半：一行菜单项 + 确认弹窗（869 行，plain JS，无构建步骤）
locale/{zh,en}.json 插件卡片的中文/英文标题与描述
icon.svg            插件图标
test/               十个自测套件 + 两个工具模块（guard.mjs 护栏、read-shipped.mjs 直读 asar）
.scratch/           决策工单（dsh-purge/）+ 变红验证工具（其它探针脚本已 .gitignore）
```

客户端半是**纯 JavaScript、无需构建**：宿主直接原样把 `client.js` 发给浏览器。它不 import 任何
Harness 客户端包——菜单行、弹窗的标记与 CSS 都是从官方 primitives 复刻的，类名改到
`dshpurge-` 前缀，颜色只用 `--dsw-alias-*` 主题令牌。

界面一共两件东西，都注册在官方槽位上：会话行菜单里的一行（`sidebar.workspaces.session.menu.item`，
`dsh-purge.delete` order 500，排在官方 `archive` 400 之后，`replaceRisk` 是 `none`），以及
`shell.overlay` 里的确认弹窗（`dsh-purge.confirm`）。**弹窗必须注册在 `shell.overlay` 而不是菜单行
里面**：菜单行随菜单卸载，把弹窗挂在它下面会让弹窗在菜单关闭的同一刻消失。所以打开弹窗的请求放在
插件自己的 store 里，由菜单行的 `onSelect` 写进去，弹窗再从 store 读——请求因此比那一行活得久。

## 已回退的界面

会话行菜单里的「批量管理…」（`order: 450`）与它打开的弹窗（会话页签的批量移入、回收站页签的
恢复 / 彻底删除 / 清空）**已整体回退**，`client.js` 从 1508 行回到 869 行。宿主侧的
`restore` / `purgeTrash` / `emptyTrash` / `deleteMany` / `annotate` / `settings` / `cleanTrash`
端点与 `.dsh-purge\state.json` **全部保留未删**——它们是可用代码，删掉宿主是更大更险的改动。
代价必须如实说出：这些端点现在**没有任何界面调用方**。

回退同时删掉了 17 条只守这套弹窗的变红锚点（选中的清空、批量 settle、占用大小、孤儿/运行中徽章、
回收站行的恢复按钮、标题回退、副标题、全选、页签、两处确认……），因为没有对应实现可注入了。
留下的是本插件另一条独立的回归线：收尾必须查目录成员资格、必须发移除中继、`settings.section`
不得复活。

## 数据来源的一个坑

**会话标题不在会话日志里。** 解压真实的 `session.v4.jsonl.zstd` 第一行，键只有
`type, version, id, createdAt, cwd, isSeeded, delegationDepth, agentPreset`（subagent 另有
`parentSession, origin`）。**没有 title 字段。** 标题是客户端从日志事件折出来的，只存在于
`sessions.list.byId[id].displayTitle`。确认弹窗不自己去查这张表：菜单行从 owner props 直接拿到
`displayTitle` 再写进请求——行本来就带着它，省掉一次按 id 关联。

## 哪些部分没有经过真实的界面验证

必须说清楚：**写这个插件的人和跑它的机器都没有浏览器控制权。** 上面那一整套测试驱动的是
`client.js` 的**渲染描述符树**（桩 React + 桩 fetch）与宿主的**真实文件系统**，不是真实的 DSH
界面。所以下面这些是**经过测试但从未被真人点过**的：

- **菜单项的位置与文案**：`dsh-purge.delete`（order 500）排在官方 `archive`（400）之后，按 shell
  的排序规则应该是菜单最下面那一项；它在真实菜单里的间距、分隔线（这行带 `separatorBefore`）与
  危险色**没有人看过**。
- 弹窗的**焦点环、Escape 层级、Tab 陷阱**：有实现也有单测（`useModalLayer`），但真实浏览器里的
  手感没有人验证过。

**已经由真实文件系统验证过的**是另一侧：`e2e-real-home.mjs` 在真实 `DSH_HOME` 里建一个发明的
会话、真的把它移进回收站、真的恢复回来、再真的删掉，并逐字节比对其余真实会话没被碰过。宿主侧的
行为是实测的，客户端侧的**呈现**不是。

如果你愿意试一次：**重启 DSH**（客户端半改动要刷新页面，宿主半改动必须重启），然后看会话行菜单
最下面那一项「移到回收站」，以及点它之后弹出的确认弹窗。任何一处不对，把看到的现象告诉我，我按
根因改。

## 测试

```powershell
node test/guard-check.mjs                 # 自测护栏本身，9 项
node test/host-selftest.mjs               # 假 DSH_HOME：回收站、级联、管理 API、批量、注释，85 项
node test/client-selftest.mjs             # 桩 React 驱动：菜单行与确认弹窗，40 项
node test/path-resolution-check.mjs       # 对真实磁盘验证路径推导，10 项
node test/e2e-real-home.mjs               # 对真实 home 跑真代码（含存放与恢复），28 项
node test/service-contract-check.mjs      # 对 asar 里的真源校验契约，33 项
node test/settle-check.mjs                # 删除后收尾逻辑的回归测试，16 项
node test/catalog-refresh-check.mjs       # 目录并集机制与收尾契约，10 项
node test/host-catalog-union-check.mjs    # 宿主并集 + 驱逐顺序，30 项
node test/delete-visibility-check.mjs     # 两个视图的可见性规则，14 项
```

共 **275 项**，其中 `path-resolution-check.mjs` 的一个断言在**这台机器上当前是红的**（见上节
「一个已知的活体删除竞态」），其余 274 项全绿。那个红不是回退造成的：会话开始时它是 10/10，
真人在界面里删了一个活会话之后才变红。

`service-contract-check.mjs` 通过 `test/read-shipped.mjs` **直接从 `app.asar`
读真源码**——它断言的全是本插件不拥有的代码（哪个服务发布哪个方法、可见性过滤器拿归档 id 怎么办、
会话从哪里离开宿主 store）。早期版本读的是临时目录里的解包副本，临时目录一清测试就挂，那是个和被测
代码无关的脆弱点，已消除。

每个回归套件都做过**变红验证**——把旧实现或错误实现放回去，确认它真的抓得住这个 bug，而不是碰巧通过。
表中的每个数字都是实测的，可以一次复现：`node .scratch/redverify-all.mjs`（18 个变异）与
`node .scratch/redverify-extra.mjs`（4 个），各自做「注入 → 跑 → 还原 → 再跑」，末行分别打印
`caught=18 missed=0` 与 `caught=4 missed=0`。判定是**每个变异单独注入**时做的；一次注入多个变异会
互相掩盖，所以不能合并跑。

`.scratch/check-anchors.mjs` 另外校验锚点本身：每个变异必须**恰好命中一次**。命中 0 次说明锚点已
随代码腐烂，命中 >1 次更危险——`String.replace` 只替第一处，变异会静静注入到别处而报告仍写「已捕获」。
当前是 `22/22 anchors match exactly once`。

**一个必须知道的坑**：这台机器上 `core.autocrlf=true`，所以 `git checkout <rev> -- <file>` 会把
LF 改成 CRLF，而锚点是用 `\n` 写的——一次回退就能让一批多行锚点**假死**，报告却说覆盖率腐烂了。
发现这类全表同时失效时，先跑 `node .scratch/fix-eol.mjs <file...>` 归一化行尾，再判断锚点是否真的死了。

**注入得分 → 还原得分**（只列真正抓到该变异的套件；同一变异下得分没变的套件不列，否则一行
`10/10 → 10/10` 会让人以为那里也有覆盖）：

| 变异（把什么放回去） | 抓到它的套件 | 注入后 | 还原后 |
|---|---|---|---|
| 不驱逐活会话，只删文件 | `host-catalog-union-check.mjs` | 20/30 | 30/30 |
| 　同上 | `host-selftest.mjs` | 80/85 | 85/85 |
| 把驱逐挪到移走文件之后（顺序反了） | `host-catalog-union-check.mjs` | 21/30 | 30/30 |
| 　同上 | `host-selftest.mjs` | 82/85 | 85/85 |
| 保留归档成员资格（把归档当隐藏手段） | `host-selftest.mjs` | 83/85 | 85/85 |
| 　同上 | `host-catalog-union-check.mjs` | 29/30 | 30/30 |
| `isLive` 只查 `agents` | `host-catalog-union-check.mjs` | 29/30 | 30/30 |
| 　同上 | `host-selftest.mjs` | 84/85 | 85/85 |
| 去掉 subagent 拒绝（路由可直接删子会话） | `host-selftest.mjs` | 81/85 | 85/85 |
| 去掉回收站条目路径栅栏（路径穿越） | `host-selftest.mjs` | 84/85 | 85/85 |
| 不级联清理子代理子会话 | `host-selftest.mjs` | 77/85 | 85/85 |
| 不回退到 header 图，只看 `listDescendants` | `host-selftest.mjs` | 77/85 | 85/85 |
| 回收站放进 `sessions/` 之内 | `host-selftest.mjs` | 崩溃（11 项 FAIL） | 85/85 |
| 　同上 | `e2e-real-home.mjs` | 18/21 | 28/28 |
| 恢复时重新推导 project key（不用 manifest 原路径） | `host-selftest.mjs` | 84/85 | 85/85 |
| 批量删除遇错即中断整批 | `host-selftest.mjs` | 崩溃（4 项 FAIL） | 85/85 |
| 清空标签/备注/优先级后仍留一行状态 | `host-selftest.mjs` | 82/85 | 85/85 |
| 保留期清理忽略时间窗口 | `host-selftest.mjs` | 84/85 | 85/85 |
| 孤儿判定过度标记（凡 subagent 皆孤儿） | `host-selftest.mjs` | 84/85 | 85/85 |
| 客户端收尾又去 `archiveSession`（上一版的真实回归） | `delete-visibility-check.mjs` | 12/14 | 14/14 |
| 不看目录成员资格，无条件报成功 | `settle-check.mjs` | 10/16 | 16/16 |
| 行没消失却不给任何提示（通知不弹） | `client-selftest.mjs` | 37/40 | 40/40 |
| 设置页又回来了（复活已删页面的回归） | `client-selftest.mjs` | 崩溃（1 项 FAIL） | 40/40 |
| 改回先归档（把归档当隐藏手段） | `service-contract-check.mjs` | 32/33 | 33/33 |
| 宿主删除路径上又调 `registry.archiveSession` | `service-contract-check.mjs` | 32/33 | 33/33 |
| 收尾完全不动目录（不拉取） | `catalog-refresh-check.mjs` | 6/10 | 10/10 |
| 　同上 | `delete-visibility-check.mjs` | 12/14 | 14/14 |
| 收尾不发移除中继 | `catalog-refresh-check.mjs` | 9/10 | 10/10 |

回退掉「批量管理」弹窗时，另外 17 条只守那套弹窗的变异（占用大小、孤儿/运行中徽章、回收站行的
恢复按钮、标题回退、副标题、全选、页签、两处确认……）**一并删除**，因为没有对应实现可注入了。
锚点保持在仓库里而不删，只会让 `check-anchors` 常红，把真正的腐烂淹掉。

两种**断言自己的毛病**曾经让上面几行漏网，值得单独记（这两种毛病本身比任何一个 bug 都更该记住）。
下面两条的例子都属于已回退的弹窗代码，但教训适用于任何仍在写的断言：

- **只断言「控件在」而不断言「行为发生」**。这一条在删除设置页时又犯了一次：`row subtitle` 断言原先
  写的是 `text.includes('C:/work')`，而 `text` 是整棵渲染树的 JSON——它同时也含未渲染的行对象本身，
  而后对象里就带着 `cwd`，所以**即使副标题一行都不渲染，断言照样全绿**。修法是按
  `className === 'dshpurge-row-sub'` 取出**已渲染的节点**再断言（标题回退那条同理）。
- **断言的对象恰好也是变异会保留的对象**。孤儿徽章原先只被断言「出现了」，而弹窗夹具里唯一的子代理
  行恰好就是孤儿，于是「凡 subagent 皆孤儿」也一样过。修法是加一个**父仍在的子代理**作对照
  （`client-selftest.mjs` 夹具里的 `session-child`，父是 `session-test`）。

还有一条**必须诚实说明**：`path-resolution-check.mjs` 对「回收站放进 `sessions/`」这个变异**不敏感**
（它仍是 10/10）。它检查的是真实磁盘上路径推导的对错，不检查回收站放在哪。所以它**不是**回收站布局
的守卫，回收站布局由 `host-selftest` 与 `e2e-real-home` 守。

### 一个已知的活体删除竞态（当前唯一一个红）

`path-resolution-check.mjs` 现在在这台机器上是 **9/10**，断言 `session dirs and cache files
correspond`（`21 dirs vs 22 cache files`）。根因不在本插件，但由本插件触发：

- **证据**：会话 `session-60c9e168-566b-4662-960b-a72af98cd6d2` 的目录已在回收站里
  （`meta.json.trashedAt = 1791860999644`，即 2026-10-13T03:09:59.644Z），但它的投影缓存
  `storages\session_projcache\sessions\session-60c9e168-....json`（2 726 258 B）的 mtime 是
  **03:09:59.728Z——搬运之后 84ms 被重新写出**。
- **机制**：`dsh-session-projection-cache/lib/index.js:316-320` 监听 `session/disposed` 后调
  `flushSoft(session, "detach")`，而 `flushSoft`(:331) → `write`(:266) → `put`(:270) 是异步的。
  本插件在搬运**之前**驱逐（顺序是对的，`index.js:394-399` 有注释解释为什么必须先驱逐），驱逐触发的
  disposed 监听器于是**来得及在缓存被搬走之后把它又写回原路径**。所以每删一个**活着的**会话，就在
  磁盘上留一份孤儿缓存（本例 2.7 MB）。
- **对恢复无害（已实证）**：`restoreTrashEntry` 移回 `projection.json` 时目标是那个已复活的文件，
  而 `movePath` 用的 `rename` 在本机会**覆盖**目标（探针 `.scratch/probe-orphan-cache-restore.mjs`
  第一部分直接证明），所以恢复仍返回 `200`、`cacheRestored: true`。缓存退回到较旧的检查点，
  而按该服务自己的契约这是安全的（「The view is as stale as the last durable checkpoint but never
  wrong」，冷读会重折并回写）——**代价是浪费字节，不是丢数据**。
- **为什么没顺手改**：这两条断言与 2.7 MB 都落在**用户的真实数据**上（那是真人在界面里删掉的会话，
  不是测试残留）。在没有得到同意之前不动真实磁盘，也不为了变绿去弱化一条**确实抓住了真实缺陷**的
  断言。候选修法两条都还没做：① 插件在搬运后复查并删除复活的缓存（治标）；② 让宿主不要在
  `session/disposed` 之后写缓存（治本，但不属于本插件）。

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

## 与同类插件的对比

注册表里有四千多个插件，做「会话删除」的主要是这三家。下面的内容来自**直读它们仓库里的源码**
（`raw.githubusercontent.com`）与各自的 registry 页，**否定结论一律用穷尽 grep 建立**，不靠 README
没写就当成没有；确实无法建立的格子写 `unverified`。

| | dsh-purge（本插件） | lsz-asd/dsh-plugin-session-delete | hkkz9522/dsh-session-manager | dream12347/dsh-session-manager |
|---|---|---|---|---|
| 版本 / star | 本地开发中 | v0.3.1 / 40–41★ | v0.6.3 / 41★ | v0.2.2 / 73★ |
| 删除语义 | **移入回收站**（可恢复） | 永久 `rm -rf` | 永久 `rm` | `rename` 进回收站（有 `TRASH_LIMIT = 10`，最旧自动清除） |
| 撤销 | 回收站恢复 + 原路移回 | **无** | **无** | 有（限 10 条） |
| 批量删除 | 有（串行、逐条报错、失败不中断整批） | **无**（只支持单会话） | 有（id 去重、上限 200、逐条 success/skipped/failed） | 有 |
| 占用大小 | **有**（`sizeBytes` 在宿主 `list` API 里；弹窗已回退，现在无界面显示） | **无** | **无**（host/client 都没有 `sizeBytes`） | **无** |
| 搜索 | **无界面**（宿主有 `annotate`/`list` API，但上一版的设置页被删了） | **无** | 有（标题/id/备注/标签，**从不读聊天记录**） | **无**（130KB client 里 `search` 零命中） |
| 标签 / 备注 / 优先级 | **无界面**（宿主 API 与 `state.json` 都还在，只是没有入口了） | **无** | 有（标签≤20×32 字、备注 2000 字、优先级 1–5、收藏、稍后复审） | **无** |
| 孤儿 subagent 清理 | **级联 + 宿主可见**（`listDescendants` 回退到 header 图 BFS；弹窗回退后无 UI 列表） | **无**（零 `subagent`/`origin`/`parentSession` 引用） | **主动排除**（列表过滤 `origin !== 'subagent'`，删除 `subagent-skip`）→ 孤儿永远清不掉 | 可逐个清理孤儿，**不级联** |
| 投影缓存处理 | **一起搬走并恢复** | 不涉及 | 不涉及 | **无**（grep `projcache`/`projection` 只剩一句 type-only 注释） |
| 界面位置 | 会话行菜单**一行**（slot，order 500）：移到回收站；批量管理弹窗已回退 | 会话行菜单项——**用 MutationObserver 按标题文本注入 DOM，不是 slot 注册** | 会话头部 + 侧边栏底部面板 + Plugins 设置项（**无 `settings.section` 页**） | 头部 + `settings.section`（id `dsh-delete-session`，order 60）+ stats/pause/continue/fork |
| 构建步骤 | **无**（纯 JS `client.js`） | 无 | 无 | **有**（`pnpm build` = `tsdown && tsc`，`lib/` 是提交产物，改源码必须重建并提交） |

**本插件独有的一格**是这一组**同时**成立：可恢复回收站且**日志目录与投影缓存一起搬**、`meta.json`
记**原始绝对路径**、孤儿 subagent 级联清理、字节级占用大小（宿主 `list` API 仍返回，界面已回退）。
三家没有一家同时有这几项——最近的 `dream12347` 有回收站但没有字节级大小，也没有任何缓存处理；
`hkkz9522` 有批量但**永久删除且主动无视 subagent**。

**上一版还多一项标签/备注/优先级，那是本插件现在唯一落后 `hkkz9522` 的地方**：宿主 API、
`state.json` 与 8 条自测都还在，但界面随设置页一起删掉了（按用户要求）。删的时候先试的是
「把编辑器塞进表格单元格」，在 720px 内容列里必然溢出——那是**位置错了，不是功能错了**。

代价也要说清楚：本插件的产品成熟度最低（没有工作区移动、没有收藏、没有 stats），而且行菜单操作
**故意拒绝运行中与 subagent-origin 的会话**，所以「清理一个正在跑的 Side Chat」不是一键操作——这是
防线的代价，不是漏做。

准确性提醒：

- `lsz-asd` 注册表页自称的「会话行菜单项」实际是 DOM 注入，比 slot 注册脆弱。
- star 数在 GitHub API 与 registry 页之间不一致（40/41 与 41/40），两值并列报告。
- `https://awesome-dsh-plugin.com/plugins.json`（4508 条）拉取时被 fetch 工具截断，三个 slug 落在
  被保留的部分之外，所以元数据改用各插件的 registry 页。

## 规划

本插件的决策过程（含被否决的备选与未决问题）见 `.scratch/dsh-purge/map.md`；
术语定义见 `GLOSSARY.md`。

复现上面那两张表只要两条命令（都在 `.scratch/` 里，已随仓库提交）：

```powershell
node .scratch/run-all.mjs          # 跑全部十个套件，末行 ALL GREEN
node .scratch/redverify-all.mjs    # 18 个变异逐个注入，末行 caught=18 missed=0
node .scratch/redverify-extra.mjs  # 另外 4 个收尾类变异，末行 caught=4 missed=0
node .scratch/check-anchors.mjs    # 22 个锚点是否各自恰好命中一次
```

`.scratch/check-anchors.mjs` 是给变红验证自身的护栏：它**直接 import 上面两个脚本的 `MUTATIONS`**
（单一来源，抄一份就会漂），断言每个注入锚点在源码里**恰好命中一次**（`22/22`）。命中 0 次是锚点
腐烂，命中 2 次更险——`String.replace` 只替第一个，变异会静静注入到别处，而报告仍然写「已捕获」。
两种情况都算失败，都不计入 `caught`。

这个护栏**自己会腐烂**，而且长这样：回退掉界面后，23 条 client.js 锚点里有 17 条随着被删的代码
一起死了，`check-anchors` 报 `20/39`——但同一份报告在**回退前的 HEAD 上就已经是 `33/39`**（6 条早
已腐烂）。锚点表跟真实代码的关系是**约定**，不是编译期约束；所以它必须每次跟着代码一起动，而且
`check-anchors` 的红必须先分清是「代码变了」还是「锚点烂了」。这台机器上还有第三个来源：`core.autocrlf=true`
会把回退出来的文件写成 CRLF，让多行锚点整批假死——先跑 `node .scratch/fix-eol.mjs <file...>`
归一化行尾，再判断。

其余约 180 个一次性探针脚本与 asar dump 已被 `.scratch/.gitignore` 排除——它们的价值在打印出来的
那一刻就用完了，不该进仓库。
