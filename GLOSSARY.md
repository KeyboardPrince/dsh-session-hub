# GLOSSARY

dsh-purge 与 DSH 会话领域的用语。只收术语，不含实现细节。

## 会话（Session）

DSH 中一次对话的持久化单位。拥有唯一 id、自带标题、归属某个工作区，其事件日志只追加、不重写。

## 会话日志（Session log）

一个会话的持久化事件流，落在磁盘上、按会话 id 分目录存放。是会话的**唯一真相来源**：模型看到的内容都必须能从它重建。

## 归档（Archive）

会话上一个**可逆的状态标记**：被归档的会话从默认列表里隐藏，日志原样保留，可随时取消归档恢复。归档不是删除。

## 取消归档（Unarchive）

撤掉归档标记，让会话重新出现在默认列表中。官方菜单已提供。

## 永久删除（Purge）

销毁一个会话的全部持久化痕迹——日志、工作区引用、缓存与索引——**且不可恢复**。与「归档」相反：归档是状态，永久删除是销毁。本插件的两个菜单文案「删除会话」与「删除归档」**都指永久删除**，只是按会话是否归档切换措辞。

## 运行中的会话（Running session）

仍有未结束工作的会话：有进行中的回合，或有运行中的子代理，或有后台任务。这类会话持有写入占用，永久删除它们可能损坏日志，因此插件拒绝删除。

## 当前会话（Current session）

界面上正被打开、正在显示的那个会话。与「运行中的会话」不同：它可以空闲，也可以正在运行。允许永久删除；删除后界面跳到**另一个已存在的会话**（优先同一工作目录，且从不选已归档的）。界面**不会**为此新建空白会话——`uiWorkspace.startSession()` 是 Ctrl+N 的「新会话」动作，它会创建会话，因此删除路径永不调用它。

## 幽灵条目（Ghost entry）

指已被永久删除、却仍有引用残留的会话：列表里出现打不开的坏行，或工作区里留下空指向。

**行要消失，唯一的条件是它离开目录本身**，因为侧边栏的每个视图都渲染同一个目录
（`list.ids`），只是按归档集合过滤。所以：

- **驱逐（eviction）**：把会话移出宿主的 `SessionStore`，这才是移除行的手段。经
  `ctx.sessions.get(id)` → `liveEntryFor(session)` → `detachEntered(entry)` 完成；
  `detachEntered` 是全代码库唯一的 `store.delete` 点，并会自动发出 `session/disposed`。
  必须在删除文件**之前**驱逐，且驱逐前先 `flush`（销毁时的 flush 会把日志目录写回来）。
- **宿主内存（活着的会话）**：宿主目录是「磁盘 ∪ 内存」的并集
  （`SessionCorpus.listSessions()`，`dsh-session-query/lib/index.js:95-116`），内存那一轮跑在后面
  并按 id 覆盖。所以不驱逐的话，**每次拉取都会重新列出它，与磁盘无关**。
- **归档成员资格**：**必须释放**，而且要理解它**不是隐藏手段**。侧边栏的可见性规则
  （`sessionVisible`，`dsh-client-ui-workspace/lib/client.js:357-367`）在默认视图下
  `case "default": return !archived.has(session.id)`，但在归档视图下
  `case "only": return archived.has(session.id)`。同一个 id 不可能同时满足两者——**归档是搬家，
  不是删除**。把 id 留在归档集合里，就会在「已归档」分区永远留一行。
- **工作区成员资格**：`workspaceRegistry` 按 header 索引过滤 `sessionIds`，但该索引是**启动时**建的、
  运行期只增不减，过期项只记一条警告、从不修剪。删除时必须显式 `detachSession`。

**曾经写错、现已纠正的四条结论**（都由 CONTROL 用例钉住，防止回退）：

1. ❌「客户端常驻引用把行复活」——错。`projectList()` 只为子代理行重新注入。
2. ❌「刷新救不回这一行」——错。`mergeOrderedBaseline` 只保留新基线里存在的 id。
3. ❌「必须重启才能让行消失」——错。驱逐就能让它消失。
4. ❌「先归档就能让行消失」——错，而且这是本插件上一版引入的真实回归。归档视图照样渲染归档的行。

## 子代理会话（Subagent session）

`header.origin === 'subagent'` 的会话。侧边栏对它们**永不渲染**（`sessionVisible` 第一行），所以
本插件的菜单行不可能出现在它们上面——但路由是直接可达的。

better-sidebar 的每个**侧边对话（Side Chat）线程**都是这类：`origin: 'subagent'` + `parentSession`
+ 标题前缀 `Side: `（`dsh-better-sidebar/src/sidechat-routes.ts:309-313`）。删掉它会让那个侧边
标签页变成**永远打不开的孤儿**，因此宿主端硬拒绝（`409 subagent-session`）。

「活着的会话」与「运行中的会话」不是一回事：一个会话可以空闲但仍挂在 store 里（`ctx.sessions`）
而没有 agent 在跑（`ctx.agents`），两个集合并不相同。判断残留必须以 `ctx.sessions` 为准。
