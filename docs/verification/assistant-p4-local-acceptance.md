# P4 基准迁移与分层验收

日期：2026-12-11。当前源码 schema22，Node 24.22.3、pnpm 11.28.5、Harness 0.2.3-alpha.4。**本项完成基准 producer 的迁移与本地集成验收，不代表 P4 全部交付或完整运维设计完成。**

## 已接通的产品路径

通过公共 owner RPC 新建领域基准草稿，草稿阶段不创建 Work、Operation 或占用；原生 benchmark 卡片明确授权后，同一事务冻结真实领域 Run/Step、typed command、Work、Proposal 与 Action Plan。两次破坏性确认之后，由唯一 ActionRuntime 承诺及派发。领域原步骤与 Action Operation 同事务关联，旧 runner 不再消费已采用的步骤。

领域 command 不冒充自然语言 Input，也不生成虚假 Worker Assignment/WaitGroup。未承诺的修订仍使用同一步骤的稳定 execution/occurrence；历史 Operation 仅按原 provider/key/job 查证，不重发。原始结果、质量、双覆盖、TTL 与根预约分别核验，退出回执只结算本次执行用量。

界面使用 Harness 原生 Shell、InputHub、聊天历史、ActionCard、Modal、Menu、Button、Checkbox 和既有事项详情组件。本轮没有新增自绘输入框、时间线或 CSS。预演主内容使用资产显示名和可读效果说明，内部标识/参数保留在既有审计折叠区。长预演沿用原生滚动，截图分别保存顶部与第一次确认区域。

## 统一构建与回归

- 最终插件及客户端构建成功，项目级 `pnpm typecheck` 通过。
- 最终 `pnpm exec vitest run`：**115 文件、974 项全部通过**，62.71 秒，包含真实跨进程 daemon 测试。
- 最终 Chrome 完整领域场：**1 passed**，业务 34.8 秒、总计 46.1 秒；普通原生会话启动隔离另 1 passed，3.4 秒。
- `git diff --check` 通过。未执行 git commit。

原始日志与 SHA 清单见 [test-logs](evidence/assistant-p4-20261211/test-logs/manifest.json)。最终源码快照有 419 个文件，不含 node_modules/dist、证据目录、外部凭据或私有基础设施文件：[源码清单](evidence/assistant-p4-20261211/schema22-source-manifest.json)，归档 SHA256 `81f6f858b3b2fcf9e7ca5c65ff91c2fa15b45a45c3fc8890b0aa565eb480ef5c`。

首轮构建的两处导出返回类型不可命名错误已通过显式类型修复。首轮全量分片 113 文件 970 项中 968 通过、2 失败，均来自旧 benchmark 卡协议；迁移保留真实执行正例和旧卡拒绝。测试同时发现草稿卡未比较当前 admission snapshot 的产品错误，已补当前 digest 校验，拓扑变更后原卡过期。全部失败日志保留，不将针对性重跑数相加冒充全量。

## 真实后台进程

真实 CLI/symlink/import、唯一 OS owner、SIGTERM 排空与接管、SIGKILL 后原键恢复共 3 项通过。daemon 实际装配同一 TaskRuntime/ActionAuthority 并消费 Action；恢复时只查原作业，根预约保持到 owner 质量核验。该分片使用隔离 stdio 协议夹具，无模型或 205 作业。证据见 [daemon review](evidence/assistant-p4-20261211/daemon/review.json)。

## 原生浏览器领域完整场

通过真实公共发现、纳管、逻辑 POD 拓扑和生命周期接口准备两项独立 Task。管理端点的可信观测必须晚于相关漂移；首次浏览器 setup 缺此重新观测，公共诊断返回 `benchmark_management_endpoint_unverified`。测试通过真实 `scanNow` 刷新观测，没有放宽 guard 或写 SQL 伪造授权。

执行层是明确的本地协议夹具。HPL 格式日志中的 `Rmax=0.005961` 为 fixture 固定数据，**没有运行真实 HPL，也不能作为现场性能证明**。本场验证的是实际 DSH/Chrome/RPC/SQLite 流程、原件字节与哈希、原步骤/Operation 关联、质量判定、资源及签署语义。

1. 原始阈值 min=1 的负例退出后，质量仍失败，根预约保持；owner 明确接任未完成核对责任后才释放，不能算质量通过。
2. 独立 min=0.005 的正例按固定原件解析、双覆盖通过后明确释放；随后原生 POD 卡签署资产台账验收，保持 `accepted/pending_delivery`。
3. 丢失批准回执、同卡重放、新 RPC key 重复批准和刷新都保持原 Operation；两个 Task 合计仅 2 次 Start。
4. 已签署卡片与 Dock 均显示实际服务未知，没有确认上线按钮；全场零 `activate_in_service` 与 `cluskit.pod/activate` 请求。

主线程独立重建了 **103 份原生 HTTP** 原始字节、SHA 与解析正文；另有 110 份公共 setup/read 调用。Task/command/Work/领域 Run/Step/Plan/Operation/Wait/usage/settlement/reservation/release 各 2；ACK/EXITED 回执合计 4；活动 hold 为零。没有 Worker TaskRun/Assignment 或模型 charge。原件字节、原键/job、退出与 release 关联全部复核。运行期 10 个服务端/客户端/spec 文件 SHA 保持不变。

9 张截图由子线程与主线程分别实际查看，1280×820、稳定帧、根容器横移为零。主线程记录：[native root review](evidence/assistant-p4-20261211/native-final/root-review.json)，SHA256 `a4ba9951ceb65c42f9d7d5133d2ec488f9cb3e3758100b2fd9b01693a2614474`。所有旧失败及中间通过场见 [历史清单](evidence/assistant-p4-20261211/native-history/manifest.json)；早期场未保存独立完整 spec 的限制已记录。

![原生 POD 台账验收与实际服务未知](evidence/assistant-p4-20261211/native-final/positive-native-pod-acceptance.png)

## 真实 Magpie 完整本地动作链

沿用 8 calls / 131072 tokens / 4096 output / 单槽的固定预算，各路线只运行一次 fresh Task，未隐藏重试或改变实际模型输出。此前失败另存未覆盖。

| 路由 | 本次结果 | 实际 upstream POST | 原始执行与用量 |
| --- | --- | --- | --- |
| group/deekseek-flash，low | 完整链通过 | Router 1 + Worker 5 = 6 | 唯一提案、明确双确认、Start、真实隔离子进程独立 EXITED、后继模型 ready 报告、可信 Verify/release 与 owner Task 验收。Worker unknown 5 条预留 91065；Router unknown 1 条预留 11015，均保留 |
| workbuddy/deepseek-v4.1-flash，off/none | Router 原话覆盖校验失败 | Router 1，Worker 0 | 真实输出只 quote 首句，后续禁止执行约束虽写入 requirements 却未覆盖原话，严格守卫拒绝；零 Task/批准/Start。第二个 native attempt 在上送前被 forwarder 挡住，保守保留两条 Router unknown，预留 11027+11574，不伪称两次实际 POST |

group 场的真实模型保存了不含未来结果的检查点，后继 Run 的实际当前 HTTP 索引含原 Operation 与 EXITED receipt；真实报告引用同一原操作和回执。这是认知与隔离执行链证明，仍不证明设备性能或服务恢复。所有 host、forwarder、临时 profile 已清理。

主线程独立复核全部 7 份实际 HTTP 字节/SHA、group 原键/退出/用量/释放/验收和失败路线零执行：[模型 root review](evidence/assistant-p4-20261211/complete-local-v2/root-review.json)，SHA256 `26a512ffcfd2ef61bc5d8d62a2d2573b2579ea7b6384efb6ea76613c2a953cb1`。完整原件及独立详细复核见 [模型证据](evidence/assistant-p4-20261211/complete-local-v2/review.json)。

## 现场与剩余边界

正式 205 `/opt/cluskit` 仍为 `workspace568b7c3f8ef3`，受审 owner 接入与 metadata 已完成只读验证。限量 `task_list(limit=3)` 没有可用已完成基准样本，因此没有扩扫历史或读取运行作业日志；连接已关闭。[限量结构证据](evidence/assistant-p4-20261211/formal205-bounded-history-no-sample.json)不是设备执行或原件质量证明。

硬件调度已按用户指示统一交给会话 `01a260a7-b433-7b81-9339-d5441dee2484`。一次限量单节点 CPU 助手链已登记，尚未放行；当前零硬件负载，待唯一测试 owner 给出节点、版本前缀、参数、超时与清理条件。无需用户再次确认窗口协调。

审计另发现旧 `PodDelivery.activate` 在 NHC 后直接设置 `in_service/activated`，缺实际服务准入。已保留独立 NHC、scope/TTL/coverage/hold/generation 检查，最终返回 `delivery_serving_adapter_unavailable`，不制造新上线成功；历史原键回执保持可读。UI 卡片及 Dock 同步移除假上线入口。详情与现场接口缺项见 [serving 差距审计](assistant-serving-gap.md)。

完整 P4 的发现统一推进、单节点 DeliveryPlan、逐成员实际服务准入/观测/探针/稳定窗口尚未接通。MCP wrapper 已能读取限量结果流，但公开行页不能还原完整原始文件 EOF 字节，无可信原字节时质量仍为 review_required。P5–P7 的变更/故障闭环、Skill 人工发布、生产认知 headless/Watchdog/完整发行演练也不在本项签收范围。

## schema23 后续收口

上文为 schema22 历史验收边界。随后已补[单节点/POD 共用交付合同](assistant-scoped-delivery-contract.md)：真实 node 不创建虚构 POD，scope_kind 与资产类型一致；预演冻结成员、覆盖、Task/交付修订及恢复代际，签署事务重核原件、TTL 和占用。新增 scope 列与三个身份触发器，旧 POD 行、rowid 和 receipt 保留；旧归档不能抹去新签署。

原生单节点完整场首跑通过；刷新暴露了对已承诺步骤多余生成“重新授权”卡片的问题，已修 source 筛选和历史卡状态，真实 DSH 宿主专项通过。最终同一 Chrome 场再次通过（33.7 秒/总46.6秒），刷新后旧授权按钮为零，唯一 Operation/Start 仍为一。台账 accepted、node pending_delivery、服务 unknown；主线程已查看最终两图并复核 52 份原生 HTTP 字节/SHA、真实 node/零 POD、唯一操作与资源释放。[最终证据](evidence/assistant-p4-20261211/node-delivery-native-final/manifest.json)、[主线程轻量复核](evidence/assistant-p4-20261211/node-delivery-native-final/root-review.json)。本场仍使用固定协议夹具，不是现场 HPL。

RSI 候选收集及来源复核同时修正为逻辑助手归属：展示换绑不丢原 Task 验收来源，ordinary/未归属/仅 EXITED 不进入候选，node 签署使用 node 来源。新旧专项 19 项通过；人工 Skill 签发/启用仍需原有明确流程，未新增模型请求。

schema23 基线全量 117 文件979项通过；以上投影及身份修复后的全量为118文件982项，其中981通过，唯一失败为旧 remote fixture 在建 Task 后才绑定助手。该 fixture 已改为先真实绑定再建 Task，完整 owner/guest、原生来源、离线三臂评测及人工签发正例单独1/1通过，生产 guard 未放宽。当前982个不同测试均通过；未将该分片重跑冒称一次全量绿。最终构建、项目类型检查、diff-check通过。日志保留在 [node-integration](evidence/assistant-p4-20261211/node-integration/full-final-first.log) 和 [修正分片](evidence/assistant-p4-20261211/node-integration/remote-fixture-final.log)。完整 P4 实际服务准入及 P5–P7 仍未签收。
