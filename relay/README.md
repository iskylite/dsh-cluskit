# OPS AI Relay

在能访问 Web 实例和模型服务的电脑上，从受信任的 Web 页面下载对应安装包。安装一次后，在 Composer 的模型选择器旁打开「本地转发」，确认浏览器的外部应用提示。关闭页面后进程继续工作。需要退出时关闭同一个开关，待正在执行的请求结束。异常断线后先关闭再重新开启。

## 安装

| 系统 | 下载文件 | 当前用户的操作 |
|---|---|---|
| macOS | ops-ai-relay-darwin-universal.zip | 完整解压，双击 OPS AI Relay.app。若压缩包中是 install.command 和两个架构的程序，双击 install.command。两种方式都会安装到 ~/Applications 并注册协议。 |
| Windows | ops-ai-relay-windows-amd64.exe 或 arm64 版 | 双击运行。程序通过系统 PowerShell 复制到 %LOCALAPPDATA%\\Cluskit\\OPS AI Relay，在 HKCU\\Software\\Classes\\opsrelay 注册协议。 |
| Linux 桌面 | ops-ai-relay-linux-amd64.run 或 arm64 版 | 使用安装了 xdg-utils 的图形会话。按桌面策略在文件属性中允许执行并双击运行，或在下载目录使用 `bash ./ops-ai-relay-linux-amd64.run`。ARM 设备换用 arm64 版。程序自动解压到 ~/.local/bin，注册用户级桌面处理器。 |

仅对信任的 Web 实例和电脑授权。自定义协议可以由网页发起，请核对浏览器提示的来源。一次性票据随系统启动参数传递，模型上下文和认证头会经过该电脑。使用 HTTPS 和受信任的证书，反向代理须透传 WebSocket Upgrade 与 X-Ops-Relay-Ticket 头。仅本机开发允许 HTTP。详见[设计和支持范围](../docs/本地AI转发设计.md)。

macOS 的应用使用临时签名，尚未公证。Windows 产物未做发布签名。如果设备执行策略要求正式签名，请使用由部署方签名的版本。升级前先关闭开关，再运行新安装包。

## 构建

仅随 Web 整体打包生成五个客户端文件，构建步骤由 Web 打包脚本传入临时目录。构建机需要 Go、Bash 和 gzip。macOS 构建机需要 Xcode 命令行工具，Linux 构建机需要 zip。Linux 构建出的 Mac 包在用户的 Mac 上通过系统 osacompile 创建协议处理器。离线构建前在有网环境运行 `(cd relay && go mod download)` 准备依赖。
