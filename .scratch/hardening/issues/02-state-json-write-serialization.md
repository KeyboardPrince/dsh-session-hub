# 02: state.json 写入串行化

**Type:** task

**What to build:** `annotate` 与 `settings` 的读改写走单写者队列，消除并发丢更新；`state.json.tmp` 交错写坏文件的理论窗口随之消失。读取端对损坏文件的容错（返回空状态）保持不变，作为最后防线。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 并发多个 `annotate` 请求同一会话，最终 `state.json` 保留最后一次的完整写入且文件是合法 JSON
- [ ] `annotate` 与 `settings` 并发不再互相覆盖对方的字段
- [ ] 写队列在 `host-selftest` 有并发用例钉住
- [ ] README「已知不修项」中 state.json 并发条目更新
