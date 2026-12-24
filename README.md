# DeepSeek OPS-HARNESS

产品名 **DeepSeek OPS-HARNESS**，本轮发行版本为 **`0.0.8`**；仓库名与 Profile 仍使用 `dsh-cluskit` / `cluskit-web`，不迁移原有个人数据。

基于 **DeepSeek Harness (`dsh`)** 插件化架构重构的单用户个人运维助手，从侧栏「运维助手」统一进入，以任务为单位管理工作，无独立工作台。本仓库承载原 Cluskit 全部纯插件化业务实现、定制 Profile 与详细设计规范，**不修改 `deepseek-harness` 上游内核代码**，架构面向 **Desktop** 与 **Linux 服务器 Web**，分别提供 macOS Apple Silicon DMG 和 Linux Web 自解压包的构建脚本。

## 在官方 DeepSeek Harness 中安装插件

本分支的独立插件适配 **`^0.3.0-rc.1`**（兼容 **0.3.0-rc.1** 与 **0.3.0-rc.2**）。安装依赖后执行 `pnpm build:plugin`，将构建命令输出的 `.tgz` 绝对路径粘贴到官方 App 的插件安装框。安装时需要访问 npm 以获取第三方依赖。**安装或更新后请完全退出并重新打开 DSH。** 在「设置 → Cluskit 运维」底部可查看本次启动时的版本、构建号和内容摘要。覆盖安装后若检测到磁盘版本变化，页面顶部会提示重启。首次从没有版本检测功能的旧包升级时，请主动重启。

文件名采用 `dsh-cluskit-<版本>-<提交次数>.<UTC日期>+git<12位提交号>.noarch.tgz`。工作区有未提交改动时使用 `+workspace<12位打包内容摘要>`，同时生成同名 `.sha256` 校验文件。

发布时将构建好的 `.tgz` 作为 GitHub Release 附件上传，使用附件的直接下载地址。示例格式为 `https://github.com/iskylite/dsh-cluskit/releases/download/<tag>/<插件文件名>.tgz`。仓库首页和分支浏览页不能代替该附件。

独立插件仅通过 [plugin.patch.yml](packages/bundle-cluskit/plugin.patch.yml) 新增六个插件（以 `cluskit-mcp-manager` 并存挂载），保留 DSH 名称、Logo、原生输入、MCP、标题和插件清单设置。仅点击侧栏「运维助手」时打开独立面板，助手不切换原生主会话，也不创建或挂接 DSH 工作区。旧版已有分组和历史会话保留。卸载插件会移除装配，保留个人运维数据。

运维助手可以使用官方账号、API Key 和已配置的 Pi AI 模型。安装后在助手模型策略中分别选择路由模型（快速意图分拣与派发）和执行模型（并发流式自由对话回复与任务执行）。官方插件清单保持原有设置，受保护的运维请求排除私有会话日志。普通会话仍由 DSH 处理。

数据库第 37 版为 `rsi_transport_proofs` 增加了 `measurement_scope`。独立插件的 `native-base` 表示官方合并扩展字段前的 Messages 请求，`dsh-envelope` 表示交给 Pi AI 的业务请求。SHA-256 和字节数只对应标明的范围，不能据此推断最终 HTTP 内容或远端接收状态。历史记录标为 `legacy`，原定制版校验的原生请求标为 `native-body`。独立插件在原生模型的上下文字节预算中为官方扩展预留 32 KiB，这个预留值不计入实测字节数。

下文涉及替换 MCP、标题、定制品牌和安装包的说明仅适用于原定制发行方案。

## 适配基线

- **宿主版本**：[`deepseek-ai/deepseek-harness`](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.3.0-rc.2) 锁定于 **`dsh-v0.3.0-rc.2`**（Commit `3c8592f5417a5cb74e52832ac656260f3a3b58ee`，独立插件包同时兼容 `^0.3.0-rc.1`）
- **运行时依赖**：Node.js `24.22.3`（内置 `node:sqlite`；项目验证与打包锁定此版本）、`pnpm@11.28.5`
- **子模块位置**：`third_party/deepseek-harness`（Git Submodule，指向官方仓库以便版本锁定、本地离线调试与最终产物打包）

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
   - **个人运维助手**：同一时间只激活一个，每个助手只有一个消息入口。可同时推进多项运维任务，从任务清单查看详情，无需新建或切换会话。必要时由操作者换绑展示，任务归属不变；
   - **普通会话**：100% 保持 `dsh` 原生体验，禁止触发运维任务派发；**默认不接入任何 MCP**，仅支持按会话可控勾选启用已授权只读 MCP。
   - **Desktop 模式**：复用 `dsh` Electron 壳（关窗后台保活，退出前拦截活跃任务/定时任务提醒）。
   - **Linux Web 模式**：以 `dsh --profile cluskit-web --host 127.0.0.1 --port 3080 --trusted-host <域名>` + `systemd` + Nginx/Caddy HTTPS 反代 24×7 运行。
3. **双存储分离**：`dsh` 原生追加式 JSONL Session Log 仅负责对话轨迹与上下文派生；单文件本地 SQLite WAL 业务库（`ops.db`，基于 Node 24 原生 `node:sqlite` `DatabaseSync`）作为资产台账、状态机、`Operation/Wait` 对账、物理占用锁与双覆盖报告的唯一权威存储。

## 完整设计入口

[个人运维助手完整设计（v1.1）](docs/个人运维助手-完整设计.md) 是目标架构与实施验收的统一入口，独立覆盖纯 Embedded 拓扑、DSH `0.3.0-rc.2` 独立插件装配、方案 3 并发认知、Patch 10 配置/性能组合模板、`relay/` 本地 AI 转发边界、运维全流程、恢复、权限和 Skill 人工签发；[官方原文与 Demo 源码映射](docs/verification/superagent-source-map.md) 记录研究依据。设计定义目标行为，不代表当前实现全部完成。下列分项规范和审查记录保留历史依据，冲突以完整设计 v1.1 为准。

当前工作区为 **schema 45**，已定型为**单进程纯 Embedded 唯一标准拓扑**（放弃 Split Daemon），接通持久受理、内部有界快速分拣 Router（按 `lane_key` 并发）、独立无工具并发 Chat Worker 池（`kind="chat"`）、按任务/线程并发流式输出、独立只读任务 Worker、问题/等待、明确验收、时间线投影以及 Patch 10 配置基线与调试组合模板（含 `pending_identity`、`directMonitorLatest`、差异豁免与自动材料注入，已移除输入框手动「并行对话」按钮与「直接补充材料」复选框）。当前 B04 配置门禁显式限定为「只读预演 + 人工外部执行后复核」（不自动向设备写入）；B02 周期发现定时器、B11 经验模板化与可执行 Skill 隔离验证及 205 实机 T49/T50 仍在后续阶段。[实施进度与剩余项](docs/verification/assistant-implementation-progress.md)、[205 / magpie 接入验收](docs/verification/assistant-live-acceptance.md) 与[三模型任务运行时验收](docs/verification/assistant-runtime-live.md) 记录了实际通过的公共入口、恢复检查和未完成边界。

新助手的路由（Router）和执行（Worker）模型初始均为空，不继承普通会话的默认模型。请在助手模型策略中手动选择并保存（智能路由模式下自由对话优先使用执行模型，未单独配置执行模型时回退到路由模型）。保存后，助手才可能开始处理此前因未选模型而等待的消息。

## 详细设计规范（`docs/SPEC/`）

- [00-总体架构与适配基线](docs/SPEC/00-总体架构与适配基线.md) — 版本锁定策略、第三方 Submodule 管理、纯插件边界、原功能取舍与保留清单、Desktop/Linux Web 双端架构
- [01-存储与确定性运行时](docs/SPEC/01-存储与确定性运行时.md) — 双存储分离、`ops.db` 全表模型、短事务与 `TaskReasonSpec` 触发器、`Operation/Wait` 幂等对账与防重发恢复、离线备份校验
- [02-受控MCP网关规范](docs/SPEC/02-受控MCP网关规范.md) — 替换 `mcp-manager` 的源码依据、可信接入与握手、逐工具授权、`readOnlyHint` 正向证明、Schema 漂移拦截与密钥脱敏
- [03-资产发现与台账拓扑规范](docs/SPEC/03-资产发现与台账拓扑规范.md) — 周期发现与 D-09 短租约查证、三元硬件身份合并、完整资产状态机（含 D-17 整组拦截与在役交付闭环）、拓扑与健康趋势
- [04-基准测试与POD运维规范](docs/SPEC/04-基准测试与POD运维规范.md) — Cluskit2 隔离执行器、双口径预演失效规则、物理占用锁、双分母覆盖报告、POD 验收上线（`accept`/`activate`）、NHC 独立复检与故障五步
- [05-交互卡片图表与RSI进化规范](docs/SPEC/05-交互卡片图表与RSI进化规范.md) — `dsh-action-cards` 对账卡片（沿用 A2UI 卡片分类与安全语义、原生 DSH 视觉重构）、Recharts + Heatmap 性能图表规范、`ui-slots` 界面复用、工作区材料/交付与 RSI 离线评测
- [06-插件开发排期与验收矩阵](docs/SPEC/06-插件开发排期与验收矩阵.md) — 6 个插件包结构、`cordis.patch.yml` 装配模板、3 阶段（6–8 周）开发排期与完整回归验收矩阵
- [07-统一对象模型上下文与记忆RSI规范](docs/SPEC/07-统一对象模型上下文与记忆RSI规范.md) — 「轻量 UModel 骨架 + 强约束业务本体」对象体系、位置/归属/依赖/日志/故障/占用联查、`ContextManifest` 发送门禁、实体锚定持久记忆与变更漂移（`stale`）联动闭环
- [09-双层认知与持久运行时全流程设计](docs/SPEC/09-双层认知与持久运行时全流程设计.md) — 修订设计（尚未实现）：有界 Router、运行时直接派发、独立任务 Worker、运维主线与异常支线、Skill 人工签发；[源码核对依据](docs/verification/architecture-flow-audit.md)。
- [领域专家能力扩展指南（MCP + Skill + 归域治理）](docs/领域专家能力扩展指南.md) — 面向外部协作者：如何通过接入 MCP Server、归域授权与领域 `SKILL.md` 零代码构建可插拔的领域专家能力，以及源码级深度扩展与未来 Expert Pack 演进方案。

## 工程落地总装文档（`docs/IMPL/`，代码级单一事实源）

- [01-ops-db完整DDL与状态迁移表](docs/IMPL/01-ops-db完整DDL与状态迁移表.md) — PRAGMA 契约、6 大业务域完整可执行 SQLite DDL、`TaskReasonSpec` 触发器与合法状态跃迁矩阵
- [02-DSH宿主精确挂载与RPC契约](docs/IMPL/02-DSH宿主精确挂载与RPC契约.md) — 经 `dsh-v0.2.3-alpha.4` 源码核验的 `cordis.patch.yml`、Cordis 服务/事件、`ui-slots` 精确映射（含 `conversation.composer.bar`）、6 类 `ActionCardKind` 与全量 `TypertRemoteService` RPC/错误码清单
- [03-分步实施手册与门禁清单](docs/IMPL/03-分步实施手册与门禁清单.md) — 按严格依赖拓扑拆分的 **M1 → M12** 原子施工步、产出文件与每步必过自动化验收门禁

## 界面视觉原型（`docs/UI/`）

- [docs/UI/README.md](docs/UI/README.md) — 严格对标 `dsh web` 实测几何尺寸与原生组件（对齐原生 `TodoPanel` 折叠/展开两态、助手模型策略切换与下方策略摘要、两级任务面板、右栏 `28×28` 按钮精确尺寸、MCP 三协议配置与 Skill 四形态批量导入查看器、八态统一 Tag（筛选另含「全部」） 与全局视图跳转映射），提供 **26 张全业务闭环 SVG 原型**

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

运行 `pnpm gate` 做完整验收。类型检查与插件构建并行，单测和浏览器测试共用一次构建。可用 `CLUSKIT_GATE_PARALLEL=1 pnpm gate` 让两套测试同时跑，默认最多分配 3 个浏览器 worker，给单测保留其余核心中的一部分。可用 `CLUSKIT_E2E_WORKERS` 调整浏览器并发数。

- `pnpm gate:quick` 做增量类型检查和 Vitest 根据相对 HEAD 的改动选出的单测。动态依赖可能漏选，验收仍用全量。
- `pnpm gate:failed` 复查最近全量或续跑失败的阶段，优先跑失败的单测文件和浏览器用例，保留原门禁结果。
- `pnpm gate:resume` 复用已通过阶段。源码、锁文件或并发设置等输入变化后重新全跑。并行运行后续跑请沿用相同环境变量。切换浏览器版本或本地依赖环境后用 `pnpm gate`。阶段耗时和结果保存在 `node_modules/.cache/cluskit-gate/state.json`。

也可单独运行 `pnpm typecheck`、`pnpm test`、`pnpm test:e2e`。E2E 需要可用的 Chromium（`pnpm exec playwright install chromium`，也可通过 `CLUSKIT_CHROMIUM_EXECUTABLE` 指向本机 Chrome）。测试使用临时 DSH_HOME，使用 3080 端口时请先关闭自己的开发实例。Desktop Profile 保留官方 Electron 私有宿主；其打包与原生退出验证属于 M12，Web 测试不替代它。

### 离线备份/恢复（M3）

先正常停止使用同一 `DSH_HOME` 的 Web/Desktop 实例、独立守护进程及其他写入进程；在线锁冲突会拒绝执行，不强杀现有进程。路径是 v3 **目录包**，不是压缩文件：

```sh
export DSH_HOME="$HOME/.dsh-cluskit"
pnpm profile:install cluskit
pnpm exec dsh cluskit backup /path/outside-home/backup-v3
pnpm exec dsh cluskit restore /path/outside-home/backup-v3
```

备份目录不得已存在。恢复替换指定实例的受管会话、上传、原生附件（`attachments/v1`）、应用工作区和业务库；不会扫描其它会话 cwd，不替换宿主配置或目标的实例密钥。新 `DSH_HOME` 仅用于隔离核查，不支持据此跨机接管。要解除隔离，须在同机原实例用匹配的最新有效备份原位恢复，由恢复程序同时持有存储与认知运行时两把排他锁，验证原库和锁文件身份并生成原位凭据。若已有目标包含归档未覆盖的活跃外部作业、等待或物理占用则拒绝覆盖。跨多个受管目录使用持锁恢复日志，切换中断时普通宿主拒绝启动；重新执行离线恢复可先回滚中断的切换。

恢复后进入隔离，在途作业只按原提供方、原请求键核对，不换键重发。所有者须在设置中逐项确认宿主环境与连接、留存作业与等待及占用，并填写核对说明。系统随两项确认和说明提交当前代际与核对摘要，放行前重新校验这五项及原位凭据；记录变化须重新核对。解除隔离不证明远端退出，不关闭等待或释放物理占用，也不会自动恢复旧授权、启用发现计划或新派发测试。SHA-256 校验用于完整性验证，不是发布者签名；只从可信来源恢复。程序保存的实例密钥和连接凭据不随包迁移。会话及业务文件原文会保留，其中自行写入的私人资料仍应按敏感文件管理。


### 发行状态（M12）

- **macOS：正式发布阻塞。** 目前缺少[普通输入接管、最终序列化请求逐次否决、独立 Profile 交接](docs/verification/assistant-native-host-contract.md)三项公开能力。本机验收包使用私有适配，不能作为正式发行版。体积对照件禁止安装、启动或分发。
- **Linux Web** 使用与服务器架构匹配的 `.run`。在包所在目录执行以下命令，示例假设只有一份包，目标目录尚不存在。包内含 Node 和应用依赖，解压不会改动系统服务。以普通用户启动，浏览器使用终端打印的私有登录链接。远程访问及 systemd、HTTPS 配置见 [Linux 部署](packages/bundle-cluskit/deploy/linux/README.md)。

  ```sh
  sha256sum -c ./*.run.sha256
  sh ./*.run --verify
  sh ./*.run --extract-to "$HOME/cluskit-web"
  "$HOME/cluskit-web/deploy/linux/start-web.sh"
  ```

- **本地 Web 开发**仍用 `pnpm start:web`，界面的产品显示名相同；它不是 Linux 原生系统服务或桌面包的替代验收。
- 双端均不自动启用原生会话重放插件。离线备份/恢复涉及服务停机；未验证可独立存活的维护助手时使用 M11 手工停机与离线命令，绝不由运行中的服务自我终止。

### macOS 桌面构建

在干净的 macOS 工作树使用 Node `24.22.3` 和 pnpm `11.28.5`。离线构建需要与锁定提交和架构匹配的仓外预构建宿主，以及完整的依赖缓存；缓存不全会失败。`third_party/deepseek-harness` 只读。

含运维助手的本机验收包使用 `./build-dmg.sh --offline --local-check`。脚本重建插件，验证依赖和上游清单，仅在临时构建副本中装入会话输入适配和同版本原生品牌组件（鲸鱼图标与 deepseek HARNESS 字标），再核对清单其余条目。签名后从 DMG 复制到临时目录，隔离验证助手、任务面板、关闭窗口、退出提醒和协议归属。验收通过才输出 `*-adhoc-local.dmg`、摘要与 `local-check-receipt.json`。不支持跳过检查、安装或重打。该验证未覆盖模型实际发送前的逐次否决。

Next 的 macOS 侧栏沿用原生鲸鱼和 HARNESS 字标，右侧拼接曙光红 NEXT。应用图标使用 `packages/bundle-cluskit/assets/next-icon-macos.svg`，修改后运行 `node scripts/render-next-icon.mjs` 更新 1024 像素 PNG。

仅比较体积和签名时运行

```sh
./build-dmg.sh --offline --comparison-only
```

对照构建必须显式指定 `--comparison-only`。`--install`、`--repack`、`--check` 和 `--approve-isolated-quit` 均不可用。`--fast` 和 `--no-check` 不解除限制。

默认输出到 `dist/`，不覆盖已有文件。以 arm64 对照件为例：

- `DeepSeek-Harness-Next-0.2.3-alpha.4+cluskit.0.0.8-arm64-adhoc-comparison-only.dmg` 及其 `.sha256` 旁车。
- `comparison-only-receipt.json` 标明 `comparisonOnly: true`、`qualified: false` 和阻塞原因。构建成功不等于正式验收通过。

macOS 对照件为 **DeepSeek Harness Next.app**（`com.iskylite.dshcluskit.next`），与原版及旧私有包区分。卷名为 `DeepSeek Harness Next - Do not install`。对照件仍禁止安装和运行。保留上游界面、图标和版本（`CFBundleShortVersionString=0.2.3-alpha.4`）。私有版本为 `CluskitReleaseVersion=0.0.8`，组合包版本为 `CluskitPackageVersion=0.2.3-alpha.4+cluskit.0.0.8`，构建号独立为 `CFBundleVersion=10`。

Next 使用本仓库的独立 Electron 入口，先将数据、Agents、Electron 配置与日志定位到 `~/.dsh-cluskit-next/`，再加载原版 `lib/main.js`。入口不沿用外部 `DSH_HOME` 或 `DSH_AGENTS_HOME`，在 Next 进程内拦截 `dsh://` 注册，并隐藏管理全局 `dsh` 命令的菜单。打包时校验入口、上游主文件、应用标识及更新配置。这些措施不代表上游已经提供正式的独立 Profile 接口。

更新上游时保留本仓库的入口和打包配置，同步版本、提交及校验摘要，复核上游对目录、协议、命令菜单和更新服务的处理。运行 `pnpm exec vitest run tests/next-desktop-isolation.test.ts tests/m12-release-desktop.test.ts tests/m12-desktop-closure.test.ts` 并重新构建对照件。正式发布前仍须在独立测试账户验证双开、升级、卸载和官方协议归属。

### Windows x64 桌面测试包

在 Windows x64 的项目根目录运行 `.\build-exe.ps1`，生成内置 Node 服务和运维助手的 Electron 窗口及 NSIS 安装包。需要已初始化的上游子模块或完整 Windows 构建源码包。详见 [Windows 构建与限制](scripts/windows/README.md)。

### Linux Web 打包

构建机使用 Node 24.22.3 官方二进制发行版和 pnpm 11.28.5，准备 Python 3、make、C++ 编译器供原生依赖使用。如果 Node 许可证不在安装前缀下的 `LICENSE`，用 `NODE_LICENSE` 指定其路径。在已初始化上游子模块的源码目录执行 `pnpm install --frozen-lockfile`。

- 在目标架构的 Linux 服务器上直接运行 `./build-web-run.sh`。
- 从 Mac 跨机打包时，先运行 `./build-web-run.sh --prepare /tmp/cluskit-web-build`，把这个新目录复制到 Linux 服务器或容器，在该目录执行 `./build-web-run.sh`。准备阶段仅导出插件、运行配置、锁文件和打包脚本。生产依赖安装、封装和打包均在 Linux 完成。

默认输出到构建目录的 `dist/`，包含 `.run` 和 `.run.sha256`。已有同名包时用 `--out-dir 新目录`。目标架构依赖缓存完整时可用 `--offline`。完整系统服务与反代验收范围见 [M12 验收索引](docs/verification/m12-gates.md)。
