# macOS Desktop 的本机独立执行器（显式启用）

适用：官方 DeepSeek Harness 0.3.0-rc.1（内置 Node 24.22.3），使用同一用户、同一 DSH_HOME 的 desktop 档案。插件安装不自动启动服务，不改其他插件，不开端口，不注册系统服务。若未启用，仍走原嵌入模式和全部原有发送检查。

Desktop 的界面和普通会话保留。启用后，助手的界面负责写命令，唯一的 daemon 从同一 ops.db 消费；本机通信仍用原控制面和锁。daemon 只装载指定的官方运行时和单个批准的 Magpie 文本模型，不装载桌面其他扩展。它复用原来的模型授权、计费、最终发送门禁和任务执行校验。Desktop 原生会话是 zstd，专用入口按 zstd 读取；不迁移旧会话，不改变既有 Web 配置。

## 启用前

1. 完全退出 Desktop，确认不存在旧执行器、在途请求、待投递任务或冲突的控制面配置。先核对并处理旧队列，不清库、不重放不明结果。使用官方插件安装方式安装已核验的本版本 TGZ；记录独立构建返回的 **payload-sha256**（64 位）和归档校验值，二者不可互换。核对安装的依赖来自受信发行。不要从待执行文件自行推算可信摘要。
2. 在当前用户会话中设置 DSH_HOME 为实际档案根目录的绝对物理路径。确认官方 App 在 /Applications，使用原有受信的凭据引用，不将任何密钥写入命令、清单或文档。使用无 NODE_PATH、NODE_OPTIONS 的干净环境：

~~~sh
app='/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness'
entry="$DSH_HOME/profiles/desktop/node_modules/dsh-cluskit/desktop-companion.mjs"
ELECTRON_RUN_AS_NODE=1 "$app" "$entry" --home "$DSH_HOME" --payload-sha256 "$PAYLOAD_SHA256" --check
~~~

返回 dependencies_checked 仅表示载荷和运行时依赖检查，不代表已发模型请求或已有服务。

3. **只有明确授权从嵌入模式切换时**，在 DSH_HOME 下按以下方式配置。已有同名文件先核实，不覆盖其他控制面。两个文件均归自己所有，权限 0600，目录 0700，不用软链接。下面是示例：端口、凭据引用名、模型 ID 和上下文长度须与用户手选并核准的站点配置一致。斜杠是模型 ID 的一部分；不导入整个 desktop 目录、不复制密钥或提示词。此入口只允许本机 IPv4 回环、单路、单模型、纯文本；不接收其他插件和额外头。若站点明确配置了 defaultMaxTokens 和 streamIdleTimeoutMs，请在 magpie 下原样保留已审核的正整数，避免回落到不同的默认值。新助手仍须在 UI 手选模型。

- cluskit-control-plane.json

~~~json
{"version":1,"cognition":{"profile":"ops-cognition"}}
~~~

- profiles/ops-cognition/cordis.patch.yml

~~~json
[{"id":"llm-pi-ai","config":{"providers":{"magpie":{"api":"openai-completions","baseURL":"http://127.0.0.1:18801/v1","apiKeyEnv":"APPROVED_LOCAL_REFERENCE","models":[{"id":"group/mxflash","contextWindow":960000,"input":["text"]}]}}}}]
~~~

4. 在已核对的 DSH_HOME 工作目录和干净环境中，审核以上独立模型文件，固定其完整文件字节的 SHA-256 为 PROFILE_SHA256。授权后启动一个前台进程，不经过旧版本的 control-plane.mjs 启动脚本，也不要另启服务或第二个 GUI：

~~~sh
ELECTRON_RUN_AS_NODE=1 "$app" "$entry" --home "$DSH_HOME" --payload-sha256 "$PAYLOAD_SHA256" --start --profile-sha256 "$PROFILE_SHA256"
~~~

等到 ready、role=daemon、build 对应本次摘要前 12 位、cognitionEnabled=true 后，正常打开官方 Desktop。通过运维助手提交一条不含隐私的普通输入，核对单次发送、模型、原键、用量和可见回复；界面试答、进程启动及模型目录检查均不能替代这一步。不要重新提交历史 deferred 输入。

## 日常启停与恢复

控制面配置只是持久的运行模式，**不是登录自启**。只关再开 Desktop 且执行器仍正常运行时，无须再启动执行器。重启设备、退出终端或执行器意外退出后，先确认旧进程已经停止，再按上述同一版本和摘要启动一次执行器。未就绪之前不要提交新请求。

首次启用必须没有待接手的工作。此后，只有同一用户、同一物理安装/数据库与代际、同一配置文件和受核模型摘要、同一插件载荷并取得唯一的执行锁时，才可识别上次登记的原执行器。在 .cluskit-control-locks/desktop-companion.json 记录的本机登记不含消息、令牌、凭据或模型回复，不是新的任务账本，也不授权任何新操作。

- 进程中断时已冻结的请求保持原批次、原键和原预留量，未能证实的发送/用量标为未知，不会再发。原始 prepared 批次继续隔离，直到明确按原记录核对。
- 同一执行器留下且已落账、已退出的纯人工问题或待验收结果可原样展示。只有用户实际回答或验收才推进。已有操作、物理占用、排队执行、待投递命令、其他类型等待或即将到期的等待不自动接手。
- 登记缺失或不匹配且有未决事项时拒绝接管。切勿手工复制或修改登记。较早版本未登记的未决工作按原环境与原键单独核对。

## 退出、失败及回退

- 正常退出时先等任务收尾，关闭 Desktop，再向本进程发 SIGTERM 或 Ctrl-C 并等待退出。切回嵌入模式前，确认两端均已停止并核对账本，仅撤销此次新建的配置，恢复原配置后才重新打开 Desktop。保留 ops.db 和 sessions 原件。
- desktop_companion_pending_work 表示存在不能证明安全接管的输入、批次、任务、操作、定时源或隔离状态。此入口拒绝自动接手；先按原执行器、原键处理，不可删除凭据、以超时当作完成或另发请求。已延后的输入保持延后。启动时应停用其他写入方直至就绪。
- desktop_companion_profile / profile_digest：重新核实文件和授权摘要，不自动接受变化。payload / peer / runtime 类错误：核对构建及官方应用版本，禁止跳过检查。启动失败或所有权冲突时先核现有进程和原始状态，不盲目重启或新建任务。
