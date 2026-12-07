# 实施进度

状态以真实门禁为准；测试未运行不计为通过。

| 里程碑 | 状态 | 提交 / 实测证据 |
|---|---|---|
| M1 | verified | `082d04d25ecf2e13eac1387f2eced22437765e62` |
| M2 | verified | `469b1ffaa4bd6aa26df715207fba5a8ad984834a`；见下方实测 |
| M3 | verified | `feat(ops-store): seal M3 offline backups and quarantine restores`；见下方实测 |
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


### M2 实测证据

- Node 24.22.3 原生 `DatabaseSync`，实例独占锁、WAL、5 秒忙等待、`BEGIN IMMEDIATE`、同步事务回滚、回调离开后 SQL 句柄失效。DDL 与 IMPL-01 逐字比对，含 M2 明确增加的 3 张宿主回合绑定/收据映射表；消息原文、工具产出与模型用量仍以原宿主 JSONL 为准。仅匹配准确任务和控制修订，绝不按会话“取最新事项”。
- `pnpm typecheck` 退出 0；`pnpm test`：3 个文件、27 passed / 0 failed / 0 skipped。非法、迁移专用和 NULL 原因码在 INSERT / OR IGNORE / OR REPLACE 及 UPDATE 路径均拒绝；同一事务先改其他表随后触发 ABORT，重开文件确认此前修改未落地；独立 SQLite 写连接争锁得到原始 SQLITE_BUSY，回调 0 次，释放后可继续写。
- G1 重启测试：真实锁定宿主 AgentLoop + 文件 JSONL、隔离离线测试模型适配器；在首轮真实 model request 内对进程发 SIGKILL，重启插件和宿主，以原 `turn/end(interrupted)` 对账；请求计数 1 → 重启后 0，原物理锁和不相关任务无变化。暂停后补充仅排队，迟到正常收尾/错误回执保留事实但不改控制头；无效所有者、迁移漂移、缺密钥、损坏目录均在消费者启动前阻断。
- `CLUSCLAW_CHROMIUM_EXECUTABLE="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" pnpm test:e2e --reporter=line`：1 passed / 0 failed / 0 skipped，1280×820 真实 Profile 登录及创建会话；额外断言运行实例的 `ops.db` 已迁移到 v1。首轮回归发现宿主预览公告后可能还有「Get started / Could not sign in」账号设置弹窗；按原生 Close 操作后通过，未改产品设置，未验证云端模型登录。
- `git diff --check` 退出 0，锁定宿主无改动。M2 自身 SHA 由 `git log -1 --format=%H --fixed-strings --grep="feat(ops-store): complete M2 SQLite store and task control gates"` 读取，下一里程碑记录精确值。

### M3 实测证据

- `pnpm typecheck` 退出 0；`pnpm test` 47 passed / 0 failed / 0 skipped（4 文件，M3 G6 离线备份专项 20 项）；`CLUSCLAW_CHROMIUM_EXECUTABLE="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" pnpm test:e2e --reporter=line` 1 passed / 0 failed / 0 skipped。所有数据均为临时实例。
- 实际 `dsh clusclaw backup` 与 `restore` 子进程分别返回 0。快照在独占锁内、SQL 事务外 `VACUUM INTO`，剔除精确凭据列、撤销授权后二次压实；拒绝未结发布、归档增删/字节漂移、软硬链、同哈希换 inode、伪造匹配哈希但缺少触发器的数据库。宿主原生历史附件与用户会话原样保留。
- 恢复原请求键可查，新请求键不可查；其他占用/Wait 不释放、任务中断、计划暂停，目标有包外存活证据拒绝覆盖；旧代际或空说明不能解隔离，放行有持久记录。真实 `SIGKILL` 打断跨目录切换后，普通启动被拒，离线重试从日志回滚并完成恢复，保留实例密钥，清理本次恢复暂存。未运行生产集群、未改锁定宿主。
- 第一轮专项揭示空库获取所有者锁可产生 `owner.sqlite-journal`，导致误判孤儿数据。空锁数据库使用内存 rollback journal 保留同一 OS 独占锁，不改业务库 WAL 策略；并发第二所有者与异常退出均实测。M3 专项并非全部 G6（交付、RSI 在后续阶段）；本提交哈希由 `git log -1 --format=%H --fixed-strings --grep="feat(ops-store): seal M3 offline backups and quarantine restores"` 获取。
