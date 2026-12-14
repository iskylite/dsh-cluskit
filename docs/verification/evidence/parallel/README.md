# 运维助手流式回复与卡片验收

2026-12-13，在隔离 DSH Web 配置中运行本地宿主和 Google Chrome。模型端为本机可暂停的 OpenAI 格式 SSE 服务。没有接入外部模型、集群或设备。截图为运行页面，浏览器缩放 100%，设备像素比 1。

| 证据 | 实际来源与检查 | 视口 → 内容区 |
| --- | --- | --- |
| [首段](first.png) | Router 接收第一句后暂停模型响应。此时公开 RPC 和 DOM 都已出现正文，出站表中回复数为 0。释放后同一 ID 仅投递一次。 | 1200×634 → 920×634 |
| [并行](both.png) · [甲先结束](one.png) · [乙先结束](reverse.png) · [汇总](done.png) | 两个可独立触发的测试来源接入实际宿主，交错追加并走原生投递。节点指标和汇总均为测试数据。 | 1200×634 → 920×634 |
| [双 Worker](workers.png) · [分别收尾](worker-reports.png) | 一次输入由 Router 受理两个任务。两名 Worker 分别报告阶段，乙失败后甲继续生成，最终待验收。该用例和首段用例不加载模拟消息插件。 | 1200×722 → 920×722 |
| [待确认](card.png) · [已处理](card-processed.png) | 本地候选数据、签名 Action Card 和真实业务回执。测试流分别在卡片上方和下方换行，勾选与焦点保持，垂直位移小于 2px。双击只发一次写请求。 | 1200×722 → 920×722 |
| [深色卡片](card-narrow-dark.png) · [长代码与表格](narrow-dark.png) | 窄屏换行、宽内容边界、另一复核操作使旧卡失效、刷新恢复。 | 420×770 → 420×722 |
| [任务查询](query.png) · [图表](card-chart.png) · [普通 DSH](ordinary.png) | 原生调宽、引用任务查询、RCCL/HSL/STREAM 图表及普通会话本地回复。 | 1280×820 全窗口 |

## 实现范围

- Router 从 DSH 的 `agent/assistant-stream` 读取模型增量。仅对符合独立对话条件并带 `PUBLIC_REPLY` 标记的正文按完整句子进行后端校验。工具调用、混合提案、未标记正文及无法提前判定的内容等待最终校验。简短回应可能一次显示。
- Worker 用 `assistant_worker_report` 公开核对要求、比对资料、整理报告三种阶段。宿主只在当前任务校验和事务应用通过后追加阶段文案。重要发现和最终报告走既有持久投递。不会把私有推理或原始工具参数作为进度。
- `assistantStreams` 是仅所有者可读的进程内快照，按游标长轮询。普通单回复按决策请求键确定消息 ID，Worker 阶段与终态按 assignment 确定消息 ID。临时正文不写入历史。分离部署的 daemon 和 UI 不共享临时快照，仍走正式投递。
- 气泡沿用助手面板内的 DSH ChatFlow、Markdown、原生输入及调宽控制。拖动前后渲染列相对 composer 两侧各内收 16px。同一标签页缓存最近 16 组并行 ID 顺序。清空会话存储或跨浏览器打开时以原生历史顺序为准。
- 卡片沿用 DSH Action Cards 的 cardId、签名依据、会话绑定、恢复代次和业务版本复核。发现候选支持会话内确认或暂缓，转到详情时右栏独占操作。其他业务卡片保留详情流程。未接入通用 A2UI 协议或任意模型组件。

## 验证结果

插件构建与类型检查通过。Vitest 共 67 个文件、731 项通过。修复查询标题后另跑投递、原生时间线和宿主相关测试，8 个文件、97 项通过。最终 Playwright 11 项全部通过。

## 复验命令

使用 Node 24.22.3，在仓库根目录运行。设置 `CLUSKIT_STREAM_EVIDENCE` 可指定流式和卡片截图目录，其余 Playwright 附件位于测试输出目录。

```sh
node scripts/build-plugins.ts
node_modules/.bin/tsc --noEmit -p tsconfig.json
node_modules/.bin/vitest run tests/assistant-*.test.ts tests/m10-{card-domains,card-lifetime,cards}.test.ts tests/benchmark-native-card-model.test.ts tests/native-assistant-composer.test.ts --maxWorkers=4
export CLUSKIT_CHROMIUM_EXECUTABLE='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
node_modules/.bin/playwright test tests/e2e/assistant-{stream,card-surface,conversation}.spec.ts tests/e2e/m10-native.spec.ts -g 'assistant-stream.spec|assistant-card-surface.spec|assistant-conversation.spec|persisted RCCL' --output=/tmp/parallel-final-pw
```
