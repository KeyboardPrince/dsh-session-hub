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

**`@Remote` 对第三方插件是关闭的**——真正的天花板不在装饰器语法，而在客户端：`dsh-api-gateway` 的 `$mount` 要求每个客户端传入字段都带 `mode: 'strict'` 的生成式 codec，而严格 codec 只有第一方 Typert TS 构建管线才会产出：

```js
if (codec.mode !== "strict") throw new Error(`client api: generated Remote ${endpoint} field ... has no strict codec`)
```

**结论：用宿主 Fetch 路由，走 `/api` 之下。**这是已发布包在用的、受支持的面。

```js
// index.js —— 宿主半
export const inject = ['connection']
export function apply(ctx) {
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/dsh-purge.delete', methods: ['POST'], requestBody: 'buffered',
    fetch: async (request) => { /* 已在 Connection 的 admit() 之后 */ },
  }), 'dsh-purge: delete route')
}
```

```js
// client.js —— 客户端半，只需全局 fetch
await fetch('api/dsh-purge.delete', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ sessionId }),
})
```

**鉴权是自动的**：该路由位于 Connection 的 `/api` 路由之内，Host/Origin 栅栏 + 浏览器会话 cookie 在处理器运行**之前**就已应用。插件从不接触 token。URL 刻意写成**文档相对**（`api/...` 而非 `/api/...`），以便挂载前缀继续工作。

**关键陷阱**：`dsh-host-webserver` **自身没有鉴权**（README 原文：无 TLS、无鉴权、无 origin 策略）。因此裸 `ctx.webServer.register` 用于破坏性操作会是一个**未鉴权端点**。必须走 `connection.fetch.register`，或照抄 `dsh-host-open-in-app` 的 `connection.requestRejection(req)` 守卫。

**否决的备选**：通用 RPC 通道 `ctx.connection.rpc.handle('/chan', handler)` 功能完整且已鉴权，但**零个已发布包使用它**（全 907 个 `lib/*.js` 中 `rpc.handle(` 命中为 0）——漂移风险高于 Fetch 路由。

**注意**：voice-input bundle 是个诱饵——它本身没有 `dsh.client`，真正的浏览器半在另一个第一方 TS 包里，走的是 codegen 路径，不可模仿。