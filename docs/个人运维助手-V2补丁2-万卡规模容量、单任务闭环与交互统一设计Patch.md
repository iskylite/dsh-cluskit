# 个人运维助手 V2 补丁 2：万卡规模容量基线、MCP 超时做减法、单任务闭环与交互统一设计 Patch

> **适用范围**：增量修订并覆盖 [《个人运维助手-V2架构与交互重构设计.md》](./个人运维助手-V2架构与交互重构设计.md) 与 [《个人运维助手-V2补丁-任务详情重构与Watchdog异常诊断设计Patch.md》](./个人运维助手-V2补丁-任务详情重构与Watchdog异常诊断设计Patch.md) 中的规模容量上限、MCP 超时与 Watchdog 边界、发现与纳管路由落盘、消息区 A2UI 覆盖、任务状态四处一致、右侧栏任务详情统一规范、步骤详情分层渲染、Worker 历史投影及 Composer 贴底规则。  
> **核查基线**：基于 2026-12-19 本地实测日志（`~/.dsh/cluskit/ops.db`、`cluskit-worker-9b4a9aeb...`）、`Cluskit2-MCP` 源码（`etc/cluskit.yaml`、`tools_specs_clusconf.go`、`lifecycle_manager.go`）及本仓 `packages/` 全量审计。  
> **规模基线**：**万卡集群（≥ 2,500 计算节点 + 通用服务器 + 管理/登录/存储节点 + IB/RoCE/带外交换机 = 5,000–10,000 总资产，10,000–20,000 IP）**。

---

## 一、本 Patch 同步升级的正式 SVG 清单（共 14 张）

临时草图 `31/32/33` 已在确认后合入以下正式 SVG 并清理临时文件；全部任务详情视图（`27–30`）已统一按 `31` 的头部 `⋯`（4 项去重）+ 取消独立悬浮按钮行标准重构，A2UI 与右栏专精视图（`05/06/10/12/13/19`）已补齐万卡规模交互规范，`14` 已将 Watchdog 默认动作修订为「仅告警提醒」：

| 编号 | 文件路径 | Patch 2 核心升级点 |
| :---: | :--- | :--- |
| **`01`** | [docs/UI_V2/01-main-workspace-and-composer-permissions.svg](./UI_V2/01-main-workspace-and-composer-permissions.svg) | 停转空 `conversation.composer.dock` 并彻底 `display:none`（贴底仅 12px）；流程拍板全部直出 A2UI 卡（无「助手记录」与双气泡）；万卡发现卡按 POD 聚合分页 |
| **`05`** | [docs/UI_V2/05-rightbar-asset-detail-and-topology.svg](./UI_V2/05-rightbar-asset-detail-and-topology.svg) | 统一资源台账服务端分页（每页 50，显总数）+ `asset_role` 筛选 + nodeset 搜索；拓扑 >48 台自动切换 POD/机架/交换机聚合层级可下钻 |
| **`06`** | [docs/UI_V2/06-runtime-approval-and-discovery-cards.svg](./UI_V2/06-runtime-approval-and-discovery-cards.svg) | 审批卡展示折叠 nodeset 与滚动波次（金丝雀→按 POD 滚动·熔断锁）；纳管卡按 POD 聚合+分页（范围限 SSH/Redfish） |
| **`10`** | [docs/UI_V2/10-action-cards-complete-and-charts.svg](./UI_V2/10-action-cards-complete-and-charts.svg) | 压测/交付 A2UI 卡展示折叠 nodeset + 波次；性能曲线切换 `P50/P95/Min/Max` 分位带 + 慢节点离群下钻 |
| **`12`** | [docs/UI_V2/12-rightbar-reconcile-locks-and-coverage.svg](./UI_V2/12-rightbar-reconcile-locks-and-coverage.svg) | 物理锁按活跃波次动态加解锁（禁全集群预锁）；双覆盖采用「集群→POD→异常节点」层级汇总 |
| **`13`** | [docs/UI_V2/13-rightbar-incident-and-benchmark-revise.svg](./UI_V2/13-rightbar-incident-and-benchmark-revise.svg) | 故障支持按交换机/POD 故障域聚合为单父单防风暴；基准修订作用于折叠 nodeset/待跑波次 |
| **`14`** | [docs/UI_V2/14-settings-mcp-add-and-model-policy.svg](./UI_V2/14-settings-mcp-add-and-model-policy.svg) | Watchdog 监控 Agent 默认处置动作改为 **「仅告警提醒」（`alert_only`）**，不再默认中止 Worker |
| **`19`** | [docs/UI_V2/19-assistant-a2ui-resize-and-receipt.svg](./UI_V2/19-assistant-a2ui-resize-and-receipt.svg) | A2UI 大表支持「按 POD 分组」切换 + 服务端分页与搜索筛选，跨页与调宽均保留已勾选状态（禁 `.slice(0,60)`） |
| **`20`** | [docs/UI_V2/20-troubleshooting-logs-overview-and-filters.svg](./UI_V2/20-troubleshooting-logs-overview-and-filters.svg) | 步骤详情条件渲染（非错误/非工具事件隐藏 `stderr` 与物理锁）；字段级凭据打码保留 UUID；透出 Ajv 具体未知参数名；大输出（183 KB+）标「已归档」不标红报错 |
| **`24`** | [docs/UI_V2/24-reply-quote-and-message-states.svg](./UI_V2/24-reply-quote-and-message-states.svg) | 用户气泡状态单行原位演进（`已创建任务` → `执行中` → `待纳管确认 · 查看任务详情 ›` / `待验收 ›`），禁止折行 |
| **`27`** | [docs/UI_V2/27-rightbar-general-task-and-watchdog-diagnostics.svg](./UI_V2/27-rightbar-general-task-and-watchdog-diagnostics.svg) | 通用探索三态统一 `⋯` 收归标题行（4 项去重），取消独立悬浮按钮行，主动作收归第②段焦点卡/结论卡；Watchdog 豁免在途异步作业 |
| **`28`** | [docs/UI_V2/28-rightbar-discovery-and-config-task-detail.svg](./UI_V2/28-rightbar-discovery-and-config-task-detail.svg) | 发现与纳管单任务两阶段 + 配置固件域统一 `⋯` 收归标题行；万卡规模按 POD 聚合与分页下钻；大结果 `.json.zst` 完整归档；配置域支持金丝雀+滚动波次与熔断 |
| **`29`** | [docs/UI_V2/29-rightbar-benchmark-incident-delivery-task-detail.svg](./UI_V2/29-rightbar-benchmark-incident-delivery-task-detail.svg) | 基准压测、故障排查、交付验收三域统一 `⋯` 收归标题行，主动作内聚到各自核心卡；压测按波次加锁；故障支持按交换机/POD 聚合；交付徽章统一 `待交付验收` |
| **`30`** | [docs/UI_V2/30-rightbar-task-detail-waiting-answer.svg](./UI_V2/30-rightbar-task-detail-waiting-answer.svg) | `待补充答复` 统一 `⋯` 收归标题行、取消悬浮按钮行、统一左右徽章为 `待补充答复`、投影支持已结束 Worker 历史回放 |

---

## 二、万卡集群全栈容量与架构基线

以 **2,500+ 计算节点（4 卡/台即万卡）+ 通用/管理/存储/交换机共 5,000–10,000 资产、10,000–20,000 IP（含带内 + 带外 BMC）** 为设计基线。实测 30 台 `discover` 原始 JSON 为 **183 KB（~6.1 KB/台）**，推算 2,500 台 ≈ **15 MB**、5,000 台 ≈ **30 MB**、10,000 目标 ≈ **60 MB**。

**分层铁律**：① **数据层（传输/落盘/DB）** 不截断、不丢字节；② **大模型层（Router/Worker）** 不硬截破损 JSON，改为完整结构化摘要 + 分页工具 + 归档分段读回；③ **前端层** 按 POD/机架/交换机聚合 + 服务端分页/筛选，绝不 `.slice(0, N)` 静默丢数据。

### 2.1 容量常量与去除硬截断矩阵

| 维度 | 涉及文件 | 现状（小规模硬编码） | 万卡目标设计 |
| :--- | :--- | :--- | :--- |
| **发现范围与 IP 数** | `plugin-ops-mcp/src/discovery.ts:37,41,44,49` | `targets<=256`、`ranges<=32`、**总 IP `<=256`**、`bmcMap<=256` | `targets<=10_000`、`ranges<=256`、**总 IP `<=20_000`**、`bmcMap<=10_000`；支持 `/16–/20` 网段与完整 nodeset 语法 |
| **发现事件流与候选映射** | `plugin-cluster-ledger/src/discovery.ts:423,491` | `mapCandidates<=256`、`events<=8000` | 支持分批（单批 2,000，总计 ≤16,384）与流式增量落盘 |
| **MCP 传输缓冲** | `plugin-ops-mcp/src/transport.ts:187` | `ReadBuffer = 4 MB` | 提升至 **`128 MB`** |
| **MCP 落盘归档** | `plugin-ops-mcp/src/security.ts:57-65` | `1 MB` 硬截断覆写为 `{truncated:true}` | 移除覆写截断，完整写入 `.json.zst`（防爆上限 `256 MB` 流式写） |
| **MCP 预览与结果读取** | `plugin-ops-mcp/src/gateway.ts:1514,1592,1975-1983` | `discover 96 KB`、其余 **`16 KB`**、`executePlanRead 32 KB` 抛错 | `executePlanRead` 放宽至 `64 MB`；预览 ≤ `256 KB` 全量返回，超限保留完整结构化摘要 + `callId` + 字节数，开放 `mcp_read_receipt(callId, offset, limit, jsonPath?)` 分段读取 |
| **批量操作/提案目标数** | `gateway.ts:545,584`、`benchmark-action-adapter.ts:18`、`action-authority.ts:629`、`config-assessment.ts:40`、`config-audit-control.ts:82`、`config-change-preflight.ts:45`、`assistant-workers.ts:63-65` | 多处写死 **`16`** 台上限 | 统一提升为全局常量：`CLUSTER_MAX_NODES = 16_384`、`CLUSTER_MAX_DEVICES = 131_072`、`CLUSTER_MAX_TARGETS = 16_384` |
| **内部台账查询工具** | `plugin-ops-mcp/src/gateway.ts:791-838` | `limit` 默认 20、硬限 **50**、**无 `offset`** | 全量补齐 `offset / total / hasMore / nextOffset / filter`，单页上限 `500` |
| **报告/回复/工作上下文** | `assistant-workers.ts:47,54,448,555,996`、`task-runs.ts:102,139-142,152,627`、`assistant-chat-workers.ts:110,163`、`assistant-inbox.ts:392,437,585,620,889`、`stream-sanitizer.ts:10,79`、`working-context.ts:602,758,795`、`worker-manifest.ts:164,203` | 报告 `8000 字 / 16 KB`、回复 `16 KB`、数组截断 `64`、资产 `LIMIT 40/50`、历史 `LIMIT 12` | 报告/回复/流统一 **`256 KB`**（修复 `assistant-chat-workers.ts:163` 漏传）；数组用 nodeset 压缩（展开上限 `16_384`）；删除 `LIMIT 40/50/64` 改按任务目标集精确查询或分页 |
| **轨迹/投影接口** | `plugin-ops-ui/src/index.ts:700-722,733-838`、`dock-data.ts:132,278-440` | `scrubShort 1200 字`、`task_runs LIMIT 5`、`calls LIMIT 100` | 支持游标分页并返回 `total`；详情支持读取完整归档正文 |

### 2.2 SQLite 索引、分片查询与消除全图加载

1. **新增迁移补齐 10 个复合索引**：
   - `ops_assets(kind, lifecycle_state, health_state)`
   - `mcp_connection_calls(session_id, created_at DESC)`、`mcp_connection_calls(connection_id, created_at DESC)`、`mcp_connection_calls(created_at)`
   - `physical_holds(object_ref) WHERE released_at IS NULL`
   - `ops_hold_members(object_ref)`、`ops_hold_members(operation_id)`
   - `discovery_candidates(status, created_at DESC)`
   - `discovery_observations(received_at)`、`config_observations(recorded_at)`
2. **消除 `IN (...)` 参数上限与 N+1 循环**：
   - `assistant-schedules.ts:77-109`、`context-selection.ts:91-123`、`service.ts:25,38,60` 统一改用 `json_each(?)` 或分块 CTE，消除同步事务内 7,500–30,000 次 N+1 查询；
   - `revisions.ts:109-116` 批量预加载资产与加速卡关系，消除 2,500 × 8 次逐条查询。
3. **消除全图内存加载**：
   - `packages/plugin-cluster-ledger/src/topology.ts:51-61,110` 废除 `SELECT * FROM ops_assets / asset_topology_relations / physical_holds` + 全量 `JSON.parse`，改为按目标集作用域执行的 `WITH RECURSIVE` SQL 查询。
4. **WAL PRAGMA 调优**（`packages/plugin-ops-store/src/db.ts:56`）：
   - `busy_timeout = 15000`、`cache_size = -65536`（64 MB）、`wal_autocheckpoint = 4000`。

### 2.3 Nodeset 一等公民压缩（`TargetSelector`）

- 引入统一目标表达式类型：
  ```ts
  type TargetSelector =
    | { kind: 'nodeset'; expr: string; memberCount: number; memberDigest: string }
    | { kind: 'topology_scope'; parentRef: string; role?: string; memberCount: number; memberDigest: string }
    | { kind: 'explicit'; refs: string[]; memberCount: number; memberDigest: string }
  ```
- 提供与 Cluskit `cluset` 完全一致的双向 fold/unfold 编解码器（支持 `p[2,6,7]c[0-9]`、`p[1-250]c[0-9]` 逗号与区间语法）。
- `plan.ts:16` 新增 `$cluskit: 'nodeset'` 变量（避免 `targetsCsv` 在 ~400 节点突破 4096 字节上限）。
- `revisions.ts`、`task-runs.ts`（`excludedTargets`、`targetOutcome`）、`cards-domains.ts`、`assistant-workers.ts` 均以折叠表达式存储与注入提示词，仅在执行边界按需展开或分片。

### 2.4 滚动波次执行、爆炸半径控制与动态物理锁

- **解耦 Rollout Plan 与 Wave Execution**：废除 `action-authority.ts:628-633` 与 `physical-holds.ts:24-83` 的「全集群预锁」。改为**按当前活跃波次动态加锁，波次完成即释放**。
- **波次与熔断策略字段**：`canaryCount`、`waveStrategy: 'pod' | 'rack' | 'fixed_batch'`、`maxUnavailable`、`maxFailureRate`（触发即自动暂停熔断）、`continueOnNodeFailure`（隔离失败节点，健康节点继续推进）。
- **消除 O(N²) 前驱复核与串行派发**：`config-change-drain-queue.ts:53-82` 改为增量状态判断；`action-runtime.ts:24-25,144-157` 放宽 `roundLimit` 并使用带并发上限的 `Promise.allSettled` 调度。

### 2.5 告警风暴治理与拓扑故障域聚合

- **组级并行巡检**：取消 `health-monitor.ts:129` 的 `32` 条规则硬上限与 `:83` 仅限 `'node'` 约束，支持 POD/交换机/组级并行 NHC 规则，取消 `:191-203` 每次 `LIMIT 4` 串行轮询。
- **拓扑故障域聚合**：引入 15–60s 关联窗口；当同一 `connected_to` 交换机 / `located_in` 机架 / `pod` 下超过阈值节点同时异常时，聚合生成 **1 条父故障单**（携带 `fault_domain_ref`、`affected_nodeset`、`member_count`），避免一台 leaf 交换机故障衍生 200 个独立 Task / Worker。
- **外部感知风暴熔断**：`external-sensing.ts:25-55` 增加时间窗自动派发上限，超限自动降级为 `observe` 并汇总 1 条风暴告警。

### 2.6 UModel 异构资产与拓扑模型扩展

- `ops_assets` 新增正交字段：`asset_role`（`compute_gpu` / `general_server` / `mgmt_node` / `login_node` / `storage_node` / `ib_leaf` / `ib_spine` / `roce_leaf` / `roce_spine` / `oob_switch` / `pdu` / `nic_hca`）、`fabric_plane`（`ib` / `roce` / `mgmt` / `storage`）、`attributes_json`（厂商/型号/机柜 U 位）。
- 放宽 `topology.ts:26-32,88-90`：POD 改为纯 `membership`（不再受单父 `located_in` 限制，支持跨机架 POD）；支持 `datacenter → room → row → rack` 位置层级与带类型端口属性（`src_port` / `dst_port` / `plane` / `speed_gbps`）的链路建模。

### 2.7 SSH / 带外 Redfish 分片发现与 O(N) 去重

> **本次范围收敛**：本次优化发现协议**仅覆盖带内 SSH 与带外 Redfish（及 `both` 双协议）**；SNMP / gNMI / IB-SM 交换机发现与多厂商异构凭据路由列为**后续扩展项，不在本次 Patch 2 范围内**。

- **分片并发发现**：大范围 SSH / Redfish 发现任务自动按 `/24` 子网或 nodeset 分片并发执行（仍保持单任务两阶段模型与同一批次号 `batchId`）。
- **O(N) 硬件去重与跨批防碰撞**：
  - 将 `identity.ts:169-179` 的 O(N²) 两两并查集重写为哈希索引分组，移除 `cap = 4096` 硬上限；
  - 新增全局 `ambiguous_serials` 降级表，识别跨批次重复的非占位 OEM 序列号并自动降级至 `UUID → 首物理永久 MAC`；
  - 为大量无 SN 节点（如 `p2c[0-9]`）提供批量规则核验/入库通道（如结合带外 Redfish 序列号或已确认替代身份策略）。

### 2.8 归档压缩、自动 GC 与控制面备份解耦

- **压缩与分目录**：`security.ts:50-69` 改为异步写入 `workspace/cluskit-mcp-receipts/YYYY-MM/DD/<callId>.json.zst`（重复 JSON 压缩率 10–20×），取消 `1 MB` 覆写截断。
- **自动 GC**：支持可配 TTL（默认 30 天）+ 磁盘配额（默认 20 GB），自动清理过期且未被 `ops_effect_receipts` / `incidents` / `pod_deliveries` 引用的归档并置空 `archive_rel_path`。
- **备份解耦与去重**：`backup.ts` / `archive-files.ts` 将大体积易失 MCP 回执与原子控制面备份解耦（单独打包或增量档）；消除 3/4 遍重复 SHA-256 与单文件 `fsyncSync` 风暴；移除 `16 MB` `manifest.json` 硬限制。

### 2.9 前端万卡级聚合与分页规范（对应图 05 / 06 / 10 / 12 / 13 / 19）

- **A2UI 表格分组、分页与跨页保留（图 19 / 图 06）**：大表支持「按 POD 分组」切换、搜索筛选与服务端分页（如每页 50 条并展示总数），跨页与列宽三档切换均保留已勾选状态；发现纳管卡主视图按 POD/梯队聚合（`p2c[0-9] 0/10`、`p6c[0-9] 8/2`、`p7c[0-9] 8/2`），保留顶部「一键纳管全部 N 台直管」（禁 `.slice(0, 60)` 静默截断）。
- **审批卡滚动波次预览（图 06）**：高风险变更/压测审批卡展示折叠 `TargetSelector` nodeset（如 `p[1-250]c[0-9] · 2,500 台`）及滚动波次策略（金丝雀 → 按 POD 滚动、`maxUnavailable`、失败率熔断、按波次动态加解锁）。
- **性能曲线分位带与离群下钻（图 10）**：压测/交付卡展示折叠 nodeset + 波次摘要；千台规模性能图自动切换 `P50 / P95 / Min / Max` 分位带 + 慢节点离群下钻，避免渲染数千条重叠折线。
- **动态波次锁与层级覆盖（图 12）**：物理锁视图仅锁定当前活跃波次并按波次动态加解锁（禁全集群预锁）；双覆盖采用「集群总覆盖 → 分 POD 汇总 → 异常/未达标节点下钻」。
- **故障域聚合与待跑波次修订（图 13）**：故障页展示交换机/POD 故障域聚合父单（抑制衍生告警风暴）；基准修订作用于折叠 nodeset 与待跑波次，不解锁已完成波次。
- **统一资源台账与拓扑聚合（图 05）**：台账改为服务端分页/筛选（支持 `asset_role` 与 nodeset 搜索，消除 `.slice(0, 30)`），点击绑定模板列打开**模板内容预览抽屉**（而非更换绑定弹窗）；拓扑视图节点 > 48 台自动切换 **POD / 机架 / 交换机聚合层级**，点击下钻到单 POD 节点视图（消除 `.slice(0, 24)`）。

---

## 三、MCP 超时做减法（对齐 Cluskit2-MCP）与 Watchdog 边界

已核实 `Cluskit2-MCP` 与 CLI 100% 对齐且自带合理默认值（`etc/cluskit.yaml`: `connect_timeout: 6s`, `execute_timeout: 360s`, `ssh.fanout: 256`, `nhc.timeout: 240s`, `discover` 单目标默认 `35s`, `copy` 不限, `download_timeout: 3600s`；`lifecycle_manager.go:52` `SyncTimeout: 0`）。

1. **删除 DSH 业务工具硬超时**：
   - 移除 `gateway.ts` 中 15+ 处业务调用 `12000ms` 硬超时与 `assistant-workers.ts:523` 的正则 `30s/120s` 硬超时；
   - 规避 `@modelcontextprotocol/sdk` 默认 60s 超时：业务调用统一传 `{ signal: callerSignal, resetTimeoutOnProgress: true, timeout: 24 * 60 * 60 * 1000 }`；
   - 仅纯控制面握手/元信息探测保留 `30s` 超时；`transport.ts` SSH `readyTimeout` 升至 `30s` 并对握手前瞬断增加 1 次幂等重连；工具分类 LLM 超时升至 `60s`。
2. **保留被阻断入参 & 精确 Ajv 报错**：
   - `MCP_INVALID_ARGUMENTS` 透出具体未知字段名（如 `未知参数: arguments.timeout`）；
   - 被网关阻断的调用依然保存脱敏后的原始入参（不再丢弃成 `{"blocked":true}`）。
3. **Watchdog 默认改为「仅告警提醒」（`alert_only`）与边界修正**：
   - **默认动作修订**：将 `policy.ts:27`、`050` 迁移及 `settings-policy.tsx` 的默认 `watchdogAction` 由 `'alert_and_abort'` 改为 **`'alert_only'`（仅告警提醒）**——检出异常时写入轨迹并在任务详情第②段弹出提醒卡，由用户决定「立即中止并诊断」或「继续等待观察」，**不再默认强杀 Worker**（仅当用户显式切换为 `'alert_and_abort'` 时才自动中止）；
   - 将在途 MCP 工具调用与异步 `ops_operations` 心跳纳入静默豁免，不误杀正常千台扫描/压测；
   - Watchdog 自身确认 LLM 超时或失败时，**严禁默认 `anomaly = true` 误杀 Worker**（降级为 `healthy / alert_only`）。

---

## 四、发现与纳管单任务两阶段闭环 & 多领域 `task_kind` 修正

1. **根治 `task_kind` 全写死 `'general'`**：
   - `packages/plugin-ops-store/src/assistant-inbox.ts:503-515` 按 `choice.business.domain` 写入真实 `task_kind`（`discovery` / `benchmark` / `incident` / `pod_delivery` / `general`）；
   - `packages/plugin-ops-store/src/business-intent.ts:1` 补齐 `incident`、`delivery`、`serving` 域枚举；
   - 审计全仓 `task_kind === 'general'` 守卫，确保所有域任务均可正常追问、控制、验收与展示。
2. **打通发现与纳管确定性闭环**：
   - `discovery-drafts.ts:11,35` 升级 `discoveryScope()` 完整支持 `p[2,6,7]c[0-9]` 逗号集合与范围语法；
   - 命中有效未过期批次直接复用原任务进入阶段 2（零重扫、零 AI Worker）；否则在阶段 1 原位调用 `Cluskit2-MCP / discover` 并将结果写入 `discovery_scan_leases` → `discovery_observations` → `discovery_candidates`，自动推进至 `waiting_admission` 并双端同步弹出 `cluskit.discovery.review` 确认卡。
   - 明确**绝不将「发现 + 纳管」拆成两个任务或走 `propose_task`**。

---

## 五、状态强一致、消息区 A2UI 全覆盖、单行状态与消除双气泡

1. **状态四处 100% 强一致**：
   - 移除 `model.ts:122-127` 无条件附加 `secondary = '待确认'` 的逻辑；
   - 统一 `assistant-activities.tsx:81-90,148-156,345`、`index.tsx:432,492`、`assistant-frame.tsx:99`、`biz-cards.tsx:82`、`plain-labels.ts:130,144-146` 全部唯一消费 `deriveTaskDisplayState().badgeText`。
2. **用户气泡单行可点状态**：
   - 合并 `assistant-recovery.tsx` 中并列的 `<UserDelivery>` 与 `<InputStatus>` 为单一状态槽，原位替换（`已创建任务` → `执行中` → `待纳管确认 · 查看任务详情 ›` / `待验收 · 查看任务详情 ›`），统一蓝色可点样式与 `›` 箭头；补齐 `↳ 回复「…」` 锚点。
3. **消息区 A2UI 全覆盖**：
   - 自动推送 `cluskit.action.review`、`cluskit.delivery.gate`、`cluskit.pod.delivery_gate`、`cluskit.discovery.once`；
   - 仅针对通用探索任务新增 `cluskit.task.acceptance`、跨领域联动新增 `cluskit.task.proposal`；删除 `task-runs.ts:719` 硬拼 `'待验收：'` 前缀。
4. **消除「助手记录」与双气泡**：
   - `assistant-admission.ts:129-152` 正确标识 Worker 结论来源（不再兜底 `'record'` 贴「助手记录」）；
   - 删除 `assistant-workers.ts:352-356` 中 `workerConclusionSync` 重复起随机 UUID 临时流且永不 `finish()` 的逻辑。
5. **脱敏器精确化**：
   - `stream-sanitizer.ts:8-16` 移除误杀节点/硬件 UUID 的通用正则，改为字段级凭据打码（`[REDACTED]`），不再整段取消回复；
   - `trajectory-facts.ts:12-18` 不再因正文中含 UUID / `token` / `payload` 全文隐藏为 `内容已隐藏`。

---

## 六、右侧栏任务详情统一规范、步骤详情、历史投影与 Composer 贴底

1. **右侧栏任务详情统一规范（全领域对齐图 27–30 / 31 标准）**：
   - 取消标题下方独立悬浮按钮行，紧凑 `⋯` 按钮统一收归第①段标题行右侧（紧邻单一权威状态徽章）；
   - `⋯` 菜单精简去重为 4 项（`在对话中定位原消息` / `查看全部执行轨迹` / `打开统一资源台账` / 危险区 `停止任务`）；
   - 主动作内聚到第②段状态焦点卡（补齐 `waiting_acceptance` / `waiting_answer` / `waiting_admission` 强绑定），第④段异常调用置顶并携带精确 `callId/eventId` 跳转对应步骤详情。
2. **步骤详情分层渲染（对齐图 20）**：
   - `trace-detail-tab.tsx` 对非失败/非工具事件隐藏 `stderr` 与「物理锁状态与恢复」；仅真实存在 `physical_holds` 记录时展示锁状态；
   - 从 `isErrorEvent()` 移除 `partial`，大输出归档标「已成功归档」并提供完整 JSON 查看与下载；
   - `assistant-trajectory.tsx:24-25` 按真实 `taskId` 与事件类型输出 `处置` 文案。
3. **Worker 历史投影修复**：
   - `worker-projection-tab.tsx` 在 `sessions.retain()` 因 `origin: 'side'` dispose 抛 `unknown session` 时自动回退渲染后端已读出的持久化 `sessionEvents`；修复刷新按钮真正重新加载。
4. **Composer 底部死白归零**：
   - `assistant-frame.tsx:269`、`assistant-composer.tsx:379`、`index.tsx:413` 停止转发空 `conversation.composer.dock`，并在 `style.css` 强制隐藏空 dock 容器，贴底仅留 `12px`。

---

## 七、沙箱架构：直接复用 DSH 原生沙箱与双层安全边界

### 7.1 现状盘点与 drift 漏洞
- `dsh-cluskit` 目前**未显式调用** `setSandboxMode`、未写 `sandbox/mode` 事件、未注入 `ctx.sandboxPolicy`。应用层 4 档权限（`read-only / workspace-write / auto-review / full-access`）与 DSH 底座已挂载的 OS 沙箱（`bundle-cluskit → dsh-web-app → dsh-base` 已默认加载 `dsh-sandbox-local`、`dsh-sandbox-policy`、`dsh-bash-sandbox`、`dsh-fs-sandbox`）**完全脱节**，默认停留在部署默认值 `workspace-write`。
- `internal-sessions.ts:15-19,76` 的 `allowedRuntimeContexts` 过滤掉了 `sandbox:policy`，导致 Worker 模型看不到实际生效的文件沙箱模式。
- 风险：`read-only` 模式下若混淆 shell 命令绕过 `classifyShellCommand` 正则（`policy.ts:437`），OS 沙箱仍允许写工作区与 `/tmp`；`full-access` 模式下 OS 沙箱又仍锁死在 `workspace-write`。
- `plugin-rsi-eval/src/replay-eval.ts:371-416` 当前是无 Agent / 无 Shell / `tools: []` 的纯文本调用（元数据里的 `offline_readonly_mock_writes` 并非真实沙箱）。

### 7.2 DSH 原生沙箱能力边界（重要）
DSH 原生沙箱（macOS `seatbelt` / Linux `bwrap` 或 `landlock` / Windows `windows-acl`）**严格限定为本机文件写入隔离**，**不隔离网络与宿主文件读取**（`seatbelt` 使用 `(allow default)`，`bwrap` 未加 `--unshare-net`）。

### 7.3 三层直接复用设计
1. **本机 Worker / Subagent（`bash` 与 FS 读写）→ 直接复用 DSH 原生沙箱**：
   - Worker 启动及助手权限变更时调用 `@deepseek-ai/dsh-sandbox-policy` 的 `setSandboxMode(agent.session, mode)` 同步 4 档权限：`read-only → read-only`、`workspace-write / auto-review → workspace-write`、`full-access → workspace-write`（保护宿主机安全；仅当用户显式开启本地无限制才选 `danger-full-access`）；
   - Subagent 强制写入 `sandbox/mode: 'read-only'`（纵深防御）；
   - `internal-sessions.ts` 的 `allowedRuntimeContexts` 保留 `'sandbox:policy'` 让模型明确感知当前文件写入边界。
2. **远端集群 MCP / SSH / Redfish 写操作 → 保持应用层双门禁**：
   - 因 MCP 网关在进程内直连且 DSH 沙箱不拦网络，远端集群写保护继续由 `plugin-ops-mcp` 风险分级、`tools/pre-execute`（`evaluateAssistantPolicy`）与 `action_mandates` 审批流兜底。
3. **Skill 离线验证（`plugin-rsi-eval`）**：
   - 保持当前零工具纯文本隔离；后续若升级为带工具离线回放，必须叠加 **DSH `read-only` 沙箱 + MCP 写操作 Mock 拦截器**（双端确保 `realWriteCalls === 0`）。

---

## 八、UI / 图标 / Tag / 排版与 CSS 全量视觉对齐规范（对齐 `docs/UI_V2/`）

基于 `packages/plugin-ops-ui/client/*` 与 `@deepseek-ai/dsh-client-ui-primitives`（`v0.3.0-rc.2`）实查对比：

1. **CSS Token 纠偏与 `<Tag>` 样式规范**：
   - 修复错误 Token 名：`--dsw-alias-state-warning-primary` → **`--dsw-alias-state-warn-primary`**（`style.css:44`、`assistant-activities.css:102,167`、`biz-cards.css:435`）；`--dsw-alias-state-success` → **`--dsw-alias-state-success-primary`**（`assistant-bubbles.css:115`）；
   - 清理旧 `--dsh-color-*` 变量（`style.css:3,11,126,136,138,150`、`trace-detail-tab.css:22-23`、`trace-detail-tab.tsx:213`、`settings-policy.css:16,48-49`）统一迁移至 `--dsw-alias-*`；删除死选择器 `:is([data-tag], .cluskit-tag)`（`biz-cards.css:122`）；
   - 状态徽章禁止使用无底无边的 `tone="quiet"`（`assistant-bubbles.tsx:688-690`、`assistant-trajectory.tsx:35`、`runtime-task.tsx:285,307`、`action-task.tsx:147-174`、`schedule-observation.tsx:44`），改用 `tone="neutral"` / `outline` 胶囊；
   - `<Tag>` 内移除裸 Unicode `✓`（`assistant-bubbles.tsx:378-380`、`biz-cards.tsx:361`、`settings-skills.tsx:589`、`skill-eval-tab.tsx:252`），改用 `<IconCheckOutlineRegular size={11}/>`。
2. **全量替换裸 Unicode 为 DSH 原生 SVG 图标 & 补齐紧凑图标钮**：
   - `settings-mcp.tsx:177,465` 裸 `▾` → `<IconChevronDownOutlineRegular>`；`:693-695` 裸 `✎/⏸/▶/🗑` → 对应 DSH Outline 图标；
   - `settings-discovery.tsx:521` 裸 `▶` → `<IconPlayOutlineRegular>`，修复 `.cluskit-sched-icon-btn`（`settings-policy.css:67-72`）被 DSH `.sm` 样式覆盖的宽高/边框问题并补删除红框；
   - `resource-ledger-tab.tsx:618` 裸 `×` → `<IconCloseOutlineRegular>`；`dock-pages.tsx:1750-1752` 发现两阶段裸 `✓/→/◉` → DSH 图标 + `<StateDot>`；`assistant-bubbles.tsx:712`、`assistant-activities.tsx:315`、`assistant-bubbles.tsx:429` 替换裸 `✓/↳`；
   - `AssetAnswerCard`（`assistant-bubbles.tsx:471` 对齐图 `01`）：每行补齐双 **22×22 带边框图标钮**（`👁` 详情 + `↻` 刷新）与底栏快捷入口；`.cluskit-icon-22`（`biz-cards.css:344-352`）改为 `outline` 带边框正方形；
   - **助手气泡底栏**（`assistant-bubbles.tsx:219-281,695-715`、`assistant-bubbles.css:90-152` 对齐图 `01`/`24`）：取消 hover-only 隐藏改为常显 22px 带边框按钮，补齐 `引用回复` 常态浅蓝高亮，按「复制 / 引用回复 / 赞 / 踩 / 标记为纠正」统一顺序。
3. **Markdown 渲染与修复 `<dl><dd>` JSON 断字折行**：
   - `dock-pages.tsx:1894,1943`、`runtime-task.tsx:76,277,293,314` 统一改用 DSH 原生 `<MarkdownText>`（告别裸 `<p style={{whiteSpace:'pre-wrap'}}>` 显示 `**` / `###`）；
   - `assistant-trajectory.tsx:47-52`（`EventSummary`）对 JSON/命令/多行长文本改为全宽左对齐 `<CodeBlock lang="json" showHeader={false}/>`，彻底消灭右对齐窄列逐字断行；
   - `trace-detail-tab.tsx:284-292` 移除包裹 `<EventSummary>` 的冗余外层 `.cluskit-dock-box`，消除双层套框与重复 JSON 展示。
4. **等宽字体与 `tabular-nums`**：
   - KPI 数字（`dock.css:54`、`biz-cards.css:313,382`）与所有 IP / SN / MAC / 内核 / ID 单元格（`assistant-bubbles.tsx:472`、`biz-cards.tsx:241-242`、`resource-ledger-tab.tsx:654-658`、`dock.css:88-89,141-142`）统一 `.mono` + `font-variant-numeric: tabular-nums`。
5. **CSS 冲突合并与缺失样式补齐**：
   - 合并重复冲突规则：`.cluskit-wp-lineage`（`dock.css:5` vs `:55`）、`.cluskit-flow-icon-btn`（`dock.css:48` vs `assistant-activities.css:107`）、`.cluskit-ledger-table`/`.cluskit-ledger-edit`（`dock.css:88-97` vs `biz-cards.css:424-439`）；
   - 为 `.cluskit-ledger-template-drawer`（`resource-ledger-tab.tsx:563`）补齐边框/背景/内边距/头部 flex 样式；
   - `dock.css:113,117,187` 非标 `font-weight: 650` 统一为 `600`/`700`；主 CTA 按钮主题色与图 `19` 统一（消除仅 `.cluskit-discovery-surface` 生效的局部覆盖）。

---

## 九、分阶段实施路线与增量验收矩阵（AC81–AC99）

### 实施阶段
- **Phase 1**：万卡容量底座、去除硬截断、MCP 超时做减法、Watchdog 默认 `alert_only` 与豁免、脱敏器精确化、DSH 原生沙箱模式同步
- **Phase 2**：SQLite 索引/去全图加载、`TargetSelector` Nodeset 压缩、动态锁与滚动波次、故障域聚合、UModel 异构资产、O(N) 去重与归档 GC/备份解耦
- **Phase 3**：发现与纳管单任务两阶段闭环 & 多领域 `task_kind` 修正
- **Phase 4**：状态四处强一致、单行可点状态、消息区 A2UI 全覆盖、去「助手记录」与去双气泡
- **Phase 5**：全领域右栏任务详情统一 `⋯`、步骤详情分层渲染、Worker 历史投影、Composer 贴底、前端万卡聚合分页、**UI/图标/Tag/Markdown/CSS 全量视觉对齐（§八）**
- **Phase 6**：万卡规模压测单测、端到端回归与本地部署验证

### 增量验收标准（AC81–AC99）

| 编号 | 验收场景 | 通过标准 |
| :---: | :--- | :--- |
| **AC81** | 发现 5,000 目标 / 10,000–20,000 IP（含带内 + 带外） | 无 `256` 报错；支持 `p[1-250]c[0-9]` 逗号/区间语法；分片并发正常完成 |
| **AC82** | 单次 `discover` 原始 JSON > 15 MB | `ReadBuffer` 不断连；完整写入 `.json.zst`（无 1 MB 覆写截断）；模型获结构化摘要 + `mcp_read_receipt` 分段读回 |
| **AC83** | 业务 MCP 工具耗时 > 12s / > 60s（如千台扫描/NHC） | 不被 DSH 或 SDK 默认 60s 强杀；由 `Cluskit2-MCP` 默认值与 `resetTimeoutOnProgress` 控制 |
| **AC84** | Watchdog 遇在途长 MCP 或确认 LLM 自身 20s 超时 | 不误杀正常 Worker（LLM 失败降级为 `healthy / alert_only`） |
| **AC85** | 内部台账/拓扑/资产工具查询 > 50 台集群 | 全部支持 `offset / total / hasMore / filter`，无硬限 50 与无分页盲区 |
| **AC86** | SQLite 5k 资产 + 30k 边 + 10k 节点查锁/查计划 | 无全表 `SELECT *` 加载、无 `IN (...)` 参数超限、无同步 N+1 循环 |
| **AC87** | 配置/固件更新下发至 2,500 台节点 | 支持金丝雀+按 POD/机架滚动波次、动态按波次加解锁、超失败率自动熔断 |
| **AC88** | 模拟 1 台交换机故障影响 200 台节点 | 聚合为 1 条父故障单（`fault_domain_ref + affected_nodeset`），不引发 200 任务风暴 |
| **AC89** | 跨批次重复 OEM 序列号 + 批量缺 SN 节点 | O(N) 去重；`ambiguous_serials` 自动跨批降级 UUID/MAC，不误报冲突 |
| **AC90** | 备份与归档 GC | `.json.zst` 按日分片 + TTL/配额 GC；控制面备份解耦易失回执且无 16 MB manifest 阻断 |
| **AC91** | 对话发起「发现 `p[2,6,7]c[0-9]` 然后纳管」 | 创建 `task_kind='discovery'` 单任务两阶段，零 `general` 错分、零 `propose_task` 拆分；落盘 `discovery_candidates` 并双端同步出 `待纳管确认` |
| **AC92** | 全界面任务状态与用户气泡 | 灵动岛、对话气泡、A2UI 卡、右栏头部 100% 一致；气泡下方单行可点原位替换不换行 |
| **AC93** | 消息区 A2UI 与气泡洁净度 | 所有拍板操作在消息区直出 A2UI 卡；无「助手记录」伪标签、无生成中双气泡、无 `待验收：` 硬拼文本 |
| **AC94** | 已结束 Worker 投影 & 步骤详情 | `origin:'side'` 结束后仍可回放历史投影且刷新有效；正常回复隐藏 `stderr`/物理锁、保留 UUID 不隐为「内容已隐藏」、`partial` 不标红报错、Ajv 透出未知字段名 |
| **AC95** | 全领域右栏任务详情 & Composer 贴底 | 图 27–30 统一 `⋯` 收归标题行去重 4 项、取消独立悬浮按钮行；空 `[data-composer-dock]` 占高 `0`，贴底仅留 `12px` |
| **AC96** | 万卡级前端交互与回复容量 | 报告/回复支持 `256 KB` 且含 UUID 正常显示；A2UI 发现卡按 POD 聚合分页，拓扑 >48 台自动聚合可下钻，台账点模板开预览抽屉 |
| **AC97** | Watchdog 默认动作 | 新部署/默认策略 `watchdogAction = 'alert_only'`；异常仅告警留痕并出提醒卡由用户决策，不默认强杀 Worker |
| **AC98** | DSH 原生沙箱复用 | Worker 启动与权限切换同步调用 `setSandboxMode`（`read-only` 真核禁写，`auto-review`/`workspace-write` 限工作区，Subagent 强 `read-only`）；远端 MCP 仍受风险门禁保护 |
| **AC99** | UI / 图标 / Tag / 排版 / CSS 对齐 `docs/UI_V2/` | 零无效 CSS token（`warn-primary` 等）；状态 Tag 无裸 `quiet` 无底文本与裸 `✓`；裸 Unicode 全换 DSH SVG 图标；气泡底栏常显 22px 边框钮与常态蓝框 `引用回复`；Markdown 摘要用 `<MarkdownText>`；步骤详情零双层套框与零 JSON 断字折行；KPI/IP/SN 统一 `.mono` + `tabular-nums` |
