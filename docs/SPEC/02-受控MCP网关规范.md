# 02 — 受控 MCP 网关规范（`plugin-ops-mcp`）

## 1. 为什么必须替换 `dsh` 原生 `mcp-manager`？

通过核对 `third_party/deepseek-harness/packages/mcp/` 源码，已确认原生实现存在两处无法满足集群运维安全契约的硬缺口：
1. **丢失工具只读注解**：在 [packages/mcp/mcp-client/src/tools.ts](file:///Users/iskylite/Mine/02-Code/00-Codes/deepseek-harness/packages/mcp/mcp-client/src/tools.ts)（L207–L272 & L402–L451）中，`syncTools()` 从 `@modelcontextprotocol/client` 的 `listTools` 读取工具时，仅保留 `name`、`description`、`inputSchema`、`outputSchema` 与 `taskRequired`，**直接丢弃了 MCP 协议标准字段 `tool.annotations`（即 `readOnlyHint` 与 `destructiveHint`）**。
2. **默认全量暴露**：`mcp-manager`（[packages/mcp/mcp-manager/src/index.ts](file:///Users/iskylite/Mine/02-Code/00-Codes/deepseek-harness/packages/mcp/mcp-manager/src/index.ts)）在连接握手成功后，会直接将服务端声明的所有工具注册到模型工具集（`ctx.tools` 或按需 Loader），缺少 Clusclaw 的**“默认未授权 → 逐工具审查授权 → 只读正向证明”**机制。

因此，在 `bundle-clusclaw/cordis.patch.yml` 中使用 `@clusclaw/plugin-ops-mcp` **覆盖 `id: mcp-manager` 行**，直接基于 `@modelcontextprotocol/client` 与其内置的 `AjvJsonSchemaValidator` 构建受控 MCP 网关。

---

## 2. 连接管理与可信接入流程

### 2.1 支持的传输协议与配置边界

| 传输类型 | 允许的端点与运行参数 | 凭据与环境约束 |
| :--- | :--- | :--- |
| **`stdio`** | 必须使用可执行程序的**绝对路径**，参数逐行配置；严格校验环境变量**名称**列表 | 仅允许声明需要从宿主机环境透传的环境变量名（如 `CLUSKIT_TOKEN`），**绝不接收、保存或向模型/日志透传明文密钥**；stdio 子进程以当前宿主用户权限运行（UI 明确标注“非进程沙箱”） |
| **`streamable_http`** | 支持 `https://` 以及回环地址（`127.0.0.1` / `localhost` / `[::1]`）上的 `http://` | Bearer 凭据通过 `env:<VAR_NAME>` 引用运行环境变量，或按实例加密保存并屏蔽回读 |

- **SSH 跳板连接安全**：当 stdio 命令通过 SSH 跳板访问远端（如 205 跳板连接 `/opt/cluskit/bin/{clusconf,clusbench,clussoft}`）时，必须配置**固定 `SHA256` 主机密钥指纹**或启用严格的 `known_hosts` 校验（目标与跳板各自核验）；缺少信任依据的旧连接必须阻止握手并提示在受信配置表单重新核验。

### 2.2 接入状态机（预检 → 登记 → 显式握手 → 逐工具授权）

1. **可信表单入口**：模型在对话中绝不能自行填写命令路径、改写环境变量或直接创建 MCP 连接；模型仅可建议用户打开可信接入面板（或用户通过设置页/动作卡片进入）。
2. **离线预检（Preview）**：同步验证路径绝对性、URL 协议/回环合法性、参数及环境变量名格式；**预检期间不读取环境变量值、不启动任何子进程、不发网络请求**，返回预检快照指纹（`preview_digest`）。
3. **登记连接（Save）**：校验 `preview_digest` 与连接配置一致后写入 `mcp_connections`（`enabled = true`, `handshake_state = 'pending'`），仍不启动进程。
4. **显式握手（Handshake / Sync）**：用户点击「测试连接」或「同步工具」后，启动或复用连接池执行 MCP `initialize` 与 `tools/list`，超时限制 12 秒：
   - 测试连接仅验握手连通性；
   - 同步工具将工具目录落库 `mcp_connection_tools`，所有新发现工具初始状态为 **`authorized = false`（默认禁用）**。

---

## 3. 逐工具授权与“只读正向证明”（C-02）

### 3.1 工具准入三重校验

一个 MCP 工具要进入大模型可用工具集（自动只读集），**必须同时满足以下全部条件**（缺一即 Fail-Closed 拒绝）：

1. **管理员显式授权**：`mcp_connection_tools.authorized === true` 且 `authorized_mode === 'read_only'`；
2. **服务端正向只读证明（C-02）**：MCP 协议返回的 `annotations` 中**显式存在 `readOnlyHint === true`**，且 **`destructiveHint !== true`**。`readOnlyHint` 缺失（`undefined`）或为 `false` 时，一律视为非只读，**禁止加入模型自动工具集**（UI 需区分展示“明确只读”“声明写入/破坏性”“未声明注解”）；
3. **无未确认的漂移**：工具当前 `definition_digest`（涵盖 `rawName`、`description`、`inputSchema`、`outputSchema`、`annotations`）及所属连接的 `connection_revision` 必须与授权时一致；一旦连接地址、命令参数、环境变量名、协议或任一工具 Schema 发生变更，**自动将受影响工具置回未授权**并强制重新审查。

### 3.2 保留工具名隔离

为防止普通模型误调或同名工具抢占，以下专用基准与领域工具名列入**全局保留名单**：
`bench_run`、`task_stream`、`task_status`、`task_list`、`task_topo`、`task_cancel`、`task_artifacts`、`task_recover`、`discover`、`nhc`。
- 通用 MCP 自动工具集禁止注册上述同名工具；
- 专用工具仅能通过 `plugin-cluster-ledger` / `plugin-cluskit-ops` 的受控业务链路按显式绑定调用。

---

## 4. Schema 校验、运行池、截断与脱敏规则

### 4.1 JSON Schema 严格校验

- **编译时机**：在 `tools/list` 同步发现阶段即调用 `Ajv` 编译每个工具的 `inputSchema` 与 `outputSchema`；
- **方言与引用限制**：支持 JSON Schema `2020-12` 与 `draft-07`，**严禁解析外部 `$ref`（网络或本地文件引用）**；
- **编译失败处理**：无法编译或包含不支持关键字的工具，在目录中标记具体错误原因，**禁止授权和启用**；
- **结构化输出强校验**：若工具声明了 `outputSchema`，调用返回 `isError !== true` 时必须同时提供符合该 Schema 的 `structuredContent`；校验失败或缺失结构化内容时，按工具错误记录（`MCP_INVALID_RESULT`），绝不作为成功事实采信。

### 4.2 stdio 连接池与超时治理

- **按 `connection_id` 复用连接池**：长驻复用已建立的 stdio 子进程，避免每次工具调用冷启动；当连接配置、授权或传输异常时立即驱逐并销毁旧进程；
- **分段计时上限**：单次握手/连接检查与单次工具调用总计不超过 **12 秒**（`toolCallTimeoutMs = 12000`）；若客户端主动取消或超时关闭流触发 `EOF`，需标记该次调用结果不确定（`outcome_unknown`），提示用户先核对状态；
- **连接重建与业务重试分离**：传输层重连绝不自动重放已发出的 MCP `tools/call` 请求（防止副作用重复执行）。

### 4.3 预览截断、归档与密钥脱敏（Redaction）

每次调用均在 `ops.db` 的 `mcp_connection_calls` 持久化回执（记录 `call_id`, `connection_id`, `connection_revision`, `tool_name`, `args_json`, `status`, `duration_ms`, `preview_text`, `archive_path`, `truncated`, `created_at`）：
- **密钥遮盖**：凡是在连接配置中声明引入的宿主机环境变量（及其解析后的真实密钥值），在写入 `preview_text`、持久化回执 JSON、归档文件以及送往大模型上下文前，**必须全量替换为 `[REDACTED:<ENV_NAME>]`**；
- **大小分级限制**：
  - **模型上下文与页面预览上限**：**16 KiB**（超出部分截断并显式附加 `[TRUNCATED: total X bytes]` 标记）；
  - **完整归档与下载上限**：**1 MiB**（1 MiB 内完整文本及结构化 JSON 保存在工作区归档文件供用户点击下载，随 `backup` 备份；超过 1 MiB 标明截断）。

---

## 5. 手动调试与受控业务调用通道

对于已同步但**未进入模型自动工具集**的工具（如需要手动排查的辅助只读工具，或经过管理员审查批准的受控动作）：
- 用户可在工作台的「工具与连接 → 调试台」手填 JSON 参数（由前端按 `inputSchema` 预校验）主动发起调用，回执同样落库 `mcp_connection_calls` 并应用 12 秒超时与脱敏；
- 需要触发设备/集群变更的操作，绝不开放给大模型直接自由调用，必须走 `03`/`04` 规范定义的预演确认卡（`ActionCardKind`）和 `Operation` 账本。
