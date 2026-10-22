# 03: 回收站管理弹窗（客户端半）

**Type:** task

**What to build:** 回收站页签/弹窗：逐条列出 `list.trash` 返回的条目（标题、占用大小、移入时间），每条提供「恢复」（`restore`）与「彻底删除」（`purgeTrash`，带自己的确认），页签级提供「清空」（`emptyTrash`，带确认）。四个现成端点由此终于有界面调用方。样式沿用 `dshpurge-` 前缀与主题令牌。

**Blocked by:** 01（形态决策）、02（写入引擎——没有写入者时弹窗只能操作历史条目，联调不了完整闭环）

**Status:** needs-triage

- [ ] 列表显示回收站条目与元数据（title / sizeBytes / trashedAt / origin）
- [ ] 恢复后该会话的行回到侧栏默认视图，文件原路返回
- [ ] 彻底删除与清空各有独立确认，走 `purgeTrash` / `emptyTrash`
- [ ] 空回收站与条目损坏（无 meta.json）的展示降级不报错
- [ ] `client-selftest` 覆盖
