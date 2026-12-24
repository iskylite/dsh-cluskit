# 个人运维助手 V2 补丁 3：双模定时任务、本地加密凭据库与台账层级认证设计 Patch

> **适用范围**：增量修订并覆盖 [《个人运维助手-V2架构与交互重构设计.md》](./个人运维助手-V2架构与交互重构设计.md)、[《个人运维助手-V2补丁-任务详情重构与Watchdog异常诊断设计Patch.md》](./个人运维助手-V2补丁-任务详情重构与Watchdog异常诊断设计Patch.md) 与 [《个人运维助手-V2补丁2-万卡规模容量、单任务闭环与交互统一设计Patch.md》](./个人运维助手-V2补丁2-万卡规模容量、单任务闭环与交互统一设计Patch.md) 中关于定时任务、MCP 动态调用、NHC 巡检入口、本地加密凭据存储及统一资源台账认证模型的相关设计。  
> **目标版本**：**`v0.0.8`**（`desktopBuildNumber: 10`）。  
> **文档定位**：本文件作为 `0.0.8` 周期的 **活 Patch 文档**，后续新增设计直接追加至末尾「七、后续增量设计追加区」。  
> **核查基线**：2026-12-22 `dsh-cluskit` 源码审计（`assistant-schedules.ts`、`discovery.ts`、`health-monitor.ts`、`nhc.ts`、`settings-discovery.tsx`、`security.ts`、`044_config_management.sql`）。

---

## 一、本 Patch 新增与同步更新的正式 SVG 清单（新增 4 张 + 同步 4 张）

所有新增与同步的 SVG 严格遵循 [`docs/UI_V2/README.md`](./UI_V2/README.md) 中的 `S1–S7` 制图规范（底排按钮右对齐、纯 UI 与外置虚线标注分离、`OpsDataTable` 单列单语义、全状态/全分支显式线框）：

| 编号 | 文件路径 | 尺寸 | 核心设计映射 |
| :---: | :--- | :---: | :--- |
| **`19`** | [docs/UI_V2/19-rightbar-entity-detail-modular.svg](./UI_V2/19-rightbar-entity-detail-modular.svg) | `1920 × 1406` | **同步更新**：底部规则框补充节点 / POD 实体详情查看与就近覆盖「带内认证 / 带外认证」凭据引用（严禁明文展示，详见图 `32`） |
| **`20`** | [docs/UI_V2/20-rightbar-asset-ledger-and-topology.svg](./UI_V2/20-rightbar-asset-ledger-and-topology.svg) | `1520 × 1370` | **同步更新**：筛选栏新增「加密凭据 ›」快捷入口；表格展示带内/带外认证继承/覆盖/未配置状态；批量栏与路由表补齐覆盖凭据入口；底部规则框同步全屏宽表独立展示 `带内认证` / `带外认证` 两列及四级继承熔断规则（详见图 `32 / 33`） |
| **`24`** | [docs/UI_V2/24-settings-mcp-and-sensing.svg](./UI_V2/24-settings-mcp-and-sensing.svg) | `2160 × 1560` | **同步更新**：`MCP 与能力开放` 下半区升级为「外部感知与双模定时任务」；表格区分 `AI · 仅只读` / `AI · 自动执行（白名单）`；新增双模新建弹窗概览、加密凭据库入口指引及 `31/32/33` 关联跳转 |
| **`26`** | [docs/UI_V2/26-settings-mcp-diagnostics-and-skill-viewer.svg](./UI_V2/26-settings-mcp-diagnostics-and-skill-viewer.svg) | `2924 × 1458` | **同步更新**：底部折叠入口行、右侧标注 #6 与路由表同步补齐「双模定时任务」「本地加密凭据库」及「完全权限真免确认」摘要，关联图 `24 / 31 / 32` |
| **`30`** | [docs/UI_V2/30-file-upload-management-and-staging-progress.svg](./UI_V2/30-file-upload-management-and-staging-progress.svg) | `2160 × 1860` | Composer 待发态与静态前置校验（无上传进度）；对话内 A2UI 本地文件投递确认卡与 SFTP 3 步进度/秒传/失败卡；右栏 `TaskDetailShell` 任务文件清单；右栏独立「文件与暂存」管理 Tab；全局「轨迹」文件里程碑留痕与右栏「步骤详情」Tab |
| **`31`** | [docs/UI_V2/31-settings-dual-mode-scheduled-tasks.svg](./UI_V2/31-settings-dual-mode-scheduled-tasks.svg) | `1520 × 1540` | **新增**：保持原 5 顶栏 Tab（`680px` 规范）；在「MCP 与能力开放」下原地升级双模定时任务列表 + 模式 A/B 双模 + **统一触发周期组件（固定间隔 / 日历快捷 / 五格 Cron + 人话预览）** + **S4 展开 10 个下拉与日历快捷态** + 固化/回退闭环 |
| **`32`** | [docs/UI_V2/32-credential-vault-and-ledger-hierarchy.svg](./UI_V2/32-credential-vault-and-ledger-hierarchy.svg) | `1520 × 1400` | **新增**：「MCP 与能力开放」内独立分区「本地加密凭据库」（紧邻 MCP 连接，支持从统一资源台账快捷跳转/绑定）；编辑弹窗（非受控 DOM + 可选免密引导）；`Cluster → Pod → Rack → Node` 四级继承树、台账两独立认证列 + **S4 展开 3 个下拉** |
| **`33`** | [docs/UI_V2/33-runtime-auth-card-and-secret-injection-flow.svg](./UI_V2/33-runtime-auth-card-and-secret-injection-flow.svg) | `1520 × 1340` | **新增**：运行时 `waiting_auth` 安全凭据补录 A2UI 卡（缺凭据补录 + `auth_failed` 熔断恢复两态）；端到端 **Secret Bypass 凭据旁路注入** 时序 + **S4 展开 2 个下拉** |

---

## 二、现状痛点诊断（为什么必须重构）

对照 `0.0.7` 实际实现，现有定时任务与认证机制存在 **4 个结构性缺陷**：

1. **NHC 巡检有列表展示、无创建入口（UI 断层）**
   - 后端已有 `HealthMonitor.tick()` → `NhcService.run()` → `Gateway.callNhc()`（`@independent-nhc` 独立会话直调），列表页（`settings-discovery.tsx`）也合并展示了已有 `nhcRules`；
   - 但点击「+ 新建计划」打开的弹窗标题虽为「新建定时发现/巡检计划」，保存逻辑却只能调用 `saveDiscoveryPlan` / `saveDiscoveryToolPlan`，**完全没有创建 NHC 规则的入口**。
2. **MCP 工具名与参数名硬编码，换 MCP 即失效**
   - 原生发现路径（`plugin-ops-mcp/src/discovery.ts`）写死了 `discover` / `task_status` / `task_stream` 以及 `protocol`、`nodes`、`ip_range`、`bmc_range`；
   - 第三方 MCP 路径（`settings-discovery.tsx`）依赖正则猜工具名（甚至兜底 `conn.tools[0]`），且参数依然写死为 `{ targets }` / `{ ip_range }`。一旦更换 MCP 或字段名变更，无 AI 表单直接不可用。
3. **结果解析强耦合 `Cluskit2-MCP` 返回结构**
   - `nhc.ts` 的 `classify()` 写死了 `raw.command_results`、`d.source === 'nhc'`、`raw.state === 'COMPLETE'`；换用其他 MCP，即使调用成功也会被全部判定为 `unknown`。
4. **缺失目标节点 SSH / BMC 认证与冷启动免密入口**
   - 现有 `settings-mcp.tsx` 中的 SSH 凭据仅用于**客户端连接 MCP Server**，而“MCP Server 连接目标计算节点”默认假设已配好 SSH 免密，带外 BMC 账密更无统一托管入口；
   - 未免密节点保存定时任务后既无预检提醒，也没有运行态交互补录弹窗，只能在后台静默失败。

---

## 三、双模统一定时任务架构（AI 主力 + 无 AI 确定性专用）

> **对应 SVG**：[docs/UI_V2/31-settings-dual-mode-scheduled-tasks.svg](./UI_V2/31-settings-dual-mode-scheduled-tasks.svg)  
> **入口位置（方案 1）**：保持设置页既有 **5 个自然宽顶栏 Tab**（`MCP 与能力开放` | `基线与组合模板` | `模型与并发策略` | `Skill 管理` | `备份与恢复`）不变，不撑爆 `680px` 内容区；双模定时任务**原地升级 `MCP 与能力开放` 下的「外部感知与定时巡检策略」分区**。

核心原则：**调度底座（闹钟、幂等租约、锁避让、运行账本）保持传统确定性；执行层拆分为「模式 A：AI 驱动（默认主力）」与「模式 B：无 AI 确定性直调（高频/零 Token 专用）」。**

### 3.1 统一确定性调度底座（沿用并收口）
- 仅在主控角色（`embedded` / 非 `ui`）运行，恢复隔离期（`recovery_quarantine != 0`）自动暂停派发；
- 统一承担五段 **Cron + IANA 时区** 或固定间隔解析、错失策略（`skip` / `catch_up_once`）、30s 幂等租约与重启对账；
- 统一实施资产锁避让：节点处于 `maintenance`、`host_rebooting`（整机重启）或 `benchmark`（压测独占锁）期间自动静默跳过；`bmc_resetting`（带外复位）不阻塞带内 SSH 只读采样。

### 3.2 模式 A：AI 驱动定时任务（默认主力，覆盖 80% 常用场景）
- **配置项**：快捷模板（`NHC 巡检` / `资产发现` / `每日健康日报` / `自定义`）、任务名称、自然语言 Prompt、可用 MCP 多选（不限 `Cluskit2-MCP`）、目标节点认证方式（`沿用台账/免密` / `指定加密凭据` / `运行时交互补录`）、Cron / 时区 / 错失策略。
- **复用现有底座**：直接打通 `AssistantSchedules`（`context` 模式，非 `origin` 仅观察模式）→ `assistant_schedule_authorized` 视图校验 → `source_events` → `assistant-sources.ts` 的 `enqueueSourceInputs` → 唤醒**受控 AI Worker**。
- **解决换 MCP 与异构解析**：Worker 运行时实时读取所选 MCP 的 `tools/list` **JSON Schema**，按实际参数名（`targets` / `hosts` / `cidr` / `node_list`）动态拼参并智能解读异构返回 JSON。
- **权限语义（方案 A）**：不再死锁只读，详见下方 **`3.5 权限语义对齐`**。

### 3.3 模式 B：无 AI 确定性直调（高频采样 / 零 Token 专用）
适用于 30s–5min 高频巡检与零 Token 成本采集，彻底废除猜工具名与硬编码参数：
1. **三步动态配置**：选 MCP 来源 → 选只读工具（`readOnlyHint: true`）→ 按工具真实 **`inputSchema` 动态渲染参数表单**（支持 `{{targets}}`、`{{$secret:ledger.inband}}` 等受控占位符）。
2. **配置态 AI 辅助**：表单提供 **`[AI 帮我填参数]`** 按钮——仅在配置保存前调用 1 次 AI 生成参数模板，用户确认后冻结 `toolDigest` 落库；**运行期零 AI、零 Token**。
3. **分层结果解析**：原生 `Cluskit2-MCP` 工具走强类型解析；第三方 MCP 支持 JSONPath 提取状态字段（异常命中且外部感知策略为 `auto_readonly` 时，再按需唤醒只读 AI Worker 深挖根因）。
4. **Schema 漂移自动保护**：更换 MCP 或 `toolDigest` 不匹配时立即自动暂停任务，提示「工具参数已变更，回退 AI 重新适配」。

### 3.4 双模闭环：固化与回退
- **固化（A → B）**：模式 A 定时任务经「测试试跑」成功且参数结构稳定后，支持一键固化为模式 B 零 Token 计划；
- **回退（B → A）**：模式 B 检测到 Schema 漂移或解析异常时自动暂停并引导回退至模式 A 重新适配。

### 3.5 权限语义对齐（方案 A）：对话「完全权限」真免确认 × 定时任务按任务显式授权

解决此前「完全权限名不副实、定时任务死锁只读无法真正自动化」的语义冲突，将交互对话与定时任务拆为两套清晰边界：

1. **交互式对话 `full-access`（完全权限）= 真免确认**
   - 与 `auto-review`（只读放行、动集群必审批）真正拉开差距：用户在切换「完全权限」时完成二次风险勾选确认后，常规远端写入、待调试节点批量操作、**在役生产节点隔离 / 重启 / 独占压测（`in_service_disruptive`）以及正式交付签收（`delivery_signoff`）全部免确认直接放行**。
   - **仅保留两道极简底线**：
     1. 不可逆销毁（`destructive`，如删库 / 格式化 / `rm -rf`）：保留单卡风险勾选确认；
     2. 用户显式说了「先给方案等我确认后再执行」（B7 守卫 `userRequestedPlanFirst`）：当场覆盖 `full-access` 回到确认态。
   - **对应代码修订点**：`packages/plugin-ops-ui/src/assistant-permission.ts` 中调整 `in_service_disruptive` 与 `delivery_signoff` 在 `mode === 'full-access'` 分支下直接返回 `decision: 'allow'`。

2. **定时任务权限不再死锁只读，改为「按任务显式授权」**
   - **`readonly`（默认 · 仅只读）**：适用于巡检、发现、晨报；发现需变更时弹出人工审批卡，绝不擅自写入。
   - **`auto_execute`（允许自动执行 · 免人工确认）**：适用于凌晨清理旧日志、服务挂掉自动重启等真正无人值守运维；创建/启用时弹出一次高风险勾选确认，绑定明确的**允许写工具白名单（`allowedWriteTools`）**与目标作用域，到期后真正免确认自动执行。
   - **隔离防误伤（不盲跟聊天框）**：白天在主对话框临时切换 `full-access` 修机器，**不会静默提权历史已保存的 `readonly` 定时任务**，避免半夜原本只读的巡检任务意外修改生产集群。
   - **对应代码修订点**：放宽 `packages/plugin-ops-store/migrations/032_assistant_schedules.sql` 中 `assistant_schedule_authorized` 视图的 `json_array_length(w.scope_json,'$.actionKinds') = 0` 硬限制，改为校验任务签发的 `work_mandates` 显式授权模式（`readonly` 或带 `allowedWriteTools` 白名单的 `auto_execute`）。

### 3.6 统一触发周期组件（与执行模式解耦）与全量下拉控件规范（S4）

「触发周期」与「执行模式（模式 A / 模式 B）」完全解耦，两种模式复用同一个组件，提供三种互斥切换：

1. **按固定间隔**：`每 [ N ] [ 秒 / 分钟 / 小时 / 天 ▾ ]`（`秒` 仅无 AI 模式可选且下限 `30s`；AI 模式建议下限 `5 分钟` 防刷爆 Token）。
2. **按日历快捷**：`[ 每天 / 每周 / 每月 ▾ ]` + `星期一…日` 或 `1–31 日` + `HH:mm`，覆盖 90% 常见周期无需理解 Cron；切换至「高级 Cron」自动同步等价表达式。
3. **高级 Cron（五格拆解 + 人话实时预览）**：拆分为 5 个带中文与范围标注的独立输入框（`分 0-59` | `时 0-23` | `日 1-31` | `月 1-12` | `周 0-6`），支持在首格粘贴完整表达式（如 `0 9 * * 1`）自动按空格拆填，下方实时显示人话翻译与下次运行时间。

**新增 3 张 SVG 全部 15 个下拉控件选项与联动约束表**：

| 所属 SVG | 下拉控件 | 精确选项与联动约束 |
| :---: | :--- | :--- |
| **`31`** | `外部感知策略 ▾` | `关闭（off）` · `观察提醒（observe，默认）` · `仅自动只读排查（auto_readonly，带风暴熔断）` |
| **`31`** | `+ 添加 ▾`（模式 A MCP） | 多选全部已启用且健康的 MCP（顶部含「全选已启用」）；失联 MCP 置灰提示 |
| **`31`** | `IANA 时区 ▾` | 常用预设（`Asia/Shanghai` 默认 / `UTC` / `Asia/Tokyo` / `America/Los_Angeles`）+ 搜索任意 IANA 时区 |
| **`31`** | `错失策略 ▾` | `跳过（skip，默认防堆积）` · `仅补跑一次（catch_up_once，合并漏跑不雪崩）` |
| **`31`** | `MCP 来源 ▾`（模式 B） | 单选已启用 MCP（展示连接名 + 健康状态 + 只读工具数） |
| **`31`** | `工具 ▾`（模式 B） | 实时读取 `tools/list` 下 `readOnlyHint: true` 工具；仅 `auto_execute` 授权时额外显示带橙色「写」标的白名单写工具 |
| **`31`** | `结果解析策略 ▾`（模式 B） | ① `Cluskit2 原生契约解析`（仅原生 `discover`/`nhc` 可选） · ② `JSONPath 状态提取`（展开路径+条件框，命中按感知策略处理） · ③ `仅留存原始回执`（归档 `.json.zst`） |
| **`31`** | `间隔单位 ▾` | `秒`（仅无 AI 模式，下限 `30s`） · `分钟`（AI 建议 `≥ 5m`） · `小时` · `天` |
| **`31`** | `认证失败熔断 ▾` | `1 次失败即暂停（推荐，防锁账号）` · `连续 2 次失败后暂停` · `连续 3 次失败后暂停`（**硬上限 3 次，禁止永不熔断**） |
| **`31`** | `并发上限 ▾` | `4` · `8` · `16（默认）` · `32` · `64 节点` |
| **`32`** | `通道 ▾` | `带内 SSH`（免密/账密/私钥） · `带外 BMC（Redfish / IPMI，仅账密）` |
| **`32`** | `认证方式 ▾` | `账号密码`（SSH+BMC 通用，SSH 下可选分发公钥转免密） · `SSH 私钥`（+Passphrase，BMC 自动隐藏） · `SSH 免密`（仅用户名，BMC 自动隐藏） |
| **`32`** | `绑定作用域 ▾` | 拓扑树：`Cluster-A（默认根）` → `POD` → `Rack` → `指定节点集（nodeset）` |
| **`33`** | `○ 复用已有凭据 ▾` | 仅列同通道且 `status = ok` 的已有加密凭据（凭据名 + 用户名 + 原作用域）；隐藏已熔断与跨通道凭据；选中提示扩展绑定 |
| **`33`** | `加密保存并绑定至 ▾` | `仅当前目标节点` · `所属机柜（Rack，推荐）` · `所属 POD` · `所属集群（Cluster 默认）` |

---

## 四、本地隐藏目录加密凭据库与统一资源台账层级认证

> **对应 SVG**：[docs/UI_V2/32-credential-vault-and-ledger-hierarchy.svg](./UI_V2/32-credential-vault-and-ledger-hierarchy.svg)  
> **入口位置（方案 1）**：作为 **`MCP 与能力开放`** 内的独立分区（紧邻 MCP 连接管理），不新增顶栏 Tab；同时支持从 **「统一资源台账」** 的认证列直接点击跳转或覆盖绑定。

### 4.1 本地隐藏目录加密存储选型
- 加密材料继续留在本地隐藏目录 **`<DSH_HOME>/cluskit/`**（目录权限 `0700`，密钥与存储文件权限 `0600`），沿用既有 `instance.key` + **AES-256-GCM**（`seal/unseal`，AAD 绑定 `'cred:' + cred_id` 防止密文跨记录替换）。
- 跨平台无系统钥匙串弹窗打扰；**在线热备份导出默认剔除 `secret_ciphertext`**，迁移到新环境后走运行时补录。
- 注：后续若需抵御本机同用户进程读取 `instance.key`，可在不改业务层的前提下平滑升级为信封加密。

### 4.2 数据模型草案（独立凭据表 + 台账仅存引用）

**铁律**：**严禁把密码或密文直接存进 `ops_assets` 主表**。主表高频被 AI 查询工具、UI 宽表与快照对比读取，引用化可同时实现批量改密与数据隔离。

```sql
-- 1) 独立加密凭据库（仅宿主 Gateway / Vault 服务可解封）
CREATE TABLE ops_credentials (
  cred_id           TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  channel           TEXT NOT NULL CHECK (channel IN ('inband_ssh', 'outband_bmc')),
  auth_type         TEXT NOT NULL CHECK (auth_type IN ('keyless', 'password', 'private_key')),
  username          TEXT NOT NULL,
  secret_ciphertext BLOB,                    -- AES-256-GCM 密文；keyless 模式为空
  scope_json        TEXT NOT NULL,           -- 显式绑定作用域（防跨主机误发凭据）
  status            TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'auth_failed')),
  last_error_code   TEXT,
  last_verified_at  INTEGER,
  revision          INTEGER NOT NULL DEFAULT 1,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);

-- 2) 台账层级凭据绑定（也可通过 ops_assets 增列 inband_cred_id / outband_cred_id 实现）
CREATE TABLE ops_asset_credential_bindings (
  object_ref  TEXT NOT NULL REFERENCES ops_assets(object_ref) ON DELETE CASCADE,
  channel     TEXT NOT NULL CHECK (channel IN ('inband_ssh', 'outband_bmc')),
  cred_id     TEXT NOT NULL REFERENCES ops_credentials(cred_id),
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (object_ref, channel)
);
```

### 4.3 四级层级继承解析规则（就近覆盖）
利用统一资源台账已有的拓扑包含关系（`asset_topology_relations` `membership`），按带内、带外**双通道独立解析**：

`Node 显式覆盖` → `Rack` → `Pod` → `Cluster 默认根` → **未配置（触发图 33 运行时交互补录卡）**

- **收益**：集群 90%+ 节点只需在 `Cluster` / `Pod` 层配置 1 套默认带外 BMC 账密 + 1 套带内认证即可自动继承；季度改密只更新 1 条记录，全量生效。
- **台账展示规范**：`OpsDataTable` 新增 **`带内认证`**、**`带外认证`** 两独立列（单列单语义），仅显示用户名、认证类型、来源层级与状态（如 `admin · 账密（继承自 Cluster-A）`、`root · 已熔断`、`未配置 · 运行时补录`），**严禁出现密码、私钥或密文片段**。

### 4.4 认证失败熔断机制（防锁账号）
- 任意定时或手动任务调用返回 `Permission denied` / `Auth failed` / `401` 时，宿主**立即将该 `cred_id` 置为 `auth_failed`**，并自动暂停所有依赖该凭据的定时任务；
- 绝不再用旧密码反复重试，杜绝触发 Linux PAM `faillock` 或 BMC 登录锁定事故；
- 推送合并后的「认证失败已熔断」卡片（见图 `33` 状态 2），用户更新密码并单节点验证通过后自动解除熔断、恢复调度。

---

## 五、运行时交互认证补录与凭据旁路注入（Secret Bypass Injection）

> **对应 SVG**：[docs/UI_V2/33-runtime-auth-card-and-secret-injection-flow.svg](./UI_V2/33-runtime-auth-card-and-secret-injection-flow.svg)

### 5.1 交互流程：配置主动问 + 试跑预检 + 运行时补录
1. **配置态主动询问**：新建/编辑定时任务、发起发现或设备纳管时，主动明确目标认证来源（`沿用台账/免密`、`指定加密凭据`、`运行时交互补录`）；
2. **试跑预检（Preflight）**：点击 `[测试试跑]` / `[单节点试跑]`，当场校验 MCP 连通性、Schema 与目标节点认证；
3. **运行态补录（`waiting_auth`）**：若目标未配置且未继承到有效凭据（或免密失败），任务挂起为 `waiting_auth`，弹出安全凭据补录 A2UI 卡，提供三种保存策略：
   - **仅本次使用**：仅驻留宿主内存一次性槽位，任务结束后立即擦除；
   - **加密保存并绑定至作用域**：调用 `seal()` 加密落库，并绑定至当前节点 / 机柜 / Pod；
   - **可选勾选「顺便分发控制机公钥转为 SSH 免密」**：通过受控引导通道写入目标 `authorized_keys`，成功后自动切换该作用域的带内绑定为 `keyless`。

### 5.2 凭据旁路注入协议（明文绝不进 LLM）
1. **前端输入**：密码框沿用 `settings-mcp.tsx` 范式，采用**非受控 DOM**，不进入 React State / 全局 Store / 前端错误上报；提交瞬间直调专用安全 RPC `submitCredential(user, secret, scope, persistMode)`（**彻底绕过聊天消息通道**）。
2. **句柄隔离**：凭据库 `seal()` 落库后，仅向 AI Worker 返回不透明句柄（如 `cred_8f2a`）。AI 模型在工具调用中只能填入占位符 **`"{{$secret:cred_8f2a}}"`**（或由 MCP 工具 Schema 通过 `format: "password"` 声明凭据字段）。
3. **宿主最后一跳注入**：`Gateway` 在发包给 MCP Server 前校验 **`目标节点 ∈ cred.scope`**，通过后才在内存中 `unseal()` 替换占位符，日志与 `.json.zst` 归档禁止记录实值。
4. **返回脱敏**：MCP 返回给模型之前强制经过既有 `scrub()` 清洗，擦除任何可能回显的密码串；若在对话主输入框检测到误粘贴的明文密码，前端即时拦截并引导改用安全密码卡。

### 5.3 无人值守守卫与作用域防串主机
- **防卡片堆积**：同一个 `(cred_id / scope)` 同时只保留 **1 张**活跃 `waiting_auth` 卡片，后续周期到期仅累加「跳过次数」不刷屏。
- **防恢复雪崩**：超过 24h 未处理的挂起态自动休眠；用户补录恢复后仅补跑最近 1 次（或按 `misfire` 跳过），绝不并发补跑积压周期。
- **防串主机**：严格校验 `target ∈ cred.scope`，**绝不把 A 主机或 A 机柜的密码自动发往新发现的未知主机 B**。

---

## 六、分阶段实施路线与验收门禁

| 阶段 | 核心交付 | 验收门禁 |
| :--- | :--- | :--- |
| **Phase 1 · 双模定时任务 UI、AI 唤醒与权限语义对齐** | 改造 `settings-discovery.tsx` 新建弹窗为模式 A/B 双模；接通 `AssistantSchedules` `context` 唤醒链路与「测试试跑」；补齐 NHC 规则创建入口；落实方案 A（`assistant-permission.ts` 对话 `full-access` 真免确认 + `assistant_schedule_authorized` 支持按任务授权 `readonly` / `auto_execute` 白名单） | AI 定时任务可跨任意 MCP 读取 Schema 并准点唤醒 Worker；对话 `full-access` 下在役/交付操作真免确认（仅守不可逆销毁与 B7）；`auto_execute` 定时任务可按白名单免确认自动写，且不受聊天框临时切换 `full-access` 误伤 |
| **Phase 2 · 本地加密凭据库与台账继承** | 新增 `ops_credentials` / `ops_asset_credential_bindings` 迁移；实现四级继承解析、`OpsDataTable` `带内认证`/`带外认证` 列与认证失败熔断 | 台账主表零密文列；改密 1 处影响整 Pod 继承节点；连续认证失败仅触发 1 次并立即熔断 |
| **Phase 3 · `waiting_auth` 补录与旁路注入** | 实现非受控安全密码 A2UI 卡、专用 RPC、`{{$secret:cred_id}}` 在 `Gateway` 最后一跳解密替换与 `scrub()`；可选 SSH 免密公钥分发引导 | 全链路抓包/审计/transcript/LLM Prompt 均无明文密码；跨作用域引用被强拦截 |
| **Phase 4 · 无 AI 动态 Schema 与固化闭环** | 模式 B 改为「选 MCP → 选 Tool → 动态 `inputSchema` 填参 + AI 帮填」；支持 AI 试跑后固化与 Schema 漂移自动暂停/回退 | 替换自定义 MCP（参数名不同）后仍可配置并零 Token 运行；Schema 变动自动拦截 |

---

## 七、后续增量设计追加区（`v0.0.8` 预留）

> 后续 `0.0.8` 周期内的新增设计、修订决策与配套 SVG 请按小节编号依次追加在本节下方（建议格式：`### 7.x <主题>（YYYY-MM-DD）` + 对应 SVG 路径）。

### 7.1 本地多格式文件准入、Office 读写、远程 MCP 数据面投递与文件管理/轨迹留痕（2026-12-22）

> **对应 SVG**：[docs/UI_V2/30-file-upload-management-and-staging-progress.svg](./UI_V2/30-file-upload-management-and-staging-progress.svg)

#### 7.1.1 问题根因（4 层断点）
对照 `0.0.7` 实现，本地文件（如 `sn-ip.xlsx 2.0MB` 或固件包 `.bin`）无法交付使用的原因包含连续 4 层断点：
1. **前端吞错与无前置校验**：`packages/plugin-ops-ui/client/assistant-composer.tsx` 的 `catch` 丢弃了真实错误码，统一硬编码弹出「未能确认受理，请检查附件是否已上传后重试。」；`wrappedAddFiles` 在选文件阶段没有任何体积/重复/类型校验。
2. **后端仅放行 8 种纯文本**：`packages/plugin-ops-ui/src/assistant-attachments.ts` 与 `workspace-io.ts` 仅允许 `.md/.txt/.log/.csv/.tsv/.json/.yaml/.yml`、强校验 UTF-8 且禁止 `\0`、上限 `10 MiB`，`.xlsx/.docx/.pptx/.bin` 等二进制文件在准入阶段直接报 `assistant_attachment_unsupported`。
3. **Router 锁死只读总结模式**：`packages/plugin-ops-ui/src/assistant-router.ts` 的 `bindDestination` 强制要求带附件的新消息必须产出 `readAttachment: true`，导致任务被锁死在 `assistant-file-review.ts`（硬上限 `32 KiB` 且剥夺全部业务工具），无法执行导入纳管或固件更新。
4. **缺少远程 MCP 数据面投递通道**：`configuration` 域不注入本机 `bash`，远端 MCP 无法访问用户本机路径；而大体积二进制文件也不应经 base64 塞进 JSON-RPC 参数（内存膨胀、超时、污染审计回执）。

#### 7.1.2 零新增依赖原则（全面复用 DSH 原生能力）
- **零新增外部依赖**：`package.json` 与 `pnpm-lock.yaml` 不新增第三方 npm 运行时包（不引入 `xlsx`/`exceljs`/`docx`），`dsh-cluskit-*.noarch.tgz` 体积保持 **~1.8 MB** 级别，离线安装重启即用。
- **附件存储**：直接复用 DSH 原生 `ctx.attachments`（无格式白名单、无大小限制，流式原样落盘并提供只读 `fileHostPath`）。
- **Office 转换 / 渲染 / 重算**：复用宿主 `ctx.officeKit` 与原生工具 `document_convert`、`document_render`、`document_recalculate`。
- **Office 创建与编辑**：复用原生 `skill-office` 与 `load_workspace_dependencies`（DSH Desktop 捆绑 Python 已预装 `openpyxl`/`python-docx`/`python-pptx`/`pypdf`/`pandas`；纯源码 Web 模式无捆绑 Python 时，读取与格式转换仍走 `officeKit`，创作/编辑回退宿主机 `PATH` Python 并明确提示缺包，绝不静默安装）。
- **远端投递**：复用 `packages/plugin-ops-mcp/src/transport.ts` 既有 `ssh2` 连接、跳板机 `forwardOut` 与 `hostVerifier`。

#### 7.1.3 分层附件准入与数据模型
保留现有 `materials` 通道（纯文本 `≤10 MiB`、UTF-8、既有备份/恢复闭环不受影响），并列新增原生附件引用表（仅存元数据，不拷贝二进制正文进 SQLite 或 `materials/`）：

```sql
CREATE TABLE assistant_attachments (
  artifact_id          TEXT PRIMARY KEY,
  session_id           TEXT NOT NULL,
  native_attachment_id TEXT NOT NULL,           -- 对应 DSH 原生 ctx.attachments AttachmentId
  receipt_id           TEXT NOT NULL,
  filename             TEXT NOT NULL,
  extension            TEXT NOT NULL,
  mime_type            TEXT NOT NULL,
  kind                 TEXT NOT NULL CHECK (kind IN ('table', 'document', 'binary')),
  size_bytes           INTEGER NOT NULL,
  sha256               TEXT NOT NULL,
  created_at           INTEGER NOT NULL
);
```

- **准入分流**：纯文本小文件（`≤10 MiB` 且合法 UTF-8）沿用 `workspace.admitMaterialBytes` → `materialIds`；表格（`.xlsx/.xls/.ods/.csv/.tsv`）、文档（`.docx/.doc/.pptx/.ppt/.pdf`）与二进制制品（`.bin/.img/.rom/.hpm/.ima/.tar/.tar.gz/.tgz/.rpm/.deb/.run/.iso/.zip`）校验原生 `receipt` 后仅落元数据至 `assistant_attachments` → `artifactIds`。
- **解除 Router 锁死**：`bindDestination` 仅在「纯阅读/总结文本附件」时要求 `readAttachment: true`；业务委托（如「导入资产直接纳管」「按模板生成报告」「用固件升级 BMC」）正常路由至 `discovery` / `configuration` / `general` 等域并携带 `artifactIds`。

#### 7.1.4 三大核心业务闭环
1. **Excel / CSV 资产表直导纳管（`discovery` 域）**
   - 新增确定性工具 `assistant_worker_parse_asset_table`：`.csv/.tsv` 流式解析，`.xlsx/.xls/.ods` 优先经宿主 `ctx.officeKit` 转为标准 CSV（或捆绑 Python `openpyxl`）后解析。
   - 自动识别常见中英文列名（`SN`/`序列号`、`主机名`/`hostname`、`管理IP`/`SSH IP`/`业务IP`、`BMC IP`/`IPMI IP`/`带外IP`、`POD`/`集群`、`机柜`/`机位`、`机型`/`角色`），执行 IP 合法性校验、SN 去重及与 `ops_assets` 的增量差异比对。
   - 绝不把 2.0MB 原文灌入 LLM 上下文，仅返回精简统计与异常样本；多 Sheet 或列歧义时通过 `assistant_worker_question` 一次性追问列映射；确认后写入现有 **Discovery 阶段二待确认草稿批次**（支持用户勾选「直接按已确认规划入账」或「入账前先只读探活核验」）。
2. **Office 文档（Excel / Word / PPT / PDF）读取、创建、更新与写入**
   - 任务绑定 `artifactIds` 后，由 `assistant_worker_context` 返回元数据与来自 `ctx.attachments.fileHostPath` 的精确只读路径，并将其加入 `extraReadRoots`（严禁覆盖原附件）。
   - `general` 域已继承标准原生工具；其他涉及文档的域按需放行 `skill`（仅 `office`）、`load_workspace_dependencies`、`document_render`、`document_convert`、`document_recalculate`。
   - 创建与修改一律基于副本写入任务工作区输出目录；Excel 修改后自动调用 `document_recalculate` 重算公式，PPT/文档按需调用 `document_render` 视觉自检，交付用户在 DSH 右侧文档预览面板打开。
3. **本地文件交付远程 MCP（固件 / 驱动更新，控制面与数据面分离）**
   - `plugin-ops-mcp` 新增 `stageLocalFile(connectionId, localFilePath, meta, signal, onProgress)`（Worker 侧封装为 `assistant_worker_stage_artifact`）：
     - **`ssh_stdio`（主路径，零协议改动）**：复用既有 `ssh2` + 跳板机隧道开启 SFTP；远端路径 `<stagingRoot>/<sha256>/<safeFilename>`（默认 `/var/tmp/cluskit-staging`，支持按连接配置覆盖以避开 `tmpfs`）；先查远端同哈希存在且一致则**秒传复用**；否则执行 `df` 预检（剩余空间须 `≥ 2 × sizeBytes`），流式写入 `.part` 临时文件，校验远端 `sha256sum` 一致后原子 `rename`（杜绝半截固件刷写），返回 `remotePath` 自动填入 `config_node` / `update_fw` 的 `packagePath`。
     - **`stdio`（本地 MCP）**：校验后直接返回本地受控只读路径。
     - **`streamable_http` / `http_sse`**：预留伴生 HTTP 流式上传端点（复用 `bearerRef`/`ProxyAgent`）或制品库 URL 投递扩展点；未配置时明确引导提供远端路径或制品库 URL。
   - **提示词直给本机路径安全红线**：严禁 Worker 仅凭对话文本静默读取宿主任意路径并外传（防 Prompt Injection 窃取密钥），必须弹出「本地文件投递确认卡」一次一授权；Web 远端部署模式下无法访问用户本机路径，直接引导走 Composer 选择文件上传。

#### 7.1.5 五触点 UI、进度推送与轨迹留痕规范（对应图 `30`）
| 触点 | 位置与组件 | 职责边界 |
| :--- | :--- | :--- |
| **A** | Composer 原生附件条 | **回车发送前严禁显示上传进度条**（此时未知目标任务与远端 MCP）；仅展示 `待发送`、`文本材料` 与选文件静态前置校验拦截（如超 `10 GB` 当场红框提示移除/替换，无重试钮）。真正的解析与投递进度均在发送后呈现。 |
| **B** | 对话内 A2UI 投递卡 | 提示词直传路径时先弹「待确认」安全门禁卡（源路径、大小、`SHA256`、目标连接、远端路径）；确认后原地演进为 3 步进度条（`1. 本地校验` → `2. SFTP 流式上传` 速率与剩余秒数 → `3. 远端 SHA256`），终态区分 **秒传复用** 与 **失败可改目录/重试**。 |
| **C** | 右栏 `TaskDetailShell`（`420px`） | 竖向「任务文件（N）」清单，展示本任务输入表格（解析行数）、远端投递包（实时进度条 + `取消`）与任务产出报告（`公式已重算` + `预览`），并提供 `管理全部 ›`。 |
| **D** | 右栏独立「文件与暂存」Tab | 复用 `OpsDataTable` 与自然宽 `SegmentedTabs`，分 **本地附件与制品** 与 **远端 MCP 暂存** 双视图；支持分类筛选、检索、分页、活跃任务引用加锁禁删、`清理未引用`、`清理过期` 以及按连接查看远端磁盘剩余与 TTL。 |
| **E** | 全局「轨迹」+ 右栏「步骤详情」Tab | **里程碑防刷屏**：轨迹表仅持久化 5 类关键里程碑（`附件登记`、`表格解析`、`投递授权`、`SFTP 完成/秒传`、`失败/取消`），短徽章 `≤4` 字（`文件`/`解析`/`投递`）；`200ms` 实时进度帧仅通过内存总线 `ui-change-bus` 推送给 A2UI / 右栏，严禁写库刷屏。点击任意行在右侧 `420px`「步骤详情」Tab 查看校验与传输指标，一键互跳「任务详情」或「文件管理」。 |

#### 7.1.6 分阶段实施与验收门禁
| 阶段 | 核心交付 | 验收门禁 |
| :--- | :--- | :--- |
| **P0 · 错误透传与前置校验** | `assistant-composer.tsx` 错码语义化映射 + `wrappedAddFiles` 静态前置校验；补齐 `error-catalog.ts` 文案 | 非法/超大文件选文件即明确拦截；后端报错 Toast 准确显示原因而非「请检查附件是否已上传」 |
| **P1 · 分层准入与资产表直导** | `057_assistant_attachments.sql`、准入分流、解除 Router `readAttachment` 强绑、`assistant_worker_parse_asset_table` | `sn-ip.xlsx (2.0MB)` +「导入资产直接纳管」→ 不报错、不误触发总结 → 确定性解析并弹出分页纳管确认卡；既有 `materials` 备份/恢复测试全绿 |
| **P2 · Office 通用读写创编** | `extraReadRoots` 精确只读映射、按需放行 `skill(office)` / `document_*` / `load_workspace_dependencies` | 支持读取/增量更新 `.xlsx`（保留原格式并重算公式）及生成 `.docx`/`.pptx` 输出到工作区预览 |
| **P3 · 远端投递、管理与轨迹** | `stageLocalFile`（SFTP + 秒传 + `.part` + `2×` 预检）、A2UI 投递卡、右栏「任务文件」/「文件与暂存」Tab、轨迹 5 类里程碑 + 「步骤详情」 | 固件 `.bin` 经 SFTP 原子落盘并填入 `packagePath`；轨迹无 200ms 进度帧刷屏；`pnpm-lock.yaml` 零新增依赖且 `.noarch.tgz` 体积保持 ~1.8 MB |

---

### 7.2 跨领域联动任务提案双端闭环与资产表多行表头解析

#### 7.2.1 问题根因
在专职域隔离架构下，当 Worker（例如 `discovery` 遇到两行合并表头 Excel 解析失败）同时调用 `assistant_worker_propose_task` 与 `assistant_worker_question` 时，会出现左右割裂：
1. **单一真相源缺失提案态**：`task-display-state.ts` 的 `readPendingAction()` 未读取 `assistant_settings` 中的 `worker_task_proposals:<taskId>`；
2. **双端各说各话**：主对话弹出 `cluskit.task.proposal` 提案卡，而右栏任务详情只渲染 `run_questions`（待补充答复），「与主对话同步」徽章易被误读为同步提案卡；
3. **操作不闭环**：在主对话点击「确认创建联动流程」或「暂不采纳」不会核销原任务挂起的 `run_questions`，原任务持续僵死在 `waiting_user`；
4. **表头解析过死**：`parseAssetTableFile` 与 `readXlsxFileRows` 默认只将第 1 行视为表头且未覆盖 `ipv4_addr` 等常见列名别名。

#### 7.2.2 改造契约
1. **状态单一真相源（`task-display-state.ts`）**：
   - `PendingActionDescriptor` 新增 `kind: 'proposal'`（含 `proposalId` / `title` / `summary` / `domains`），读取优先级高于普通 `answer`（`run_questions`），在任务非终态下映射为 `waiting_approval` / 徽章 **`待确认联动`**。
2. **双端同步焦点卡与防重抑制（`dock-pages.tsx` / `runtime-task.tsx` / `index.ts`）**：
   - 新增 RPC `cluskit.ui/decideTaskProposal`，右栏 `DockMatterPage` 在 `pending.kind === 'proposal'` 时就地渲染 `cluskit-proposal-focus-card`（`与主对话同步` 徽章 + `暂不采纳` / `确认创建联动流程`）；
   - 同任务存在未决提案时，向 `RuntimeTaskFocus` 传入 `hideQuestions={true}`，折叠/隐藏冗余的兜底「待补充答复」输入框。
3. **提案决策原子闭环原任务（`cards-domains.ts`）**：
   - 抽取共享事务函数 `resolveTaskProposalIn`（同时供主对话 `cluskit.task.proposal` 卡片与右栏 RPC 复用）：
     - `confirm_proposal`：创建联动新任务后，自动通过 `answerRuntimeQuestionIn` 核销原任务 `pending` 问题并注入新任务 ID 回执；
     - `cancel`：标记提案 `cancelled` 后，自动核销原任务 `pending` 问题并通知 Worker 改走替代方案或收尾，随即触发 `uiChangeBus` 刷新与 `workers.wake()`。
4. **Worker `propose_task` 边界收紧（`assistant-workers.ts`）**：
   - 明确 `assistant_worker_propose_task` 仅用于真正的跨运维领域协作，禁止将域内表格解析/参数缺失包装成联动提案；
   - 返回 `hint` 明确运行时已自动双端同步提案审批卡，禁止同回合再重复调用 `assistant_worker_question`。
5. **资产表多行/合并表头自动探测（`asset-table-parser.ts`）**：
   - `COLUMN_PATTERNS.inbandIp` 补充 `ipv4` / `ipv4_addr` / `ipv4_address` / `ip_addr` / `ip_address` 等常见别名；
   - 新增 `selectHeaderRow`（支持显式 1-based `headerRow` 覆盖或前 10 行自动评分探测），统一覆盖 CSV/TSV、`officeKit`、纯 Node `.xlsx` 与 Python `openpyxl` 四条解析路径；
   - 输出准确的 1-based 源行号 `rowNumber`、`headerRow` 与 `autoDetectedHeaderRow`。

---

### 7.3 通用 MCP 异步作业接管：异步约定、后台作业台账与 Worker 挂起续跑（2026-12-24）

#### 7.3.1 问题根因（T-0003「更新 p7c2 BMC 固件」实测）
1. **远端异步、本地同步**：`config_update(update_fw, sync=false)` 已立即返回 `task_id` 与 `state=RUNNING`，但 Worker 只能在**同一认知回合内**用 `task_stream(wait_ms=60000)` 自行长轮询；`ops_operations=0`、`run_wait_members` 只有 `user_input`，运行时完全不知道存在后台作业。
2. **后台等待只认受管动作**：`validateWaitsIn` 要求 `external_operation` 必须指向 `ops_waits/ops_operations`（仅 action plan / 发现租约会生成），Worker 直调 MCP 产生的远端作业**无合法 Wait 目标**可挂。
3. **认知预算被作业时长吞噬**：`call_limit=8` 的 Run 被 60 s 长轮询逐次消耗，BMC 刷写（分钟级）大概率在出终态前耗尽预算，远端作业继续执行而本地无人跟踪、无投影、无续跑。
4. **识别方案不可专用**：若按 `mode=async` / `task_id` / `task_stream` 硬编码，只对 cluskit2 成立；接入其他 MCP 即失效。仅靠"任务语义"也不足——语义只能判断"该不该后台化"，而"能否被跟踪"取决于结果中是否存在**可查询的句柄**与**可用的只读查询工具**。

#### 7.3.2 设计原则
- **语义与事实分离**：语义（模型 / 启发式）只用于**生成异步约定**或**运行时申报作业**；作业是否成立、何时终结由运行时依据**已固化约定 + 真实回执**确定性裁决。
- **与 MCP 无关**：识别只依赖 MCP 协议形态（`structuredContent` / JSON 文本、工具注解 `readOnlyHint`、`inputSchema`），不依赖服务端名称或工具名白名单。
- **查询只读、同连接**：任何轮询工具必须是**同一连接**下风险等级为 `read` 的工具，经 Gateway 手动通道（`manual=true`，强制只读守卫）调用并留痕于 `mcp_connection_calls(session_id='mcp-job-tracker')`。
- **只接管"已发起"的作业**：审批/确认仍在调用前完成；本机制不放宽任何写权限。

#### 7.3.3 四层识别（由强到弱）
| 层 | 触发 | 句柄与轮询方式 | `tracker` |
| :--- | :--- | :--- | :--- |
| **L0 · MCP 原生 Tasks** | 回执为 `CreateTaskResult`（`result.task.taskId`，MCP 2025-11-25 Tasks / `io.modelcontextprotocol/tasks` 扩展） | `tasks/get` 读状态（`working`/`input_required`→running；`completed`/`failed`/`cancelled` 终态） | `native_task` |
| **L1 · 异步约定（主力）** | 工具存在 `suggested/confirmed` 约定，且回执中句柄存在、状态归类为 running、且调用参数**不含**该句柄（排除"查询已有作业"） | 约定内 `poll.tool` + `poll.args`（`{handle}` 占位） | `contract` |
| **L2 · Worker 申报（兜底）** | 无约定或约定未命中时，Worker 依据语义调用 `assistant_worker_track_job` | 运行时校验句柄确实出现在该调用回执、轮询工具同连接只读后登记；同时沉淀为 `declared/suggested` 约定 | `declared` |
| **L3 · 长阻塞同步调用脱离回合** | 无异步模式、单次调用即阻塞数分钟 | 运行时在回合外代发调用（预留，`v0.0.9`） | — |

> L0 请求侧"任务增强"（在 `tools/call` 中携带 `task` 参数）需同步持久化工具 `execution.taskSupport`，本期仅实现回执侧识别与 `tasks/get` 轮询，请求侧随 L3 一并落地。

#### 7.3.4 异步约定（Async Contract v1）
约定按 `(connection_id, tool_name)` 存于 `mcp_tool_async_contracts`，**绑定 `definition_digest`**，工具定义变化即失效并重新推断。路径均相对"业务载荷"（`structuredContent`，否则为首段 JSON 文本）。
```json
{
  "version": 1,
  "handle": { "paths": ["$.task_id", "$.job_id", "$.taskId", "$.id"] },
  "state":  { "paths": ["$.state", "$.status"],
              "running":   ["RUNNING","PENDING","QUEUED","IN_PROGRESS","WORKING","STARTED","SUBMITTED","ACCEPTED","DISPATCHED"],
              "completed": ["COMPLETE","COMPLETED","SUCCEEDED","SUCCESS","DONE","FINISHED"],
              "failed":    ["FAILED","FAILURE","ERROR","PARTIAL_FAILED","TIMEOUT"],
              "cancelled": ["CANCELED","CANCELLED","ABORTED"] },
  "poll":   { "tool": "task_status", "args": { "task_id": "{handle}" } },
  "intervalMs": 5000, "maxIntervalMs": 30000, "timeoutMs": 21600000
}
```
- **启发式推断（`source=heuristic`，零 Token）**：首次命中某工具且无约定时，在同连接中寻找满足以下条件的轮询工具：风险 `read`、工具名含 `status|get|query|info|poll|describe|show` 语义词、`inputSchema` 含形如 `task_id|job_id|operation_id|run_id|request_id|id` 的字符串参数；据此生成 `poll.args` 与句柄候选路径。推断失败记为 `disabled`（同 digest 不再重复推断）。
- **Worker 申报沉淀（`source=declared`）**：L2 成功登记后若该工具无约定，写入 `suggested` 约定，下一次即走 L1 自动接管。
- **人工确认（`source=manual`）**：设置页可将约定置为 `confirmed` / `disabled` 或改写（RPC `listAsyncContracts` / `saveAsyncContract`）。`suggested` 与 `confirmed` 均可自动接管——因为接管本身要求"回执句柄 + running 状态"双重事实，误判代价仅为一次多余的只读轮询。

#### 7.3.5 后台作业台账与等待对接
- **`mcp_jobs`**（迁移 `060_mcp_async_jobs.sql`）：`job_id`、`task_id/run_id/session_id`、`connection_id/revision`、`origin_call_id/origin_tool`、`handle`、`tracker`、冻结的 `contract_json`、`state ∈ {running, completed, failed, cancelled, unknown}`、`remote_state`、`last_summary`、`last_poll_call_id/error`、`poll_errors`、`agent_peeks`、`next_poll_at/lease_until`、`deadline_at`、`settled_at`；`UNIQUE(connection_id, handle)` 防重复登记。
- **Wait 目标**：`run_wait_members(kind='external_operation', target_ref='mcp_job:<job_id>', target_version=1)`；`validateWaitsIn` 校验作业属于本任务，`resolveExternalWaitOutcomeIn` 读 `mcp_jobs` 终态。
- **终态即续跑**：与受管动作不同，MCP 作业**任一终态（含 failed/unknown）均视为 Wait 满足**，由后继 Run 携带 `outcomeSummary`（远端状态、最后摘要、轮询回执 ID）恢复 Worker，由其判断重试/诊断/汇报；仅 Wait 超时（`deadline_at`）走 `wait_failed` 诊断。
- **通用轮询器**：Gateway 内置 2 s 节拍，按 `next_poll_at` 取到期作业，`lease_until` CAS 防多进程重复；退避 `intervalMs × 1.5^n` 至 `maxIntervalMs`；连续 5 次无法解析状态或调用失败 → `unknown`；超过 `deadline_at` → `unknown(timeout)`。写入提交后由既有 `onWriteCommit → advanceWaits` 推进后继 Run。

#### 7.3.6 Worker 侧契约
1. **登记即提示**：L0/L1 命中时 MCP 回执附 `backgroundJob`，渲染给模型的文本追加「后台作业已接管」提示，明确要求立即 `assistant_worker_report({kind:"waiting", waits:[{kind:"external_operation", targetRef:"mcp_job:<id>", targetVersion:1}]})` 结束回合。
2. **长轮询拦截**：对仍在 running 的已接管作业，若 Worker 以其句柄调用工具并携带阻塞参数（`wait_ms|wait|wait_seconds|timeout|timeout_ms|block|follow|watch` 为真/大于 0），或非阻塞窥视超过 2 次，Gateway 直接拒绝并返回挂起指引，不再消耗远端与认知预算。
3. **兜底不丢作业**：`persistReport` 在 Worker 直接输出结论（`ready`）或宿主因预算/看门狗生成 `failed/blocked` 时，若本任务仍有 running 作业，自动改写为 `waiting` 并挂载全部作业 Wait，杜绝"回合结束、远端仍在刷写、本地无人跟踪"。
4. **可见性**：`assistant_worker_context.externalJobs` 与右栏外部作业卡片同步呈现 `mcp_jobs`（来源 `mcp_job`），任务徽章沿用 `external_operation_running →「后台作业执行中」`。

#### 7.3.7 验收门禁
| 场景 | 期望 |
| :--- | :--- |
| 任意 MCP：写工具回执含 `{job_id, status:"queued"}`，同连接有只读 `get_job_status(job_id)` | 无需任何配置自动登记 `mcp_job`，Worker 挂起，作业终态后自动续跑 |
| cluskit2 `config_update(sync=false)` | 经启发式约定（`task_status(task_id)`）自动接管，**不再**出现 `task_stream(wait_ms=60000)` 循环 |
| 查询类调用（参数含既有句柄，如 `task_status(task_id)`） | 不登记新作业 |
| Worker 对 running 作业发起 `wait_ms>0` 查询 | 被拒绝并返回挂起指引 |
| Worker 回合结束时作业仍 running | 报告自动改写为 `waiting`，任务显示「后台作业执行中」 |
| 远端失败 | Wait 满足，后继 Run 携带失败摘要恢复，可走重试确认 |
| 轮询工具非只读 / 跨连接 / 句柄不在回执中 | L2 申报被拒绝 |
