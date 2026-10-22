# 03: restore 的缓存路径冲突检查

**Type:** task

**What to build:** 恢复回收站条目前检查 `manifest.originalCachePath` 是否已被占用：被占用时返回 409 `restore-conflict`（与目录冲突同款语义），而不是让 `rename` 抛错进入半残状态、或走 EXDEV 复制分支静默覆盖现有缓存。目录冲突检查已有，本工单把缓存补齐。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] `originalCachePath` 已存在时 restore 返回 409，回收站条目完好无损
- [ ] 未占用时行为不变（200，缓存原路恢复）
- [ ] `host-selftest` 覆盖占用/未占用两条路径
- [ ] README「已知不修项」中 restore 条目更新
