# DeepSeek OPS-HARNESS

产品名 **DeepSeek OPS-HARNESS**，本轮发行版本为 **`0.0.0-alpha02`**；仓库名与 Profile 仍使用 `dsh-cluskit` / `cluskit-web`，不迁移原有个人数据。

基于 **DeepSeek Harness (`dsh`)** 插件化架构重构的单用户个人运维助手，运维能力挂在原生会话中，无独立工作台。本仓库承载原 Cluskit 全部纯插件化业务实现、定制 Profile 与详细设计规范，**不修改 `deepseek-harness` 上游内核代码**，架构面向 **Desktop** 与 **Linux 服务器 Web**，本轮发行目标是 macOS Apple Silicon；不声称已验证 Windows，也不把暂缓的 Linux 发布算作通过。

## 适配基线

- **宿主版本**：[`iskylite/deepseek-harness`](https://github.com/iskylite/deepseek-harness) 锁定于 **`dsh-v0.2.3-alpha.4`**（Commit `da0d9842537f4ce472691d53ad9467eaa5a0b0a8`）
- **运行时依赖**：Node.js `24.22.3`（内置 `node:sqlite`；项目验证与打包锁定此版本）、`pnpm@11.28.5`
- **子模块位置**：`third_party/deepseek-harness`（Git Submodule，指向个人 Fork 仓以便版本锁定、本地离线调试与最终产物打包）

## 克隆与初始化

```sh
git clone --recursive https://github.com/iskylite/dsh-cluskit.git
cd dsh-cluskit
```

若已普通克隆，请拉取子模块：

```sh
git submodule update --init --recursive
```

## 架构定位与设计原则

1. **100% 纯插件化（零内核改造）**：完全复用 `dsh` 原生的 DeepSeek 官方账号登录、模型适配器（`llm-pi-ai` / `llm-deepseek-account`）、重试策略（`llm-retry`）、`tool-bash`、Creator Mode、`dsh-goal`、`dsh-schedule`、`dsh-ssh`、`dsh-action-cards` 与 `ui-slots` React 扩展体系；在 `bundle-cluskit` 中使用受控 MCP 网关替换 `mcp-manager`，并由一方插件接替默认标题生成器（仍使用宿主公开标题服务，只发送最新用户文本）。两项均不修改上游源码。
2. **双入口明确分离 + 双端同构**：移除多账号分库、三级角色与借还审批复杂度，界面形态采用 **「左侧固定个人运维助手（单一持续时间线）+ 原生普通会话」**（一期聚焦个人运维助手与右侧详情抽屉，暂不建独立运维工作台页面）：
   - **个人运维助手**：同一时间只激活一个，必要时可由操作者换绑；当前助手承接集群运维持续流程、多任务并发派发与资产状态机推进；
   - **普通会话**：100% 保持 `dsh` 原生体验，禁止触发运维任务派发；**默认不接入任何 MCP**，仅支持按会话可控勾选启用已授权只读 MCP。
   - **Desktop 模式**：复用 `dsh` Electron 壳（关窗后台保活，退出前拦截活跃任务/定时任务提醒）。
   - **Linux Web 模式**：以 `dsh --profile cluskit-web --host 127.0.0.1 --port 3080 --trusted-host <域名>` + `systemd` + Nginx/Caddy HTTPS 反代 24×7 运行。
3. **双存储分离**：`dsh` 原生追加式 JSONL Session Log 仅负责对话轨迹与上下文派生；单文件本地 SQLite WAL 业务库（`ops.db`，基于 Node 24 原生 `node:sqlite` `DatabaseSync`）作为资产台账、状态机、`Operation/Wait` 对账、物理占用锁与双覆盖报告的唯一权威存储。

## 详细设计规范（`docs/SPEC/`）

- [00-总体架构与适配基线](docs/SPEC/00-总体架构与适配基线.md) — 版本锁定策略、第三方 Submodule 管理、纯插件边界、原功能取舍与保留清单、Desktop/Linux Web 双端架构
- [01-存储与确定性运行时](docs/SPEC/01-存储与确定性运行时.md) — 双存储分离、`ops.db` 全表模型、短事务与 `TaskReasonSpec` 触发器、`Operation/Wait` 幂等对账与防重发恢复、离线备份校验
- [02-受控MCP网关规范](docs/SPEC/02-受控MCP网关规范.md) — 替换 `mcp-manager` 的源码依据、可信接入与握手、逐工具授权、`readOnlyHint` 正向证明、Schema 漂移拦截与密钥脱敏
- [03-资产发现与台账拓扑规范](docs/SPEC/03-资产发现与台账拓扑规范.md) — 周期发现与 D-09 短租约查证、三元硬件身份合并、完整资产状态机（含 D-17 整组拦截与在役交付闭环）、拓扑与健康趋势
- [04-基准测试与POD运维规范](docs/SPEC/04-基准测试与POD运维规范.md) — Cluskit2 隔离执行器、双口径预演失效规则、物理占用锁、双分母覆盖报告、POD 验收上线（`accept`/`activate`）、NHC 独立复检与故障五步
- [05-交互卡片图表与RSI进化规范](docs/SPEC/05-交互卡片图表与RSI进化规范.md) — `dsh-action-cards` 对账卡片（沿用 A2UI 卡片分类与安全语义、原生 DSH 视觉重构）、Recharts + Heatmap 性能图表规范、`ui-slots` 界面复用、工作区材料/交付与 RSI 离线评测
- [06-插件开发排期与验收矩阵](docs/SPEC/06-插件开发排期与验收矩阵.md) — 6 个插件包结构、`cordis.patch.yml` 装配模板、3 阶段（6–8 周）开发排期与完整回归验收矩阵
- [07-统一对象模型上下文与记忆RSI规范](docs/SPEC/07-统一对象模型上下文与记忆RSI规范.md) — 「轻量 UModel 骨架 + 强约束业务本体」对象体系、位置/归属/依赖/日志/故障/占用联查、`ContextManifest` 发送门禁、实体锚定持久记忆与变更漂移（`stale`）联动闭环

## 工程落地总装文档（`docs/IMPL/`，代码级单一事实源）

- [01-ops-db完整DDL与状态迁移表](docs/IMPL/01-ops-db完整DDL与状态迁移表.md) — PRAGMA 契约、6 大业务域完整可执行 SQLite DDL、`TaskReasonSpec` 触发器与合法状态跃迁矩阵
- [02-DSH宿主精确挂载与RPC契约](docs/IMPL/02-DSH宿主精确挂载与RPC契约.md) — 经 `dsh-v0.2.3-alpha.4` 源码核验的 `cordis.patch.yml`、Cordis 服务/事件、`ui-slots` 精确映射（含 `conversation.composer.bar`）、6 类 `ActionCardKind` 与全量 `TypertRemoteService` RPC/错误码清单
- [03-分步实施手册与门禁清单](docs/IMPL/03-分步实施手册与门禁清单.md) — 按严格依赖拓扑拆分的 **M1 → M12** 原子施工步、产出文件与每步必过自动化验收门禁

## 界面视觉原型（`docs/UI/`）

- [docs/UI/README.md](docs/UI/README.md) — 严格对标 `dsh web` 实测几何尺寸与原生组件（对齐原生 `TodoPanel` 折叠/展开两态、助手模型策略切换与下方策略摘要、两级会话面板、右栏 `28×28` 按钮精确尺寸、MCP 三协议配置与 Skill 四形态批量导入查看器、八态统一 Tag（筛选另含「全部」） 与全局视图跳转映射），提供 **13 张全业务闭环 SVG 原型**

### 本地开发与宿主验证（M1 起）

使用 Node 24（至少 24.22.3）和 pnpm 11.28.5。所有命令都从本仓库根目录运行，不在宿主子模块内安装依赖。首次准备：

```sh
git submodule update --init third_party/deepseek-harness
pnpm install --frozen-lockfile
pnpm prepare:bundle
pnpm start:web
```

`start:web` 只在本机回环地址 `127.0.0.1:3080` 提供原生 DSH Web 界面，输出的一次性登录 URL 不要对外分享。默认创建独立的 `~/.dsh-cluskit`，不会覆盖原 DeepSeek Harness Profile。若要直接使用 DSH CLI：

```sh
export DSH_HOME="$HOME/.dsh-cluskit"
pnpm profile:install cluskit-web
pnpm exec dsh --profile cluskit-web --host 127.0.0.1 --port 3080 --no-open
```

验证使用 `pnpm typecheck`、`pnpm test`、`pnpm test:e2e`。E2E 需要可用的 Chromium（`pnpm exec playwright install chromium`，也可通过 `CLUSKIT_CHROMIUM_EXECUTABLE` 指向本机 Chrome）。测试使用临时 DSH_HOME，使用 3080 端口时请先关闭自己的开发实例。Desktop Profile 保留官方 Electron 私有宿主；其打包与原生退出验证属于 M12，Web 测试不替代它。

### 离线备份/恢复（M3）

先停止使用同一 `DSH_HOME` 的 Web/Desktop 实例；在线锁冲突会拒绝执行，不强杀现有进程。路径是 v3 **目录包**，不是压缩文件：

```sh
export DSH_HOME="$HOME/.dsh-cluskit"
pnpm profile:install cluskit
pnpm exec dsh cluskit backup /path/outside-home/backup-v3
pnpm exec dsh cluskit restore /path/outside-home/backup-v3
```

备份目录不得已存在。恢复替换指定实例的受管会话、上传、原生附件（`attachments/v1`）、应用工作区和业务库；不会扫描其它会话 cwd，不替换宿主配置或目标的实例密钥。优先恢复到新的专用 `DSH_HOME`；若已有目标包含归档未覆盖的活跃外部作业、等待或物理占用则拒绝覆盖。跨多个受管目录使用持锁恢复日志，切换中断时普通宿主拒绝启动；重新执行离线恢复可先回滚中断的切换。

恢复后只允许按原提供方、原请求键核对在途作业。须人工核对环境、当前代际及连接后才解除隔离，放行本身不会自动恢复旧授权、启用发现计划或新派发测试。SHA-256 校验用于完整性验证，不是发布者签名；只从可信来源恢复。程序保存的实例密钥和连接凭据不随包迁移。会话及业务文件原文会保留，其中自行写入的私人资料仍应按敏感文件管理。


### 安装与启动正式包（M12）

- **macOS**：打开 `DeepSeek-OPS-HARNESS-…-adhoc.dmg`，把 **DeepSeek OPS-HARNESS.app** 拷贝至自己的应用目录。不会替换原来的 DeepSeek Harness，也不接管其 `dsh://`。启动：`open "$HOME/Applications/DeepSeek OPS-HARNESS.app"`（若复制到系统应用目录则使用 `/Applications`）。这是本地 ad-hoc 签名，不是 Apple 公证发行版。数据默认在 `~/.dsh-cluskit`；首次独立验证请使用新的 `DSH_HOME`，不要将旧版原始 DSH 数据目录作为目标。
- **Linux Web（本轮按用户决定延期，尚未签发 Linux 安装包）**：以下为保留的部署设计；恢复 Linux 验收并发布后，选择与 Linux CPU 架构匹配的 `.run`，先 `sh ./包名.run --verify`，再 `sh ./包名.run --extract-to /绝对路径/未存在的发行目录`。验证外部发布 SHA-256 与包内校验不是同一件事。不会自动写防火墙、代理、服务或旧数据。服务账户、TLS、反代与 `current` 安装说明见 [Linux 部署](packages/bundle-cluskit/deploy/linux/README.md)；完成一次安装后的启动命令为 `sudo systemctl start cluskit-web.service`。运行要求 Node ≥24.22.3 的 24.x，发行包携带应用依赖及静态资源，启动不需要 pnpm 或下载依赖。
- **本地 Web 开发**仍用 `pnpm start:web`，界面的产品显示名相同；它不是 Linux 原生系统服务或桌面包的替代验收。
- 双端均不自动启用原生会话重放插件。离线备份/恢复涉及服务停机；未验证可独立存活的维护助手时使用 M11 手工停机与离线命令，绝不由运行中的服务自我终止。

### 一键打包 macOS 桌面版

在 macOS（Apple Silicon 或 Intel）的干净产品工作树使用 **Node `24.22.3`**。输出目录必须是仓库外不存在的绝对路径。默认生成 ad-hoc 签名 DMG、做隔离检查，**不安装**。

```sh
# 查看完整计划，不构建或创建目录；去掉 --dry-run 执行全量打包
pnpm release:desktop --output "$HOME/Downloads/ops-harness-0.0.0-alpha02" --dry-run

# 复用仓外已构建的锁定上游，不重新构建 Electron 宿主
pnpm release:desktop --upstream-built "$HOME/build/dsh-pinned" --output "$HOME/Downloads/ops-harness-reuse"

# 快速重打：仅替换同一产品版本的签名派生 App 的六个一方插件与 release.json，只输出 DMG
pnpm release:desktop --upstream-built "$HOME/build/dsh-pinned" --repack "$HOME/Applications/DeepSeek OPS-HARNESS.app" --output "$HOME/Downloads/ops-harness-repack"
```

未指定 `--upstream-built` 时，默认在 `~/Library/Caches/DeepSeek-OPS-HARNESS-upstream/` 下按上游提交及架构准备或复用构建，可用 `--upstream-cache /绝对路径` 自定义缓存根。首次冷构建需要完整 Node 24.22.3 发行版（含 `include/node/node_api.h`），或者改用已经构建好的 `--upstream-built`。仓内 `third_party/deepseek-harness` 只能作为只读来源，不能作为已构建目录。`--offline` 只约束发布 kit 的依赖安装，已有缓存不完整时会失败；`--target directory` 不支持 `--repack`。只有 `--install` 才会向 `~/Applications` 安装，目标已存在就拒绝覆盖；需要实装后验证原生退出，再显式加 `--approve-isolated-quit`。其余选项见 `pnpm release:desktop --help`。

正式通过后，输出目录包含签名 App、DMG、SHA-256 旁车、`release-receipt.json` 和 `desktop-check.log`。DMG、封缄清单、Electron 和签名 App 的 `CluskitReleaseVersion` 保留完整的 `0.0.0-alpha02`；Apple 数字段分别为 `CFBundleShortVersionString=0.0.0`、`CFBundleVersion=2`。Mac 原生「关于」使用产品名和包内虎鲸图标；退出对话的原宿主文案及归属信息保留。宿主和上游依赖仍固定在 `0.2.3-alpha.4`。

**维护者发行流程。** 在干净产品工作树准备 Node 24.22.3 与 pnpm 11.28.5，`pnpm install --frozen-lockfile` 后运行 `node scripts/stage-release.mjs kit /绝对路径/全新kit`。仅导出发布清单允许的六插件、Bundle、Profile 和锁文件；不带工作区、子模块、账户、会话或密钥。把 kit 移至目标操作系统/架构后，在它的根目录执行：

```sh
pnpm install --prod --frozen-lockfile
node scripts/stage-release.mjs seal
```

构建需要访问依赖仓库或具有相应目标架构的完整 pnpm 缓存；可以显式加 `--offline` 使用缓存。不可将 Mac 的 node_modules 复制为 Linux 版本。包构建走项目内 `scripts/m12-linux-package.mjs <Linux已封装目录> <输出目录>` 或 `scripts/m12-desktop-package.mjs <同一提交的已构建宿主副本> <macOS已封装目录> <输出目录>`。后者使用锁定的 alpha.4 源码、Electron 原生壳及正式资源，既不是开发服务器快捷方式，也不使用本机安装的旧 alpha.2。验证/限制与 G1–G7 逐项索引见 [M12 验收索引](docs/verification/m12-gates.md)。
