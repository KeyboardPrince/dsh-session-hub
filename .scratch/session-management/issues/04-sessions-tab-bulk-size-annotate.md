# 04: 会话页签——批量删除 + 占用大小 + 标签/备注/优先级

**Type:** task

**What to build:** 会话页签逐行列出宿主 `list` 返回的会话（标题、工作目录、`sizeBytes`、已有标注），勾选后走 `deleteMany` 串行删除，每行可展开编辑标签/备注/优先级（走 `annotate`）。运行中的行复选框禁用并说明原因，「全选」跳过它们。布局必须过 01 决策——两次翻车都是位置问题不是功能问题：720px 内容列里的设置页表格、塞进表格单元格的编辑器。

**Blocked by:** 01（形态决策）、`.scratch/hardening/issues/02`（state.json 写串行化——标注功能并发前置）

**Status:** needs-triage

- [ ] 批量删除逐行报结果（ok/removedDirs/alreadyGone 或错误），失败不中断整批
- [ ] 每行显示 `sizeBytes`，无法取得时降级显示
- [ ] 标签去重截断（≤32 个）、备注截断（≤4000 字）、优先级非负整数，重开弹窗后仍在
- [ ] 运行中会话行禁用并说明原因
- [ ] 空列表、超长标题、超长 cwd 的展示降级
- [ ] `client-selftest` 覆盖
