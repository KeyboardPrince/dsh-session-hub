# 研究：复刻会话菜单行与「确认删除」弹窗

Type: research
Status: resolved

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

**三条改变实现方式的发现：**

1. **弹窗不能放在菜单行组件里。**官方源码原文：*"The dialog lives outside the row menu because the row unmounts with the menu"*。点行 → `setMenuOpen(false)` → 行随菜单卸载。**必须**是两个条目：行写共享 store，另一个 `shell.overlay` 条目渲染弹窗（官方归档与重命名都如此）。
2. **`useMenuOpenState` 不是 React hook**，实为 `() => state` 的普通函数，返回 owner 的 `useState` 元组 `[open, setOpen]`。行里写 `const [, setMenuOpen] = useMenuOpenState()`。
3. **样式必须进 `document.head` 的全局 `<style>`**——菜单是 `portal: true`、渲染在 `document.body` 下，不在插件子树里。

**`MenuItemButton` 的确切结构**：外层 `div.itemWrap` 是**必需**的（分隔线的兄弟选择器依赖它）；内部**恰好一个** `role="menuitem"` 的 `<button>`（菜单的键盘遍历查 `button:not(:disabled)`，Tab 选中判定读 `role`，焦点回归读 `closest('button[role="menuitem"]')`——第二个按钮会污染这三者）。`.danger` 变体提供错误色文案与危险色 hover 底色。

**排序**：注册 `order: 500`。官方 README 用的就是这个值并注明「places the row after the shipped Archive (400)」。显示顺序 = `priority` → `order` → 插入顺序（V8 sort 稳定）。不要用 400 与 archive 并列——那取决于哪个 `inject` 回调先跑。

**确认弹窗**：官方归档弹窗 = `Modal` 原语 + 插件私有请求 store + `shell.overlay` 槽。两个 footer 按钮都是 `variant: "outline"`，确认按钮额外挂 `.deleteAction` 变红；pending 态 = 两个按钮 `disabled` + 一行 `role="status"`；错误 = 一行 `role="alert"`。**in-flight 期间不可取消**（`if (archiving) return`）。

**必须一并复刻的行为**（不只是外观）：`[data-dsh-automatic-focus]` 抑制焦点环；每文档一个模态层栈、只有顶层吃 Escape、Tab 陷阱**让路给打开的菜单**；`data-modal-autofocus` 指定初始焦点（**不要**用 React `autoFocus`）；IME 守卫 `event.isComposing || keyCode === 229`。

**图标**：`IconForkOutlineRegular` 与 `IconDeleteOutlineRegular` **不存在**（分别是 `IconBranchOutlineRegular` 与 `IconTrashOutlineRegular`）。因禁止 import，已从 primitives 的 `lib/index.js` 抄出原始 path 数据自绘。`.itemIcon svg{width:14px;height:14px}` 是 CSS 声明，会**覆盖** SVG 的 width/height 属性。

**令牌**：`practices.md` 只允许 `--dsw-alias-*`，但 primitives 实际还用到 `--dsw-radius-md`、`--dsw-elevation-prominent`、`--ds-transition-duration` 等。已核实这些**全部存在于宿主主题的 `:root`**（416 个令牌定义），因此照抄原令牌并加字面兜底，而非改写成不存在的 alias 名。

**Deviation from the research sketch**：研究建议用 `createPortal` 进 `document.body`。本插件改为**不 portal**——`shell.overlay` 本身已是全帧浮层，且 `react-dom` 是否在基线模块表中未经证实，省掉它就省掉一个未验证依赖。