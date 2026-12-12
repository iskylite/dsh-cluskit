# P4 单节点与 POD 共用台账交付合同

日期：2026-12-11。此项提供精确范围的台账验收，不声明实际服务准入能力。`serving` 固定为 `unknown`；现有 `PodDelivery.activate` 仍保留独立 NHC 和最终重核，在未接服务适配器时拒绝假上线。

## 已核定公开 ABI

类型与 service 位于 `packages/plugin-cluskit-ops/src/delivery.ts`，由 `index.ts` 导出并装配为 `CluskitOps.delivery`。真实 Typert owner namespace 为 `cluskit.delivery`，仅公开 `preview/accept/read`，拒绝额外字段和非 owner principal。

- `preview({targetRef,scopeKind:'node'|'pod',taskId,revision,expectedGeneration?})` 返回 `DeliveryPreview`：原范围、交付 revision、当前 generation、完整 `memberSnapshot`、`targetDigest/basisDigest/validUntil`、`ready/reasons`、`previewDigest`、`serving:'unknown'`。
- `accept` 接收同一请求加 `requestKey/previewDigest`，返回 `DeliveryReceipt`：`deliveryId/targetRef/scopeKind/taskId/stage:'accepted'/revision/acceptanceId/validUntil/serving:'unknown'`。**node receipt 没有 podRef。**
- `read({targetRef,scopeKind,taskId})` 返回 `DeliveryState`，包含 scope、当前 revision/stage、已有签署的 ID/时效以及实际服务 unknown。`activated` 只可能是历史台账投影，不被提升成服务证明。

preview 只读，不建立 Work/Operation/hold/mandate。digest 包含稳定的对象/拓扑/漂移/覆盖依据、任务版本、交付 revision 和恢复 generation，不包含每次调用的 `Date.now()`。accept 在一个事务中先按完整原请求 digest 查 immutable 原 receipt；丢响应后即使当前 TTL 已过仍返回原签署。无原 receipt 才复核当前 snapshot、scope、delivery CAS、generation、coverage/原件/阈值/TTL 和全部物理占用，digest 不符拒绝 `delivery_preview_stale`。

## 范围与兼容

共用 `pod-delivery.ts` 内的 snapshot、coverage、acceptance basis 和生命周期写入内核。旧 PodDelivery API 继续只接受真实 kind=pod，旧请求摘要和历史回执保留；新 Service 明确检查真实 asset.kind 与 scopeKind 相同。node 不创建空 POD 或临时 POD。

memberSnapshot 包含真实目标及全部 membership 后代、物理身份；单节点包含自身设备。所有既有 required/planned cells 必须通过，原件和成员对应保持。存在 accelerator 而 required 测量原件未覆盖其 physical key 时返回 `delivery_device_coverage_required`，不能拿 CPU HPL 或 NHC 代替设备覆盖。签署只把精确范围写入 pending_delivery，不更新 serving 或 in_service。单节点当前无设备的真实 CPU Action→原件→质量释放→签署是本批最小正例；有设备但缺测仍明确受阻。

## schema23 与归档

`023_delivery_scope.sql` 只向 `pod_deliveries` 增加 `scope_kind TEXT NOT NULL DEFAULT 'pod'`。保留 `pod_ref` 历史列名作为内部 target FK，不重建 parent、不复制 receipt、不双写第二个交付表。3 个触发器校验 enum/真实 asset kind、禁止 delivery_id/target/task/scope 身份变化、禁止已有 delivery 对象改变 asset kind。既有 POD 行自动标为 pod，不制造新签署。

`pod_acceptance_bases.basis_json` 对新 scoped 签署增加 targetRef/scopeKind，并保留完整 members、required/planned 证明。新签署或 node delivery 存在时，restore 要求 archive 原始 schema>=23，双向核签署/原件/身份/拓扑/漂移/Task 支持闭包，防止旧档抹掉仍有实际服务责任的验收。精确归档仍可恢复，但进入原有新 generation quarantine；不会恢复设备授权。

## 最小验证范围

`tests/scoped-delivery.test.ts` 使用隔离本地 stdio 协议 fixture，实际走 owner typed command 双确认、唯一 Action Start、原键 EXITED、真实 HPL 原件解析和质量 root release，再签署真实 node；检查稳定 digest、同键并发/丢响应重放、过期后原回执、scopeKind 伪造、配置漂移拒绝，以及旧档保护和精确归档恢复。

`tests/scoped-delivery-migration.test.ts` 从真实非空 schema22 升级，检查旧 POD rowid/receipt bytes/FK 不变、scope 身份约束和迁移故障全事务回滚。旧 `m7-delivery-nhc/m7-full-flow` 保留独立 NHC/TTL/漂移/缺覆盖/原键质量回归。测试日志及最终结果随集成交付，不把本地协议 fixture 称为 205、真实模型或实际 serving 验收。

不新增 CSS、外部服务、模型请求、调度器或执行授权。本项不补齐发现 read producer 统一和实际服务准入；这两项仍按 `assistant-serving-gap.md` 单独收口。

## 本批结果

首轮定向 4 文件 32/32 通过（8.08 秒）：scoped delivery 3、migration 2、既有 NHC/交付 24、真实 benchmark 全流程 3。随后只补同一 restore 场中的原始 schema22 archive 拒绝断言，并把归档行比较改为稳定内容排序；两个 scoped 文件最终 5/5 再次通过（3.94 秒）。不把重叠执行相加。旧 POD 27 项首轮后未修改。

非空22→23旧 POD rowid/receipt bytes保留、故障DDL回滚、旧scope归档不能抹node新签署、原始schema22归档明确拒绝、精确新签署归档可进入quarantine均有实际断言。日志保存在 `docs/verification/evidence/assistant-p4-20261211/scoped-delivery/`。未运行205/真实模型，也未构建dist；最终构建和浏览器集成由主负责人统一验收。
