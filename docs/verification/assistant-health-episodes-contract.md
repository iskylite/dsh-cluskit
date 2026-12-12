# P5 可信 NHC 健康 episode 与人工调查事项

日期：2026-12-11。只接入已审核 NHC 只读采样、异常归并和本地调查事项；不接模型、设备修复、自动关单或业务恢复。

`HealthMonitor` 由既有 CluskitOps 生命周期、OS owner 和角色隔离驱动，无另一个通用调度框架。默认没有 enabled 规则；save 始终 disabled/可选择 observe，只有 owner 带精确 previewDigest 的 setEnabled 才发布规则。UI 只持久化规则和采样请求，daemon/embedded 每轮至多处理 4 项，最多32条规则。真实 node physical identity、NHC connection/binding/schema pin、阈值、间隔、新鲜度和恢复窗明确冻结；同逻辑助手展示换绑不改变规则归属。

公开 `cluskit.health/{list,preview,save,setEnabled,sampleNow,episode}`。Input/View 的配置字段是 flat：`targetRef/category:'nhc'/onUnhealthy:'observe'|'open_incident'/intervalMs/freshnessMs/unhealthyCount/recoveryCount/recoveryWindowMs`；Input 增加 ruleId?、expectedRevision、expectedGeneration，save再带requestKey/previewDigest。View 增加ruleId/revision/generation/enabled/physicalKey/targetName/sourcePin/nextDueAt/previewDigest；preview单独返回host sourcePin与config。sampleNow仅接受enabled规则，不接caller提交的健康值。episode返回真实证据键、采样水位、当前state、previousEpisodeId、Incident/Task链接。

schema24只新增5表：health_rules、health_rule_actions、health_occurrences、health_states、health_episodes。每个时点/手动请求有唯一sourceKey和原NHC request key。NhcService增加可信同步fence参数，复用Gateway在握手/Schema异步准备完毕、真实raw request前的既有fence口；停用、改rev、source或physical变化后不能新发送。重启遇submitted/unknown只查原nhc_checks/evidence，不重新调用NHC；查不明保留unknown责任和审计。

信号仅取原NhcService落盘的check/evidence/binding，核对原key、目标、代际与source pin。重复原键不采第二次；旧、乱序、未来、过期只保留审计，不推进水位。unknown不当healthy并打断恢复连续性。连续unhealthy达到阈值创建同目标physical/category唯一active episode；告警风暴更新同一episode。连续healthy且满足episode冻结恢复计数/稳定窗才resolve episode，绝不自动关闭原Incident或改资产生命周期。复发建新episode并关联历史，仍可复用尚未关闭的原Incident。

仅已发布open_incident规则、真实新鲜异常达标才能建立/关联调查事项。复用Incidents.createIn原始身份/生命周期/在途资格守卫，与真实Task及health cause同事务提交；新Task来自current logical assistant，状态waiting_user/input_required，明确等待人工调查，没有伪Input、Quote、Assignment或Worker。维护、换件和修复仍经过原Incident守卫，健康采样不申请或释放设备hold。

restore对enabled规则、未结采样和active episode要求原archive schema>=24，并双向核health、原NHC、身份/拓扑/Task/Incident证据闭包。精确归档可恢复到新generation quarantine，所有规则禁用，旧queued标记restored；不复活旧采样权或自动清除episode责任。

定向验收使用真实隔离本地NHC MCP协议：阈值/归并/迟滞/unknown/复发、真实人工调查Task与原Incident复用、UI角色零远端、异步准备后撤回零raw send、旧采样审计、逻辑换绑、原键未明不重发、非空23→24/故障回滚与旧档保护。它不代表205现场故障监控验收；构建和原生UI由主负责人集成。

本批验证：5文件48个不同测试当前均通过（NHC/Incident旧回归39、新health逻辑6、迁移2、真实Typert权限1）。最新整合运行47通过、唯一失败是新增RPC测试把guest更早被DSH拒绝的消息限定成业务层错误；修正为两层拒绝后该1项独立复跑通过（670ms）。全仓typecheck和相关diff-check通过。初次fixture缺少readonly review authority、迁移helper未兼容WITHOUT ROWID以及RPC消息断言的失败均保留在证据目录，不删用例或降低权限。未构建、未调用模型或205。

主线程集成：schema24 全量 124 文件、1009 项测试通过。原生 Chrome 同一完整场最终通过（19.3 秒，总计46.8秒），四次独立本地 NHC 分别对应四份 occurrence/check/evidence，两次 episode 复用一个开放 Incident 和同一个人工调查事项；停用后无新采样。基准、Operation、设备修复、模型和205调用均为零。[最终证据与独立复核](evidence/assistant-p5-20261211/native-viewport-final/root-review.json)保存57份原生HTTP实际正文和SHA核对；另42份公共setup/read只有协议内容，不冒称有传输字节证据。

界面复用 Harness Modal、Input、Checkbox 和 Button，以及既有业务表单和Disclosure。原生Modal按SDK提供的className/contentClassName接入max-height:100%与内部滚动，没有重写对话框或引入新设计样式。root实际查看两张最终截图；820px视口下启用/停用状态均完整位于top24..bottom796，长内容通过真实wheel滚动可访问全部操作和episode，随后可返回标题/关闭。第一版字段混排、第二版弹窗纵向越界及两个新增测试自身的失败保留为历史，未当作最终通过。

故障关闭另加最终服务门禁：原in_service节点进入维护后，NHC健康不能证明调度/流量及稳定业务探针已经恢复。未接实际服务适配器时，关单返回incident_serving_adapter_unavailable，原Incident/revision/维护责任保持；同键及换键均不能改成新成功。换件或原待调试对象的pending_review签收仍保留原复检/身份/证据守卫。相关3文件24项回归通过，最终15项Incident回归也通过；这只是防止错误报成功，不代表B08/T50已经实现。

### B07/B08：事故后服务恢复证据（只读）

`cluskit.serving.incidentRecoveryEvidence` 与只供回看的 `recoveryReference` 分开。新的核对要求同一所有者当前事故、修复及 NHC 复检之后新建和接受的 B06、仍符合当前代际与来源、每个成员同一物理身份。须有原作业独立退出、退出后的业务探针和 scheduler 稳定窗、可追溯的实际激活回执。没有证据就拒绝；读接口不改生命周期、不结单、不释放物理预约。已有的 B06 激活用于本地负例：之后新开的事故不能拿该历史激活冒充恢复。仍缺事故维修到新 B06 的授权接续、重新资格及实际关单；现场未签收。

本分片最终：锁定 Node 24.22.3 运行 `pnpm typecheck && pnpm test && git diff --check && pnpm exec playwright test tests/e2e/m1-shell.spec.ts` 退出 0，136 文件 / 1,088 项（78.14 秒），真实本地 DSH/Chrome shell 1/1（5.3 秒）。B06/M7 定向为 31/31，不与全量叠加；没有验证实际维修或现场恢复。

### 事故后的重新资格与 B06 交接（本地后端）

主人可调用 `cluskit.incident.retainRequalification`，提交当前展示会话、事故 ID、事故 revision、恢复代际和请求键。仅接受原在役计算节点、处于维护中且独立复检已通过的当前事故；原作业必须已查证退出，物理预约不能仍占用。写入不可变 `serving_owner_receipts`（kind: `incident_requalification_handoff`），绑定事故任务、节点与物理键、复检原件和当前代际。同键重放仅返回原回执，不改生命周期、不下发任务、不授予任何权限。

后续按原资格流程完成 B05 后，主人在 `cluskit.serving.prepare` 显式提供 `incidentHandoffKey`。旧基准、其他节点、失效复检、跨代际证据或给既有计划补绑均不能冒充本次恢复。绑定会随 B06 计划持久化，派发前再次核验；`incidentRecoveryEvidence` 不接受无此绑定的计划。原 B06 的双确认、只读探针、原键退出及稳定窗门禁不变。此增量只封住交接身份：未提供自动发起受影响测项、维修 Wait、换件全链或现场上线能力。

主人可以通过 `cluskit.incident.closeAfterServing` 在同一账本事务中核验明确绑定的节点 B06 证据并关单：当前代际、原作业退出、当前资产确实已在役、无仍持有的物理预约、真实原键完成与独立探针稳定窗口均为必要条件。关单只记录事故状态和回执，不再次变更服务或释放物理预约。原在役节点换件也不能用 NHC 直接关单。节点正向链已通过真实本地 stdio 协议夹具：人工明确走 Ledger 的复检后复评、原 B05 双确认与制品原件、节点 B06 双确认、退出与探针、关单以及同键去重；这不是原生界面签署或现场操作凭证。

现有事故详情提供「保存复检交接」与「签署服务恢复并关单」，后者只在 owner 查询得到同事故、同代际、无剩余预约、且仍满足独立 B06 证据的候选时出现。节点「实际服务交付」从当前新基准查找候选，用户明确点击「关联事故并建立交付计划」，无需输入事故号或交接键。原在役节点有未关闭事故时，正常准入入口不能跳过交接；不能因候选查找失败退回无绑定写入。

schema 30 区分两类时效：原事故健康复检必须在不可变交接记录写入当时有效，但不要求它覆盖整个重新资格测试的耗时。只对同事故、同物理节点、同代际的已激活 B06 收尾采用这一规则；关单仍需当前服务核验、原键退出、已在役和无预约。其它事故阶段和普通复检验收保留原有效期。本地夹具跨过原复检过期点后仍完成新 B06，直接伪造旧计划收尾的 SQL 被拒；过期的当前服务样本仍不能签署。

schema 31：如果主人延期签署，原计划的业务样本已过期，owner 路由可向该已激活的节点 B06 计划提交 `requestIncidentRecoveryRefresh`。只追加同一事故和计划的读请求；原控制面是唯一取证者，读独立调度和业务探针并重新形成稳定窗口。重复请求键只返回原回执；一次只处理同计划的一轮复核；重启复用已保存请求。较新的失败、未知或进行中均挡住关单；只能用当前成功窗口，保留原激活和远端原键退出作为历史事实。复核不调用上线、不改资产或计划状态、不增减物理预约。本增量已覆盖本地 stdio。现有事故页区分「查看最新状态」和带主人确认的「发起只读服务复核」；只有匹配已激活原计划且没有当前有效证据、没有待处理复核时才显示发起。
