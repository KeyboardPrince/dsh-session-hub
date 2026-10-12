# dsh-purge — 地图

## Destination

一个已安装、并在此 GUI（http://127.0.0.1:19387）中提供 UI 的插件 `dsh-purge`：在会话行「...」菜单最下方新增两项——「移到回收站」（单击即把该会话的日志目录与投影缓存**移动**进回收站，可恢复）与「批量管理…」（弹窗：多选批量移入回收站，以及回收站的恢复 / 彻底删除 / 清空）。彻底删除是本插件**唯一**销毁数据的操作，且只发生在弹窗的回收站页签里。

> **历史注记（勿据此理解当前行为）**：本目标最初写的是「永久删除 + 中文确认弹窗 + 点确认即永久删除」。那版实现了（`dfac224` 之前），随后用户报告「点击删除会归档，点击删除归档也没用」，根因是客户端用 `archiveSession` 收尾而归档是**搬家不是删除**；修复（`dfac224`）后语义整体改为**移入回收站**。`map.md` 下方 `Decisions so far` 里 2026-10 之前的工单描述的是那一版，保留作决策史，**不代表现在的行为**。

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

- [研究：删除一个会话需要清掉哪些磁盘与注册表状态](issues/01-research-delete-artifacts.md)：一个会话 = **1 目录 + 1 投影缓存 + ≤3 处 `workspace.json` id 槽**；无 SQLite、无锁文件；顺序是注册表 → 缓存 → 目录最后；**任何服务都没有删除 API**。
- [研究：客户端插件如何调用宿主端的自定义操作](issues/02-research-client-host-call.md)：`@Remote` 对第三方关闭（需第一方生成的 strict codec）；用 **`connection.fetch.register` 注册 `/api` 下的路由** + 客户端裸 `fetch`，鉴权自动继承；**绝不可**裸用 `webServer.register`（无鉴权）。
- [研究：复刻会话菜单行与「确认删除」弹窗](issues/03-research-menu-row-and-dialog.md)：弹窗**必须在行之外**（行随菜单卸载）；`useMenuOpenState` 是普通函数返回 `useState` 元组；样式须进 `document.head`；`order: 500`；行内**恰好一个** `role="menuitem"` 按钮。
- [研究：插件清单、中文文案与客户端产物交付](issues/04-research-manifest-locale-and-boot.md)：`package.json` 顶层 `meta` **不被读取**，中文卡片靠 `locale/*.json`；plain-JS 客户端半**无需构建**；工厂 `id` 必须等于包名；`dsh.client.inject` 只管依赖到达、不管激活。
- [决定：删除语义——删到什么程度、能否撤销](issues/05-grilling-delete-semantics.md)：彻底清除日志＋全部引用＋缓存，**不可撤销、无回收站**；因此确认弹窗是唯一安全网。
- [决定：会话正在运行时如何防止自毁](issues/06-grilling-live-session-guard.md)：**硬拒绝运行中的会话**（用 harness 自己的 `workspace/session-activity` 水闸判定）；**允许删除当前打开的会话**，删完跳空白新会话。
- [决定：「删除归档」的确切含义与两行的可见性、排序](issues/07-grilling-archive-delete-meaning.md)：两行是**同一个永久删除操作**、只是文案不同；**一行按状态切换**；`order: 500`；删除连带清 `archivedSessionIds`。
- [决定：确认弹窗的形态与文案](issues/08-grilling-confirm-dialog-shape.md)：官方同款**模态弹窗**（危险色确认按钮 + pending 态 + 失败态），不做 portal；是本 effort 中**唯一可逆的形态选择**。
- [决定：是否同时向 Agent 暴露删除工具（范围）](issues/09-grilling-agent-tool-scope.md)：**不注册 agent 工具**，只做 UI；宿主侧仍实现为单一可复用方法。
- [任务：实现 dsh-purge 并在此 GUI 中验证](issues/10-task-implement-and-verify.md)：**已安装（`application: applied`）并验证**——活体 slot 确认 `dsh-purge.delete` order=500 active；74/74 自动化测试通过（含对真实 harness home 的 e2e，20 个真实会话逐字节不变）。**视觉与真实点击链路未验证**（本会话无浏览器控制权）。⚠️ 这份工单第 48 行也是**误删 4 个真实会话**的事故记录，`test/guard.mjs` 由此而来。
- [决定：删除语义改为「移入回收站」]（`b8c865f`）：无回收站的永久删除被否决。理由有二——用户最初的硬需求里就有「撤销」；且**没有界面的回收站严格劣于永久删除**（文件只进不出），正是用户点名不可接受的「理论上正确但没用」。宿主侧因此多出 `restore`/`purgeTrash`/`emptyTrash` 三个 action，且 `meta.json` 必须记**原始绝对路径**（恢复时不重新推导 project key，后端不暴露那个信息）。
- [决定：删掉设置页，功能入口改为会话行菜单的「批量管理」弹窗]（`m02693`/`m02700`，用户逐字：「会话管理删掉吧，感觉没用，而且你做的也不好看」「全删掉，批量删除挪到会话的...里面，改为批量管理」）：`settings.section` 页整体删除。**根因是位置不是功能**——把标签/备注/优先级编辑器塞进表格单元格，那一列自然宽度≈260px，六列挤在 720px 内容列里必然溢出，所以截图里表头折行、textarea 被切。弹窗因此**不做表格**：单列两行（标题 / `工作目录 · 大小`）。**保留**宿主 `annotate`/`settings`/`cleanTrash` 端点与 `.dsh-purge\state.json`（用户抱怨的是页面不是 API；删宿主代码风险大、可见收益为零），代价是这三个端点**暂时没有界面调用方**，已在 README 与该弹窗的 GLOSSARY 条目里如实标注。
- [决定：变红验证的锚点表只留一份]：`.scratch/redverify-all.mjs` 与 `redverify-extra.mjs` 各自 `export const MUTATIONS`，`.scratch/check-anchors.mjs` 直接 import 它们。此前三份手抄的锚点表在删设置页后**同时腐烂 11 条**，而 `String.replace` 只替第一个命中——锚点重复会让变异静静注入到别处、报告却仍写「已捕获」。现在命中数 ≠1 一律算失败、不计入 `caught`。

## Notes（追加）

- **用户已选择执行模式**：直接实现、用 `install_bundle` 安装，并在本 GUI 中验证（覆盖 wayfinder 只做规划的默认）。执行工单：`10-task-implement-and-verify`。
- **术语已定**：见仓库根 `GLOSSARY.md`。核心区分是「归档（可逆状态）」vs「永久删除（不可恢复销毁）」。
- **验证纪律**：删除不可逆，因此只允许用**专门创建的测试会话**验证删除，绝不触碰用户已有会话。e2e 测试内置了「运行前后对全部真实会话做清单比对，任何真实会话变动即失败」的护栏。
- **环境缺陷已修**：`C:\Users\Administrator\.dsh\profiles\desktop\pnpm-workspace.yaml` 中 `dshmarket` 的两条 `minimumReleaseAgeExclude` 规则因 pnpm 的「首个同名规则即返回」语义而互相遮蔽，导致**任何**插件安装都会失败。已合并为一条 union（用户批准），备份 `.dsh-purge-backup`。

## Not yet specified

- 删除后若某工作区的 `sessionIds` 变空，工作区条目本身是否保留（当前行为：保留——注册表按 header 校验并读时过滤，无需插件干预）。
- 会话删除后，`.dsh/attachments` 里仅被该会话引用的附件会成为孤儿（附件是**不可变共享**的，无引用计数，回收不安全）；以及 `%TEMP%\dsh-spill-*\session-<hash>` 溢出目录的清理。
- 删除**父会话**时，其 `origin: "subagent"` 的子会话会从侧栏消失但**留在磁盘上**（`ctx.subagents.listDescendants`）——是否连带删除。
- 是否需要键盘快捷键（现有菜单行有 Ctrl+Alt+G / Ctrl+Alt+F）。
- ~~是否需要设置页~~ **已定案（否决）**：做过一版 `settings.section`「会话管理」页（批量清理、搜索、标签/备注/优先级、占用大小、保留期），用户看了实际截图后逐字要求「会话管理删掉吧，感觉没用，而且你做的也不好看」「全删掉，批量删除挪到会话的...里面，改为批量管理」。页已整体删除，功能入口改为会话行菜单里的「批量管理」弹窗（含恢复/彻底删除）。宿主侧的 `annotate`/`settings`/`cleanTrash` 端点与 `state.json` **保留未删**（用户抱怨的是页面不是 API），因此目前**没有界面调用方**。
- ~~是否需要「批量清理」入口~~ **已定案**：会话行菜单「批量管理…」（order 450）→ 多选 → 串行 `deleteMany`。
- 客户端 localStorage 里 `dsh.conversation.<id>` 等会话级键的清理（无害死字符串）。

## Out of scope

<!-- 本目标之外的工作；一旦划出就不再毕业 -->
