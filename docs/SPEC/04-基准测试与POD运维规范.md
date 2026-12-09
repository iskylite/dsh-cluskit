# 04 — 基准测试与 POD 运维规范（`plugin-cluskit-ops`）

## 1. 隔离的基准执行器与 MCP 目录适配器

### 1.1 适配器边界与专用工具隔离

**原约束 → 新约束 → 原因**：独立固定二进制/HTTP 提供方与工具名封禁 → 从 MCP 连接目录选择已审能力，保留固定提供方兼容与 Cluskit2 回执快速路径 → 消除重复接入凭据，又不允许模型取得确定性作业推进权。

- 个人助手仅提议基准/NHC 草稿。批准草稿不等同于立即派发，基准仍由操作者按原受托流程、锁定目标与容量后发起。
- 基准作业按受托 `Operation` → 远端 `job_id` → `Wait` 推进，与模型回合解耦。只读状态工具必须按同一提供方与原请求键查证；错误、超时、重启不重发；无能验证物理退出的回执不释放占用。
- 独立 NHC 来源绑定保存工具名、摘要、版本和目标模板；第三方工具可以使用其他名字或参数，实际目标仍来自已验证的节点位置。不能仅凭模型或不完整回包宣告健康。

### 1.2 从零接入与方案展开校验

1. **前置核查**：发起任何基准前，先验证稳定资产身份、POD 成员关系、管理端点、适配器可用性、并行限制与目标 `physical_holds` 空闲状态；未取得足额资源时直接报告限制，**严禁私自缩减规模替代执行**（例如：POD7 「全套基准」若绑定 40 卡 SM=60 的 DeepEP 测项，缺卡直接阻断而非自动降为 32 卡）。
2. **展开与无环校验**：展开测项依赖、参数合同（如 HPL 内存比例限制）、版本化解析器及必测覆盖，校验依赖图严格无环（DAG）；逐项标注 `auto_verifiable` / `manual_verifiable` / `unwired`。

---

### 1.3 M6 的生产接线和可核对边界

- 专用池随 **Cluskit 服务端** 存活，不附着在会话、浏览器或某次模型 Turn 上；普通会话不注册其工具。没有配置提供方时也能查看已有作业，不启动子进程、不请求网络。新配置优先使用 `benchmark.mcp_directory`（`revision` 与 `selection`：连接 ID、工具名、Schema 摘要、参数模板及只读状态工具）；`benchmark.cluskit_stdio` 与 `benchmark.fixed_http` 仅为兼容入口，三种只能配置一种。启动验证目录/工具清单，不发测试；可调度数量来自运维者显式配置的 `limits`，**不把工具目录视为容量证明**。
- 第三方状态必须声明并从原键查询返回结构化字段：`requestKey`、`jobId`、`state`，物理退出另需 `executionState: EXITED`、`exitVerified: true` 与 32 位十六进制 `exitGeneration`；机器直接校验证据，模型映射不具备此权限。原生图表与测项原始证据仍依赖受支持的原生数据格式，不把第三方状态冒充基准质量证据。
- 新接入示例（实际连接 ID、修订和两份 SHA-256 必须取自已同步目录）：

  ```yaml
  benchmark:
    mcp_directory:
      revision: 1
      selection:
        connectionId: "<连接 ID>"
        toolName: bench_run
        toolDigest: "<下发工具的 64 位 SHA-256>"
        argsTemplate:
          nodes: { $cluskit: targetsCsv }
          idempotency_key: { $cluskit: requestKey }
        statusTool:
          toolName: task_status
          toolDigest: "<状态工具的 64 位 SHA-256>"
          argsTemplate:
            idempotency_key: { $cluskit: requestKey }
        resultMapping: cluskit2
    limits:
      revision: 1
      maxNodes: 2
      maxDevices: 0
      maxConcurrentOperations: 1
      maxParallelism: 1
  ```

- 以下是**旧固定 stdio 配置示例**，不是发布包预置端点。将字段放在私有运维 Profile 的 `cluskit-ops-engine` 插件 `config` 下：
  ```yaml
  benchmark:
    cluskit_stdio:
      command: /opt/cluskit/bin/clusbench
      env:
        CLUS_ROOT: /opt/cluskit
        CLUS_TASK_DIR: /srv/cluskit/tasks
        CLUSKIT_LOG_DIR: /var/log/cluskit
        CLUS_CONFIG_FILE: /opt/cluskit/etc/cluskit.yaml
    limits:
      revision: 1
      maxNodes: 2
      maxDevices: 8
      maxConcurrentOperations: 1
      maxParallelism: 2
  ```
  HTTP 替代配置用 `fixed_http: {url: https://operator.example/mcp, bearerEnv: CLUSKIT_BENCH_TOKEN}`；其中 `bearerEnv` 是环境变量**名**。原生 Go 从**实际可执行文件位置**定位安装根，不单凭 `CLUS_ROOT` 切换。在 HTTP 端不能据本地路径宣称验证远端安装目录，需现场已部署可信桥接服务，并非原生 stdio 会自己开放 HTTP。上游 `cmd/clusbench/mcp_cmd.go:newMCPCmd` 要求 root，本插件不提权。
- 原生请求：首次 `bench_run({…, idempotency_key: 原键, sync: false})`；回执的作业号字段是 `task_id`。重启／丢回执仅 `task_status({tool: "bench_run", idempotency_key: 原键})`，不传 `task_id`（原生优先以它查询，会绕开键匹配）；若之前绑定了 ID，必须比较响应 ID。查不到、响应丢失、身份或目录不符一律不重发。`task_recover` 是回放，不是存在性或退出证明。参阅 Cluskit2-MCP 的 `internal/mcp/tools/tools_task.go` 与 `internal/mcp/lifecycle/lifecycle_submit.go`。
- `COMPLETE`/失败/取消只是状态；结束信号本身不授权释放物理锁。须在原键查证的同一作业上取得 `remote_exit_verified: true`、`remote_execution_state: EXITED` 和有效远端执行代号。它是 Go 的作业代号，不是本地恢复代数。原生 `bench_remote_exit.go` 目前为部分受管 SSH 单机／批量单机路径出具退出证明；没有证明的 Tree、MPI 等保留占用并待核对，不假借“已完成”释放。进程失联/EOF 也不能承诺远端继续运行。**已退出不等于基准成绩有效或 POD 验收通过**，结果、覆盖、签署由后续业务门禁决定。
- 普通进程重启保持数据库代数；对账可以接回原 Wait。**备份恢复是另一种情况**：新恢复代际、隔离态下，仅人工触发的 Lookup 可读取旧作业事实，不能以迟到回执释放旧锁或改写新状态。「解除恢复隔离」不是「释放所有硬件」。如需结清某项旧作业，所有者必须在解除隔离后明确确认当前恢复代，由系统在此代重新对原提供方和原键查证；只可结清这一个原 Wait 和其原有物理锁，不能引用缓存/旧回执。无足够证据的任何入口都不可强制解锁。

## 2. 预演失效规则、修订控制与跳过合同

### 2.1 两条不可混用的预演失效规则（对齐 `总体设计 §3.2`）

| 预演类型 | 冻结对象 | 什么会使其失效？ | 什么不能使其失效？ |
| :--- | :--- | :--- | :--- |
| **受理前改选预演** (`snapshotDigest`) | 默认方案绑定代际 + 当时目标库存指纹 | 默认方案 A→B→A 变更后，旧的未受理预演卡**必须失效并重做** | 无 |
| **已受理任务的修订预演** (`reviseBenchmark`) | 该任务当前计划、原绑定与已派发边界 | 本任务计划、原绑定、目标可用性或物理占用变化 | 与本任务无关的未来默认方案变更**不能使它失效** |

- **同步核对值与预演分离**：已受理任务的修订预演支持用原话和未派发测项/参数/期望值预览；明确需要同步当前配置值时提供「同步核对值并预演」，预演通过后还须显式点击应用。
- **已派发锁定**：已经提交并持有 `Operation` 的测项锁定原方案和原绑定，不能被后续方案修订篡改。
- **基准方案模板（`benchmark_profiles / drafts`）管理入口**：在右栏「修订预演 / 基准配置」与设置页「Cluskit 运维」抽屉中提供基准方案模板管理（从指定已发布版本新建草稿、编辑测项权重与阈值、发布版本、`PUT` 切换未来默认模板，从而真实触发受理前预演卡 `snapshotDigest` 失效检查）。

### 2.2 `dispatch-control` 与测项跳过

- **暂停/恢复派发（`dispatch-control`）**：修改 `benchmark_runs.dispatch_paused` 与 `control_revision`（实际权威表，不另造第二份开关）。暂停后阻止新的 `queued` 测项承诺派发，**但已承诺的 `Operation` 与在途 `Wait` 不因暂停自动取消，继续按原 `job_id` 对账**；
- **本次跳过**：仅允许针对尚无 `Operation` 的 `queued` 测项提交跳过（带 `step_id`、当前方案修订、原因与 `request_key`）；跳过**不删除必测项、不清除硬依赖，也不自动生成免测批准**。

---

## 3. 结果解析、证据校验与双分母覆盖报告（D-19）

### 3.1 `Cluskit2` 结果与防伪证据规则

- **`COMPLETE` 不等于合格**：`task_status` 返回 `COMPLETE` 仅表示远端作业结束；必须按测项拉取 `results[].data` 逐节点或按组解析；**组级统计计数严禁复制填充到每个单节点充当单机证据**；
- **防伪造约束**：外部提交的 `stdout`、未知来历的同名文件、整份 MCP 原始回执、单独的 `SHA-256` 值均**不足以证明所需原件和指标合格**；实际规模、配置参数、单位、原件缺失与解析版本须分别核实并留证；
- **占用释放规则**：只有取得明确的远端终态（含明确取消确认）后，才释放对应的 `physical_holds`；缺失证据或通讯超时时**保留物理占用**，绝不靠“缺证据”推断远端空闲；
- **历史可比性约束**：仅当授权、同范围、同规模、同配置、同解析器版本且同量纲时才允许做历史对比；口径不同时仅并列展示，不推定因果。

### 3.2 双分母覆盖报告（`coverage_report` v2 + D-19）

在同一个 SQLite 只读事务快照内，同时投影以下两套口径，彻底杜绝“删掉失败测项就显示 100% 达标”的假象：

| 字段 | 口径含义 |
| :--- | :--- |
| **`required`（受理时基线分母）** | 任务受理时冻结的 `benchmark_coverage_baselines`，反映原委托的完整必测要求；无基线时返回 `state: 'unavailable', total: null` |
| **`planned`（修订后计划分母）** | 经用户正式修订或跳过后的当前执行计划分母（`要求 × 实际节点/对象组`） |
| **`historical_observation`** | 当次实测原始数值、关联的 `operation_id`、`remote_job_id` 与原件证据引用（永久可追溯） |
| **`current_applicability`** | 当前适用性状态：`current`（有效）/ `review_required`（因换件、成员变化、证据超过 `acceptance_evidence_ttl_ms` 或原件缺失自动降级）/ `unavailable` |

- **单机与组测不互替**：单机测试全部通过**不能替代**集合通信（RCCL/HSL 等）组测；部分交付不能满足整批委托。

---

## 4. POD 交付上线、NHC 独立复检与五步故障流程

### 4.1 POD 验收（`accept`）与交付上线（`activate`）

1. **证据有效性**：所有必测发布项须显式记录 `acceptance_evidence_ttl_ms`；缺适用规则或原件缺失时状态为 `review_required`；
2. **两步分离门禁**：
   - **`POST .../delivery/accept`**：核对整组叶节点物理身份、成员关系代际、双覆盖结果与有效证据后，写入验收阶段并生成 `acceptance_basis`；
   - **`POST .../delivery/activate`**：上线前必须**重新核对**自 `accept` 以来是否发生换件、成员增删或配置变更（若变化则拒绝沿用旧验收直接上线，要求重新验收），并调用已绑定的只读 `nhc` 健康适配器确认当前健康后，推进至 `在役`。

### 4.2 独立 NHC 健康复检

- `nhc` 健康检查独立于 Slurm 调度状态，区分三态：`healthy`、`unhealthy`、`unknown`（无覆盖保持 `unknown`）；
- 复检执行前必须校验绑定的可信硬件身份与带内目标，回执保留 `evidence_call_id` 与 `evidence_sha256`；观测模式只输出假设与复验建议，不自动改写资产状态。

### 4.3 五步故障排查流程（严禁模型越权）

故障详情沿用五阶段结构：`1. 观测采集 → 2. 根因调查 → 3. 隔离与维护 → 4. 独立复检 → 5. 验收关闭`。

- **正反证与克制原则（`ensureRootCauseNotOverclaimed`）**：`incident_hypotheses` 必须同时记录支持证据与反证；默认处于 `observe_only = true`；
- **模型红线**：大模型**可以**读取授权观测并总结故障假设与复检建议，但**绝对禁止**由模型直接认定故障根因、自动派发维修/重启命令或将设备标记为“已自愈恢复”——设备恢复必须基于独立硬件复检证据与人工确认。
- **发起入口与换件复检回环**：
  - **发起入口**：支持通过「异常/告警交互卡 → 发起故障调查」或助手对话指令 `/incident <node_ref>` 建单并自动打开 `03` 号图右侧「概览」五步视图；
  - **步骤 3→4→5 失败回环**：步骤 3 若登记现场换件，立即按统一对象模型规则清零旧验收标志并降级；步骤 4 独立 NHC 复检若未通过，保持「维护中」并支持原位点击「重跑独立复检」（复用原故障记录，不重复创建新故障单），直到 NHC 通过后再推进至步骤 5 签收恢复「在役」。


### 实际证据能力和拒绝边界（M7）

- 对照 Cluskit2-MCP 的 `internal/mcp/tools/tools_task.go`、`internal/mcp/lifecycle/lifecycle_stream.go` 与 `result_raw_logs.go / result_recovery_rows.go`。只按原提供方和原键找作业，按事件游标翻页；原始 `task_id`、结果代号与 RawLogStore 的 generation 不是同一个概念。`<作业目录>/.state/bench-result-rows.json` 固定 32 位结果代号和序列上界；`benchmark-logs.json` 固定本作业、原生测项、步骤、节点/有序端点、区段与哈希。固定安装的 stdio 提供方只能核验其私有目录中的对应文件，拒绝符号链接、越界、属主/权限不符及散列不符的文件，核对原文与类型化数据后保留受约束的证据副本。单次读取最多 256 KiB，单次采集最多 4 MiB；超过限制或精确原件未开放时保留历史、标为待复核。HTTP 未提供对应原件，不把任务总日志或 `execution_events` 当测项原件。
- 实现的 CPU 证据解析器：HPL（原件核对 N/NB/P/Q、耗时、Rmax 与通过的残差检查）、HPCG、STREAM、DGEMM、部分 OSU（按协议单位与有序组，保留消息大小和轮次）。具体 benchmark/解析器必须受服务端支持；没有实际卡号原件绑定的 DCU、RCCL 等可作为待人工核验或未接线的必测项，但**绝不作为自动合格**。可发布不代表有资源可运行；外部节点、特定网络/设备与所有测试家族性能未在此阶段实测。
- 运行中的 Wait、作业退出、测项达到阈值、整 POD 验收、在役，是五件不同的事。后台只推进已明确受理的 run；队列不保存发送权限。已完成但没有合格原件的依赖不允许后项派发，提供方握手后实际发送前再次核对时效。暂停不取消在途 Wait；恢复隔离状态不重新下发旧作业。运行时进度可读，缺原件的重试只重新读取原提供方，不发第二次基准。
- NHC 由单独授权的 `clusconf` 只读 `nhc` 提供，独立于聊天工具和 Slurm，冻结具体地址后提交 `{nodes,protocol:'ssh',sync:true}`。按完整节点集合与本次真实调用号解释健康/不健康/未知，拒绝重复、缺项、截断、自报和错误目标。计算节点以外的必需成员不具备验证能力时报告未知，不缩减整 POD 或上线部分成员。第一次 accept 只是进入待交付，activate 才会重新取得健康且核对基准、成员、硬件身份、配置和版本；等待期间变更也会拒绝。
- 五阶段故障的模型总结不是签收。现场换件登记会使原覆盖及关联知识待复核；原件与故障历史保持不变。未换件的设备只有满足该次独立复检与人工签收才可恢复；确实换件的设备即便独立 NHC 已经健康，也先回到待复核，再走新的调试、证据与交付验收。
