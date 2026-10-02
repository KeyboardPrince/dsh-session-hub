# 任务：实现 dsh-purge 并在此 GUI 中验证

Type: task
Status: open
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
