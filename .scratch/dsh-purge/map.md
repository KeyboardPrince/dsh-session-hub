# dsh-purge — 地图

## Destination

一个已安装、并在此 GUI（http://127.0.0.1:19387）中**验证可用**的插件 `dsh-purge`：在会话行「...」菜单最下方新增「删除会话」/「删除归档」，点击后弹出中文确认弹窗，点「确认删除」即**永久**删除该会话——会话日志文件及其在注册表 / 缓存 / 索引中的全部引用——且不破坏 Harness 其余状态。

## Notes

- 领域：DSH Cordis 插件（宿主半 + 客户端半）、会话持久化、工作区注册表。
- 每次开工先读技能：`cordis-plugin-development`、`grilling`、`domain-modeling`。
- 工作区：`C:\Users\Administrator\Desktop\plugin\dsh-purge`（空仓库，git 已 init，分支 `main`，尚无提交）。
- 用户使用**中文**；面向用户的文案与最终回复都用中文。
- 目标槽位：`sidebar.workspaces.session.menu.item`。owner props `{ sessionId, displayTitle }`；hook 上下文 `menuOpenState`。顺序**升序**，已占用 pin=100、rename=200、fork=300、archive=400。
- 硬约束：客户端插件**不得** import 任何 Harness 客户端包（如 `@deepseek-ai/dsh-client-ui-primitives`）——必须自行复刻标记与 CSS，只用 `--dsw-alias-*` 主题令牌。
- 硬事实（已核实，勿再假设）：`sessionController`、`sessionPersistence`、`sessionQuery`、`workspaceRegistry` **都没有删除会话的 API**；`dsh-session-persistence-jsonl` README 原文：「Nothing deletes session files — logs accumulate under `root` until removed externally; the seam has no deletion API」。**因此删除必须由插件自己做文件系统操作。**
- 已知磁盘布局：会话日志 `C:\Users\Administrator\.dsh\sessions\--<normalized-cwd>--\<session-id>\session.v4.jsonl.zstd`；归档/固定状态在 `C:\Users\Administrator\.dsh\storages\workspace.json`；投影缓存 `C:\Users\Administrator\.dsh\storages\session_projcache\sessions\<session-id>.json`。
- 官方「点击菜单行 → 二次确认」先例：归档流程的「停止并归档此会话？」弹窗（`dsh-client-ui-workspace`）。

## Decisions so far

<!-- 索引：一行一条已关闭工单，够判断相关性即可，细节在工单里 -->

- [决定：删除语义——删到什么程度、能否撤销](issues/05-grilling-delete-semantics.md)：彻底清除日志＋全部引用＋缓存/索引，**不可撤销、无回收站**；因此确认弹窗是唯一安全网。
- [决定：会话正在运行时如何防止自毁](issues/06-grilling-live-session-guard.md)：**硬拒绝运行中的会话**（菜单行不可用并说明原因）；**允许删除当前打开的会话**，删完跳空白新会话。
- [决定：「删除归档」的确切含义与两行的可见性、排序](issues/07-grilling-archive-delete-meaning.md)：两行是**同一个永久删除操作**、只是文案不同；普通行「删除会话」/归档行「删除归档」，**一行按状态切换**；`order: 500` 排在最后；删除连带清 `archivedSessionIds`。
- [决定：是否同时向 Agent 暴露删除工具（范围）](issues/09-grilling-agent-tool-scope.md)：**不注册 agent 工具**，只做 UI；宿主侧仍实现为单一可复用方法，确认永远只属于用户。

## Notes（追加）

- **用户已选择执行模式**：直接实现、用 `install_bundle` 安装，并在本 GUI 中验证（覆盖 wayfinder 只做规划的默认）。执行工单：`10-task-implement-and-verify`。
- **术语已定**：见仓库根 `GLOSSARY.md`。核心区分是「归档（可逆状态）」vs「永久删除（不可恢复销毁）」。
- **验证纪律**：删除不可逆，因此只允许用**专门创建的测试会话**验证删除，绝不触碰用户已有会话。

## Not yet specified

- 删除后若某工作区的 `sessionIds` 变空，工作区条目本身是否保留（很可能保留——删工作区是另一回事，不该被连带）。
- 会话删除后，`.dsh/attachments` 里仅被该会话引用的附件会成为孤儿，是否需要回收（以及回收是否安全：附件是**不可变共享**的，可能被别的会话引用）。
- 是否需要键盘快捷键（现有菜单行有 Ctrl+Alt+G 重命名 / Ctrl+Alt+F 分叉之类）。
- 是否需要设置页（例如「确认方式」或「是否显示危险操作」的开关）。
- 删除失败（文件被占用、权限不足）时如何告知用户，以及部分失败（日志删了但注册表没清）如何收场。
- 是否需要「批量清理」入口（例如按工作区一次清空），这与逐条删除是不同的交互面。

## Out of scope

<!-- 本目标之外的工作；一旦划出就不再毕业 -->
