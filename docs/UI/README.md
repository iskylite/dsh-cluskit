# `docs/UI` — DeepSeek Harness 原生风格界面与卡片效果图

本目录存放 `dsh-cluskit` 在 **DeepSeek Harness (`dsh`)** 原生视觉规范下重新设计的 UI 与卡片 SVG 效果图，用于在开发 `plugin-ops-ui` 之前对齐布局、信息密度、卡片交互与图表口径。

## 1. 视觉规范基准（对齐 `dsh-client-ui-theme`）

- **品牌主色**：`#4176E6`（`--dsw-static-deepseek-500`）/ `#5686FE`（`--dsw-static-deepseek-450`）/ `#EDF3FE`（`--dsw-static-deepseek-50`）
- **表面与描边**：`#FFFFFF`（`--dsw-alias-bg-layer-1`）、`#F5F5F5`（`--dsw-static-neutral-100`）、`0.5px` / `1px` 细描边 `#E5E5E5`（`--dsw-alias-border-l2`）
- **圆角体系**：卡片外框 `16px`（`--dsw-radius-lg`）、内嵌块 `12px` / `8px`、胶囊标签全圆角
- **语义色**：
  - 健康/已核实/只读证明：`#22C55E` + `#E6FAED`
  - 待决/降级/物理占用提示：`#F59E0B` + `#FEF5E7`
  - 阻断/冲突/未授权：`#EF4444` + `#FEE2E2`

## 2. 效果图索引

1. **[01-workspace-layout-modes.svg](01-workspace-layout-modes.svg)**（`1280 × 820`）
   - 展示「多会话 + 单会话多任务 + 全局运维工作台 + 右侧任务抽屉」的自然融合布局，无僵硬模式切换开关。
2. **[02-ops-action-cards-gallery.svg](02-ops-action-cards-gallery.svg)**（`1280 × 900`）
   - 展示 4 类核心 `ActionCardKind` 卡片的 DSH 原生视觉重构：发现候选纳管卡、Cluskit2 基准预演卡、POD 验收与上线卡、受控 MCP 工具审查卡。
3. **[03-ops-charts-and-coverage-card.svg](03-ops-charts-and-coverage-card.svg)**（`1280 × 720`）
   - 展示性能图表与 D-19 双分母覆盖卡片：受理基线 vs 修订计划双口径对比、RCCL 带宽折线（含断线留空与 0/未测区分）以及 HSL 有向热力图矩阵。
