# 10 — 配置管理与性能调试组合模板及双区交互设计 Patch（对齐 Cluskit2-MCP 终版）

> **适用范围**：`docs/SPEC/03`、`04`、`05`、`07`、`08`、`09` 与 `docs/UI/` 架构增量修订。  
> **底层真实能力基准**：本 Patch 已直接核对真实 [`Cluskit2-MCP`](file:///Users/iskylite/Mine/02-Code/00-Codes/Cluskit2-MCP/internal/domain/configmgt/doc.go) 源码与官方基线 YAML（[`bmc.yaml`](file:///Users/iskylite/Mine/02-Code/00-Codes/Cluskit2-MCP/etc/baselines/bmc.yaml)、[`base.yaml`](file:///Users/iskylite/Mine/02-Code/00-Codes/Cluskit2-MCP/etc/baselines/base.yaml)、[`global.yaml`](file:///Users/iskylite/Mine/02-Code/00-Codes/Cluskit2-MCP/etc/baselines/global.yaml)、[`shortcuts.go`](file:///Users/iskylite/Mine/02-Code/00-Codes/Cluskit2-MCP/internal/domain/configmgt/shortcuts.go)），所有配置域、仅检查/支持更新属性、重启后置动作均严格以 `Cluskit2-MCP` 为准。

---

## 一、本 Patch 明确包含的 SVG 效果图清单

### A. 新增/更新 SVG 效果图（5 张，均通过 XML 校验并对齐实机尺寸）

| 编号 | 文件路径 | 核心展现与新增内容 | 对应条款 |
| :--- | :--- | :--- | :--- |
| **`27`** | [docs/UI/27-assistant-intake-and-sync-cards.svg](../UI/27-assistant-intake-and-sync-cards.svg) | **中间消息区交互闭环与双同步**<br>1. 模板选单、`查看/编辑` 与 `+ 从节点采集建模板`；批量混合目标/D-17 物理锁预检卡；明确标注部分变更需 `REBOOT` 重启<br>2. **移除迷惑性的「直接补充材料」手动勾选框**：`@任务` 带附件或补充日志时，宿主自动写入受控 `materials` 并注入上下文<br>3. 「发现设备纳管确认卡」双出口（`待调试[不自动跑]` vs `免调试直入在役监控` vs `待补齐身份`）<br>4. 差异豁免进入压测 / 预演更新 / 转故障单操作；历史卡片锁定与底部新结论卡双同步 | §二–§七 |
| **`28`** | [docs/UI/28-rightbar-unified-known-and-general.svg](../UI/28-rightbar-unified-known-and-general.svg) | **右侧栏统一 `.cluskit-dock-box` 构型与双路视图**<br>1. 左图：**已知专精任务 · 配置与性能调试视图**（按 `Cluskit2-MCP` 真实对象渲染 `bmc_snmptrap_notification`、`bmc_ntp_service`、`BMC/BIOS`、`os_kernel_version` 等对照，区分模板期望 vs 最近实测缓存，保留右侧固化操作按钮）<br>2. 右图：**未知/通用任务 3-Tab 视图**（`概览与进展 / 产出与报告 / 审计与回执`，标明“UModel 缓存读 vs 现场 MCP 实时读”） | §八 |
| **`29`** | [docs/UI/29-settings-templates-and-baselines.svg](../UI/29-settings-templates-and-baselines.svg) | **设置 → Cluskit 运维 → 「基线与组合模板」可编辑完整视图**<br>1. 左栏：配置基线清单 + 组合模板清单（均含 **`编辑` / `新版本` / `设默认` / `+ 新建`**）<br>2. 右栏：**实时编辑器**（对齐 `bmc.yaml` / `base.yaml` / `global.yaml` 全项，标明 `仅检查` vs `支持更新` 与 `REBOOT` 提示）<br>3. **标杆采集与历史回填**：支持「自动推荐或指定节点只读采集配置填充基线」+「从历史达标实测或环境预设导入填充性能基准」 | §三、§四 |
| **`30`** | [docs/UI/30-rightbar-asset-template-binding.svg](../UI/30-rightbar-asset-template-binding.svg) | **右侧栏「资产台账与拓扑」与节点详情补全**<br>1. 左图：脱钩 `事项 #taskId` 假头部、迁入全局《集群健康趋势》<br>2. 右图（`节点详情`）：补齐**带内 IP + 带外 BMC IP**、加入 **`作为标杆采集生成基线`** / **`显式发起配置调试`** / **`配置健康监控规则`** / **`免调试直入在役监控`**；模板多项采用 **KPI + 差异域置顶展开 + 一致域默认折叠 + 全屏 18 项对比** | §二–§四 |
| **`31`** | [docs/UI/31-baseline-seeding-flow.svg](../UI/31-baseline-seeding-flow.svg) | **基线与模板“采集回填”双入口交互闭环**<br>1. 左图：**中间消息区直接发任务回填**——用户描述标杆要求 → Step 1 推荐节点/指定节点与采集域、裕度确认卡 → Step 2 只读 `gather` 完成后出「回填草案审校与发布卡」（勾选保留项、可见通道失败告警、存草稿去精修 / 确认发布并引导绑定 POD）<br>2. 右图：**设置页编辑器内向导 3 步交互**（选样本源与范围/历史批次 → 与当前草稿差异对比勾选覆盖 → 写入草稿微调发布，绝非盲目一按覆写） | §三 |

### B. 联动修订的既有 SVG 映射
- [01](../UI/01-assistant-main-and-task-dock.svg)：移除左栏 `引用任务` 下拉，并移除 `直接补充材料` 手工复选框（改为 `@` + 附件自动绑定注入）。
- [02](../UI/02-action-cards-complete.svg)、[18](../UI/18-assistant-a2ui-resize.svg)、[19](../UI/19-assistant-a2ui-receipt.svg)：`发现候选复核` 更名 **`发现设备纳管确认`**；取消右栏 `卡片复核` 隐藏中间卡片逻辑；展示 `待调试 / 在役监控 / 待补齐身份` 落库状态；去掉误混写的配置只读来源报错。
- [03](../UI/03-rightbar-overview-and-incident.svg)、[05](../UI/05-rightbar-coverage-and-assets.svg)、[11](../UI/11-rightbar-topology-and-benchmark-revise.svg)：清理重复摘要/按钮/右栏表单；`Trends` 迁入全局资产页；资产页去掉伪 `taskId` 页眉、补齐 IP、移除三元组完备节点的 `待复核` 中间态。

---

## 二、真实对齐 Cluskit2-MCP 的配置管理与固件边界

彻底移除 OS 镜像部署与不存在的带外虚构项（**剔除**原误写的“告警/电源策略”“BMC 管理口/串口”），完全对齐 `Cluskit2-MCP/internal/domain/configmgt` 的真实能力与 YAML 基线：

| 领域 | `Cluskit2-MCP` 真实对象/配置组 | 具体枚举实例 | 实际读写能力（来自 `getter` / `setter` 定义） | 变更后置动作与约束 |
| :--- | :--- | :--- | :--- | :--- |
| **带外基础配置** | **`BMCConfig` · `bmc_snmptrap_notification`** | `ServiceEnabled`、`TrapVersion`(V1/V2/V3)、`CommunityName`、`TrapV3User`、`AlarmSeverity`、`TrapServer`(IP:Port) | **`updatable`（检查 + 支持更新）** | 通过 Redfish 对账（`reconcileService`），更新 SNMPTrap 需审批（`postaction: NONE`） |
| **带外基础配置** | **`BMCConfig` · `bmc_ntp_service`** | `ServiceEnabled`、`PreferredNtpServer`、`AlternateNtpServer`、`ExtraNtpServer`、`PollIntervalSec` | **`updatable`（检查 + 支持更新）** | 同上（`postaction: NONE`） |
| **交换机带外** | **`ESWConfig` · `esw_snmptrap_notification`** | `{TrapServerAddress} {TrapServerPort} {CommunityName}` | **`updatable`（检查 + 支持更新）** | 交换机 SNMPTrap 配置对账（可选纳入交换机模板） |
| **带外/硬件固件** | **`BMCFirmware` + `shca`** | 默认支持 **`bmc`**、**`bios`**；可扩展 **`x40_dcuvbios_fw_version`**、**`shca`（IB 网卡 `hca` / 交换机 `sw`）** | **`updatable`（检查 + 支持更新）** | 固件升级写入后多需节点整机或交换机重启（**`REBOOT` 门禁**） |
| **带内硬件与版本** | **`cpu_memory`、`os`、只读链路与频点** | `cpu_cores_num`、`cpu_model`、`cpu_threads_num`、`memory_dimm_size`、`os_version`、`os_kernel_version`、`ib_openibd_status`、`ib_hca_pcie_lnk_speed/width`、`hydcu_sclk/mclk/pclk/perf_level` | **`check_only`（仅有 `getter`，只读检查）** | 无法由工具改写；不达标时供用户中止或显式签字豁免继续压测 |
| **带内系统与内核** | **`basic_param`、`kernel`、快捷服务** | `selinux_status`、`default_target`、`time_zone`、`tuned_active_profile`、`ulimits`、`disabled_service_list`、`sysctl_config`、`kernel_numa_balancing`、`service_chronyd`、`service_nfs` | **`updatable`（`getter` + `setter`）** | `selinux_status` 变更标记 **`postaction: REBOOT`**，需走预演与重启恢复校验 |
| **带内驱动与微码** | **`ib`、`dcu` 驱动及卡内微码** | `ib_driver_version`、`ib_hca_fw_version`、`hydcu_driver_version`、`hydcu_vbios_version`、`hydcu_hysw_version`、`hydcu_boost_profile` | **`updatable`（部分带 `postaction: REBOOT`）** | 驱动/VBIOS/HYSW 更新标记 **`postaction: REBOOT`**；`hydcu_boost_profile` 实时生效 |

> **不做自由自定义**：所有可配字段严格限定在上述 `Cluskit2-MCP` 声明的对象与固定枚举内，不开放自由 Shell/YAML 任意脚本拼接。

---

## 三、双入口交互式「采集回填」设计（支持消息区发任务 + 设置页 3 步向导，绝非盲目一键覆盖）

对应 **`29` / `30` / `31` 号 SVG**：将“从标杆节点采配置、从历史实测取基准”设计为 **双入口 + 三步受控审校**，避免手工抄录的同时确保安全可控：

1. **入口 1：中间消息区直接发起回填任务（[31](file:///Users/iskylite/Mine/02-Code/00-Codes/dsh-cluskit/docs/UI/31-baseline-seeding-flow.svg) 号图左栏）**
   - 用户可直接对助手说：*“帮我找一台健康的 DCU 节点采集带内带外配置，并结合它最近达标压测生成一套标准组合模板”* 或指定某台节点；
   - **Step 1（立项前选源与范围确认卡）**：尚未建任务时，助手按“健康在役 + 三元组完整 + 含合格基准证据”给出**推荐标杆节点候选**（也可切换指定其他节点），让用户勾选要采集的域（带外配置/固件、带内配置、历史基准及安全裕度系数如 `95%`）；
   - **Step 2（执行只读 `gather` → 回填草案审校与发布卡）**：采回真实数据后，在消息区呈递可勾选审校卡片——**显式提示异常/空值项**（如某节点未配 `TrapServer` 则默认不勾选），用户可逐条勾选保留、点击 `存草稿并去设置精修 ›`，或直接点 `确认生成基线与组合模板 v1`；发布成功后卡片定格回执，并顺势引导是否立即绑定到指定 POD/节点。
2. **入口 2：设置页编辑器内的 3 步「采集回填向导」（[29](file:///Users/iskylite/Mine/02-Code/00-Codes/dsh-cluskit/docs/UI/29-settings-templates-and-baselines.svg) + [31](file:///Users/iskylite/Mine/02-Code/00-Codes/dsh-cluskit/docs/UI/31-baseline-seeding-flow.svg) 号图右栏）**
   - 点击 `从节点采集回填向导…` 或 `导入历史实测/预设向导…` 后分 3 步交互：
     - **Step 1（选源与范围）**：选择指定节点或自动推荐健康节点 + 勾选带外/带内采集域；性能基准可选择某台节点/POD 某次历史合格作业（指定 `100% / 95% / 90%` 安全裕度）或 `share/environment/hpc.efficiency.yaml`；
     - **Step 2（与现有草稿差异对比与勾选）**：绝不静默覆盖用户已手填的内容！列表逐行并排显示 **`当前草稿原值 → 本次采回/提取新值`**（附快捷筛选：`全部` / `有变化` / `未采到` / `仅勾选空白与新增项`）；
     - **Step 3（填入草稿表单）**：确认写入 `v4` 草稿后仍可在编辑器微调策略与阈值，最后点 `发布基线新版本`。
3. **入口 3：资产详情快捷入口（[30](file:///Users/iskylite/Mine/02-Code/00-Codes/dsh-cluskit/docs/UI/30-rightbar-asset-template-binding.svg) 号图右栏）**
   - 在任意健康节点详情页点击 **`作为标杆采集生成基线 ›`**，自动预选该节点进入上述设置页向导或发起消息区采集任务。

---

## 四、把 Composer 里令人困惑的「直接补充材料」彻底做直觉化

1. **为什么之前会有「直接补充材料」复选框？**
   - 原实现（[assistant-composer.tsx](file:///Users/iskylite/Mine/02-Code/00-Codes/dsh-cluskit/packages/plugin-ops-ui/client/assistant-composer.tsx#L141-L157, #L311-L399)）为了区分两条底层通路：`普通文本续办进 Router 再决策` vs `写 task_followups.material_ids_json 静默喂料给已运行 Worker 的 ContextManifest`，把这个纯后端架构概念硬做成了 UI 上的一个勾选框，导致用户困惑“为什么我传了材料不能自动注入上下文，还要点直接补充材料？”。
2. **改造方案（去除复选框，宿主自动化归属注入）**：
   - **彻底移除 Composer 工具栏中的 `直接补充材料` 复选框**；
   - 当用户在消息区 `@某进行中/等待中任务` 并携带**文件/日志附件**、或直接点击提问卡上传材料时，宿主**自动将附件通过 `admitAssistantAttachments` 写入受控 `materials` 库，并在下一次构造该任务 Worker 的 `ContextManifest` 时自动注入这些材料**（保留单份 ≤ 32KiB、脱敏与 Hash 校验边界）；
   - `@某任务 + 纯文本`（或文本+附件）只需一次发送，宿主按任务状态自动路由给该任务继续执行或答复，不再让用户手动区分底层通道。

---

## 五、按“真人在运维助手对话中安排任务”的深度流程推理与查漏补缺

完整模拟真人在运维助手的典型工作流，补齐此前设计尚未考虑周全的 **6 处断层与门禁**：

### 完整人类运维闭环推演
```text
[1. 纳管] 扫描发现 ──▶ 消息区「发现设备纳管确认卡」
                      ├── (全三元组 + 新机调试) ──▶ [待调试]（不自动下发，等待显式指令）
                      ├── (全三元组 + 存量投产) ──▶ 过只读 NHC 健康核验 ──▶ [在役/监控中]
                      └── (仅带外/手工录入)     ──▶ [待补齐身份]

[2. 立项] 用户在对话安排：“按模板检查/调试 POD-B03 并跑基准”（或“以 gpu-01 为标杆建模板再查”）
          ├── 缺漏检查 ① 还没配 Cluskit2-MCP / 缺只读授权：直接提示并一键打开设置页 MCP 管理
          ├── 缺漏检查 ② 目标未绑模板 / 模板缺基线：消息区出示模板清单选单 + 查看编辑 +「从节点采集建模板」
          └── 缺漏检查 ③ 批量目标状态混合 / 存在 D-17 物理锁：预检卡逐台列清可用 vs 被占用，供勾选剔除占用机后再建任务

[3. 检查与配置对账] Cluskit2-MCP 只读采集（更新 config_observations，绝不改写模板）
          ├── 若仅检查项（如 os_kernel_version）与基线有差异：
          │     └── 底部新结论卡给出选项：① 中止排查 / 转故障单；② 签字豁免差异继续后续压测
          └── 若存在支持更新项（SNMPTrap / NTP / basic_param / 固件 / 驱动）：
                └── 消息区出「变更预演审批卡」，明确标出「本批次更新含 postaction: REBOOT（需重启）」

[4. 审批更新与重启门禁] （针对有 REBOOT 的固件/SELinux/驱动变更）
          ├── 用户批准后下发写入；若触发重启：
          │     └── 任务进入「等待节点重启并重采验证」子阶段（D-09 防重发），SSH 恢复后自动复核版本确实已变更才标完成

[5. 性能基准与交付] 跑 benchmark（HPL / RCCL / OSU / STREAM + NHC）
          ├── 中途若被新对话刷过去：结束时底端必出新结果消息 + 原位置历史 A2UI 同步定格
          ├── 若遇异常/压测失败：结果卡直接提供「转故障排查工单」进入五步处置
          └── 双覆盖 + NHC 全部达标 ──▶ 消息区确认「交付上线」──▶ [在役]（自动延续健康监控）
```

### 本轮推理查出的重点补充条款
1. **立项前批量混合目标 + D-17 物理占用预检**：用户一口气委托一个 POD（例如 4 台节点）时，若某 1 台正在维护或被其他基准占用，立项预检卡必须分行列出每台可用性并支持勾选剔除不可用节点后立项，避免“整批静默失败”或“漏掉不知情节点”。
2. **明确接住 `Cluskit2-MCP` 的 `postaction: REBOOT` 生命周期**：因更新 `BMCFirmware`、`selinux_status`、`ib_driver_version`、`hydcu_driver_version`、`hydcu_vbios_version` 需要重启节点才能生效，在预演审批卡上强制高亮提示需要重启；下发重启等待期间保持该任务作业锁与状态核对，重启恢复后由宿主自动执行一次只读 `gather` 确认目标版本生效才算该步骤闭环。
3. **只读基线项差异的“豁免放行门禁（Waiver Gate）”**：类似内核小版本或 CPU 步进等 `仅检查` 字段无法通过配置更新消除，若用户仅做临时测试不打算重装 OS，必须允许在差异结果卡点击 **`豁免本次只读差异并继续压测`**（留存审计记录，而不是把流程死锁在配置步骤）。
4. **模板与实测严格隔离 + `UModel` 缓存与实时读分离**：UModel 中的绑定模板是 `Desired State`（随时可读）；UModel 里的 `config_observations` 是上一次 `Cluskit2-MCP` 实测缓存（必带 `sampled_at`）；对话查询或资产细节展示时永远说明采集时间，并提供右栏/卡内 **`实时重采集检查`** 按钮刷新真实设备状态。

---

## 六、最终 4 阶段落地实施计划

1. **阶段 1（数据库 Schema、UModel 与生命周期改造）**：
   - 在 `plugin-ops-store` 新增 `config_baseline_specs`、`debug_bundle_templates`、`asset_debug_bindings`、`config_observations` 迁移（全部严格对齐 `Cluskit2-MCP` 枚举字段与 `postaction: REBOOT` 元数据）；
   - 改造 `plugin-cluster-ledger` `admitBatch` / `lifecycle`：三元组完备直接进 `pending_debug`（或经 NHC 核验进 `in_service` 免调试监控），残缺与换件归为 `pending_identity`；`待调试` 状态开放挂载 `HealthMonitor`。
2. **阶段 2（`Cluskit2-MCP` 配置管理、标杆采集与基准回填引擎）**：
   - 在 `plugin-cluskit-ops` 打通基于 `Cluskit2-MCP` `configmgt` 的只读 `gather/check` 与受控 `update`（含 `bmc_snmptrap_notification`、`bmc_ntp_service`、`BMCFirmware`、`base/global` 带内支持项、以及 `REBOOT` 后重启等待复检闭环）；
   - 实现「从样本节点一键采集填充配置基线」与「从历史达标实测/`hpc.efficiency` 导入填充性能基准」。
3. **阶段 3（设置页编辑能力 + 右侧栏全面重构）**：
   - 在 `settings.tsx` 新增 `基线与组合模板` Tab 及实时可编辑面板；
   - 重构 `DockMatterPage`、`DockTopologyPage` 与 `Identity`：统一 `.cluskit-dock-box` 构型，去掉重复头部/按钮与右栏答题框，补齐带内/带外 IP 显示，实现大模板的域折叠与全屏对比弹窗，补齐通用任务 3-Tab 视图，将全局趋势迁入资产台账并脱钩 `taskId`。
4. **阶段 4（消息区闭环、自动材料注入与全量回归测试）**：
   - 改造 `assistant-composer.tsx`（移除`直接补充材料`复选框，附件随 `@任务` 自动入库注入）与 `assistant-router.ts` / `assistant-workers.ts`（建前模板选择/标杆采集/混合目标 precheck 卡、底端结果同步追加 + 历史卡片同步定格、屏蔽内部 JSON 会话）；
   - 补齐并全量通过 Vitest 与 Playwright E2E 验证。
