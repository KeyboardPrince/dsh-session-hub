# 04: 删除请求加前端超时

**Type:** task

**What to build:** 确认弹窗的删除请求带 AbortController 超时（30 秒，远大于宿主最长路径 reap 上限 5 s + 删除重试）。超时时弹窗显示「删除请求超时」的明确错误、可关闭重试，而不是永远停在「正在删除…」。注意：超时不代表删除未发生——错误文案必须不暗示可以当无事发生。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 超时触发时弹窗显示明确错误且可关闭
- [ ] 错误文案说明「请求可能已在宿主执行，请核对会话列表」
- [ ] 正常路径（30 秒内完成）行为不变
- [ ] `client-selftest` 覆盖超时分支
