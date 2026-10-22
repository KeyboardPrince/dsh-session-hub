# 06: 研究——删除会话后附件与溢出目录的残留范围

**Type:** research

**What to build:** 不写产品代码。弄清两个残留面并把结论落盘：① `%TEMP%\dsh-spill-*\session-<hash>` 溢出目录由谁生成、删除会话后是否会残留、能否安全清理；② `.dsh/attachments\` 在会话删除后的引用情况（既有结论：内容寻址、不可变共享、无引用计数、回收不安全——确认或更新）。

**Blocked by:** None (can start immediately)

**Status:** needs-triage

- [ ] 溢出目录的生成方（spill-local 服务）与清理时机查清，引用宿主源码行号
- [ ] 溢出目录是否按会话隔离、删除后清理是否可能误伤在用会话，有结论
- [ ] 附件结论与 dsh-purge map.md 既有记录核对，一致或更新
- [ ] 结论以 `## Answer` 写回本工单并回填 dsh-purge map.md（Not yet specified 相应条目）
