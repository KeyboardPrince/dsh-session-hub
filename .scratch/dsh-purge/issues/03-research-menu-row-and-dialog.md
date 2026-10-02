# 研究：复刻会话菜单行与「确认删除」弹窗

Type: research
Status: open

## Question

插件要在 `sidebar.workspaces.session.menu.item` 里加一行，点开后弹出一个**看起来和官方一模一样**的确认弹窗。因为禁止 import 客户端包，必须把官方的标记与 CSS 抄进插件。

需要交付：

1. **MenuItemButton**：确切 props、渲染出的 DOM 结构、完整 CSS（类名 + 声明）、`separatorBefore` 与 `shortcut` 如何渲染。给可粘贴的 plain-JS JSX 与 CSS 文本。
2. **确认弹窗**：官方归档流程是怎么从菜单行打开确认弹窗的（Modal 原语？槽位？局部 state？）？给出确切代码路径（函数名 + 行号）与弹窗的标记 / CSS，包括标题、说明、确认 / 取消按钮、pending 态。
3. **关闭菜单**：`useMenuOpenState` 确切返回什么？菜单行执行后怎么关掉菜单？注意 README 说键盘遍历与焦点回归**读 DOM**，且每行必须渲染一个 `role="menuitem"` 的 `<button>`。
4. **图标**：菜单行图标如何渲染（内联 SVG React 元素）？图标是否属于 primitives 包？若不能 import，给出所需原始 SVG path 数据，或明确说明必须自绘。
5. **排序**：要放在最后（`archive`=400 之后），插件应注册什么 `order`？确认升序与并列时的打破规则。
6. **完整最小骨架**：plain-JS 客户端半注册**一行**菜单项，渲染带图标与文案的 `role="menuitem"` 按钮，点击后关闭菜单并打开带「确认删除 / 取消」的本地确认弹窗。

## Context

- 目标槽位：`sidebar.workspaces.session.menu.item`；owner props `{ sessionId, displayTitle }`；hook 上下文 `menuOpenState`。
- 已占用：pin=100、rename=200、fork=300、archive=400。
- 官方实现源码：`C:\Users\Administrator\AppData\Local\Temp\pkg-uiworkspace\lib\client.js`（确认弹窗约在 3464–3590 行）；该包 README：`C:\Users\Administrator\AppData\Local\Temp\pkg-uiworkspace\README.md`；primitives：`C:\Users\Administrator\AppData\Local\Temp\dshpkgs\dsh-client-ui-primitives\`。
- 研究成果请写在**本工单的 `## Answer`** 里。

由 research 子代理并行解决。

## Answer
