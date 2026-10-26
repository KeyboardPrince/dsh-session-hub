Type: task
Status: ready-for-agent
Blocked by: 01

# 通用设置行：无项目根目录

## 内容

占用 `settings.general.item`（list 槽，replaceRisk none）新增一行「无项目会话」：当前路径显示 + 浏览…（`ctx.remote.directoryPicker.pick`，命名空间缺失时按钮禁用并提示）+ 保存（走工单 01 扩展的 `settings` 动作）+ 关闭态提示（根为空＝功能关闭）。文案走 locale/{zh,en}.json，配色只用 `--dsw-alias-*` 主题令牌，类名前缀 `dshsessionhub-`。

## 约束

- 不复活旧 `settings.section`：client-selftest 里「设置页又回来了」的锚点钉的是插件自己的旧设置页，本次挂的是宿主通用设置的官方加座，两者不冲突——实现时先读该锚点确认判定范围，若误伤则修锚点判定而不是放弃本行。
- fuse：渲染参数异常时本行退化为只读展示，不抛错。

## 验收

- client-selftest：行渲染/保存往返/空值关闭态/directoryPicker 缺失态；旧锚点不误伤。
