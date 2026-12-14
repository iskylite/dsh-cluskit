# 07 — 集群统一对象模型、上下文装配与记忆 RSI 联动规范

> **定位与上游关联**：本文定义 `dsh-cluskit` 将**集群资产、位置、权属、拓扑依赖、观测日志、故障、操作账本、物理占用锁、上下文装配、持久记忆与 RSI 自进化**串联为一体的领域骨架；与 [00-总体架构与适配基线](00-总体架构与适配基线.md)、[01-存储与确定性运行时](01-存储与确定性运行时.md)、[03-资产发现与台账拓扑规范](03-资产发现与台账拓扑规范.md)、[05-交互卡片图表与RSI进化规范](05-交互卡片图表与RSI进化规范.md) 互为权威引用。

---

## 1. 选型结论与原 Cluskit 演进教训

在原 Go 版 Cluskit（v135 → v136 演进及调研 `OpsHarness / SDO / G-Memory`）中，早期曾设计通用 `domain_object_types`、`domain_relation_types`、`operational_cases` 与重型通用双时态引擎，并在生产实践中**主动退役**了这批过重元数据表。经验教训表明：
- **不做重型 RDF / OWL 运行时元模型**：通用动态 Schema 会增加 SQLite 事务路径复杂度、模糊状态所有权，并造成模型推理时的结构漂移；
- **收敛为「轻量 UModel 骨架 + 强约束业务本体（Operational Ontology）」融合方案**：
  1. **轻量 UModel 骨架（Entity – Link – Data 统一挂接）**：所有物理与业务事实围绕稳定主键 `object_ref` 统一挂载，实现“从任意资产/故障/任务入口一跳联查全链路”；
  2. **强约束业务本体（State × Action 强绑定）**：每一类实体绑定明确的正交状态机与受控 `Action` 契约，Agent 只能调用绑定在对象上的受控 Action，禁止绕过状态机或直接拼接越权写操作。

---

## 2. 集群统一对象模型（UModel 骨架）

### 2.1 八类核心实体（Entity）与稳定身份锚点

全系统收口为以下 **8 类固定核心实体**，全部落库于 `ops.db`，统一使用 `object_ref` 作为跨域索引主键：

| 实体类别 (`kind`) | 含义与作用 | 身份锚定与防漂移规则 |
| :--- | :--- | :--- |
| **`Cluster`** | 顶层计算集群与网络边界 | 由显式纳管/发现范围标识；覆盖机房范围，不自动推断主机成员 |
| **`POD`** | 整组交付与算力编排单元（如 `POD-B03`） | 由台账明确 `physical_parent` / `physical_component` 指向节点；禁止按名称或基准方案猜测成员 |
| **`Rack`** | 物理机柜 | 与机房 `DC` 构成位置层级；仅表达物理空间坐标 |
| **`Node`** | 计算 / GPU / 存储节点 | 经 `discovery_identity_aliases` 锚定硬件三元组：**`serial_number`（主）/ `system_uuid` / `permanent_mac`**；改名、换 IP 不裂变新资产 |
| **`Accelerator`** | GPU / DCU / NPU 等算力卡 | 物理挂载于所属 `Node`；发生换件或序列号变更时触发关联节点的基准/健康验收覆盖降级 |
| **`Switch`** | IB / RoCE 核心与接入交换机 | 参与有向矩阵、上行冗余与故障传播链分析 |
| **`Task`** | 个人运维助手中的受托事项 / 基准 / 调查任务 | 绑定独立修订链（`tasks.revision` + `task_control_revision` + `task_revisions`）；个人五态 / 领域九态分离投影 |
| **`Incident`** | 故障处置事项与五步诊断记录 | 通过 `observation_refs` 严格锚定同一目标 `Node`/`Switch`，不泄露无归属片段 |

### 2.2 三类显式分离关系边（Link）

严格遵循原 Cluskit §5.2 原则——**位置、归属、拓扑依赖必须分表/分类型显式存储**，全部沉淀于 `asset_topology_relations`：

1. **`located_in`（物理位置链）**：`DC → Rack → U 位 → Node`，仅表达空间部署坐标，位置移动不自动变更业务归属权。
2. **`belongs_to`（权属与结构归属）**：`physical_parent` / `physical_component`，决定 `POD` 整组成员校验、D-17 整组占用锁与整组上线门禁边界。
3. **`depends_on` / `connected_to`（网络与供电拓扑依赖）**：描述 `Node ↔ Leaf/Spine Switch`、集合通信平面与供电链路，用于故障根因隔离与影响面扩散计算。

> **冲突与缺失红线**：当关系链缺失、越权不可见或存在互斥双父节点冲突时，视图与快照显式标记 **`topology_unknown`**，严禁基于主机名、IP 段或历史基准范围“猜测”归属。

### 2.3 五类正交挂载数据（Data）

所有运行时观测与证据不孤立漂浮，均通过 `object_ref` 挂接于上述实体之下：

| 挂载数据类型 | 核心表与引用键 | 语义与硬约束 |
| :--- | :--- | :--- |
| **`Observation`** | `discovery_observations` / `asset_transitions` | 仅代表该采样时刻的现场观测（如 NHC、带外 BMC、发现扫描），**不自动改写资产目标台账态** |
| **`LogRef / ArtifactRef`** | `chat_admission_materials` / `publications` | 记录 `materials/` 与 `outputs/` 的相对路径、大小及 `SHA-256`；禁止自动执行附带脚本或内联活性内容 |
| **`Incident`** | `incidents` / `incident_hypotheses` | `observe_only=true` 与 `ensureRootCauseNotOverclaimed` 守卫，未证实根因前保持「调查中」 |
| **`Operation / Hold`** | `operations` / `waits` / `physical_holds` | `physical_holds` 将同一物理设备的所有别名统一映射至单一物理占用键，与远端作业 `Operation` 解耦追踪 |
| **`Evidence / Acceptance`** | `benchmark_coverage_baselines` / `nhc_evidences` | 绑定具体设备三元组、成员快照、测项参数与解析规则版本，支撑双分母覆盖与独立复检 TTL 门禁 |

---

## 3. 轻量业务本体（State × Action 强绑定）

系统以两条**正交状态轴**驱动可控流转：
- **单用户资产生命周期 8 态**（`asset_lifecycle_receipts`）：`待纳管` → `待复核` → `待调试` → `调试中` → `待交付` → `在役` ↔ `维护中` / `已退役`；
- **运行健康 4 态**（`asset_transitions.health`）：`healthy` / `degraded` / `unhealthy` / `unknown`（缺测即 `unknown`，绝不以 `0` 或历史通过冒充健康）。

每个实体暴露明确绑定前置守卫的 **受控 Action 契约**（模型只能提议调用 Action 并由确定性宿主执行）：

| 对象 | 受控 Action | 核心前置守卫（Fail-Closed） | 审计回执与防重 |
| :--- | :--- | :--- | :--- |
| **`POD` / `Node`** | `start_debug`（开始调试） | **D-17 整组守卫**：整组内任意成员存在 `physical_holds` 或未结占用时整组拒绝 | 校验当前 `revision` 与 `recovery_generation`，写唯一状态迁移回执 |
| **`POD`** | `activate_in_service`（切换在役） | 双分母修订覆盖 `100%` + 独立 NHC 复检有效期内 + 硬件三元组与验收时 `100%` 吻合 | 换件/成员变更立即清零已验收标志 |
| **`Benchmark Task`** | `reviseBenchmark`（已受理基准修订） | 仅改未派发 Step；已派发远端作业保持锁定；校验任务版本与 `control_revision` | 生成增量差集预演与操作者确认记录，不使无关任务预演失效 |
| **`Incident`** | `close_recovery_recheck`（复检关单） | 独立复检通过且原故障作业证据已结算；不可靠 `worker` 自报口头正常关单 | 写独立 `nhc_evidences` 与五步处置闭环记录 |

---

## 4. 上下文装配器（`ContextManifest`）与发送前门禁

> **本次对齐（原约束 → 新约束 → 原因）**：单条工具结果失败或预算不明就整轮拒绝 → 审计失败可继续、单条隔离、可衡量范围内的警告准入 → 保住会话可用性，不扩大数据/工具授权。

个人运维助手长期运行于单一连续时间线，**上下文装配器**负责在每轮 `agent/pre-step` 从 `ops.db` 进行确定性结构化组装，并把每次真实模型请求的输入凭证固化为 **`ContextManifest`**：

1. **四层知识源分级抽取**（对应 OpsHarness $\mathcal{K}_0\text{–}\mathcal{K}_3$ 分层）：
   - **当前委托与环境画像（$\mathcal{K}_0/\mathcal{K}_1$）**：按当前任务或用户 `@` 引用涉及的 `object_ref`，从对象图抽取 **1–2 跳子图摘要**（所属 `POD/Rack`、关联活跃 `physical_holds`、未闭环 `Incident` 及最新健康快照）；
   - **已审查实体记忆（$\mathcal{K}_2$）**：仅召回作用域匹配且未被标 `stale` 的记忆条目；
   - **已启用受控 Skill（$\mathcal{K}_3$）**：仅注入本会话显式绑定的启用态 Skill 摘要；
   - **受控材料与成对工具回执**：从 `materials/` 读取当前有读权的前 4 份快照（单份 $\le 32\text{ KiB}$）与经红线脱敏的 MCP 回执（上限 `16 KiB`）。
2. **字节与 Token 双预算守卫**：
   - 序列化请求体字节硬上限 **`512 KiB`**；
   - 估算输入 Token + 最大输出不超过 **`window - window/10`**（模型未声明窗口时使用 `128 × 1024` 默认窗口）；
   - 超限时由 `dsh-compaction-basic` 与装配器**优先裁剪较早的完整对话轮次**，强制保留本轮用户输入、明确委托合同、受控材料与成对工具调用结果；仍超限则返回可解释拦截，绝不静默截断关键合同后强行发送。
3. **持久 `ContextManifest` 与发送前 `checkRunWireMandate`**：
   - 每次装配落库 `context_manifests`，记录本轮真实引用的 `message_refs`、`material_refs`、`memory_refs`、`skill_refs`、`object_subgraph_digest`、裁剪标记、以及独立的 **`tasks.revision`** 与 **`task_control_revision`**（旧通用列不冒充控制修订）；
   - 每次发送仍在可用的最后边界通过 `checkRunWireMandate` 核验授权、任务修订、控制意图和代际。支持线级核验的适配器保留实测校验；不可核验者仅在宿主出站边界核验，不声称实际请求体已获证据。
   - 未能估算附件、缺输出预留、物理发送路径未核验时，`rsi_wire_attempts` 在准入时保持 `admitted` 同时记警告原因；这些条件不能覆盖现有硬上限和工具授权。普通 Skill 离线盲测与对话模型使用相同的准入条件，物理通道探针仍需要严格证据。
   - 先用 `prepareContextHistory` 从旧的完整轮次裁剪。超限仍不能发送时，报告中文原因及缩短输入/移除附件/换模型的建议。未核验的单条工具历史替换成隔离占位；合法失败与先前合法成功不因新失败或撤权而失效。
   - 通过公开标题提供方只提交最新一条人类文本和对应序号。不会用早期对话、运维上下文、附件或旧标题；新的标题工作取消旧工作，手动改名和持久化沿用宿主。允许标题不等于放开受保护历史的派生分支。换绑旧助手的历史只留本地，后续普通会话可从新消息继续。
4. **绝对红线**：
   - 目标台账事实与现场瞬时观测分存；
   - **记忆与经验仅作策略/经验提示，绝不覆盖 `ops.db` 中的实时权威事实，也绝不授予任何工具调用或写入权限**。

---

## 5. 实体锚定的持久记忆（`memories` / `run_memories` / `memory_entity_links`）

记忆系统摒弃“无结构聊天向量堆砌”，采用**实体锚定 + 参数化表达 + 来源溯源**：

- **五类显式作用域（Scope）**：
  1. `global_preference`（用户表达习惯、报告格式偏好，不涉及具体物理状态）
  2. `cluster`（特定集群调度规则、队列/网络规划约定）
  3. `hardware_profile`（特定机型/加速卡参数，如 `H800` / `DCU-Z100` 常见诊断门槛）
  4. `topology_pattern`（如双上行 IB Leaf/Spine 链路异常排查模式）
  5. `task_type`（基准压测/POD 交付/掉卡排查的标准检查顺序）
- **参数化原则（抗部署漂移）**：
  - 除显式作用域必需外，记忆文本中**禁止写死瞬时节点名或易变 IP**，改用角色参数（如 `{target_pod}`、`{leaf_switch}`）配合 `memory_entity_links` 建立弱关联索引。
- **来源溯源与对话内按需展开**：
  - 每条 `memories` 记录 `source_conversation_id`、`source_message_seq`、`revision`、`review_state`（`draft / active / stale / revoked`）；
  - 当次运行引用的记忆快照记入 `run_memories`；在个人运维助手消息流点击「记忆来源」按需展开时，**仅展示同会话受控摘录（上限 `180` 字符）**；被用户撤回、编辑或标 `stale` 后，派生摘要同步失效，不再进入后续装配。

---

## 6. RSI 自进化闭环与对象变更漂移联动

RSI（Recursive Self-Improvement）将**真实集群对象状态变化**与**经验/Skill 演化**闭合在同一事实回路中：

```
任务验收 / 用户「标记为纠正」
        │
        ▼  抽取 [UModel 1-2跳子图 + 执行轨迹 + 证据摘要]
   生成经验候选 / Skill 修订草案 (review_state = candidate)
        │
        ▼  冻结评测集 + Eval 模型策略（见 SPEC 05 & 10号图）
   三组离线盲测重放（无经验基准 vs 现有启用 Skill vs 候选版本）
        │
        ├── 通过且经人工「签核生效」 ──▶ 发布新版本 + 绑定 memory_entity_links
        └── 不达标 / 人工驳回       ──▶ 保留审计记录，随时一键「回滚停用」

────────────────── 反向漂移联动守卫（Drift Guard） ──────────────────
ops.db 检测到关联实体的：
  ① 硬件换件 / 序列号变化（Accelerator/Node 变更）
  ② 物理拓扑边改动（asset_topology_relations 变更）
  ③ 基准解析规则版本升级（benchmark parser_version 变更）
        │
        ▼  确定性事务同步标记
受影响的 memories / skills 自动置为「待复审 (stale)」→ 停止静默注入上下文
```

- **联动收益**：
  1. **抗过期幻觉**：旧集群改架构或换硬件后，建立在旧拓扑假设上的经验和 Skill 剧本自动进入 `待复审（stale）`，绝不会带着错误惯性指导下一轮排障；
  2. **冷启动可解释**：即使未开启高级模型（`仅确定性查询`），`ContextManifest` 与 UModel 骨架依然支持确定性台账联查、对账与历史追溯；
  3. **全链路闭环**：日常「记忆整理」与「标记为纠正」顺畅发生于个人运维助手对话流，Skill 盲测签核与失效复审集中于 `设置 → Cluskit 运维 → Skill 管理`（[08-settings-rsi-and-skills.svg](../UI/08-settings-rsi-and-skills.svg) 与 [13-settings-skill-import-and-viewer.svg](../UI/13-settings-skill-import-and-viewer.svg)）。
