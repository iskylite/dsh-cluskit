# 历史定制发行方案归档（已非主线）

> [!NOTE]
> `dsh-cluskit` 当前主线定位是**安装在官方 DeepSeek Harness（`^0.3.0-rc.1`）中的独立 `.tgz` 插件包**，不再替换官方 MCP、标题、品牌或打包定制客户端。以下内容仅用于保留早期独立定制发行方案（原 `DeepSeek OPS-HARNESS` / `DeepSeek Harness Next` / M12 发行验收）的历史记录与脚本说明。

## 发行状态（历史 M12 记录）

- **macOS**：缺少[普通输入接管、最终序列化请求逐次否决、独立 Profile 交接](verification/assistant-native-host-contract.md)三项公开能力。本机验收包使用私有适配，不能作为正式发行版；体积对照件禁止安装、启动或分发。
- **Linux Web** 使用与服务器架构匹配的 `.run`。在包所在目录执行以下命令（示例假设只有一份包，目标目录尚不存在）。包内含 Node 和应用依赖，解压不会改动系统服务；以普通用户启动，浏览器使用终端打印的私有登录链接（原 Linux 部署说明路径：`packages/bundle-cluskit/deploy/linux/README.md`）。

  ```sh
  sha256sum -c ./*.run.sha256
  sh ./*.run --verify
  sh ./*.run --extract-to "$HOME/cluskit-web"
  "$HOME/cluskit-web/deploy/linux/start-web.sh"
  ```

- **本地 Web 开发**仍用 `pnpm start:web`，它不是 Linux 原生系统服务或桌面包的替代验收。

## macOS 桌面构建（历史脚本）

在干净的 macOS 工作树使用 Node `24.22.3` 和 pnpm `11.28.5`。离线构建需要与锁定提交和架构匹配的仓外预构建宿主，以及完整的依赖缓存；`third_party/deepseek-harness` 只读。

- 本机验收包：`./build-dmg.sh --offline --local-check`。脚本重建插件，验证依赖和上游清单，仅在临时构建副本中装入会话输入适配和同版本原生品牌组件，签名后从 DMG 复制到临时目录做隔离验收，通过才输出 `*-adhoc-local.dmg`、摘要与 `local-check-receipt.json`。
- 体积与签名对照件：`./build-dmg.sh --offline --comparison-only`（默认输出到 `dist/`，禁止安装和运行）。
- Next 的独立应用标识为 `com.iskylite.dshcluskit.next`，将数据与配置定位到 `~/.dsh-cluskit-next/`，不沿用外部 `DSH_HOME` 或 `DSH_AGENTS_HOME`。修改 `packages/bundle-cluskit/assets/next-icon-macos.svg` 后运行 `node scripts/render-next-icon.mjs` 更新 1024 像素 PNG。
- 更新上游后运行 `pnpm exec vitest run tests/next-desktop-isolation.test.ts tests/m12-release-desktop.test.ts tests/m12-desktop-closure.test.ts` 并重新构建对照件。

## Windows x64 桌面测试包

在 Windows x64 的项目根目录运行 `.\build-exe.ps1`，生成内置 Node 服务和运维助手的 Electron 窗口及 NSIS 安装包。需要已初始化的上游子模块或完整 Windows 构建源码包。详见 [Windows 构建与限制](../scripts/windows/README.md)。

## Linux Web 打包

构建机使用 Node `24.22.3` 官方二进制发行版和 pnpm `11.28.5`，准备 Python 3、make、C++ 编译器供原生依赖使用。在已初始化上游子模块的源码目录执行 `pnpm install --frozen-lockfile`。

- 在目标架构的 Linux 服务器上直接运行 `./build-web-run.sh`。
- 从 Mac 跨机打包时，先运行 `./build-web-run.sh --prepare /tmp/cluskit-web-build`，将该新目录复制到 Linux 服务器或容器后再执行 `./build-web-run.sh`。

默认输出到构建目录的 `dist/`，包含 `.run` 和 `.run.sha256`。完整系统服务与反代验收范围见 [M12 验收索引](verification/m12-gates.md)。

## 早期原型与实施记录

- [docs/UI/README.md](UI/README.md) — 早期 V1 界面原型（已被 [docs/UI_V2/README.md](UI_V2/README.md) 替代）
- [docs/verification/assistant-implementation-progress.md](verification/assistant-implementation-progress.md) — 实施进度与历史剩余项
- [docs/verification/assistant-live-acceptance.md](verification/assistant-live-acceptance.md) — 205 / magpie 接入验收
- [docs/verification/assistant-runtime-live.md](verification/assistant-runtime-live.md) — 三模型任务运行时验收
