# 实施进度

状态以真实门禁为准；测试未运行不计为通过。

| 里程碑 | 状态 | 提交 / 实测证据 |
|---|---|---|
| M1 | verified | 本提交 `feat(bundle): verify M1 native Clusclaw profiles`；精确提交号可用下列命令读取 |
| M2 | pending | 尚未开始 |
| M3 | pending | 尚未开始 |
| M4 | pending | 尚未开始 |
| M5 | pending | 尚未开始 |
| M6 | pending | 尚未开始 |
| M7 | pending | 尚未开始 |
| M8 | pending | 尚未开始 |
| M9 | pending | 尚未开始 |
| M10 | pending | 尚未开始 |
| M11 | pending | 尚未开始 |
| M12 | pending | 尚未开始 |

### M1 实测证据

- 宿主：`dsh-v0.2.3-alpha.4`，Git `da0d9842537f4ce472691d53ad9467eaa5a0b0a8`，npm CLI `0.2.3-alpha.4`；Node `24.22.3`、pnpm `11.28.5`。未使用系统已装的旧版 CLI。
- `pnpm typecheck`：退出 0。`pnpm test`：5 passed / 0 failed / 0 skipped。覆盖锁定 Web 层及全部四个 preset、漂移拒绝、非本项目 Profile 保护、Desktop 私有宿主与 CLI 真实配置合成。受控 MCP 行仅一个，原生宽松管理器未注册；M4 前不启用受控行。
- `CLUSCLAW_CHROMIUM_EXECUTABLE="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" pnpm test:e2e --reporter=line`：1 passed / 0 failed / 0 skipped。实际执行 `dsh --profile clusclaw-web --host 127.0.0.1 --port 3080 --no-open`；在 1280×820 的 Chromium 页面交换登录令牌获得 303 和认证 cookie，点击官方首启提示“Continue”，点击“New session”，验证真实可编辑 composer。初跑没有处理预览提示，点击被遮罩阻拦，修订测试按真实交互通过，未禁用或绕过提示。
- IMPL-02 §1 已纠正 Cordis Patch 的 `name` 仅为旧名匹配条件。Web/桌面共用构建期派生层，不修改锁定的宿主，M1 不代表 Electron 已实跑或 G1–G7 已完成。
- 本提交自身无法包含自身 SHA（写入会改变 SHA）：

  `git log -1 --format=%H --fixed-strings --grep="feat(bundle): verify M1 native Clusclaw profiles"`
