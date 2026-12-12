# P6 / B11：Linux 可执行 Skill 交付门禁

**当前不交付可执行 Skill。** 能导入带脚本的草案、评测文字、签发仅含 SKILL.md 的文本，不代表已审核或允许执行任何脚本。普通文本功能和既有打包不以执行器为前置。下列负向检查通过只说明当前拒绝路径成立。

## 当前证据

- `scripts/stage-release.mjs` 将 `packages/bundle-cluskit/deploy/linux` 复制进发行目录。三个常驻 unit 都不是单次实验环境。Web 与控制面以 cluskit 身份运行，可写业务目录；`KillMode=control-group` 对整个服务生效，会误伤其他任务。观察器有自己的状态目录，不提供执行通道。服务的 `NoNewPrivileges`、`PrivateTmp`、`ProtectSystem` 和停机等待时间不是逐次隔离、资源控制、退出或回滚证据。
- `plugin-ops-store/src/control-plane.ts` 仅接受已定义的配置。`plugin-rsi-eval/src/index.ts` 的 owner 导入接口不签发执行权限；`replay-eval.ts` 的 A/B/C 只评测文本。`001_init.sql` 的 `skill_evaluation_runs` 依赖文本提案；`006_context_rsi.sql` 的 `skill_import_actions` 仅用于导入幂等。两者都不能充当执行台账。
- `tests/p6-linux-execution-gate.test.ts` 从实际部署模板取 unit 名称，给真实 UI/daemon 打开入口提供未支持的执行声明，核对拒绝发生在打开库之前，并确认同一草案原件重开后仍可读、未签发、未生成文本回执。探针字段不是产品参数。该检查不是 Linux 现场演练，更不是对任意代码的安全证明。

## 允许声明支持前，逐项补齐

| 项目 | 实现边界 | 必须留存的原件与否决条件 |
| --- | --- | --- |
| 授权 | 独立 owner 命令，绑定本人、助手、业务范围、Skill ID/版本/revision、整包和入口摘要、已审运行器及策略摘要、恢复基线；唯一 daemon 核对 generation、fence 和撤回状态 | 原始审批和 claim 记录；无批准、换版、换范围、旧代际、撤回均零派发。不能从草案、Worker、签字文本取得业务写权限 |
| 隔离 | 受审且不可替换的入口；每个 claim 独立隔离域和临时可写盘，不继承宿主密钥、业务库、网络、设备、控制套接字或环境；默认无适配器 | 已核验运行器字节、实际生效的沙箱配置、挂载与身份原件；只给文件名、模板、自称受审或哈希均不足 |
| 资源与停止 | 实验单独的 CPU、内存、进程、磁盘、输出预算；取消只能命中此 claim；停止请求与已退出分开记录 | 生效限制、超额及中止后的进程树清空证据、对照作业未受影响证明。不得用服务整体停止、重启、TTL 或取消 ACK 代替 |
| 复原 | 保存基线，对同一隔离对象依次核正常、重复无新增写、指定失败、回滚及越权负例；另一观察者核对恢复结果 | 前后内容摘要、状态、写入次数、退出码、回滚后独立对照及负例零派发。复原未知拒绝再用，不能凭销毁请求认定成功 |
| 持久化与重启 | ops.db 独立命令、尝试和不可变回执；请求键唯一、绑定请求摘要；先入账再派发。重启或丢 ACK 仅查原执行器、原键和原作业 | 正常与断点恢复原件、同键同载荷不重复、异载荷拒绝；缺退出或还原证据保持未知，不换键补发，不释放占用，不自动签发 |

复核命令（锁定 Node 24.22.3）：`node node_modules/vitest/vitest.mjs run --no-cache tests/p6-linux-execution-gate.test.ts tests/linux-service-contract.test.ts tests/rsi-signed-freshness.test.ts`。增加受审入口时，须同时替换负向清单为真实适配器的准入/拒绝对照，并保留三种常驻服务不得充当实验环境的负例。
