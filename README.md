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

删除发生在宿主文件系统上，客户端不会收到任何通知，所以侧边栏会继续显示那一行，直到它下一次
拉取会话目录。这里有三个坑，都已修好并被测试锁住：

1. **绝不能调用 `uiWorkspace.startSession()` 来「离开」被删的会话。** 它的官方契约是
   *"Start a New Session flow and navigate to its Session"* —— 它就是 Ctrl+N 的「新会话」动作，
   实现链路是 `startSession → openWorkspace → connectWorkspace → reuseOrCreateBlank →
   sessions.create()`。用它收尾会让「删掉一行」变成「凭空多出一个空白会话」。
   现在的做法是跳到**另一个已存在的会话**（优先同一工作目录，且从不选已归档的），目录里没有别的
   行时可以用已存在的空白会话兜底；绝不会新建。
2. **必须主动通知浏览器会话已被删除。** 客户端删除一行只有一条路径：`api-session/removed`
   转发（session-controller client.js:3620 → `handleSessionRemoved`）。而宿主只在
   `session/disposed` 时发这个事件（index.js:2876）——那是会话控制器自己销毁会话才会触发的。
   本插件直接在文件系统上删除日志，**永远不会触发那个事件**，客户端因此完全不知情。
   这正是「删除后不会立马消失，必须重启才能不看见会话」的根因：刷新只是重新拉取列表，
   而 `projectList()` 会为每个**常驻引用**把行重新注入（client.js:3543，引用 `previousById`），
   所以只要那个引用还在，刷新多少次都会把行加回来。宿主现在在删除后主动
   `ctx.emit('api-session/removed', sessionId)`，与控制器自身的做法一致。
3. **必须解除工作区成员资格。** `workspaceRegistry` 的 `sessionIds` getter 会按 header 索引过滤，
   但那个索引 `sessionPaths` 是**启动时**从 `listStoredHeaders()` 建的，运行期只增不减；
   `reportFilteredCandidates()` 对这种残留 id 只打一条警告、**从不修剪**。所以启动后才被删除的
   会话会永远留在成员列表里，只有重启才清掉。宿主现在会调用 `detachSession`。

此外，**归档行是从注册表的归档集合渲染的，而不是只从会话目录**。所以删除归档会话时必须同时释放
那份归档成员资格，否则该行会以「文件已删、行还在」的幽灵形态留下。宿主侧已在同一次删除里释放
（`unarchiveSession` + `detachSession`），客户端侧再调一次 `uiWorkspace.unarchiveSession()` 把
界面那份状态拉齐。

`tests/catalog-refresh-check.mjs` 里有两个 **CONTROL** 用例，专门锁定上面第 2 点描述的机制：
不经过移除通知时，反复刷新也留得住那一行，而清空引用（等价于重启）才会让它消失。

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
node test/guard-check.mjs              # 自测护栏本身，9 项
node test/host-selftest.mjs            # 假 DSH_HOME，21 项
node test/client-selftest.mjs          # 桩 React 驱动，36 项
node test/path-resolution-check.mjs    # 对真实磁盘验证路径推导，10 项
node test/e2e-real-home.mjs            # 对真实 home 跑真代码，16 项
node test/service-contract-check.mjs   # 对已装包校验用到的服务契约，18 项
node test/settle-check.mjs             # 删除后收尾逻辑的回归测试，14 项
node test/catalog-refresh-check.mjs    # 「必须重启才消失」的机制与修复，9 项
```

共 **133 项**。三个契约/回归套件都做过**变红验证**——把旧实现放回去，确认它们真的抓得住这个
bug，而不是碰巧通过：

| 套件 | 现在 | 退回旧实现 |
|---|---|---|
| `settle-check.mjs` | 14/14 | 4/14 |
| `service-contract-check.mjs` | 18/18 | 16/18 |
| `catalog-refresh-check.mjs` | 9/9 | 6/9 |

`catalog-refresh-check.mjs` 里的两个 **CONTROL** 用例在两边都通过：它们锁定的是机制本身
（没有移除通知时刷新救不回那一行，重启才行），而不是修复。

`e2e-real-home.mjs` 会**在真实 harness home 里**创建一个专门发明的会话 id（不可能与真实会话冲突），
删除它，并断言其余全部真实会话目录、缓存文件与 `workspace.json` **逐字节不变**。

## 规划

本插件的决策过程（含被否决的备选与未决问题）见 `.scratch/dsh-purge/map.md`；
术语定义见 `GLOSSARY.md`。
