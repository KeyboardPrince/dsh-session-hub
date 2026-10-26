Type: task
Status: claimed

## Comments

- 2026-10-26：测试与验证部分完成（commit 1868dea）：
  - e2e-real-home 24→35：真实 home 上全链路（存根→话题兜底→建目录→删会话→空目录清/日期目录留/非空目录保），合成根目录进出都由 exit 钩子+内联清扫兜底，实测无残留。
  - 变红验证 14/14（redverify-extra 清单 +4 旧，+10 新）：全部「注入→红→还原→绿」实测。途中抓到并修复三类测试自身缺陷（锚点缩进/行尾 CRLF/锚点改名迁移残留 `dsh-purge.confirm`）。
  - check-anchors 39/39 恰好命中一次（修掉改名迁移遗留的 `dsh-purge.confirm` 死锚点）。
  - run-all 全绿：host-selftest 127、client-selftest 92、e2e 35、其余 7 套合计 178。
  - README 章节、profile 依赖清理、用户验收后重装：待用户在界面上验收后执行（第 8、9 条）。
- 2026-10-26 补充：CRLF 是 `core.autocrlf` 在 `git stash`/恢复时写入的（README 已警告的坑），fix-eol.mjs 已归一化 4 个文件。
Blocked by: 01, 02, 03, 04

# 全量测试、文档与旧依赖清理

## 测试（验收门槛）

1. `.scratch/run-all.mjs` 纳入新增套件，末行 `ALL GREEN`。
2. `.scratch/redverify-all.mjs`（或独立清单）登记本次全部变异，逐个注入→跑→还原，末行 `caught=N missed=0`。
3. `.scratch/check-anchors.mjs`：新锚点各自恰好命中一次；注意 `core.autocrlf=true` 行尾坑（先跑 fix-eol.mjs 再判断）。
4. service-contract-check 扩展：hero.workspace props、composer chain owner、session.create cwd、sessionTitle 形状、settings.general.item 槽存在性。
5. guard-check：清扫安全边界补充（日期目录/叶子目录规则）。

## 文档

6. README 新增「无项目会话」章节（体验流程、目录规则、设置、失败分支、兼容护栏、与上游对照表）；路线图第 2 项标记完成。
7. map.md「Decisions so far」补实现期决策（标题绑定方式、镜像 vs directoryPicker 取舍等）。

## 旧依赖清理（Q2 定案，须用户验收后执行）

8. 功能经用户确认可用后：`plugin_manager remove_bundle @local/dsh-session-hub` → 重装前，按 plugin_manager 流程把 profile 依赖里的 `dsh-codexlike-projectless` 移除（不手改 profile 文件）。
9. 里程碑各自 git commit（本地，不 push），保持每步可回退。
