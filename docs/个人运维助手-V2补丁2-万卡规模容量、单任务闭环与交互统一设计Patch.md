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
| **`05`** | [docs/UI_V2/05-rightbar-asset-detail-and-topology.svg](./UI_V2/05-rightbar-asset-detail-and-topology.svg) | 统一资源台账服务端分页（每页 50，显总数）+ `asset_role` 筛选 + nodeset 搜索；拓扑 >48 台自动切换 POD/机架/交换机聚合层级可下钻；窄栏去冗余标题与双层边框、搜索撑满、筛选 50/50 并排、区分 0 资产空态引导、勾选后吸底批量条及窄栏可返回详情抽屉 |
| **`06`** | [docs/UI_V2/06-runtime-approval-and-discovery-cards.svg](./UI_V2/06-runtime-approval-and-discovery-cards.svg) | 审批卡展示折叠 nodeset 与滚动波次（金丝雀→按 POD 滚动·熔断锁）；纳管卡按 POD 聚合+分页（范围限 SSH/Redfish） |
| **`10`** | [docs/UI_V2/10-action-cards-complete-and-charts.svg](./UI_V2/10-action-cards-complete-and-charts.svg) | 压测/交付 A2UI 卡展示折叠 nodeset + 波次；性能曲线切换 `P50/P95/Min/Max` 分位带 + 慢节点离群下钻 |
| **`12`** | [docs/UI_V2/12-rightbar-reconcile-locks-and-coverage.svg](./UI_V2/12-rightbar-reconcile-locks-and-coverage.svg) | 物理锁按活跃波次动态加解锁（禁全集群预锁）；双覆盖采用「集群→POD→异常节点」层级汇总 |
| **`13`** | [docs/UI_V2/13-rightbar-incident-and-benchmark-revise.svg](./UI_V2/13-rightbar-incident-and-benchmark-revise.svg) | 故障支持按交换机/POD 故障域聚合为单父单防风暴；基准修订作用于折叠 nodeset/待跑波次 |
| **`14`** | [docs/UI_V2/14-settings-mcp-add-and-model-policy.svg](./UI_V2/14-settings-mcp-add-and-model-policy.svg) | Watchdog 监控 Agent 默认处置动作改为 **「仅告警提醒」（`alert_only`）**，不再默认中止 Worker；**Role 1 主助手协调模型（Router）隐藏「推理强度」选择器，系统强制锁定不思考并自动回填 `off → minimal → low → undefined`** |
| **`19`** | [docs/UI_V2/19-assistant-a2ui-resize-and-receipt.svg](./UI_V2/19-assistant-a2ui-resize-and-receipt.svg) | A2UI 大表支持「按 POD 分组」切换 + 服务端分页与搜索筛选，跨页与调宽均保留已勾选状态（禁 `.slice(0,60)`） |
| **`20`** | [docs/UI_V2/20-troubleshooting-logs-overview-and-filters.svg](./UI_V2/20-troubleshooting-logs-overview-and-filters.svg) | 步骤详情条件渲染（非错误/非工具事件隐藏 `stderr` 与物理锁）；字段级凭据打码保留 UUID；透出 Ajv 具体未知参数名；大输出（183 KB+）标「已归档」不标红报错 |
| **`24`** | [docs/UI_V2/24-reply-quote-and-message-states.svg](./UI_V2/24-reply-quote-and-message-states.svg) | 用户气泡状态单行原位演进（`已创建任务` → `执行中` → `待纳管确认 · 查看任务详情 ›`），禁止折行 |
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

### 2.9 前端万卡级聚合与分页规范（对应图 20 / 06 / 10 / 12 / 13 / 19）

- **A2UI 表格分组、跨页全选与纯图标分页（图 09 / 图 07）**：大表支持「按 POD 分组」切换、搜索筛选与分页（默认每页 10 条、台账每页 50 条并展示总数），跨页与列宽三档切换均保留已勾选状态；所有可勾选表格（发现纳管、批量预检、标杆采集候选及统一资源台账）统一在表头首列与窄态头部栏提供**跨页全选复选框**（支持 `indeterminate` 半选态与一键取消全选，无需逐页勾选），发现纳管卡仍保留「全选可直接」快捷按钮；翻页控件统一采用 **`TablePagination` 纯图标控件**（`|<` 首页、`<` 上一页、数字页码且超 7 页折叠 `···` 悬停切为 `«`/`»` ±5 页快跳、`>` 下一页、`>|` 末页，配套 `aria-label` 与 `aria-current="page"`，窄容器 `<520px` 自动折叠为紧凑 `当前页/总页数`）。发现纳管卡主视图按 POD/梯队聚合（`p2c[0-9] 0/10`、`p6c[0-9] 8/2`、`p7c[0-9] 8/2`），禁 `.slice(0, 60)` 静默截断。
- **审批卡滚动波次预览（图 07）**：高风险变更/压测审批卡展示折叠 `TargetSelector` nodeset（如 `p[1-250]c[0-9] · 2,500 台`）及滚动波次策略（金丝雀 → 按 POD 滚动、`maxUnavailable`、失败率熔断、按波次动态加解锁）。
- **性能曲线分位带与离群下钻（图 06）**：压测/交付卡展示折叠 nodeset + 波次摘要；千台规模性能图自动切换 `P50 / P95 / Min / Max` 分位带 + 慢节点离群下钻，避免渲染数千条重叠折线。
- **动态波次锁与层级覆盖（图 13）**：物理锁视图仅锁定当前活跃波次并按波次动态加解锁（禁全集群预锁）；双覆盖采用「集群总覆盖 → 分 POD 汇总 → 异常/未达标节点下钻」。
- **故障域聚合与待跑波次修订（图 14）**：故障页展示交换机/POD 故障域聚合父单（抑制衍生告警风暴）；基准修订作用于折叠 nodeset 与待跑波次，不解锁已完成波次。
- **统一资源台账与拓扑聚合（图 20）**：台账改为服务端分页/筛选（支持 `asset_role` 与 nodeset 搜索，消除 `.slice(0, 30)`），点击绑定模板列打开**模板内容预览抽屉**（而非更换绑定弹窗）；拓扑视图节点 > 48 台自动切换 **POD / 机架 / 交换机聚合层级**，点击下钻到单 POD 节点视图（消除 `.slice(0, 24)`）。窄栏（`<680px`）采用扁平去双层边框头部（复用顶部 Tab）、100% 撑满搜索框与 50/50 并排筛选器、独立 0 资产空态引导（隐藏无效筛选）、勾选后吸底浮出上下文批量操作条，以及可返回的独立单节点详情抽屉态。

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
   - 命中有效未过期批次直接复用原任务进入阶段 2（零重扫、零 AI Worker）；否则在阶段 1 原位调用 `Cluskit2-MCP / discover` 并将结果写入 `discovery_scan_leases` → `discovery_observations` → `discovery_candidates`，自动推进至 `waiting_admission` 并双端同步弹出 `cluskit.discovery.review` 确认卡。目标范围有效且为单意图发现时，不额外向对话流插入冗余的 `draftDescription`「任务回执」草案气泡（对齐普通单意图 `accept`，由用户气泡单行状态条与 `cluskit.discovery.review` 确认卡承接；仅范围缺失/无效时发补充提示气泡，多意图拆分沿用标准任务流回执）。
   - 明确**绝不将「发现 + 纳管」拆成两个任务或走 `propose_task`**。

---

## 五、状态强一致、消息区 A2UI 全覆盖、单行状态与消除双气泡

1. **状态四处 100% 强一致**：
   - 移除 `model.ts:122-127` 无条件附加 `secondary = '待确认'` 的逻辑；
   - 统一 `assistant-activities.tsx:81-90,148-156,345`、`index.tsx:432,492`、`assistant-frame.tsx:99`、`biz-cards.tsx:82`、`plain-labels.ts:130,144-146` 全部唯一消费 `deriveTaskDisplayState().badgeText`。
2. **用户气泡单行可点状态（单槽互斥 + 合入 Worker 阶段进度）**：
   - 合并 `assistant-recovery.tsx` 中并列的 `<UserDelivery>` 与 `<InputStatus>` 为单一状态槽，原位替换（`已创建任务` → `正在核对任务要求 / 正在比对已有资料 / 正在整理报告` → `待确认 / 等待你答复 · 查看任务详情 ›`），统一蓝色/琥珀色可点样式与 `›` 箭头；补齐 `↳ 回复「…」` 锚点。
   - **Worker 公开阶段合入状态行**：后端为 `publicStage` 临时流标记 `stageOnly: true`（不暴露 `publicStage` 字段名，Worker 开始输出真实报告/提问时通过 `beginReport()` 切换并清空阶段前缀）；前端 `LiveReplies` 将 `stageOnly` 流路由至 `taskStages` 上下文而非主对话占位气泡，主对话消息区助手气泡**仅保留最终结论与待用户决策交互**；同一用户消息拆出多个并发任务时，状态行聚合显示为 `N 个任务执行中 · <最新阶段> · 查看任务详情 ›`。
   - **5 级单槽互斥优先级**（严禁与「思考中…」共存）：`① 异常/重试/投递中/超限` > `② 主路由思考中/正在回复` > `③ 等待用户介入（待确认/等待你答复）` > `④ Worker 执行阶段（核对/比对/整理）` > `⑤ 静态投递结果（已创建任务/已投递到任务/已直答）`；消除旧实现中 `InputStatus` 提前拦截 `waiting` 导致 `UserDelivery` 的 `waiting_confirm` 可点链接被短路的割裂问题。
3. **消息区 A2UI 全覆盖**：
   - 自动推送 `cluskit.action.review`、`cluskit.delivery.gate`、`cluskit.pod.delivery_gate`、`cluskit.discovery.once`；
   - 跨领域联动新增 `cluskit.task.proposal`；普通任务完成即结束，不再弹出任务结论验收卡（反馈统一使用消息区踩/赞）。
4. **消除「助手记录」与双气泡**：
   - `assistant-admission.ts:129-152` 正确标识 Worker 结论来源（不再兜底 `'record'` 贴「助手记录」）；
   - 删除 `assistant-workers.ts:352-356` 中 `workerConclusionSync` 重复起随机 UUID 临时流且永不 `finish()` 的逻辑。
5. **脱敏器精确化**：
   - `stream-sanitizer.ts:8-16` 移除误杀节点/硬件 UUID 的通用正则，改为字段级凭据打码（`[REDACTED]`），不再整段取消回复；
   - `trajectory-facts.ts:12-18` 不再因正文中含 UUID / `token` / `payload` 全文隐藏为 `内容已隐藏`。

---

## 六、右侧栏任务详情统一规范、步骤详情、历史投影与 Composer 贴底

1. **右侧栏任务详情统一规范（全领域对齐图 12–30 / 31 标准）**：
   - 取消标题下方独立悬浮按钮行，紧凑 `⋯` 按钮统一收归第①段标题行右侧（紧邻单一权威状态徽章）；
   - `⋯` 菜单精简去重为 4 项（`在对话中定位原消息` / `查看全部执行轨迹` / `打开统一资源台账` / 危险区 `取消任务`，**所有未终态、未验收任务类型均支持**，不再仅限通用任务）；
   - 主动作内聚到第②段状态焦点卡（补齐 `waiting_acceptance` / `waiting_answer` / `waiting_admission` 强绑定），第④段异常调用置顶并携带精确 `callId/eventId` 跳转对应步骤详情；
   - **紧凑化布局与交互修订（2026-12-19）**：发现与纳管单任务将**两阶段纵向进度条**（圆形序号 + 左侧细连接线 + 右侧状态胶囊）与底部执行单元栏合二为一为单张复合卡（`.cluskit-stage-worker-card`）：**彻底移除 `deterministic_only`（仅规则、不调模型）模式**（模型策略仅保留 `staged_routing` 与 `single_model`，迁移 `054` 自动转换历史行）。**Router 仅做极简前台分类分拣**（判别 `chat`/本地只读 `reply`/`accept`/TaskFlow 拆分并原样透传用户原文 `quote`），不在 Router 阶段查库展开目标；**全部任务（含 `discovery`）统一派发给 Worker 执行**，由 Worker 自主完成推理、指代消解、范围核对、排除过滤（`excludeTargets`）、缺参追问（`assistant_worker_question`）及专用工具调用（`assistant_worker_discovery_scan` 仅回传精简计数摘要并保留阶段二人工纳管确认卡门禁），底部统一渲染 **`Worker-1 · 主执行器` + 紧凑 `实时投影 ↗` 按钮**及气泡 `Worker 投影` 入口。默认 `modelSlots` 与 `maxResident`（单 Worker 受控 Subagent 并发预算）均等于宿主机 CPU 核心数（`availableParallelism / cpus.length`，上限放宽至 `256`）。无焦点卡的单 Worker 任务将「暂停新工作 / 恢复推进 · 取消任务 · 在对话中追问」内聚为该卡片贴底分栏操作条（**全任务类型均支持取消任务，移除与顶部 `实时投影 ↗` 重复的 `看投影 ›` 按钮，并将 `取消任务` 与 `在对话中追问` 互换位置**；确认弹窗、反馈与轨迹文案统一为「取消任务」）；「原始委托」降噪为左竖线浅灰引用块，提示词严格限制**单行省略**（`title` 悬停可见全文），右上角操作由易产生页面切换歧义的「退回主对话」更名为「**重新分派此委托**」（悬停明示不会切换当前页面，点击弹出二次确认框，交回后标注「已交回主助手重判」）；发现与台账表格默认按节点自然序排列、A2UI 表格默认每页 10 条分页（跨页保留已勾选）且宽/中/窄三档自适应，统一提供**表头/窄态跨页全选复选框（含半选态）**与 **`TablePagination` 纯图标数字翻页栏（首页/上页/页码/±5页快跳/下页/末页）**，气泡下方纯文本 `pending` 补显提示合并入单行页脚。
2. **步骤详情分层渲染（对齐图 21）**：
   - `trace-detail-tab.tsx` 对非失败/非工具事件隐藏 `stderr` 与「物理锁状态与恢复」；仅真实存在 `physical_holds` 记录时展示锁状态；
   - 从 `isErrorEvent()` 移除 `partial`，大输出归档标「已成功归档」并提供完整 JSON 查看与下载；
   - `assistant-trajectory.tsx:24-25` 按真实 `taskId` 与事件类型输出 `处置` 文案。
3. **Worker 投影状态徽章、执行模型/推理强度透出与历史回放修复**：
   - `worker-projection-tab.tsx` 头部状态徽章统一读取 `projection.displayState` 单一真相源（不再以原始 `waiting_user` 硬编码回退为「待补充答复」）；在 `sessions.retain()` 因 `origin: 'side'` dispose 抛 `unknown session` 时自动回退渲染后端已读出的持久化 `sessionEvents`；修复刷新按钮真正重新加载。
   - **底栏执行模型与推理强度（方案 A，对齐原生 DSH Composer 选中态）**：后端 `workerProjection` 直接读取冻结落库的 `task_runs.model_ref` 与 `policy_revision`（零 DB 迁移），经 `decodeRoute` 解析后调用 `ctx.llm.resolveModelInfo` 补齐 `modelName`、`effortLabel` 与未显式指定时的 `defaultEffort`（区分 `explicit` / `default`）；前端 `.cluskit-wp-readonly-composer` 在 Worker 主投影与 Subagent 下钻底栏统一按原生 `ModelSelect.trigger` 选中态渲染（无图标、无下拉箭头、无边框/底色胶囊，`13px/20px/400`、`gap: 4px`、`--dsw-alias-label-secondary` 模型名 + `--dsw-alias-label-caption` 推理强度且 `flex-shrink: 1000` 窄栏优先省略强度，悬停 `title` 展示完整 `provider/model · 推理强度 · 策略 rN`），并同步至 `docs/UI_V2/11-rightbar-task-detail-waiting-answer.svg`。
4. **Composer 底部死白归零**：
   - `assistant-frame.tsx:269`、`assistant-composer.tsx:379`、`index.tsx:413` 停止转发空 `conversation.composer.dock`，并在 `style.css` 强制隐藏空 dock 容器，贴底仅留 `12px`。
5. **统一任务编号（`T-0001`）**：
   - 采用伴生表 `task_codes(task_id, seq_no, task_code, assigned_at)` + `task_code_counter` + `AFTER INSERT ON tasks` 触发器，在不改动 `tasks` 表既有列结构与 UUID 主键的前提下，自动为每个任务原子分配全局单调递增、不可变的人类可读编号 `T-0001`（4 位补零，超过 `9999` 自然递增为 `T-10000`）；历史任务按 `created_at ASC, rowid ASC` 迁移回填，更新 `task_code` / `seq_no` / `task_id` 由 `BEFORE UPDATE` 触发器拦截并抛出 `immutable_task_code`。
   - **全界面统一展示与检索口径**：
     - 主对话用户气泡状态条：`已创建任务 T-0001 · 查看任务详情 ›`（状态文案导出保持兼容，编号仅在状态条展示位拼接）；
     - 右侧栏 Tab 标题：`任务详情 · T-0001` / `Worker 实时投影 · T-0001`（非详情/投影 Dock 副标题同步显示 `任务 T-0001`）；
     - 任务详情头部副标题首段：`T-0001 · 资产发现域 · 对话委托 · …`，底部「技术信息与历史审计」将「任务短码」升级为 `任务编号`（`T-0001`）并保留 `内部短码`（UUID 摘要）；
     - Worker 实时投影血缘栏：独立任务显示 `独立任务 · T-0001`，任务流内当前节点显示 `Worker-N · T-0001 · 节点标题`；
     - 顶栏任务抽屉与 TaskFlow 节点行、Composer `@` 续办引用与候选搜索、全局轨迹筛选下拉/分组头/列表行/详情摘要与关键词搜索均统一透出并支持按 `T-0001` 检索。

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
6. **右侧栏「资源台账」窄栏视觉降噪与交互收敛（对齐图 20）**：
   - 去除重复的 `统一资源台账` 标题与外层 `.cluskit-dock-box` 双层套框，复用顶部「资源台账」Tab，单行展示 `SegmentedTabs` 与紧凑操作图标钮；
   - 搜索框 100% 宽度撑满（修复右侧留白与「机柜」截断），「状态 / 缺信息」筛选器采用 CSS Grid 50/50 同行并排；
   - 严格区分 **0 资产空态** 与筛选无结果：0 台时隐藏无效筛选器与灰态按钮，居中展示「发现新设备」「手工录入」与对话指令提示「或在对话中说『查全部节点』」；筛选无结果时提供「重置筛选」；
   - 「发给运维助手 (N) ›」及批量操作（批量绑模板 / 批量重采 / 导出 CSV / 切维护）收归勾选后吸底浮出的上下文操作条，不再常驻置灰占位；
   - 窄栏（`<680px`）点击节点切换为带「返回列表」按钮的独立详情抽屉态，避免在窄栏列表底部堆叠长滚动。

---

## 九、分阶段实施路线与增量验收矩阵（AC81–AC100）

### 实施阶段
- **Phase 1**：万卡容量底座、去除硬截断、MCP 超时做减法、Watchdog 默认 `alert_only` 与豁免、脱敏器精确化、DSH 原生沙箱模式同步
- **Phase 2**：SQLite 索引/去全图加载、`TargetSelector` Nodeset 压缩、动态锁与滚动波次、故障域聚合、UModel 异构资产、O(N) 去重与归档 GC/备份解耦
- **Phase 3**：发现与纳管单任务两阶段闭环 & 多领域 `task_kind` 修正
- **Phase 4**：状态四处强一致、单行可点状态、消息区 A2UI 全覆盖、去「助手记录」与去双气泡
- **Phase 5**：全领域右栏任务详情统一 `⋯`、步骤详情分层渲染、Worker 历史投影、Composer 贴底、前端万卡聚合分页、**UI/图标/Tag/Markdown/CSS 全量视觉对齐（§八）**
- **Phase 6**：万卡规模压测单测、端到端回归与本地部署验证

### 增量验收标准（AC81–AC100）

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
| **AC93** | 消息区 A2UI 与气泡洁净度 | 所有拍板操作在消息区直出 A2UI 卡；无「助手记录」伪标签、无生成中双气泡、无任务结论验收卡 |
| **AC94** | 已结束 Worker 投影 & 步骤详情 | `origin:'side'` 结束后仍可回放历史投影且刷新有效；正常回复隐藏 `stderr`/物理锁、保留 UUID 不隐为「内容已隐藏」、`partial` 不标红报错、Ajv 透出未知字段名 |
| **AC95** | 全领域右栏任务详情 & Composer 贴底 | 图 12–30 统一 `⋯` 收归标题行去重 4 项、取消独立悬浮按钮行；空 `[data-composer-dock]` 占高 `0`，贴底仅留 `12px` |
| **AC96** | 万卡级前端交互与回复容量 | 报告/回复支持 `256 KB` 且含 UUID 正常显示；A2UI 发现卡按 POD 聚合分页，拓扑 >48 台自动聚合可下钻，台账点模板开预览抽屉 |
| **AC97** | Watchdog 默认动作 | 新部署/默认策略 `watchdogAction = 'alert_only'`；异常仅告警留痕并出提醒卡由用户决策，不默认强杀 Worker |
| **AC98** | DSH 原生沙箱复用 | Worker 启动与权限切换同步调用 `setSandboxMode`（`read-only` 真核禁写，`auto-review`/`workspace-write` 限工作区，Subagent 强 `read-only`）；远端 MCP 仍受风险门禁保护 |
| **AC99** | UI / 图标 / Tag / 排版 / CSS 对齐 `docs/UI_V2/` | 零无效 CSS token（`warn-primary` 等）；状态 Tag 无裸 `quiet` 无底文本与裸 `✓`；裸 Unicode 全换 DSH SVG 图标；气泡底栏常显 22px 边框钮与常态蓝框 `引用回复`；Markdown 摘要用 `<MarkdownText>`；步骤详情零双层套框与零 JSON 断字折行；KPI/IP/SN 统一 `.mono` + `tabular-nums` |
| **AC100** | 统一任务编号 `T-0001` 全链路透出与不可变性 | 通过 `task_codes` + `task_code_counter` 伴生表与触发器自动分配（不改动 `tasks` 表列结构），老数据按 `created_at ASC, rowid ASC` 回填且编号不可修改；气泡状态条、右侧栏 Tab、任务详情头部与审计区、Worker 投影血缘栏、任务抽屉、`@` 引用及轨迹筛选/列表/搜索全量统一显示 `T-0001` |

---

## 十、Router 去正则劫持、结构化直出与强制不思考收敛

### 10.1 设计原则：语义理解归 AI，执行校验归确定性代码
- **彻底撤除自然语言入口的正则劫持**：不再用关键词正则猜测用户意图或推翻 AI 判定。已撤除/不再由主流程调用的路径包括：
  1. `wantsReadmission`（续管/重纳管前置正则快路径）
  2. `isDiscoveryIntentText`（discovery 域后置正则强覆盖）
  3. `delegatedPlatformInquiry`（platform MCP 调查后置正则强覆盖）
  4. `router:` 路径上的 `discoveryTurn`（强制转草案与原文抠范围）
  5. `hasIntakeIntent`（配置/标杆立项卡片原文正则盲扫与子串抠节点）
  6. `detectPlanFirstIntent`（Router 与 Worker 对原文跑正则猜是否“先出方案”）
  7. `isIndependentNewGoal`（`inlineAnswerQuestions` 对唯一待答问题的正则预过滤）
  8. `fileReviewRequest` / `independentOfUpload`（附件阅读句式正则门禁）
  9. `acceptBenchmarkDraftIn`（强制从原文子串抠资产名与压测方案名）
  10. `processLane` 多集群同名节点前置 `clarify` 截胡
- **保留执行期确定性边界**：`discoveryPreviewIn` / `scanOnce` / `admitBatch` 的 SHA-256 digest 与只读授权校验、租约、确认卡片、显式 `taskId` 追问、Tier-1 引用回复直通、资产与压测方案存在性校验、权限矩阵及危险操作确认卡。

### 10.2 `assistant_router_propose` 统一结构化契约
Router 结合对话上下文与本地只读事实工具（资产台账 / MCP 目录 / 任务摘要），在 `accept` 意图中直接输出结构化字段，并持久化至 `task_revisions.contract_json` 供下游确定性管道与 Worker 读取：

| 字段 | 类型 | 职责与下游消费者 |
| :--- | :--- | :--- |
| `targets` | `string[]` | 展开后的目标节点 / IP / nodeset（支持上下文指代展开）；供 `discoveryDraftsIn`、`discoveryPreviewIn`、`dock-data`、`offerIntakeCards`、`acceptBenchmarkDraftIn` 及 Worker 读取 |
| `planFirst` | `true` | 用户明确要求“先给方案/计划、确认后再执行”；供 Worker 权限策略判定读取 |
| `intakeKind` | `'config_check' \| 'seed_capture' \| 'template_bind'` | 配置基线检查 / 标杆采集 / 模板绑定立项类型；由 `enqueueIntakeOffer` 严格按该字段投递 A2UI 立项卡 |
| `benchmarkProfile` | `string` | 基准压测方案 ID 或名称；配合 `targets` 由 `acceptBenchmarkDraftIn` 做确定性存在性与版本校验 |
| `readAttachment` | `true` | 单附件阅读授权显式标记；替代句式正则，供 `bindDestination`、`prepareFileReview` 与 Worker `assistant_worker_context` 核验 |
| `clusterScope` | `string` | 多集群同名节点歧义场景下由 AI 结合 `capabilities.clusterScopeCandidates` 显式回传的集群范围 |

*(注：`discovery-draft:` 旧兼容性测试入口与精确合同语句 `discoveryReference` 仅作为确定性合同校验保留，不介入正常自然语言分拣。另在 `assistant-router.ts` 中记录结构化 `ctx.logger.info` 日志：路由落库打印 `source=ai_router`，Stage-1 自动扫描打印 `source=deterministic_stage1_scan_once`，便于 APP 日志直接区分 AI 分拣与确定性执行。)*

### 10.3 模型策略：Router 强制锁定不思考
1. **UI（`docs/UI_V2/14` & `settings-policy.tsx`）**：对 `role === 'router'` 隐藏「推理强度」下拉框，避免误选 `medium`/`high` 拖慢前台分拣；Worker/Eval 等角色保持可调。
2. **后端自动回填（`settings-policy.ts`）**：`save()` / `rollback()` / `probe()` 统一通过 `normalizeRouterEffort` 按 `off → minimal → low → undefined` 自动回填并持久化 Router 的 `reasoningEffort`，确保与 `router-manifest.ts` 的 `wireEffort` 强校验完全一致；单模型模式下与 Worker 共享路由时探测自动分组，互不干扰。
3. **系统提示词（`assistant-router.ts`）**：`system` 首行明确要求**“禁止思考、禁止输出推理过程或过渡说明，直接调用工具输出结构化分拣结论”**。

---

## 十一、故障排查域：多源联合根因分析与有向因果图（Causal Graph）协议

为避免根因证据链以扁平叠加列表呈现、无法一眼看出因果传导路径，补充以下后端契约、Agent 提示词与前端渲染规范：

1. **多源联合归因输入（Incident Worker 强制取证顺序）**：
   - 统一资源台账（`assistant_worker_facts`）：读取目标节点硬件型号、BMC 地址、绑定配置基线版本、所属 POD/机架与对端交换机端口拓扑；
   - 运维查询与实时采集（`clusops_query` / `BMC SEL` / `dmesg` / `ipmitool`）：获取硬件事件时间戳、传感器阈值与带外告警；
   - 历史压测与性能指标（`cluskit_ledger_benchmark_history` / 监控曲线）：关联故障窗口内是否同步出现算力跌落、NCCL/IB 带宽抖动或丢包。
2. **结构化输出契约（`causalGraph`）**：
   ```ts
   interface IncidentCausalGraph {
     elapsedSec: number
     nodes: Array<{
       id: string
       kind: 'symptom' | 'impact' | 'root_cause' | 'action'
       title: string          // 单行结论，UI 溢出省略 + hover 全文
       sourceTag: '台账' | 'BMC SEL' | '带内日志' | '压测指标' | '拓扑关联'
       confidence?: number    // 0..100
       evidenceRef?: string   // 可点击在右侧栏打开对应证据/曲线/日志
     }>
     edges: Array<{
       from: string
       to: string
       relation: 'triggers' | 'correlates' | 'caused_by' | 'mitigated_by'
     }>
   }
   ```
3. **UI 渲染规则**：按 `phenomenon (现象)` → `impact (影响)` → `root_cause (根因)` → `action (处置)` 渲染为**有向因果树 / 链路图**，每张节点卡仅保留标题（S2 省略+hover）、来源徽章、置信度与可点击证据链接；若 Worker 未产出 `causalGraph`（如仅收集到单条线索），自动降级为单链步骤视图，不伪造未证实的边。


---

## 附录：V2 正式图集（`00–29`）模块化目录与在线热备份同步规范（2026-12-20 定稿）

1. **4 大 UI Shell 模块化目录（代码与 `docs/UI_V2/00–29` 一一对应）**：
   - **`TaskDetailShell`**（图 `10`/`11`/`12`）：`packages/plugin-ops-ui/client/task-detail/`（`TaskDetailShell.tsx`、`TaskHeaderBar.tsx`、`TaskExecutorCard.tsx`、`TaskFocusSlot.tsx`、`DomainCardFrame.tsx`、`DualPromptCard.tsx`、`TaskAuditDisclosure.tsx`）+ `packages/plugin-ops-ui/client/domain-bodies/`（`DiscoveryBody.tsx`、`ConfigBody.tsx`、`IncidentCausalGraphBody.tsx`、`DeliveryBody.tsx`）。
   - **`A2UI Card Shell`**（图 `06`/`07`/`08`/`09`）：`biz-cards.tsx` / `benchmark-draft.tsx`，内部自适应滚动至 `max-height: 260px`、`[⤢全屏]` 浮窗、底排按钮统一靠右（S1）、4 模式预演与 `--args`/镜像/权重/多基准阈值（`metrics_catalog`）编辑弹窗。
   - **`EntityDetailShell`**（图 `19`/`20`）：`packages/plugin-ops-ui/client/entity-detail/`（节点 / POD / 交换机前瞻统一详情壳层，节点页接入 DSH 原生 SSH 终端入口）。
   - **`SettingsPageShell`**（图 `24–27`）：680px 插件内容区，顶部 `SegmentedTabs` 必须按内容自然宽度左对齐（等字号 `12px`、等内边距，严禁 `flex: 1 1 0%` 强行撑满）。
2. **共享压测可视化与原始日志组件（图 `15–18`）**：
   - **`MatrixHeatmapView`**：统一承载 **HSL 联机（卡对卡 `node:D# × node:D#`：双向 8×8 + 单向 Forward/Reverse 独立热力图 + Anchor 切换 + `D2RD/RD2D/H2RD/RD2H` 汇总）** 与 **ROCm 单机带宽（全 6 矩阵：Uni/Bi × D2D/D2H/H2D）**，消费 `Details["DeviceHeaders"]`、`UnidirectionalMatrix`、`BidirectionalMatrix` 与 `HSLUniData`。
   - **`RawLogViewer`**：挂载于全部压测 / 网络 / `runc` 卡片的 `[原始日志]` 入口，读取 `run.log`，支持节点/轮次/对端/算例切换、搜索、换行、仅看错、复制与下载。
   - **已移除约束**：严格对齐 `Cluskit2-MCP`，不再存在 `MMP`/`group_size` 参数与 `deterministic_only` 模型模式。
3. **在线热备份 `.tar.gz` 双端一键导入/导出与安全观察态（图 `27`）**：
   - 存储层（`packages/plugin-ops-store/src/backup.ts`、`restore.ts`）：基于 `VACUUM INTO` 在线热快照导出，脱敏（不导出明文凭据与易失回执）并打包单文件 `.tar.gz`（含 `manifest.json` v3 与 SHA-256）；提供只读 `inspectArchive` 核验预览（MCP/模板/Skill/台账/任务数量）与 `importAndRestore`（自动生成 `pre-restore-*.tar.gz` 回滚快照 → 原子替换 + `OpsDatabase.reopen()` 重开连接 → 自动进入安全观察态）。
   - 服务层：Web 暴露 `GET /cluskit/backup/export`（流式下载）、`POST /cluskit/backup/inspect`、`POST /cluskit/backup/restore`；Desktop 接通系统原生保存/打开对话框与「在访达中显示」。
   - 前端（`settings-backup.tsx`）：移除主流程手填路径与退出跑 CLI；「2. 定期自动备份」下拉框固定足够宽度完整显示 `每日 03:00 ▾`（零截断）；旧 CLI 收归底部默认折叠 `▸ 高级：离线维护 CLI 命令`；支持 5/5 数据域在线重置回归空态。

---

## 附录：V3 业务规则解耦、S1–S6 全量清零与 `Cluskit2-MCP` 增强建议（2026-12 同步）

- **业务规则解耦**：一键上线/POD 交付强基线门禁；单点/多测项测试（HPL / STREAM / GEMM / RCCL / HSL / OSU / ROCm / `runc`）解除 `benchmark_profiles` 强拦截并标注「无基线标准 · 仅实测」；测试能力 3 级路由（L1 MCP 原生 → L2 Skill 指南 → L3 AI 确认）；配置更新区分纯参数项（无需文件）与固件/驱动/软件包项（必填 `packagePath` 前置追问）；带外固件支持 BMC 只读实查名 + 包路径直更。
- **UI 一致性与模块化**：移除 A2UI 卡片上方冗余短文本气泡；`DockMatterPage` 严格 6 段顺序（头部 → 步进/Worker → 焦点卡 → 领域核心区 → 原始委托+实际下发提示词 → 折叠进程与审计）；A2UI 写操作派发 `cluskit-ui:dock-refresh` 自动联动刷新右栏；统一资源台账在窄宽下始终保持固定首列 + 横向滚动真表格（绝不退化竖排卡片），纳管时自动按 POD 分组入库并关联 `topology.pod_ref`；实体详情接入 `EntityDetailShell`（2 列对齐 KV + SSH 终端入口 + S1 右对齐按钮）；挂载全部 10 个 V2 模块化组件至生产渲染树；备份页无隔离态动态编号 `1 → 2 → 3`；步骤详情标题置顶且入参去重。
- **`Cluskit2-MCP` 侧 4 项后续增强建议**：
  1. `bench_run` 支持内联 `bench_config_inline`（多测项 `-c` 免落盘）。
  2. `config_node` / `config_check` / `config_update` 支持内联 `config_yaml`（更新时允许基线期望留空）。
  3. `config_update(update_fw)` 支持顶层直传 `firmware_name` + `package_path`。
  4. 将只读 `check_node` 独立或标为只读工具（`readOnlyHint: true`）。

---

## 附录：同任务 Worker 会话复用（Schema v56 · 2026-12-21 同步）

- **背景与语义边界**：
  - 保留现有任务终态封存规则（`completed / cancelled` 不再追加新 Run；针对已完成任务的锚定追问仍走 `pending_route` 由 Router 处理或新建任务）。
  - 仅在**同一任务（同 `task_id`）的续跑场景**（交互答复 `wait_group`、同任务追问 `task_input / pending_inputs / source_input`、暂停恢复 `control_resume`、验收返工 `owner_rework`）下，按可配置保留时长复用原 Worker Session。
  - 采用「**上一段结束即释放内存与并发槽位 + 磁盘保留 + 下次 `claimNext` 按需 `resume`**」机制，等待期间不占用 `maxResident` 或 `modelSlots`。
- **Schema v56（`056_worker_session_reuse.sql`）**：
  - `runtime_limits` 新增 `worker_session_reuse_sec INTEGER NOT NULL DEFAULT 1800`（`0` 不复用 / 正整数秒上限 `604800` / `-1` 始终复用）。
  - `run_assignments` 移除 `execution_session_id` 全局 `UNIQUE`，改为部分唯一索引 `run_assignment_one_active_session(execution_session_id) WHERE state<>'ended'` + 普通索引 `run_assignments_session_idx(execution_session_id, claimed_at DESC)`，确保同一时刻最多一个活跃 Worker 写入同一会话。
- **复用判定与降级策略**：
  - 仅当 `workerSessionReuseSec !== 0`、前置 `ended` assignment 非 `host:` 虚拟会话、前置 Run 状态为 `completed / waiting`、同 `contract_revision / generation / model_ref`、处于保留窗口内（`now - ended_at <= reuseSec * 1000` 或 `-1`）且无活跃占用时才复用 `execution_session_id`；否则新建 `cluskit-worker-<uuid>`。
  - `run_deliveries` 载荷仍保留完整兜底字段并附加 `sessionReused: true`；若磁盘原 Session 缺失/不可读，`assistant-workers.ts` 自动降级走 `ctx.agents.create` 并使用完整上下文。
  - `identity(sessionId)` 改为 `ORDER BY (state<>'ended') DESC, claimed_at DESC, rowid DESC LIMIT 1`，始终优先命中活跃分配。
- **安全审计、查询去重与 UI 同步**：
  - `worker-manifest.ts`：`admittedIndex()` 与 `checkInputs()` 放行同一 `executionSessionId + taskId + contractRevision + generation` 下前序已结束 `assignment` 的 wire-admitted 历史 `runtime-context` 与 `run_deliveries`，而 `complete` 完整性校验仍严格覆盖当前分配全部输入。
  - `dock-data.ts`、`worker-error-analyst.ts`、`trajectory-facts.ts` 对 `run_assignments × mcp_connection_calls` 关联去重，防止共享会话时 MCP 调用记录重复计数。
  - 前端 `settings-policy.tsx` 在「并发槽位与会话复用」卡片新增「同任务 Worker 会话复用时限」下拉（默认 `30 分钟（默认）`）；`plain-labels.ts` 在 `sessionReused: true` 时仅展示增量答复/追问/返工内容，不再重复拼接原始需求。
  - 同步更新正式图 `docs/UI_V2/25-settings-templates-policy-skills-backup.svg` 与 `docs/UI_V2/11-rightbar-task-detail-waiting-answer.svg`（后者底栏同步补充对齐原生 DSH `ModelSelect.trigger` 选中态的执行模型与推理强度展示）。
