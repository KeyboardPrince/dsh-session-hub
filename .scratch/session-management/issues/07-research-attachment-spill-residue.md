# 07: 研究——删除会话后附件与溢出目录的残留范围

**Type:** research

**What to build:** 不写产品代码。弄清两个残留面并把结论落盘：①会话日志的临时溢出目录由谁生成、删除会话后是否残留、能否安全清理；②附件在会话删除后的引用情况（既有结论：内容寻址、不可变共享、无引用计数，回收不安全，确认或推翻它）。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 溢出目录的生成方与清理时机查清，引用宿主源码位置
- [ ] 溢出目录是否按会话隔离、删除后清理是否可能误伤在用会话，有结论
- [ ] 附件结论与 dsh-purge map.md 的既有记录核对，一致或更新
- [ ] 结论以 `## Answer` 写回本工单，并回填 dsh-purge map.md 的 Not yet specified 相应条目
