# 研究：客户端插件如何调用宿主端的自定义操作

Type: research
Status: resolved

## Question

插件要在浏览器里点「确认删除」，由**宿主进程**去删文件。第三方 bundle 的客户端半（plain JS `client.js`）到底怎么把这次调用送到自己的宿主半（`index.js`）？

需要确定：

1. 第三方 bundle 能否自定义一个「客户端可调用」的宿主方法？`@Remote` 装饰器是第一方 TS 包专有，还是插件作者也能用？若不能，替代路径是什么？
2. 客户端用什么发起调用：生成的 `ctx.remote.*` 命名空间、裸 `fetch`、`ctx.connection` 的某个 API、还是 RPC / websocket？给出作者实际会写的调用表达式。
3. **鉴权**：Web 服务用 token（`authenticatedUrl`）。页面里的 `fetch` 会自动带凭证，还是插件必须自己取 token？
4. 用 `ctx.webServer.register({ path, handler })` 注册**普通 HTTP 路由**是不是可行的作者路径？`WebRoute` 的确切形状？`registerFallback` 何时用？
5. 已发布的 `@deepseek-ai/dsh-experimental-voice-input-bundle` 是否有完整的宿主↔客户端通信范例？用几行伪码描述它的模式。
6. **结论**：在本版本上，第三方插件「从槽位按钮触发宿主端破坏性文件操作」最稳、风险最低的单一模式，附宿主 + 客户端最小代码骨架。

## Context

- 已核实的宿主服务面：`ctx.webServer`（`register` / `registerUpgrade` / `registerFallback` / `tapIndex` / `renderIndex`）、`ctx.connection`（`rpc` / `fetch` / `createSharedFetchHandler('/api')` / `authenticatedUrl` / `admit`）、`ctx.typertGateway.invoke`。
- 已提取可读副本：`C:\Users\Administrator\AppData\Local\Temp\dshpkgs\dsh-api-gateway\`、`...\dsh-client-connection\`、`...\dsh-api-session-controller\`、`...\dsh-experimental-voice-input-bundle\`；插件参考 `C:\Users\Administrator\AppData\Local\Temp\dsh-refs\references\`。
- Web GUI：http://127.0.0.1:19387
- 研究成果请写在**本工单的 `## Answer`** 里。

由 research 子代理并行解决。

## Answer
