# dsh-cluskit

**DeepSeek Harness (`dsh`) 的集群运维助手插件**，当前稳定版本为 **`0.0.8`**（Tag：`0.0.8_0.3.0-rc.1`）。

本插件以官方 DeepSeek Harness 的独立 `.tgz` 插件包形态发布与运行，**不修改 `deepseek-harness` 上游内核，也不替换 DSH 原生名称、Logo、输入框、MCP 管理、标题或插件清单**。安装后仅通过 [plugin.patch.yml](packages/bundle-cluskit/plugin.patch.yml) 并存挂载六个业务插件（MCP 网关以 `cluskit-mcp-manager` 独立挂载），在侧栏提供「运维助手」统一入口。

> 历史独立定制发行方案（早期 `DeepSeek OPS-HARNESS` / `DeepSeek Harness Next` DMG、EXE、Linux `.run` 及 M12 记录）已归档至 [docs/LEGACY_DISTRIBUTION.md](docs/LEGACY_DISTRIBUTION.md)。

---

## 核心能力（V2 架构）

- **双层认知与受控执行（Router + Worker）**：前台轻量 Router 负责快速意图分拣与派发，独立并发 Worker 执行多步运维任务与自由对话；支持按 `turn` 冻结 `workingContext` 并隔离自身 `mcp_connection_calls`，避免多步任务上下文雪崩。
- **受控 MCP 网关与凭据安全**：支持 `stdio` / `streamable_http` / `sse` 接入，提供逐工具授权（`read_only` / `confirmed`）、`readOnlyHint` / `destructiveHint` 风险分级、Schema 漂移拦截、`CredentialVault` 本地加密凭据库与密钥脱敏；远端 `isError` 时透传脱敏后的错误原文摘要（截断至 512 字节）。
- **异步后台作业跟踪**：内置 `McpJobTracker`，支持长耗时 MCP 作业接管与状态/回执对账，避免模型反复阻塞轮询。
- **资产发现与统一资源台账**：支持周期/单次发现、短租约查证、三元硬件身份合并、拓扑关联、健康状态与物理占用锁（`physical_holds`）。
- **全流程运维域**：覆盖 `discovery`（发现纳管）、`configuration`（固件/BIOS/配置核对与变更）、`benchmark`（压测与基线对比）、`incident`（故障排查）、`delivery`（POD 验收上线）与 `general` 通用任务。
- **双模定时任务与多文件/SFTP 暂存**：支持只读/确认双模定时任务与多格式附件及 SFTP 暂存流程。
- **可签发 Skill 与本地 Overlay**：支持导入审批 `SKILL.md` 并按会话/作用域绑定，且支持通过 `extends: mcp:skill://...` 对远端 MCP 官方 Skill 做本地补丁覆盖与漂移检测。
- **RSI 持续进化与受控评测**：内置 `plugin-rsi-eval`，提供 `ContextManifest` 上下文门禁与传输审计、实体锚定持久记忆与漂移守卫（`stale`）、故障复盘与经验提炼、离线回放对照评测（详见下文 [RSI 持续进化与受控评测能力](#rsi-持续进化与受控评测能力)）。

---

## 安装到官方 DeepSeek Harness

- **兼容宿主版本**：`dsh ^0.3.0-rc.1`（兼容 `0.3.0-rc.1`、`0.3.0-rc.2`）
- **运行时要求**：Node.js `24.22.3`（内置 `node:sqlite`），pnpm `11.28.5`

### 方式一：直接安装 Release 插件包（推荐）

在官方 DeepSeek Harness App 的插件安装框中填入以下直接下载地址（安装时需要访问 npm 获取第三方依赖）：

```text
https://github.com/iskylite/dsh-cluskit/releases/download/0.0.8_0.3.0-rc.1/dsh-cluskit-0.0.8-125.20261224+git2bae2dbc684c.noarch.tgz
```

- Release 页面：[0.0.8_0.3.0-rc.1](https://github.com/iskylite/dsh-cluskit/releases/tag/0.0.8_0.3.0-rc.1)
- SHA-256：`dc457db844725389ede5a3dbd6fae0beafa7ff53727cab584dab174ee2c39b92`

### 方式二：从源码本地打包安装

```sh
pnpm install --frozen-lockfile
pnpm build:plugin
```

将命令输出的 `dist/dsh-cluskit-*.noarch.tgz` 绝对路径粘贴到官方 App 的插件安装框中。文件名格式为 `dsh-cluskit-<版本>-<提交次数>.<UTC日期>+git<12位提交号>.noarch.tgz`（有未提交改动时为 `+workspace<12位内容摘要>`），并同时生成 `.sha256` 校验文件。

### 安装后必做

1. **完全退出并重新打开 DeepSeek Harness**。可在「设置 → Cluskit 运维」底部查看当前运行的插件版本、构建号与内容摘要；覆盖安装检测到磁盘版本变化时顶部会提示重启。
2. **配置模型策略**：新助手的路由（Router）和执行（Worker）模型初始均为空，不继承普通会话默认模型。请先在助手模型策略中分别选择可用模型并保存（支持官方账号、API Key 及已配置的 Pi AI 模型）。
3. **接入 MCP 与授权**：在「设置 → MCP 连接」添加连接、同步工具、确认归域与授权模式；卸载插件仅移除装配，保留个人运维数据。

---

## 扩展领域专家能力（MCP + Skill）

不需要修改 DSH 内核或 `dsh-cluskit` 源码，其他人即可通过 **接入 MCP Server + 配置工具归域/授权 + 导入领域 `SKILL.md`** 为团队构建可插拔的领域专家能力（如存储、InfiniBand 网络、调度器、GPU/DCU 算子等）。

详见：[领域专家能力扩展指南（MCP + Skill + 归域治理）](docs/领域专家能力扩展指南.md)。

---

## RSI 持续进化与受控评测能力

`dsh-cluskit` 内置 `plugin-rsi-eval`（递归自我改进与受控评测插件），核心原则是**“经验可沉淀、变更可评测、上线必签发、发送必审计”**——避免模型在无约束下直接修改自身行为或把过时经验带入生产运维：

- **上下文门禁与传输审计（`ContextManifest`）**：每次 Router / Worker 模型调用前校验输入白名单、权限边界、字节与 Token 预算，并记录 `rsi_context_selections`、`rsi_wire_attempts` 与 `rsi_transport_proofs`，确保实际发送内容可核对、可追责。
- **实体锚定持久记忆与漂移守卫（`memories` / `drift-guard`）**：持久记忆绑定具体的资产实体与来源锚点；当底层节点配置、拓扑或健康状态发生变更时自动标记为 `stale`，防止助手基于过期事实做判断。
- **故障复盘、经验提炼与反馈闭环**：结合 `incident-retrospective`（故障复盘）、`experience-worker`（后台经验提炼）与 `message-feedback`（消息正负反馈），将有效排查路径沉淀为 `experience_candidates` 与 `skill_proposals`，而不是让一次排障随会话消失。
- **离线回放评测与对照实验（`replay-eval`）**：基于 `rsi_eval_suites` 与 `rsi_replay_arms` 对候选 Skill / 策略进行离线回放和对照评估，验证收益且无回归后再提交人工审批签发。
- **Skill 受控签发与本地 Overlay**：支持导入与审批多文件 `SKILL.md`（单会话最多 16 个、总预算 ≤ 64 KB），并可通过 `extends: mcp:skill://...` 在远端 MCP 官方只读 Skill 之上做本地补丁覆盖与 `upstream_digest` 漂移检测。

详细设计见 [05-交互卡片图表与RSI进化规范](docs/SPEC/05-交互卡片图表与RSI进化规范.md) 与 [07-统一对象模型上下文与记忆RSI规范](docs/SPEC/07-统一对象模型上下文与记忆RSI规范.md)。

---

## 文档索引

### V2 架构与界面（当前主线）

- [个人运维助手-V2架构与交互重构设计](docs/个人运维助手-V2架构与交互重构设计.md)
- [V2 补丁：任务详情重构与 Watchdog 异常诊断](docs/个人运维助手-V2补丁-任务详情重构与Watchdog异常诊断设计Patch.md)
- [V2 补丁 2：万卡规模容量、单任务闭环与交互统一](docs/个人运维助手-V2补丁2-万卡规模容量、单任务闭环与交互统一设计Patch.md)
- [V2 补丁 3：双模定时任务、本地加密凭据库与台账层级认证](docs/个人运维助手-V2补丁3-双模定时任务、本地加密凭据库与台账层级认证设计Patch.md)
- [UI V2 视觉原型索引](docs/UI_V2/README.md)
- [领域专家能力扩展指南](docs/领域专家能力扩展指南.md)

### 基础规范（`docs/SPEC/`）与实现契约（`docs/IMPL/`）

- [00-总体架构与适配基线](docs/SPEC/00-总体架构与适配基线.md) · [01-存储与确定性运行时](docs/SPEC/01-存储与确定性运行时.md) · [02-受控MCP网关规范](docs/SPEC/02-受控MCP网关规范.md)
- [03-资产发现与台账拓扑规范](docs/SPEC/03-资产发现与台账拓扑规范.md) · [04-基准测试与POD运维规范](docs/SPEC/04-基准测试与POD运维规范.md) · [05-交互卡片图表与RSI进化规范](docs/SPEC/05-交互卡片图表与RSI进化规范.md)
- [07-统一对象模型上下文与记忆RSI规范](docs/SPEC/07-统一对象模型上下文与记忆RSI规范.md) · [08-可用性优先与风险分级修订方案](docs/SPEC/08-可用性优先与风险分级修订方案.md) · [09-双层认知与持久运行时全流程设计](docs/SPEC/09-双层认知与持久运行时全流程设计.md) · [10-配置管理与性能调试组合模板设计Patch](docs/SPEC/10-配置管理与性能调试组合模板设计Patch.md)
- [01-ops-db完整DDL与状态迁移表](docs/IMPL/01-ops-db完整DDL与状态迁移表.md) · [02-DSH宿主精确挂载与RPC契约](docs/IMPL/02-DSH宿主精确挂载与RPC契约.md) · [03-分步实施手册与门禁清单](docs/IMPL/03-分步实施手册与门禁清单.md)
- [历史定制发行方案归档（DMG / EXE / Linux `.run` / UI V1）](docs/LEGACY_DISTRIBUTION.md)

---

## 本地开发与验证

所有命令从仓库根目录运行，不在 `third_party/deepseek-harness` 子模块内安装依赖。

```sh
git submodule update --init third_party/deepseek-harness
pnpm install --frozen-lockfile
pnpm prepare:bundle
pnpm start:web
```

`start:web` 默认在 `http://127.0.0.1:3080` 启动隔离的 `~/.dsh-cluskit` Profile（不覆盖官方 Desktop 数据）。

### 常用校验命令

- `pnpm typecheck` — 全仓 TypeScript 类型检查
- `pnpm test` — 构建插件并运行 Vitest 单元测试
- `pnpm test:e2e` — Playwright 端到端测试（需先执行 `pnpm exec playwright install chromium`）
- `pnpm build:plugin` — 构建并生成独立 `.tgz` 插件包与 `.sha256` 校验文件
- `pnpm gate` — 完整验收门禁（支持 `gate:quick` / `gate:failed` / `gate:resume`；可通过 `CLUSKIT_GATE_PARALLEL=1` 开启并行）

### 离线备份与恢复

先停止使用同一 `DSH_HOME` 的所有 DSH 进程，再执行（路径为 v3 目录包，目标目录不得已存在）：

```sh
export DSH_HOME="$HOME/.dsh-cluskit"
pnpm profile:install cluskit
pnpm exec dsh cluskit backup /path/outside-home/backup-v3
pnpm exec dsh cluskit restore /path/outside-home/backup-v3
```

恢复后系统会进入隔离态，须在设置中逐项核对宿主环境、连接、留存作业与占用后手动解除隔离；实例密钥和连接凭据不随备份包迁移。
