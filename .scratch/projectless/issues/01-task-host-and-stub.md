Type: task
Status: claimed

## Comments

- 2026-10-26：代码与测试完成，commit 853aa32。`settings` 扩展（projectlessRoot + 根历史封顶 20）、`projectlessPrepareTopic`（sessionTitle provider + 兜底名，返回值已 FS 净化，保证目录名=标题）、`projectlessCreateDirectory`（净化/去重 `_N`/配置内根校验）、stub 生命周期（远程 sessions.create 复用、现有 delete 端点退场）、叶子清扫（空则清/非空保留报路径/日期目录永不清）、清根清扫（live store ∪ 持久化双来源候选，磁盘有字节者永不销毁）。host-selftest 109→127 全绿，run-all ALL GREEN。实现期修正一处测试缺陷：首轮把夹具根设到了真实磁盘 E:\WorkBuddy，残留已逐项核实并清除，现全部夹具在临时 home 内。变红验证按计划并入工单 05 批量执行。
- 2026-10-26：核查事实并入（4f18bbb5）——prepareTopic 走 sessionTitle provider.generate（合成单消息 transcript，20s 超时）；标题绑定定案 session.rename（user pin，自动起名让位）。

# 宿主端点与占位会话生命周期

（原两票合并）宿主侧的全部新能力，全走现有 `/api/dsh-session-hub.api` 路由、闭合 action 集与 failureOf 错误映射。

## 内容

### 端点

1. `settings` 动作扩展：`state.settings.projectlessRoot`（规范化绝对路径或空串）与 `state.settings.projectlessRoots`（历史，封顶 20 条，改动时追加）。空串＝功能关闭。非空时必须是绝对路径；只落 state.json，不进会话日志。
2. `projectlessPrepareTopic`：入参首条消息文本；用宿主 sessionTitle 服务的 provider 按当前模型生成话题（形状以核查 4f18bbb5 结论为准）；失败/超时/服务缺失一律兜底「未命名会话」，绝不阻断。
3. `projectlessCreateDirectory`：入参 `{ root, topic }`；本地日期建 `root/YYYY-MM-DD/`，话题净化后求唯一名（`_2`/`_3`…），`mkdir(recursive)` 并返回最终绝对路径。净化沿用上游规则（非法字符→`_`、保留设备名加前缀、240 字节截断、去尾点空格）。

### 占位会话（stub）生命周期

4. stub 由客户端经远程 `sessions.create({cwd: 根/日期})` 创建，宿主自动复用同 cwd 的可用空白会话（CM:132-133）。宿主无需新端点，但本票要把「stub 的 cwd 是日期目录、真会话的 cwd 是标题叶子目录」这个形状约定写成宿主侧可判定的规则。
5. stub 退场：真会话建成并接手后，客户端调用现有 `delete` 端点销毁 stub（空白无消息，运行闸/subagent 闸天然不拦）。销毁引擎不改核心逻辑。
6. Q8 清扫规则：删除无项目会话时，判定其 cwd 是否为「根/日期/标题」三段叶子目录；是且为空则顺手清，非空保留并在返回结果加 `keptWorkingDir` 路径；日期分组目录本身永不清扫。
7. 根目录清空（功能关闭）时：尽力清扫已知根下的空白 stub（安全）；日期目录与非空目录不动。竞态复查沿用现有 reap 机制。

## 验收

- host-selftest：净化表驱动用例（非法字符/设备名/超长/尾部点）、重名递增、根缺失报错文案、settings 往返、根历史封顶、叶子判定表（普通项目目录/日期目录/标题目录/外部目录）、非空保留带路径、清空清扫幂等。
- 路径安全：净化后 topic 不得含路径分隔符或 `..`；root 必须绝对路径。
- 变红验证：清扫删掉非空目录、把日期目录当叶子清掉，两个变异必须被抓住。
