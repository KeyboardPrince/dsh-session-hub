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
test/               三个离线自测 + 一个对真实 home 的 e2e
.scratch/           wayfinder 地图与决策工单
```

客户端半是**纯 JavaScript、无需构建**：宿主直接原样把 `client.js` 发给浏览器。它不 import 任何
Harness 客户端包——菜单行与弹窗的标记与 CSS 是从官方 primitives 复刻的，类名改到 `dshpurge-` 前缀，
颜色只用主题令牌。

## 测试

```powershell
node test/host-selftest.mjs         # 假 DSH_HOME，15 项
node test/client-selftest.mjs       # 桩 React 驱动，33 项
node test/path-resolution-check.mjs # 对真实磁盘验证路径推导，10 项
node test/e2e-real-home.mjs         # 对真实 home 跑真代码，16 项
```

`e2e-real-home.mjs` 会**在真实 harness home 里**创建一个专门发明的会话 id（不可能与真实会话冲突），
删除它，并断言其余全部真实会话目录、缓存文件与 `workspace.json` **逐字节不变**。

## 规划

本插件的决策过程（含被否决的备选与未决问题）见 `.scratch/dsh-purge/map.md`；
术语定义见 `GLOSSARY.md`。
