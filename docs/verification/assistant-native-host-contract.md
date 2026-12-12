# 运维助手：锁定宿主的三个发布条件

2026-12-12，DeepSeek Harness 0.2.3-alpha.4，提交 `da0d9842537f4ce472691d53ad9467eaa5a0b0a8`。下述接口是**需要上游提供的语义**，不是当前上游已有的接口，不得借补丁、私有命令或模拟事件宣布通过。三个条件相互独立。

## 1. 普通输入先于原生发送被助手接收

- **现状**：锁定源码 `packages/client/ui-conversation/src/client/input/machine.ts:135–155` 的普通输入进入 `default-sink`；`input/hub.ts:373` 转到 `sendSession`，由 `client/service.ts:239` 建立原生提交。原生输入机的 queue / steer 各自检查中文、纯附件、斜线待裁决、已认领命令、删除命令与未匹配命令。只有已认领命令进入命令提交；删除命令后仍是普通原生提交。它不是助手入口。
- **所需契约**：InputHub 提供按活动 SessionBinding 绑定的唯一提交所有者。原生表单冻结草稿后、`beginSubmission` 及原生 `prompt` 之前，交付原文、有序附件标识、queue/steer、取消信号与一次性 accept。仅助手的当前绑定可以接管，普通会话不改。撤销时不能解绑同 ID 的新代际。
- **消费与验收**：沿用 `native-assistant-composer.tsx` 和 `native-assistant-submit.ts`。助手先导入全部材料，再按稳定的 clientMessageId 持久受理。失败、断连、换绑、撤权不能转投原生模型，草稿与附件不丢；丢回执使用同一键核对。以未修改正式宿主分别提交正文、仅附件、正文加附件，确认仅一份受理、原生模型零调用、普通会话仍正常。缺口标识 `native_submission_adapter_unavailable`。

## 2. 每次物理发送都能在最终字节处拒绝

- **现状**：`packages/plugin-rsi-eval/src/provider-wire.ts` 已有守卫。原生 Messages 的同步 header 回调不接收最终 payload；Pi 的 `llm-pi-ai/request-headers` 发生于 `streamSimple` 之前。另一 provider 名下注册独立 Adapter 既不能接管已注册路由，也不能替已存在的 SDK 证明最终请求。不得改写默认 provider。
- **回环反例**：Node 24.22.3、原版 npm α4、临时 HOME、仅 127.0.0.1。在 Node 的 `undici:request:create` 观测到编码完成时只撤销夹具中的资格，`undici:client:sendHeaders` 检查发送前是否仍有资格，不修改请求。该时刻已经进入 fetch，不能将它描述为 fetch 前钩子。实测原生守卫 234 B，与接收 234 B 摘要相同；Pi 守卫 183 B，接收 191 B，摘要不同。两条链均在资格为否时收到一次 POST。两次都是**证实缺口的反例**，并非真实模型验收。另用上游后续原生 header 回调、Pi 请求头 waterfall 返回点在 fetch 之前撤权，同样各收到一次。
- **所需契约**：凭据解析、异步材料、转换和序列化全部结束后，每次实际 dispatch（含 SDK 内部重试）向指定的同步守卫交付不可变请求身份、调用键与尝试序号、provider、model、会话及用途、目标、真实待发 body 的字节数与 SHA-256。守卫须同步重新核对代际、授权、预算、技能版本及撤回。拒绝、异常、守卫卸载或身份不匹配必须零发送，不得把失败解释为省略可选 header。通过后不可异步改写原件或静默换路重发；结果未知只能按原键查证。
- **验收**：异步准备、后续 header、编码后及第二次发送前分别撤权，逐次比对守卫与本机接收端的身份、摘要、次数。撤权后的新尝试零 POST，成功的每次发送恰有一个相同摘要的已批准证明。缺口标识 `serialized_attempt_veto_unavailable`。

## 3. 独立桌面 Profile

锁定上游 `apps/desktop/src/main.ts:1589` 中已打包应用会登记 `dsh://`。独立 HOME 不能隔离 macOS LaunchServices。需要宿主公开支持在协议注册、用户目录初始化和首次启动之前选择隔离 profile，且不影响用户原实例、协议与工作区。现有 checker 在挂载、复制或启动前即拒绝。缺口标识 `isolated_profile_handoff_unavailable`。

## 本地复核

在已有的原版 npm 隔离依赖和已编译插件下运行，不安装、不发版：

```sh
node node_modules/vitest/vitest.mjs run tests/native-assistant-harness-adapter.test.ts tests/native-assistant-composer.test.ts tests/rsi-provider-wire.test.ts tests/m12-desktop-closure.test.ts
node scripts/release-desktop.mjs --dry-run --offline --output /private/tmp/dsh-never-built-probe
```

本轮四文件 26 项通过，含上述负控。以 `tests/native-input-pin.ts` 的完整摘要区分官方 npm、桌面宿主和旧桥接夹具，后一类不替代原版。正式预检 `blocked: true`；对照模式只允许构建比对，`blocked: false` 不代表准入。两个计划均为 `qualified: false`，并列出相同的三项 `blockedBy`。未运行实际 App、模型、现场任务或制作新包。
