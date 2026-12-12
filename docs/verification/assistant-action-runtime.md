# P3 统一动作运行时

本记录对应完整设计的 P3。当前为集成实施记录，尚未签收；最后已签收的全量基线仍为 schema20 的 100 个文件、866 项测试。以下分开记录现场读取、迁移测试、本地协议夹具与真实模型，不将其中一类证据替代另一类。

## 当前执行合同

owner 原话和明确范围形成 WorkMandate，只授予规划能力。Worker 可以查询有限能力与对象事实、提交单步或有界多步提案，不能批准、调用原始设备工具或启动作业。owner 发布预演后逐次决定；破坏性动作需要两次确认。实际发送继续使用既有 Operation、Wait、outbox、回执和 physical_holds，资源占用不另建第二套权威。

宿主分配步骤执行与动作发生标识。请求键、模型工具调用编号和重启不是新的业务执行理由。异步准备完成后，统一权威在最终发送前校验任务控制、代际、批准、能力绑定、凭据身份、Schema、对象配置和物理预约，并发出一次性的进程内发送凭证。已承诺的执行在恢复时只按原绑定和原键查证。

能力目录的预先验证资质与单条执行事实分开：未经现场认证的 Binding 继续显示 manual / verified=false；可信适配器按固定绑定取得并校验的原作业退出回执，可以收敛该 Operation 的执行等待。作业退出本身不表示业务验证通过、服务恢复或计划预约可以释放。

## 当前证据

| 检查 | 实际结果与边界 |
| --- | --- |
| 205 正式前缀元数据 | `workspace568b7c3f8ef3`；16 个 resident 工具；`bench_run` 标记 destructive，经 `clus_call_action` 固定 child 调用；`task_status` 可按原键查询。只读版本、目录和 Schema，未创建作业，连接已关闭。 |
| 首次元数据失败 | 请求中误带不存在的 `task_log`，版本与目录读取成功、Schema 读取失败。原失败保留；更正为 `task_artifacts` 后重读成功。首轮脚本未保存原始错误响应，此证据缺口不能补称已保存。 |
| 205 真实公开入口 | schema21 统一构建后，经真实 DSH owner HTTP/Typert 保存独立 SSH 连接、handshake、同步目录和审核 Binding 通过。固定 wrapper、child/status/cancel Schema、服务版本和凭据身份均由生产 typed validator 核对。16 个 resident；manual / verified=false 保持；零模型请求、零批准、零 Start。临时宿主、MCP/SSH 及凭据 profile 均关闭清理。 |
| 真实 schema21 迁移专项 | 4 项通过：实际生产迁移入口执行 001–020 非空历史数据到 021；逐表值、非连续 rowid、外键和不可变守卫核对；迁移中 DROP 后、重复回填和 COMMIT 外键故障均回滚。没有为历史写调用补造授权。最终 DDL 精确 348 个 trigger，保留原 253 个并新增 95 个。 |
| Worker 集成 | 首次 16 项中 10 通过、6 失败；查询动作事实后，历史索引与新事实集合衔接有误。修正后新增 18 项全过，并保留历史索引不能替代当前发送索引的拒绝断言；原相关 77 项通过。 |
| 本地真实协议与效果 | 新 engine 13 项、迁移 4 项、两份旧入口适配 13 项通过，另有 Operation / holds / preflight / host 52 项回归通过。11 份 raw wire、效果和账本快照已落盘，root 独立核对 SHA、计数、原键查询、精确取消 job、退出证明和零 Task 验收。 |
| 全量首轮 | 107 个文件、928 项中 922 通过、6 失败。两项为新增原生卡片/控件检查，已修正并通过针对回归；一项旧发现 fixture 缺显式只读审核；三项为旧 benchmark/POD 新写 producer 尚未移交的真实缺口，未用旁路或删除正例掩盖。完整设计仍未签收。 |
| 原生浏览器 | 最终完整 Chrome 场 1 项通过，测试 41.4 秒、总计 46.6 秒。暂停和撤销分别拒绝旧预演；双确认、丢最终回执、不同 RPC key 重放保持唯一 Operation/Start；独立原键退出后仍保留预约，提前验收被拒；验证释放、明确验收及 reload 通过。17 份本地模型协议请求、147 份原生 UI RPC 的字节/SHA 均由 root 独立重建一致。 |
| 本阶段真实 magpie 模型 | `group/deekseek-flash` 的声明 low 档与 `workbuddy/deepseek-v4.1-flash` 的显式 off/none 各通过一场。每场 Router 1、Worker 5 次真实 POST、1 份待审提案、零批准/Start；每 Task 默认 8 次 / 131072 预算和单槽不变。Worker 共有 8 条 unknown，Router 另有 1 条 unknown，预留未退款。 |
| 首个 mxflash 负例 | `group/mxflash` 首场在 Router 返回 length；实际输出 4096，其中供应方报告 reasoning 4011，未生成工具调用，未创建 Worker。1 次真实 POST，Router 已知用量 7337，原预留 11796 保留；没有伪称三模型全通过。随后从网关目录确认 mxflash 只声明 high，未伪造 none 支持或增大输出预算。 |
| 本阶段 205 设备动作 | 未执行；其他会话的模板与性能测试不作为本助手 Action 路径证据。 |

205 原始读取记录位于 [catalog-205.json](evidence/assistant-action-20261211/catalog-205.json)，首次失败位于 [catalog-first-schema-name-error.json](evidence/assistant-action-20261211/catalog-first-schema-name-error.json)，真实公开 owner 入口证据为 [formal205-public-owner.json](evidence/assistant-action-20261211/formal205-public-owner.json)。迁移测试为 [assistant-action-migration.test.ts](../../tests/assistant-action-migration.test.ts)。

两场通过的模型原件见 [magpie-declared-reasoning.json](evidence/assistant-action-20261211/magpie-declared-reasoning.json)，首个失败见 [magpie-mxflash-length-first.json](evidence/assistant-action-20261211/magpie-mxflash-length-first.json)，root 的离线字节与当前索引关联复核见 [magpie-root-review.json](evidence/assistant-action-20261211/magpie-root-review.json)。实际 SDK HTTP raw body、字节及 SHA 与 admitted DSH envelope 的证明边界分开；按 Session、route、单槽序和时间关联，不把两个哈希强行等同。两场 Worker 预留分别为 103317、96989，未明部分继续保留。

本地协议证据入口为 [effects/manifest.json](evidence/assistant-action-20261211/effects/manifest.json)，root 复核为 [effects/root-review.json](evidence/assistant-action-20261211/effects/root-review.json)。它们验证真实本地 stdio/HTTP、短子进程效果与退出，不表示现场设备质量或性能通过。

原生最终证据入口为 [native-final/root-review.json](evidence/assistant-action-20261211/native-final/root-review.json)。root 已实际查看全部四图：[完整预演](evidence/assistant-action-20261211/native-final/actions-native-preview.png)、[退出与预约保留](evidence/assistant-action-20261211/native-final/actions-exit-with-resource-retained.png)、[reload 后资源释放](evidence/assistant-action-20261211/native-final/actions-restored-released-and-accepted.png)、[报告验收](evidence/assistant-action-20261211/native-final/actions-restored-report-accepted.png)。四图都是 1280×820、至少连续两帧稳定，原生标题 left=300、InputHub left=296、root.scrollLeft=0。预演卡完整位于 sticky Todo 上方，没有为截图改 CSS。旧失败/中断/较早通过记录另见 [native-history/manifest.json](evidence/assistant-action-20261211/native-history/manifest.json)。

浏览器实测修复的产品问题是：工作范围保存增加控制版本后，Dock Overview 没有失效读取，暂停按钮仍发送旧 CAS。现在 owner 写请求结束及相关 Task 版本变化使 Overview 重读；刷新保留表单/缓存但禁用旧控制，取消旧读取并拒绝迟到结果。最终 Chrome 保持原暂停按钮及 CAS 断言通过。其余失败为原文候选选择器、任务折叠判断和截图定位/动画准备，均保留原件；同一原话 root/派生候选的体验问题仍待改进，不能靠文本去重误并不同真实 owner cause。

独立普通会话启动/隔离检查 `m1-shell.spec.ts` 也通过（1 项，3.4 秒；总计 5.2 秒），核对真实 schema21 和原生普通输入。此项未把整套历史 E2E 算作通过。schema21 的源码、依赖锁和必要测试在进入 P4 前保存为 [source snapshot](evidence/assistant-action-20261211/schema21-source-snapshot.tar.gz)，SHA 和 408 个文件清单见 [source manifest](evidence/assistant-action-20261211/schema21-source-manifest.json)；之后仅最终浏览器取证准备有调整，最终测试源码另附在 native-final。原始全量与修正日志位于 [test-logs](evidence/assistant-action-20261211/test-logs/assistant-action-all-tests-first.txt)。

## 集成验收门槛

- 计划修订、相同范围重新受理和 Worker 更换 RPC 请求键，不重发已承诺步骤；旧批准不能在 A→B→A 后复活。
- 暂停、撤销、换绑、Schema / 凭据 / 对象配置变化发生在实际发送前时，发送次数保持为零；已经发出的作业仍按原键收敛。
- 通用 MCP、动态代理和旧 benchmark 入口不能绕过动作授权；供应方的只读标记不能自行授予设备能力。
- 不明响应、取消 ACK、TTL、进程退出和 not_found 不作为远端退出证明。没有可信退出事实时继续保留执行占用；计划根预约单独验证释放。
- 原生界面完成范围选择、预演、批准、退出事实和资源释放；待验证或未释放预约不能被任务报告验收跳过。
- 本地夹具、真实模型和现场设备分别留证，保留实际失败与未知用量。
