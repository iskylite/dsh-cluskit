# Windows x64 测试安装包

在有图形桌面的 Windows x64 上，用普通用户将完整源码包解压到较短的本地 NTFS 路径，例如 `C:\src\next`。不要带入其他系统的 node_modules。直接复制项目时请保留 third_party/deepseek-harness/packages/bundle/web-app 下的清单和 presets，保持原始 LF 行尾。提供的 Windows 构建 ZIP 已包含所需文件。

在解压目录的 PowerShell 中执行

```powershell
.\build-exe.ps1
```

可用 `-Check` 只检查平台和源码入口。默认输出到 `dist`，已有同名安装包时可改用 `.\build-exe.ps1 -OutDir C:\Builds\next2`。如果系统限制脚本运行，请按所在组织的 PowerShell 执行策略处理。

构建时要能访问 nodejs.org、npm 仓库及 GitHub Releases。脚本校验下载的 Node 24.22.3，按锁文件在临时目录安装 pnpm 11.28.5、electron-builder 和项目依赖，下载 Electron 44.11.5 和 NSIS。通常不用全局安装 Node、pnpm 或 Git。若原生依赖缺少可用预编译文件，需补充 Python 3 和 Visual Studio C++ 生成工具及 Windows SDK。

构建会启动隔离的 Electron 窗口并检查页面和运维数据库。检查失败即停止。成功后生成未签名的 `*-win-x64-Setup.exe` 和 SHA-256 文件。请在普通用户下安装，检查首次启动、打开运维助手、退出、再次启动及卸载。安装包自带运行依赖，用户数据在 `%LOCALAPPDATA%\CluskitNext\data`，卸载保留数据。

窗口内置本机 Node 服务，使用随机回环端口和 cluskit-web Profile。无需 WSL、外部浏览器或独立服务器。关闭窗口会停止本机服务。与 Mac 上游桌面壳不同，暂未接入托盘保活、原生退出提醒、系统协议和自动更新。暂不支持 Windows 离线备份恢复及分离控制面。窗口限制外部跳转，涉及外部登录的流程需要另行验证。
