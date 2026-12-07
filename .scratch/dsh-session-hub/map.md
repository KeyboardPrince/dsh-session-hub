# dsh-purge — 地图

## Destination

一个已安装、并在此 GUI（http://127.0.0.1:19387）中提供 UI 的插件 `dsh-purge`：在会话行「...」菜单最下方新增「删除会话」（单击弹出确认，确认后**就地销毁**该会话的日志目录与投影缓存，并级联销毁它的子代理子会话，**不可恢复**）。

> **历史注记（勿据此理解当前行为）**：本目标最初写的就是「永久删除 + 中文确认弹窗」（`dfac224` 之前）。随后用户报告「点击删除会归档，点击删除归档也没用」，根因是客户端用 `archiveSession` 收尾而归档是**搬家不是删除**；修复（`dfac224`）之后，语义在 `b8c865f` 被整体改成**移入回收站**。`map.md` 下方 `Decisions so far` 里描述的都是那一串形态，保留作决策史，**不代表现在的行为**。现在语义已回到永久删除（见「第三次形态决策」）。

> **第二次回退**（`2b83ef8`）：目标一度包含第二项「批量管理…」（order 450）弹窗——多选批量移入，以及回收站的恢复 / 彻底删除 / 清空。用户 (m00124) 逐字要求「回退到没做会话管理界面的时候」，落点定为 `b8c865f`（设置页出现之前）：`client.js` 1508 → 869 行，只剩一行菜单项 + 确认弹窗。**宿主侧端点与 `state.json` 保留未删**（`deleteMany`/`annotate`/`settings`/`cleanTrash`/`restore`/`purgeTrash`/`emptyTrash`），代价是它们现在没有任何界面调用方。

> **第三次形态决策（当前）**：语义从「移入回收站」回到**永久删除**。用户在三个候选里逐字选了「（我选A）」，A = 让行菜单变成真的永久删除。理由是**否决永久删除的前提被回退自己取消了**：`b8c865f` 当年靠两条理由否决它——① 用户硬需求里有「撤销」；② **没有界面的回收站严格劣于永久删除**（文件只进不出）。第二次回退删掉了回收站的界面入口，第 ② 条因此**成了现状**：说销毁不销毁、占着盘、还没有恢复入口，而 `client.js` 的文案一直写着「彻底清除、无法恢复」。宿主端点全部保留不删（用户抱怨的一直是界面不是 API）。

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
- [决定：回退到 `b8c865f`，只留一行菜单项]（用户 m00124 逐字：「回退到没做会话管理界面的时候」）：`git checkout b8c865f -- client.js test/client-selftest.mjs test/settle-check.mjs`，`client.js` 1508 → 869 行。**`index.js` 不跟着回退**——那会丢掉 `ea288b2` 的路径穿越栅栏（`trashEntryFor` 的前缀包含复检，`isSessionId` 单独不够因为 `'..'`/`'.'` 能通过并塌回 `<DSH_HOME>`，`purgeTrash` 会递归删掉整个 harness home）。同理不回退 `9e789ad` 提交的验证工具链（`.scratch/run-all.mjs`、`check-anchors.mjs`、`redverify-*.mjs`、`.gitignore`）。回退后必须重锚：23 条 client.js 变异里 17 条随被删代码一起死亡，`check-anchors` 从 `20/39` 变成 `22/22`（只留 4 条 client.js 变异 + 18 条宿主/收尾类）。
  - **教训（比这次回退本身更值钱）**：`check-anchors` 在**回退前的 HEAD 上就已经是 `33/39`**——6 条锚点早就腐烂，而 README 却声称 `39/39`。锚点表与真实代码的关系是**约定**不是编译期约束，它每次都得跟着代码一起动。
  - **本机第三个腐烂来源**：`core.autocrlf=true`（无 `.gitattributes`），所以 `git checkout <rev> -- <file>` 会把 LF 写成 CRLF，让所有多行锚点**整批假死**。`.scratch/fix-eol.mjs` 就是为此写的（`node .scratch/fix-eol.mjs <file...>` 把 CRLF 归一回 LF）。看到「全表同时失效」时，先归一化行尾再判断锚点是否真死了。
- [决定：删除语义回到永久删除]（用户 (m00800) 在三个候选里逐字选「（我选A）」）：`purgeSession` 的落点从 `trashSession`（搬运）改为 `destroySession`（`removeIfPresent` 就地销毁），保住三样东西——**先驱逐后删文件的顺序**、**幂等分支**、**驱逐前收集 descendants 的级联**（这三样是 `b8c865f`/`ea288b2` 之后加的，`4c844a7` 那版纯删除没有，不能照抄）。`cascaded` 项的字段从 `trashed` 改成 `removed`；返回值去掉 `trashed`/`entryId`，客户端与测试形状不变。回收站 7 个宿主端点**保留不删**。`trashEntryDir` 随删除路径失去调用方而删掉，`movePath` 只被 restore 使用仍在。**新变异「回退成先移进回收站」**钉住文案与行为的一致性。
  - **配套治标**：删除后等 `reapWindowMs()`（默认 300 ms，`$DSH_PURGE_REAP_MS` 可覆盖）复查并再删一次被宿主异步 dispose flush 复活的缓存/目录，结果如实回应在 `revived`/`revivedDirs`/`revivedCache`。只有真驱逐过才付这个等待。这是治标不是治本（窗口仍是竞态），`host-selftest` 用一个真会迟到的假 flush（40 ms 写回、窗口 120 ms）钉住。
  - **过程中挖出的两个测试缺陷**（比改动本身值钱）：① `path-resolution-check` 原来比**数量**（`dirs == cacheFiles`），而机器上一个孤儿缓存与一个幻影目录**恰好抵消**，让确实有缺陷的状态报绿——改成集合比较 `CACHE WITHOUT DIR`，断言立刻点名肇事者；② red-verify 的变异把 e2e 合成会话改名成 `.bak` 后，e2e 只按精确路径清理的护栏**扫不到它**，把垃圾泄漏进用户真实 home（已手工清掉）——根治是 `test/guard.mjs` 新增 `sweepSyntheticResidue`（按合成标记清扫，同步实现，`process.on('exit')` 注册在造文件**之前**），`guard-check` 因此从 9 项扩到 21 项，含「真实形状的目录绝不能被删」的 REGRESSION 断言。
  - **变红覆盖一度丢失又找回**：删除不再往回收站放条目后，「保留期清理忽略时间窗口」失去覆盖（`cleanTrash` 无从可扫）。修法是测试用 `seedTrashEntry()` **手工造条目**（照 `meta.json` 的形状），而不是放弃断言。`check-anchors` 26/26、`redverify-all` caught=22、`extra` caught=4。
- [决定：功能冻结，转入安全审计]（用户 (m00949/m00952) 逐字：「不用补了，当前功能我很满意，检查一下有没有bug和漏洞就行」）：不再补任何功能（撤销、标签、批量界面等竞品差距维持现状）。审计修掉**两个真 bug**：① **幂等分支缺 reap**——文件早已不在的第二次点击同样先驱逐、同样招来迟到的 dispose flush，但它在驱逐后直接返回不走复查，每次「清理陈旧行」都泄漏一个孤儿缓存；修法是幂等分支内 `if (eviction.evicted===true){ await sleep(reapWindowMs()); revivedCache=await removeIfPresent(cachePath) }`。② **级联不查子会话运行状态**——父级 activity 闸只查父 id，运行中的子代理用自己的 id 报告，级联循环里「A running child」的 catch 注释是死代码；修法是每个子会话先 `sessionActivity(ctx, child)`，非空则记 `cascaded.push({sessionId, removed:false, reason:'仍在运行'})` 并跳过，父照删。**XSS 检查干净**（client.js 全文零 innerHTML/insertAdjacentHTML）；路径栅栏链与鉴权顺序复核无洞。测试 93→101 项（§13 级联运行闸、§14 幂等 reap，fake waterfall 按 `activityBySession` Map 注入），变异 22→24（复查主路径/幂等分支拆成两个锚点——`String.replace` 只替第一处，合并锚点会让另一处漏网；新增「级联不查子会话是否运行」），`check-anchors` 28/28，全套 305 项 ALL GREEN。
- [决定：第二轮全文重审（用户 (m01116)：「再检查一遍」）]：通读 index.js 全文 1332 行，又修掉**一个真 bug**：幂等分支的 reap **只清缓存不清目录**——`findSessionDirs` 在驱逐前扫描，dispose 监听器可以在扫描之后、复查之前的窗口里重新写回一个**日志目录**，`dirs.length===0` 的判断看不见它；主路径 reap 清 dirs+cache，幂等只清 cache，不对称。修法（index.js:416-429）：幂等分支 reap 改为重扫 `findSessionDirs` 逐目录 `removeIfPresent`（`revivedDirs++`）+ `removeIfPresent(cachePath)`。测试 101→102 项（§14 加「REGRESSION: the second click also reaps a resurrected LOG directory」+「the idempotent reap is reported honestly」断言，fake store dispose 命中时 40 ms 后同时写回缓存与日志目录）；变异 24→25（新增「幂等复查不清目录（第二次点击留空目录）」，锚 `for (const dir of await findSessionDirs(sessionId)) {`→`for (const dir of []) {`，实测 host-selftest 100/102）；`check-anchors` 29/29、redverify-all caught=25 missed=0、extra caught=4、全套 306 项 ALL GREEN。**不修但已复核**：deleteMany 无上限（需本机 cookie，无界面调用方）、restore 信任 meta.json 绝对路径（篡改需已有文件写权限）、并发同 id 删除交错无损坏、annotate/settings 输入校验完整、BFS 环保护正确。
- [决定：工作区列表动态排序（按最近活动）](issues/11-grilling-workspace-ordering.md)：路线图第 1 条的落点，用户「按你推荐」定案九条。两条核查改变了原计划——① DSH 的会话时间戳**只在用户发消息时**推进（`api-session/activity` 只认用户消息，`list.js:31`），所以 WorkBuddy 的「进行中自然置顶」在 DSH 不成立，**必须加「运行中」层**；② 工作区顺序是**持久顺序**（改一次 `fsync`+`rename`），所以派生顺序只装进客户端视图 `installOrder`、不落盘，且要反复重新安装（宿主推基线会覆盖）。四层排序 + 稳定兜底 + 悬停/弹层冻结 + `installOrder` 缺失时安静退回官方顺序。测试 `workspace-order-check.mjs` 25 项，变异 25→33（新增 7 条全部捕获），`check-anchors` 37/37、全套 315 项 ALL GREEN。**未验证**：排序在真实界面里的观感。
- [决定：整体深入审计与加固修复（2026-12）]：修复两处安全/数据风险并完成 `hardening/issues/01~04` 全部四项加固——① **`isSessionId` 与 `rewindSnapshotDir` 路径穿越修复**：`isSessionId` 此前放行 `'.'`/`'..'`，导致新增的 `rewindSnapshotDir('..')` 会折叠为 `<DSH_HOME>` 并被 `removeIfPresent` 递归删除；现 `isSessionId` 显式拒绝 `'.'`/`'..'`，且 `rewindSnapshotDir` 增加根目录前缀校验作纵深防御；② **`sweepOrphans` 补齐运行闸**：此前注释声称跳过运行中孤儿但代码未调用 `sessionActivity`，现已补齐；③ **`deleteMany` 数量上限已修**（`MAX_DELETE_MANY = 200`，超限返回 400）；④ **`state.json` 并发写已修**（模块级 `withStateLock` 串行队列 + 唯一临时文件名，消除 `annotate`/`settings` 并发丢更新与 `.tmp` 竞态）；⑤ **恢复的投影缓存路径冲突已修**（移动会话目录前先查 `originalCachePath`，占用则返回 409 且保留回收站条目）；⑥ **前端删除请求超时反馈已修**（30 秒 `AbortController` 超时，提示可能已在宿主执行并请核对会话列表，解锁弹窗）；⑦ `installWorkspaceOrdering` 增加同步重入保护，清理 3 个 `.bak` 残留文件并同步 `locale/*.json`。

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
- ~~是否需要「批量清理」入口~~ **已定案后又被回退**：会话行菜单「批量管理…」（order 450）→ 多选 → 串行 `deleteMany`，随 m00124 的回退一起删掉，同属那次「会话管理界面」。
- **回收站目前没有界面入口，也不再被删除写入**：宿主 `restore`/`purgeTrash`/`emptyTrash` 端点都还在，但 `client.js` 里没有任何调用方，且永久删除之后没有任何代码往回收站放新条目。历史上移动形态留下的 8 条存量条目已在本次清空（见下条）。要么接受手动搬文件，要么给这些端点找一个新的入口（仍是未决问题）。
- 客户端 localStorage 里 `dsh.conversation.<id>` 等会话级键的清理（无害死字符串）。
- **投影缓存会在删除之后被宿主重新写回（孤儿缓存）——已治标，未治本**。实测证据：`session-60c9e168-566b-4662-960b-a72af98cd6d2` 的会话目录已被移进回收站（`meta.json.trashedAt = 1791860999644`），但它的缓存文件 mtime 在搬运之后 84ms。机制在宿主源码里：`dsh-session-projection-cache/lib/index.js:316-320` 监听 `session/disposed` 后调 `flushSoft(session, "detach")`，而 `flushSoft`(:331) → `write`(:266) → `put`(:270) 是异步的。
  - **治标已做（本次）**：① 已实现——`destroySession` 在删除之后等 `reapWindowMs()` 复查并把复活的目录/缓存再删一次（`revived*` 字段如实回报）。`host-selftest` 用真会迟到的假 flush 钉住，`host-catalog-union-check` 钉住「复查必须延迟、每活删恰好一次窗口」。
  - **治本没做也不属于本插件**：② 让宿主不要在 `session/disposed` 之后写缓存。若宿主的 flush 晚于 300 ms 窗口，孤儿仍会回来。
  - **历史残留已清除（用户同意清空回收站后）**：8 条存量条目（26 MB）连同那份孤儿缓存一并删除。注意二者在不同位置——回收站条目在 `<DSH_HOME>\.dsh-purge-trash\`，孤儿缓存在 `storages\session_projcache\sessions\` 的**原路径**，清空回收站搬不到它，必须单独删那个文件。删完 `path-resolution-check` 从 9/10 变 10/10，全套 `run-all.mjs` 第一次 `ALL GREEN`。
- **清空回收站走的是文件系统，不是宿主端点**：本来可以调 `emptyTrash`，但那条路由要带浏览器会话 cookie，测试 harness 里没有凭据，于是手工 `rm -rf` 了 `<DSH_HOME>\.dsh-purge-trash\` 那 8 条。后果的差别要说清楚：**没有走 `purgeTrashEntry`，所以那道路径前缀栅栏这次没有被真实数据检验过**；它只被 `host-selftest` 的假 home 检验。端点本身仍然完好可用。

## Out of scope

<!-- 本目标之外的工作；一旦划出就不再毕业 -->
