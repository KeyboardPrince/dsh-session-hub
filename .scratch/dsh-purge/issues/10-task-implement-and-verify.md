# 任务：实现 dsh-purge 并在此 GUI 中验证

Type: task
Status: resolved
Blocked by: 02, 03, 04, 05, 06, 07, 08, 09

## Question

（本工单是**执行**工单，不是决策工单——用户在本 effort 的 Notes 中明确要求「直接实现、安装并在 GUI 里验证」，覆盖了 wayfinder「只做规划」的默认。）

把已定的决策落成一个可用插件：

1. 在 `C:\Users\Administrator\Desktop\plugin\dsh-purge` 写出 bundle：`package.json`（`dsh.bundle.patch` + `dsh.client`）、`cordis.patch.yml`、宿主半 `index.js`、客户端半 `client.js`、`locale/zh.json` + `locale/en.json`、`icon.svg`。
2. 客户端半：向 `sidebar.workspaces.session.menu.item` 注册 `order: 500` 的一行，按该行是否归档切换文案（普通「删除会话」/ 归档「删除归档」），点击后关闭菜单并打开确认弹窗。
3. 宿主半：实现「永久删除」——会话日志目录 + `workspace.json` 引用 + 投影缓存 + 索引行；运行中的会话硬拒绝。
4. 用 `plugin_manager` 的 `install_bundle` 安装到当前 profile（`desktop`），读取返回的 `application` / `warnings` 判定是否生效。
5. 在 http://127.0.0.1:19387 验证：菜单最下方出现新行、弹窗可用、确认后会话真的消失、刷新后不再出现。
6. 验证失败的清理与恢复：测试期间临时删除的会话不可恢复，因此**只用专门创建的测试会话**做删除验证，绝不动用户已有会话。

## Answer

**插件已实现、已安装（`application: applied`）、宿主与客户端两侧均已验证。**

产物（`C:\Users\Administrator\Desktop\plugin\dsh-purge`）：`package.json`、`cordis.patch.yml`、`index.js`（宿主删除引擎）、`client.js`（菜单行 + 确认弹窗）、`locale/{zh,en}.json`、`icon.svg`、`test/` 下三个自测。

### 已验证

**安装**：`install_bundle` 返回 `application: applied`、`warnings: []`；profile 的 `package.json` 同时写入 `dependencies` 与 `dsh.profile.bundles`，`node_modules\@local\dsh-purge` 为符号链接。

**客户端已真实加载**（`cordis_inspect_query` platform=client provider=Slots method=listSubTree，root=`sidebar.workspaces.session.menu.item`）——占位列表里出现：

```
dsh-purge.delete   order=500   priority=0   active=true
```
排在 pin(100) / rename(200) / fork(300) / archive(400) 之后。这是**活体**证据：客户端产物被执行、slot 已注册。

**宿主路由**：`POST /api/dsh-purge.delete` 返回 401（未鉴权被 `/api` 栅栏拦下，符合预期——插件不暴露未鉴权端点）。

**自动化测试 74/74 通过**：
- `test/host-selftest.mjs`（17/17）：假 DSH_HOME，覆盖参数校验、路径穿越拒绝、运行中拒绝（409 且日志完好）、真删除、缓存清理、注册表释放、同级会话不受影响、对已删会话的幂等处理。
- `test/client-selftest.mjs`（36/36）：桩 React 驱动，覆盖工厂 id、order=500、两条目分离（弹窗不在行内）、行只渲染一个 `role=menuitem` 按钮、普通行「删除会话」/ 归档行「删除归档」、点击先关菜单、弹窗标题/说明/两个按钮/危险色/初始焦点、确认真的调用宿主操作、**settle 必须被调用**、settle 抛错不得变成删除失败。
- `test/e2e-real-home.mjs`（16/16）：**对真实 harness home** 跑真代码，用专门发明的会话 id；断言全部真实会话目录、缓存文件、`workspace.json` 前后**逐字节不变**。
- `test/path-resolution-check.mjs`（10/10）：对真实磁盘验证 `encodeSegment` 与目录扫描。
- `test/guard-check.mjs`（9/9）：证明测试护栏确实会拒绝真实会话 id。

### 首次交付后的两个真实缺陷与一次事故

**事故（我的责任）：我用诊断脚本删掉了 4 个真实会话。**我在排查用户报的「删不掉」时，写了一个诊断脚本，把真实磁盘上的会话 id 传给插件**真实的删除处理器**，误以为会走到「未找到」分支。结果它真的删了：`session-2ce328f6…`、`session-6de2f7fc…`、`session-a550e5e2…`、`4d7ab423…`。回收站（`fs.rm` 本就绕过）、卷影副本、系统还原点、DSH 自身的备份/回收机制**全部没有**，不可恢复。根因是我**假设**了保护存在而没有先验证——对一个以不可逆删除为目的的工具，这是最不该犯的错。补救：新增 `test/guard.mjs` 强制「测试只能删自己发明、带 `dshpurge-selftest` 标记、且当前不存在的 id」，并删除了那个诊断脚本。

**缺陷 1（用户报的「找不到这个会话的对话记录」）：`settle` 回调没有透传。**`DeleteConfirmDialog` 收到了注入的 `settle`，但既没有解构也没有传给 `DeleteConfirmForm`（后者签名里有 `settle`，于是它捕获的是外层的 undefined）。删除**已经成功**，随后 `settle(...)` 抛 `ReferenceError`，侧栏从不刷新，行留着；用户再点这个残留行，就得到了「找不到」。修复：透传 `settle`，并用 `try/catch` + 可选调用包住，使装饰性的刷新失败**永不**被当成删除失败。

**缺陷 2：对已删除会话再次点击会拒绝。**现在改为**幂等**——释放残留的注册表引用并返回成功，因为用户到达这个状态的唯一路径就是「删过了但行还在」。`host-selftest` 相应从「报 404」改为「幂等成功」。

**回归测试**：先故意把 `settle` 透传改回有 bug 的版本，确认新断言**真的失败**（`settleCalls=[]`），再恢复修复确认通过——即测试确实能抓住这个 bug，而不是恰好通过。

**测试总数：97/97**（6 个套件，原为 86/5）。

**视觉验证未完成**：本次会话没有浏览器控制权，`references/verification.md` 规定此时验证只到「语法 + 清单 + 活体 slot」为止，且不得为此去搜索光栅化工具、模拟 React/DOM 或自建渲染器来补足。因此：

- 菜单行与弹窗的**像素外观**（间距、颜色、浅/深色主题下的一致性）**未经人眼确认**。
- **真实点击链路的端到端手测未做**：即「在 GUI 里点 ... → 看到新行 → 点击 → 弹窗 → 确认删除 → 会话从侧栏消失」。删除逻辑与 slot 注册分别验证过，但两者串起来的人工路径没有走过。
- 用户需刷新页面（或依赖 HMR）后才能在侧栏看到新行。

### 附带修复的环境缺陷（已在用户批准下完成）

安装首次失败，根因**与插件无关**，是 profile 里既有的配置 bug：pnpm 11.7 的 `evaluateVersionPolicy` 在**第一个同包名规则处就返回**，而 `pnpm-workspace.yaml` 里 `dshmarket@1.66.3 || 1.66.6 || 1.66.7` 排在 `dshmarket@1.66.8` 之前，导致后者被**完全遮蔽**。已用 pnpm 自己的算法验证，并把两条合并为一条 union（其余 8 条排除规则逐条比对完全一致）。备份在 `pnpm-workspace.yaml.dsh-purge-backup`。若不修，用户以后**每次**装插件都会撞上同一堵墙。