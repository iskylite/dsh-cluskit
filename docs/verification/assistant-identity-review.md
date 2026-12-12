# 稳定助手身份与展示换绑独立边界审查

2026-12-11，按[完整设计](../个人运维助手-完整设计.md)的 Task 来源、逻辑助手与展示绑定分离要求，使用隔离临时数据库审查 schema 020 与真实存储 API。没有修改生产实现、他人的测试，也没有生产状态写入、构建、浏览器、模型或 205 操作。

当前实现使用 `logical_assistants`、`assistant_session_members`、`assistant_display_bindings` 和不可变对象 owner 旁表，并非给所有表增加 nullable `assistant_id`。审查依据是对象实际 owner 记录；membership 本身不能把普通 Task 或材料提升为助手对象。

## 已发现并修正的具体问题

| 问题 | 原始证据 | 修正与复验 |
| --- | --- | --- |
| 永久 membership 会提升退役展示的新普通对象 | 初稿 `assistant_task_owner_insert` / `assistant_material_owner_insert` 对所有 member 的 INSERT 自动写 owner。A→B 后 A 仍是 member，普通 A 新对象因此可能被提升 | 已向存储负责人报告并收紧为当前 display 新建对象或经过合法因果链的显式 stamp。独立负例验证 B 入会前旧 Task/材料，以及退役 A 的新普通 Task/材料都无助手权限；当前 B 新 Task 正常归属 |
| 历史合法 Source 的新输入丢失逻辑归属 | 独立测试实际出现 `stored:1`，但 A Source 在换绑 B 后新 event 的 `assistant_input_owners` 返回 `undefined` | `assistant_input_owner_insert` 改为经 Trigger 从不可变 Source owner 派生。原测试重新通过，原来源 `session_id:A` 保留，事件仍为观察事实，不成为新 owner 命令 |
| 新 identity 恢复保护误锁合法的全结清回滚 | 既有 `assistant-runtime-restore` 中 fully-settled、usage-known 的 reviewed rollback 实际失败于 `assistant_projection_deliveries` 比较 | core logical/binding/member/receipt/authority/retired 始终比较；对象 owner、投影 delivery 和 active Router 归入未结认知闭包。原回滚单例由失败变通过；空助手 A 备份后换绑 B 的旧档仍被拒绝，不能抹掉新 cutoff 与回执 |
| legacy 材料可能按新展示目录读取旧 Task 的材料 | 只读审查发现无 native source metadata 的旧材料会使用本批 `materialsRoot`，换绑后可能选到 B 的同名文件，不能保证旧 A 材料仍可读取 | 材料 plan 经不可变材料 owner 校验后携带原 `sourceSessionId`，宿主逐材料解析原 live WorkingDirectory 或原 Session 的最后持久 `workspace-root/change`，拒绝远端环境。native 材料继续使用存储的精确 source root、SHA 与文件身份，不通过目录遍历猜测 |

上述第一、四项由源码审查发现；第二、三项均有实际失败断言与修正后复验过程。未通过修改模型输出、直接 SQL 安排成功或放宽权限来使测试通过。

## RSI 与宿主接缝的只读复核

`material-source.ts` 验证持久 source JSON 的 digest、材料 SHA/MIME 与允许的相对根；实际文件读取继续检查路径、符号链接、inode/owner、长度与内容 hash。读取材料先核不可变材料 owner，`workspaceForTask` / `workspaceForPublication` 先核不可变 Task owner，随后使用 Task 的原 `session_id` 定位原目录。普通目标会话 B 的历史 Task/材料不因 membership 获权。

publication preview 的 digest 包含当前逻辑助手、display 和 binding revision；换绑后旧 preview 不能由新 display 确认，重新 preview 也仍受原合同、generation、control 与目标文件身份约束。原展示的普通模型历史仍经 retired cutoff 的清洗与发送前 guard，不借 logical membership 放开普通 Session 历史导出。

宿主负责人已交付 [assistant-display-host.test.ts](../../tests/assistant-display-host.test.ts) 的 2 项通过结果。本审查只读核对了公共 Typert 的断言：活动 Question/Source 仍可由新 owner 处理，旧 owner 被拒绝；投影失败后原键 replay 重建同一业务投影；在途 Router 保留同一 epoch 处理两批。该测试使用真实原生 Agent/Session/JSONL 与本地协议 fixture，没有外部模型或浏览器渲染。

RSI 负责人已冻结交付 [assistant-rsi-logical-scope.test.ts](../../tests/assistant-rsi-logical-scope.test.ts) 的 7/7 实际通过结果，本审查逐项只读核对断言。真实 DSH Agent/JSONL 和本地 `LlmAdapter` 推进一次跨换绑的同 Worker 物理重试，2 次 adapter 请求保持同 Run/Assignment/fence，charges 为 `unknown/known`，未知预留仍计入累计预算，recover 不退款。旧 Router 的已注册 epoch 和冻结 A 批次在换绑 B 后仍能实际发送。材料正负例验证 A 的 native 与 legacy 正文胜过 B 的同名错误 bytes；停掉旧展示 Agent 后仍可按 native metadata 读 A 材料；普通 B 旧对象不获权。publication 在 A 的原目录执行、新 binding 下旧 preview 拒绝，重新 preview 后仍受 pause 控制栅栏约束；旧展示普通请求和无关 Session 的 adapter 消息不含原私有历史。这里的请求是本地协议 fixture 实际发送，不是外部网关模型调用。

## 独立 API 边界证据

[assistant-identity-boundary.test.ts](../../tests/assistant-identity-boundary.test.ts) 通过 `AssistantIdentity`、`AssistantInbox`、`TaskControl`、`TaskRuntime`、`RouterState`、`SourceSubscriptions` 与实际 backup/restore 操作构造场景。

- A 上的活 Task/Worker 在换绑 B 后仍保持原 RunRef；Task 的 `session_id` 继续为 A。旧 A 的 owner admission 和 outbox 被拒绝，B 通过对象 owner 可访问原 Task。
- A 的原 Router epoch 能处理 B 新提交的输入，仍只有一个 epoch；新 Task 的来源为 B。展示换绑没有把新的来源错误地记回 A。
- 同键、同 CAS 与 cutoff 的换绑返回原回执，不增加 binding receipt；换 cutoff 同键冲突，旧 revision CAS 拒绝。当前实现明确拒绝把展示再绑回已退休/member A，避免 A→B→A 复活旧身份；这不是“支持回到旧 A”的验收结果。
- 原 projection 的业务 `projectionId` 不变。B 使用稳定且不同于 A 的 native message ID，重复读取不再建 delivery，markProjected 后不重投；原业务 outbox 行数不增加。这里只验证业务投影账本，没有用它替代浏览器卡片渲染验收。
- 即使没有 Task、Inbox 或 Source 待办，新 binding/member/cutoff/receipt 本身也被独立保护，不能从旧档恢复退役 A。未结工作存在时同样拒绝旧 binding 档。
- 真实 schema 19 target/archive 同快照允许升级到 20，原 Task 来源仍为 A；升级建立逻辑身份以后，同一个原 schema 19 档不能再次覆盖新身份。这个用例从前 19 个真实迁移建立旧数据库，没有拿迁移后的空表假装旧档已经包含身份事实。

材料负例中的原有普通材料是明确的历史初始化 fixture；它没有表示审批、执行或业务成功。成功工作流通过真实生产 API 推进。

## 验证状态与范围

独立 identity 边界 9 项通过；既有 fully-settled reviewed rollback 单例复验通过。没有运行全套测试、构建或真实模型。

针对性复现命令（使用项目要求的非 hardened Node 24.22.3，直接运行 Vitest，不调用含构建步骤的 `pnpm test`）：

```sh
pnpm exec vitest run tests/assistant-identity-boundary.test.ts
pnpm exec vitest run tests/assistant-runtime-restore.test.ts -t 'allows a reviewed rollback once cognition is fully settled'
pnpm exec tsc --noEmit -p tsconfig.json
```

本项不据此宣称公开 UI 换绑按钮、MCP 在途调用与浏览器重建卡片全部完成验收；这些由各唯一负责人和 root 集成验证。RSI 的上述结论来自其已通过的专属协议测试与本项源码复核，不从 membership 或存储测试外推。当前 A→B→A 策略为明确拒绝旧成员成为新 target，未验收允许回到旧 Session 的循环方案。

使用独立 Node 24.22.3 执行 `pnpm exec tsc --noEmit -p tsconfig.json` 已 exit 0。此前 `workspaceForPublication` 集成与旧换绑测试签名的两个并行类型阻塞已解除。
