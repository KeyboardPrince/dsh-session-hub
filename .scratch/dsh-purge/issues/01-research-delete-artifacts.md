# 研究：删除一个会话需要清掉哪些磁盘与注册表状态

Type: research
Status: open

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
