# 01: 给批量删除加请求数上限

**Type:** task

**What to build:** 向 `api/dsh-purge.api` 发 `{action:'deleteMany', sessionIds:[…]}` 超过上限（200，对齐竞品惯例）时，返回 400 与说明上限的错误消息，而不是静默串行删到天荒地老。上限以内的行为与现在完全一致。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 超过上限的 deleteMany 返回 400，错误消息说明上限数值
- [ ] 上限以内（含恰好 200）行为不变，逐行报结果、失败不中断
- [ ] 上限值是具名常量，`host-selftest` 覆盖超限与不超限两条路径
- [ ] README「已知不修项」中 deleteMany 无上限的条目更新
