# Web 模式本地转发与自动安装

## 目标和边界

单用户 Linux Web 实例没有互联网出口，操作者的电脑能同时访问实例及模型服务。用户在 Composer 启动本地程序，模型推理经该电脑联网。会话、上下文、工具审批和执行、SSH、MCP、记忆、数据、调度、模型解析与重试继续由 DSH 负责。浏览器只控制连接，关闭页面不停止转发。Desktop、上游源码和模型配置保持原状。

首版每个 Web 进程最多一个活动设备。开关影响该进程内所有会话、标题、Router 和 Worker 中走支持接口的新请求。适用于本进程通过全局 fetch 发起的公网 HTTP/HTTPS 请求，包括使用此入口的自定义模型和普通 API。独立 daemon、系统命令、其他进程、非 fetch SDK、原始 TCP、WebSocket 业务流量及系统级代理不在转发范围。默认关闭，直连行为保持原样。模型上下文和认证头将经过受信电脑，只应在允许外发的网络部署。

## Web 专属装配与自动安装

- 仅 Web 的 build-web-run.sh 使用 web-kit 构建入口。按平台编译安装器并写入暂存区 deploy/relay，再计算整个发行包的摘要。--prepare 在准备机完成交叉编译，Linux 封装时复用同一份文件。Desktop 使用 kit，跳过 Go 构建和安装器打包。
- 只在 DSH 明确以 --profile cluskit-web 启动、没有 Desktop 标记且提供 webServer 时装载。缺省、桌面、维护和后台进程均不注册转发和下载路由。非 Web 返回 unavailable，Composer 不显示开关。
- 服务端仅当五个文件齐全才将 bundled 设为 true 并挂载五条精确下载路径。/ops-ai-relay/download/ 下的安装器只供已认证的 owner 执行 GET 或 HEAD，响应设置 attachment 与 no-store。文件名固定，私有登录信息和连接票据不写入安装器。
- 首次点击开关依据浏览器报告的系统、CPU 自动下载，页面只记录本源是否已尝试下载。用户打开文件并确认后，安装器在当前用户目录复制程序并注册协议。再次点击开关启动。浏览器不能保证静默安装、检测协议关联或绕过外部程序确认。浏览器未报告 CPU 时可能选错架构，可从“本地转发”菜单重新选择，已安装可直接启动。
- 开发目录缺少完整安装包时仍可启动已安装的程序。客户端只随 Web 发行包构建，测试从整体发行包获取程序，不在源码目录留下独立可执行文件。

## Composer 交互

在 DSH conversation.input.right 列表末尾注册原生 Switch，紧邻 conversation.input.model，短标签“本地转发”，复用 DSH Tooltip、反馈和排版。无需新工具栏、面板或自绘开关。仅在 Web 服务可用时显示。按实例同步，不随会话卸载停止。操作由 owner 专属 Typert 方法 relayStatus、relayStart、relayStop 管理，均传 {}，返回 {state: 'unavailable'|'off'|'starting'|'on'|'stopping'|'disconnected'}，start 另含 ticket。启动后拼接 opsrelay://connect?server=<编码后的 location.origin>&ticket=<票据>，浏览器可能要求确认。仅 HTTPS 或本机 HTTP 开发环境可用。以服务器握手成功为开启依据，等待期间可取消，超时提示检查安装或协议授权。关闭时拒绝新转发，已有请求最多等待 30 秒，之后取消并关闭连接。状态以服务端为准，断开不会自动重放在途请求。

## 数据流与信任

1. 安装程序在用户范围注册 opsrelay 协议。系统向本地程序传入完整 URI。程序严格解析 URI，校验服务器地址格式与 TLS 证书，用户需确认来源可信，禁止带路径、用户信息或任意参数。不得记录 URI、票据、请求头或正文。
2. 服务端生成 32 随机字节的 base64url 一次性票据，60 秒有效，内存保存，取消或成功握手即失效。本地程序主动连接同源 wss://host/ops-ai-relay/v1，开发仅允许回环 ws。握手携带 X-Ops-Relay-Ticket 头，拒绝网页 Origin、无效票据和第二设备。不开放本地监听端口。反向代理必须透传 WebSocket Upgrade 与票据头，避免记录敏感头。
3. 转发 GET、HEAD、POST、PUT、PATCH、DELETE、OPTIONS，保留查询参数，剥离 Cookie、代理头和逐跳头。认证头、业务数据和 URL 会经过客户端，HTTP 上游没有 TLS 保护。服务端优先识别内网地址、局域网名称和非公网 DNS 结果，这些仍由服务端处理。服务端 DNS 不可用时将外部域名交由本机解析。本机检查所有地址，只向核验后的公网 IP 建连，不继承上游代理，不自动跟随重定向。禁止 CONNECT，不开放匿名代理端口。依赖 Cookie、自动重定向的接口可能无法工作。
4. 连接意外中断时已有请求报错，开关进入断线等待，禁止静默直连，用户显式关闭后恢复直连。首次启动超时回到关闭。进程重启清空状态。断线后手动重新启动，自动重连、跨进程恢复和多设备切换留待后续。转发层不自行重试，DSH 原有错误和重试机制继续生效。

## 线协议 v1

WebSocket 文本 JSON，每个请求 id 为非空字符串。data 为标准 base64，正文上限 16 MiB，单帧响应块最多 32 KiB，并发最多 16。按 id 隔离和取消，分块即时送入 Response 流，保持 SSE 原字节和 HTTP 错误状态。连接由服务端 ping、客户端 pong 保活。

| 方向 | JSON 示例 | 含义 |
|---|---|---|
| 服务端发 | {"type":"request","id":"1","method":"POST","url":"https://api.deepseek.com/chat/completions","headers":{"content-type":"application/json"},"data":"e30="} | POST |
| 服务端发 | {"type":"cancel","id":"1"} | 终止指定 HTTP |
| 服务端发 | {"type":"stop"} | 取消剩余请求并退出 |
| 本地发 | {"type":"headers","id":"1","status":200,"headers":{"content-type":"text/event-stream"}} | 响应头 |
| 本地发 | {"type":"chunk","id":"1","data":"YWJj"} | 原始数据 |
| 本地发 | {"type":"end","id":"1"} | 正常结束 |
| 本地发 | {"type":"error","id":"1","error":"upstream_failed"} | 固定错误码，禁止透出敏感内容 |

## 验收

- Web 普通会话与助手复用同一开关。检查宽窄布局、键盘操作、浏览器拒绝唤起、重复启动、取消、刷新、停止、断线和 Desktop 隐藏。
- 真实握手验证过期、重放、错误票据与并发排他。模拟上游验证首块提前到达、并发、HTTP 错误、取消、停止、目标限制、直连恢复及非模型流量不变。
- 三平台构建，分别记录打包、协议注册和真机验证范围。真实模型验证须使用获授权的测试数据和密钥。离线部署先在本机安装对应程序，再在 Web 打开开关。

## 部署与运维

客户端随 Web 整包分发，见[三端安装和构建](../relay/README.md)。Web 实例升级后参考 [Linux 部署说明](../packages/bundle-cluskit/deploy/linux/README.md)同步专用 WebSocket 路径。已有网关若只支持浏览器 Cookie 或 Basic Auth，不能直接让本地程序共用浏览器登录态。只在精确路径接受应用签发的一次性票据，其他路径保留原认证。票据会短暂出现在启动参数中，不能把命令行、请求头或握手链接作为诊断材料分享。

连接状态由 owner 页面查询，启停时每秒刷新，其余每 5 秒一次。服务端每 25 秒 ping，未收到上轮 pong 时断开。模型流连续 5 分钟无数据或未消费队列超过 4 MiB 时取消该请求。状态为 disconnected 时先关闭再开启。停止时不会终止服务器已执行的工具。未匹配的接口沿用原网络路径，因此离线服务器应预先配置受支持模型和可用凭据。依赖在线模型列表、文件上传、官方账号登录或令牌续期的操作仍可能失败。

## 实现与验证入口

| 范围 | 入口 |
|---|---|
| 服务端和管理权限 | plugin-ops-ui 的 src/ai-relay.ts 与 src/index.ts，注册 WebServer 升级路由和 Typert 方法，卸载时移除钩子 |
| Composer | client/relay.ts 和 relay-switch.tsx，DSH 原生 Switch、Tooltip、Toast |
| 客户端 | relay/main.go 和 relay/relay.go，协议注册脚本在 relay/packaging |
| 数据和控制测试 | packages/plugin-ops-ui/ai-relay.test.ts、tests/relay-ui.test.ts、relay/relay_test.go |
| 浏览器联调 | tests/e2e/relay-local.spec.ts，需要 Chromium 和已封装的 macOS Web 测试目录（CLUSKIT_WEB_KIT）。测试脚本代替操作系统调度 URI，运行真实 Go 程序，检查握手、刷新、停止与进程退出 |

已在隔离 Web 实例验证宽屏和窄屏布局，回环环境验证管理链路与模拟上游分块转发。上线前仍需按目标环境验证系统协议关联、代理证书与实际模型响应。未引入自动重试工具动作或向现有存储写入新的模型密钥。
