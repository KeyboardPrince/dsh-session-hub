# 02: 回收站写入引擎回归（宿主半）

**Type:** task

**What to build:** 若 01 决定接回可恢复形态：让会话删除（或新入口操作）能把会话搬入回收站而非就地销毁。搬运路径从 git 历史 `977d44a` 的 `trashSession` 恢复（`movePath` 进 `<DSH_HOME>\.dsh-purge-trash\<条目>\`，`meta.json` 记原始绝对路径），并与现行 reap 语义适配——搬运后同样存在 dispose flush 复活缓存的可能，复查逻辑按搬运形态重审。`restore`/`purgeTrash`/`emptyTrash`/`cleanTrash` 四个端点由此重新获得真实写入者。

**Blocked by:** 01（形态决策）

**Status:** needs-triage

- [ ] 搬入回收站的会话带 `meta.json`（原始绝对路径、大小、origin）
- [ ] `restore` 端点能把条目原路恢复、行回到侧栏
- [ ] 「回收站放进 sessions/ 之内」变异重新被 host-selftest 与 e2e 捕获
- [ ] 测试与 redverify 锚点同步（含恢复 trashSession 相关历史锚点）
- [ ] README/GLOSSARY 删除语义章节按 01 决策修订
