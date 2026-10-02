# 研究：删除一个会话需要清掉哪些磁盘与注册表状态

Type: research
Status: resolved

## Question

要让「删除」是**真的删除**而不是删一半留下幽灵，插件必须知道一个会话在磁盘上到底由哪些东西构成、按什么顺序清理最安全、以及哪些情况下必须拒绝。

需要交付：

1. **单会话完整产物清单**：会话目录、`workspace.json` 中的键、投影缓存文件、以及任何 SQLite 索引行。给出精确绝对路径与确切的 JSON 键名。
2. **删除顺序语义**：怎样删才不留残渣——（a）会话目录（b）`workspace.json` 的 `sessionIds` / `archivedSessionIds` / `pinnedSessionIds`（c）投影缓存（d）索引行。
3. **锁与活动会话风险**：会话正在被写入时删目录会怎样？README 关于写-占用锁（flock / Windows 命名信号量）怎么说的？插件应当**拒绝**什么？
4. **是否存在受支持 API**：在已提取的包里 grep session / workspace 服务上的 delete / remove / purge 方法，给出确定的 yes/no 与证据。
5. **孤儿与健壮性**：`workspace.json` 指向已不存在的会话目录（或反之）会怎样？插件该顺手清理什么？
6. 插件运行时应**推导**而非硬编码的路径常量：会话根、项目目录名编码规则、`workspace.json`、projcache、sqlite。并说明如何从宿主服务拿到这些根路径。

## Context

- 硬事实：持久化层没有删除 API（`dsh-session-persistence-jsonl` README：「Nothing deletes session files — logs accumulate under `root` until removed externally; the seam has no deletion API」）。
- 已知布局：`C:\Users\Administrator\.dsh\sessions\--<normalized-cwd>--\<session-id>\session.v4.jsonl.zstd`；`C:\Users\Administrator\.dsh\storages\workspace.json`；`C:\Users\Administrator\.dsh\storages\session_projcache\sessions\<session-id>.json`。
- 已提取可读副本：`C:\Users\Administrator\AppData\Local\Temp\pkg-jsonl\`、`...\pkg-persistence\`、`...\dshpkgs\dsh-workspace\`、`...\dshpkgs\dsh-session-query-sqlite\`。
- Git 基线：`.scratch/dsh-purge/` 为本地 markdown 追踪；研究成果请在**工单的 `## Answer`** 里给出，不要新建仓库外文件。

由 research 子代理并行解决。

## Answer

**一个会话 = 1 个目录 + 1 个投影缓存文件 + ≤3 处 `workspace.json` id 槽。**没有 SQLite 文件，Windows 上没有锁文件，**绝不可碰 `attachments\`**（内容寻址、无引用计数、可能被别的会话共享）。

精确产物（均已核实）：

| 产物 | 路径 | 删除方式 |
|---|---|---|
| 会话目录 | `<DSH_HOME>\sessions\--<project-key>--\<encoded-id>\` | 文件系统递归删 |
| 投影缓存 | `<DSH_HOME>\storages\session_projcache\sessions\<id>.json` | 文件系统删（无服务 API） |
| 归档槽 | `workspace.json` → `global.archivedSessionIds` | `workspaceRegistry.unarchiveSession()` |
| 置顶槽 | `workspace.json` → `global.pinnedSessionIds` | `workspaceRegistry.unpinSession()` |
| 成员槽 | `workspace.json` → `tables.workspaces.<wid>.sessionIds` | **无需处理**：注册表按 header 校验并在读时过滤，下次变更时持久剪枝 |

**顺序：注册表 → 缓存 → 会话目录最后。**理由：`archiveSession` 要求会话仍存在，所以归档清理必须在日志删除**之前**；崩溃在中途时留下的是「可见但未分组」的会话（可重试），而不是悬空 id。

**路径推导**（已对真实磁盘验证，20/20 目录 round-trip）：不暴露在任何服务上，是持久化后端的私有字段；因此插件**扫描** `<root>\*\ <encoded-id>` 而不是硬编码 project key。`encodeSegment` 对真实 UUID 式 id 是恒等映射，且会把 `../` 转义成 `~002F`。

**锁与活动会话**：Windows 用命名内核信号量、**无文件系统足迹**；README 明确说「目录删除在锁持有期间照常进行」——**锁不会阻止你，所以必须自己拒绝**。插件用 harness 自己的准入水闸 `workspace/session-activity` 判定（运行中的回合 / 后台任务 / 子代理 / 定时提醒），并回退到 `agents.get(id).status === 'running'`。

**受支持 API：没有。**`sessionPersistence` / `sessionController` / `sessionQuery` / `sessionProjectionCache` 全无删除方法；`workspaceRegistry.delete` 删的是**工作区注册**并保留全部会话日志。README 原文三重佐证。所以删除必须由插件自己做文件系统操作——这正是本 effort 的核心结论。

**风险点**：删除运行中的会话会让下一个写入批次**静默复活**日志；若在批次中途失败则 `drainPaused`，用户的回合以持久化写入错误告终。故运行中的会话**硬拒绝**。