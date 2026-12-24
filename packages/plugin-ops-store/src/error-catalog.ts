// Browser-safe: the renderer and the durable call audit share the same error vocabulary.
export interface OpsErrorCopy { title:string; cause:string; action:string }
const copy=(title:string,cause:string,action:string):OpsErrorCopy=>({title,cause,action})
const transportAction='请检查连接，再到「受控 MCP」测试连接。'
export const opsErrorCatalog={
 incident_serving_adapter_unavailable:copy('实际服务恢复尚未接通','独立健康检查已通过，但缺少调度准入、业务探针和稳定窗口的核验。','请保留维护责任，接通并核验实际服务恢复后再关单。'),
 transport_timeout:copy('连接检查超时','12 秒内未完成连接检查。','请检查网络连接和服务响应时间。'),
 stdio_start_failed:copy('本地 MCP 程序启动失败','无法启动指定的可执行文件。','请检查文件路径和执行权限。'),
 invalid_mcp_stream:copy('MCP 数据格式错误','服务返回了无法解析的消息。','请确认服务使用 Stdio 模式，日志应输出到标准错误流。'),
 MCP_PROTOCOL_ERROR:copy('MCP 协议错误','服务返回了协议错误。','请核对服务版本和启动参数。'),
 mcp_check_failed:copy('MCP 检查失败','未能确定具体原因。','请按失败阶段核对配置和宿主日志。'),
 secret_in_tool_catalog:copy('工具目录包含凭据','已阻止导入敏感信息。','请从工具定义中移除凭据后重新同步。'),
 system_proxy_unavailable:copy('系统代理不可用','未找到可用的 HTTP 或 HTTPS 代理。','请检查系统代理配置，或关闭此服务的「使用系统代理」。'),
 system_proxy_failed:copy('系统代理连接失败','无法通过代理建立连接。','请检查代理是否运行并允许访问目标地址和端口。'),
 ssh_client_init_failed:copy('SSH 客户端初始化失败','本机无法创建 SSH 客户端，尚未连接此主机。','请检查插件的 ssh2 依赖与宿主运行环境。'),
 ssh_agent_unavailable:copy('SSH 代理不可用','宿主进程未找到 SSH_AUTH_SOCK。','请检查 SSH Agent 是否运行，或选择其他认证方式。'),
 ssh_private_key_invalid:copy('SSH 私钥解析失败','客户端无法读取所选私钥。','请核对私钥格式及解密口令。'),
 invalid_credential_envelope:copy('已保存的凭据无法读取','当前实例无法解密已保存的凭据。','请核对实例环境并重新配置该连接的凭据。'),
 ssh_transport_failed:copy('SSH 连接失败','连接未建立或已中断。',transportAction),
 ssh_transport_closed:copy('SSH 连接已关闭','SSH 对端关闭了连接。',transportAction),
 ssh_host_key_untrusted:copy('SSH 主机身份未通过核验','主机密钥与已配置的信任依据不一致，或信任文件不可用。','请通过可信渠道核对相应主机的指纹或 known_hosts。'),
 ssh_jump_forward_failed:copy('跳板转发失败','跳板未能建立前往目标主机的通道。','请检查跳板到目标的地址、端口与转发权限。'),
 remote_command_failed:copy('远端命令未能启动','目标 SSH 主机未接受执行请求。','请核对命令路径、账号权限及服务端日志。'),
 transport_closed:copy('MCP 连接中断','与 MCP 服务的连接已关闭。',transportAction),
 CONNECTION_CLOSED:copy('MCP 连接中断','与 MCP 服务的连接已关闭。',transportAction),
 REQUEST_TIMEOUT:copy('等待 MCP 响应超时','在本次请求的时限内未收到服务端回执。','请先核对调用记录与服务状态，不要盲目重发。'),
 receipt_archive_failed:copy('本地回执归档失败','已收到远端回执，但本地未能完成归档。','请检查应用工作区的写入权限和可用空间，不要重复调用工具。'),
 transport_write_failed:copy('传输写入失败','未能完成向 MCP 服务写入数据。',transportAction),
 outcome_unknown:copy('工具执行结果未确认','请求已经发出，但未收到可确认结果的回执；系统没有重发。','请先根据调用编号查询服务端记录，不要直接重复操作。'),
 MCP_INVALID_ARGUMENTS:copy('工具参数不符合要求','输入没有通过已审核的参数定义校验。','请核对参数名、类型和必填项。'),
 MCP_TOOL_ERROR:copy('远端工具执行失败','MCP 工具已返回失败结果。','请查看本次调用详情，核对输入和服务端状态。'),
 MCP_INVALID_RESULT:copy('工具返回结果格式异常','响应与已审核的输出定义不一致。','请核对服务端响应及工具定义。'),
 tool_not_authorized:copy('工具未获授权','该工具未获本次调用所需的有效授权。','请在「受控 MCP」复核此工具的权限。'),
 session_not_authorized:copy('当前会话无权调用','该工具未对这个会话开放。','请核对工具的会话开放范围。'),
 schema_drift_revoked:copy('工具定义已变化','服务端定义与授权时不同，旧授权不能继续使用。','请同步目录，在核对变更后重新授权此工具。'),
 connection_requires_sync:copy('连接需要同步','此连接尚无可用的已核对目录。','请启用并测试连接，然后同步工具目录。'),
 native_managed_tool_history_unverifiable:copy('工具历史结果无法核验','审计账本没有匹配这条结果的可信记录。','请按调用编号核对执行记录，不要将该条历史作为执行依据。'),
 native_managed_tool_history_hidden_in_checkpoint:copy('工具历史已被压缩','原始工具结果位于历史摘要之中。','需要查看原始信息时，请核对审计记录。'),
 native_managed_tool_grant_changed:copy('历史工具授权已变更','当前权限与历史调用时不同。','请以当前授权决定能否发起新的调用。'),
 ops_model_policy_not_enabled:copy('未启用任何模型','当前尚未配置协调或执行模型。','请在「设置 → Cluskit 运维 → 模型策略」配置所需模型。'),
 ops_context_budget_exceeded:copy('内容超出模型长度限制','本轮对话、资料与预留回复超过了模型可用的上下文窗口。','请精简输入、移除部分附件，或改用上下文更大的模型。'),
 attachment_budget_unbounded:copy('无法估算附件长度','当前模型未声明支持的附件长度限制，无法安全计算输入大小。','请改用纯文本，或更换支持该附件类型的模型。'),
 unknown_output_reservation:copy('模型输出上限未配置','当前模型未设置合法的上下文窗口或最大输出限制。','请在「设置 → 模型」核对上下文与最大输出配置。'),
 ops_context_not_exactly_admitted:copy('上下文资料与本轮请求不一致','实际发送的内容与已登记的任务资料不匹配，已阻止发送。','请重新发起本轮对话，并核对当前任务与附件。'),
 inherited_private_context_blocked:copy('不能直接跨会话发送助手资料','普通会话不能直接沿用运维助手的私有历史记录。','请回到运维助手继续，或新建空白普通会话。'),
 private_session_auxiliary_request_blocked:copy('不能转发未脱敏的助手历史','辅助请求不能直接使用未经筛选的运维会话历史。','请在原运维助手中查看历史记录。'),
 ops_physical_wire_unavailable:copy('模型未就绪或配置有误','当前所选模型尚未完成配置、缺少有效密钥，或相关服务尚未就绪。','请在「设置 → 模型」检查接口和密钥，再到「Cluskit 运维 → 模型策略」测试连通性。'),
 assistant_already_bound:copy('运维助手已绑定','另一个会话已关联为运维助手。','请打开已有助手，或检查会话绑定设置。'),
 assistant_event_conflict:copy('消息编号已被使用','相同消息编号对应的原文或任务引用不同；原输入与冲突记录已保留。','请核对原消息，不要用同一编号提交另一条内容。'),
 assistant_rebind_pending:copy('当前助手还有未完成的事项','仍有待处理消息、运行中任务或待答复问题，切换会话会失去处理入口。','请先结清或停止这些待办事项，再更换助手会话。'),
 assistant_stopped_input_requires_new_event:copy('原任务已停止','释放的旧输入不能自动恢复已停止任务或重新创建委托。','如需继续，请明确重新委托并提交一条新消息。'),
 invalid_assistant_input:copy('助手输入不符合要求','消息、编号、任务版本或附件引用不符合受理条件；单条原文最多 48 KiB。','请检查内容大小和任务引用后重新提交。'),
 assistant_binding_conflict:copy('助手展示已变化','这次操作使用的展示绑定版本已经过期。','请刷新当前助手，再按最新版本操作。'),
 assistant_identity_rebind_required:copy('需要完整的助手换绑操作','直接修改展示会话不能保留来源、退役水位和幂等回执。','请使用更换助手会话入口。'),
 assistant_target_scope_denied:copy('目标会话不能用于换绑','该会话已经归属过助手，或含有需要隔离的退役历史。','请选择新的会话作为助手展示。'),
 assistant_rebind_required:copy('助手已经绑定其他会话','已有逻辑助手及当前展示绑定。','请通过更换助手会话入口操作。'),
 invalid_assistant_identity:copy('助手绑定参数无效','会话、版本、请求键或历史水位未通过检查。','请刷新助手后重试这次操作。'),
 assistant_scope_denied:copy('当前会话不是运维助手','此入口只接受已绑定个人助手的输入。','请先打开运维助手，再提交消息。'),
 assistant_task_scope_denied:copy('任务不属于当前助手','指定任务与当前个人助手的归属不一致。','请在对应助手中补充该任务，或重新委托新工作。'),
 stale_task_revision:copy('任务版本已变化','补充消息引用的要求或控制版本已经过期。','请刷新任务详情，核对当前要求后重新提交。'),
 assistant_admission_unavailable:copy('助手服务尚未就绪','后台输入受理服务还在初始化或尚未连接。','请稍候重试，或重启 DSH 后再试。'),
 assistant_router_unavailable:copy('暂时无法回复','消息已保存，但助手模型暂时未能处理。','请检查模型设置，再从消息下方点击重试。'),
 assistant_router_input_budget:copy('消息过长','消息和相关资料超过当前模型能读取的长度。','请分成几条消息发送。'),
 router_batch_indeterminate:copy('消息发送中断','未能确认结果，系统没有自动重试。','请从原消息下方查看发送记录。'),
 stale_router_epoch:copy('请求已失效','助手会话或模型设置已变化。','请查看最新消息，确认是否需要重新发送。'),
 router_reference_drift:copy('查询依据已变化','已读取的任务、控制版本或查询成员不再与当前记录一致。','请重新查询当前记录后再决定。'),
 router_budget_exhausted:copy('路由单批调用已达上限','本批路由请求的调用次数达到上限（或历史记录中预留 token 超过旧版单批上限），请求在发送前被本地拦截。','请精简或拆分问题后重试；如为历史记录，升级后已对齐原生 DSH 不再按 maxTokens 硬拦。'),
 router_attempt_not_unknown:copy('请求状态已变化','这次请求已经结束或无法继续操作。','请刷新消息记录。'),
 router_context_scope_denied:copy('查询引用不属于当前协调范围','来源、批次或对象关联不能支持这次读取。','请通过当前助手重新查询，使用返回的有效引用。'),
 router_query_validation_unavailable:copy('查询核验服务未就绪','当前宿主无法核验已保存查询的来源与版本。','请检查运行服务，原输入和查询证据会保留。'),
 assistant_projection_writer_unavailable:copy('消息暂时无法显示','内容已保存，当前无法更新会话。','请重新打开助手，无需重复提交。'),
 assistant_projection_not_persisted:copy('消息暂时无法显示','内容已保存，但会话写入尚未完成。','请检查本地存储后重新打开助手，无需重复提交。'),
 assistant_runtime_unavailable:copy('任务执行服务未就绪','当前宿主尚未装配任务运行时。','请检查运行服务，原任务和输入会保留。'),
 runtime_budget_exhausted:copy('任务模型预算已用尽','已确认用量与尚未确认的预留额度达到任务上限。','请先核对预算和未确认用量；后继执行不会重置原任务额度。'),
 runtime_control_changed:copy('任务控制已变化','执行引用的控制版本已失效。','请刷新任务详情，核对暂停、继续或停止状态。'),
 stale_runtime_assignment:copy('执行归属已失效','此执行的代际、合同或认知归属已变化。','请查看当前执行记录；旧结果只保留为证据。'),
 stale_runtime_question:copy('问题版本已变化','原问题已被回答或不再属于当前要求。','请核对详情中仍待答复的问题。'),
 runtime_acceptance_not_admissible:copy('当前报告暂不可验收','报告已过期，或任务状态与要求已发生变化。','请刷新任务详情查看最新报告和待办条件后再确认。'),
 runtime_operation_unsettled:copy('外部操作尚未结算','任务仍有需要核对的远端执行记录。','请先核对原操作回执，不能仅凭报告结束任务。'),
 runtime_wait_unsettled:copy('任务仍有未结等待','当前任务所需条件尚未全部满足。','请先处理问题或核对等待条件。'),
 runtime_dependency_cycle:copy('任务依赖形成循环','新增依赖会使任务相互等待。','请调整前后顺序，保留可以实际满足的依赖。'),
 runtime_dependency_not_admissible:copy('依赖依据不适用','前置任务、合同版本或当前状态不能支持这条依赖。','请核对前置成果与要求的版本。'),
 runtime_resource_checker_unavailable:copy('资源等待尚未接通','当前没有可验证该资源条件的消费者。','请使用已接通的等待类型，或先完成人工核对。'),
 runtime_settings_conflict:copy('运行设置已变化','提交依据的设置版本已过期。','请读取最新设置后再修改。'),
 runtime_owner_required:copy('后台执行进程未就绪','当前窗口仅负责界面展示，后台任务执行服务未启动或由其他进程占用。','请检查主运行服务状态，勿重复启动冲突实例。'),
 runtime_contract_changed:copy('任务要求已变化','执行冻结的合同版本与当前要求不同。','请核对新要求后明确继续任务。'),
 runtime_wire_scope_denied:copy('模型请求超出执行范围','发送内容或执行身份与已冻结的任务依据不一致。','请查看执行记录，重新核对当前任务和材料。'),
 reserved_tool:copy('工具需受控调用','此业务工具不能直接开放给模型调用。','请使用已审核的业务流程。'),
 mcp_dynamic_read_requires_fixed_child:copy('动态分发工具不能整体审为只读','例如 clus_call_readonly 可按参数动态调用多个工具，不能直接授予只读放行。','请切换为按域暴露模式后单独审核底层只读工具，或使用固定封装的只读能力。'),
 mcp_known_destructive_cannot_be_read:copy('破坏性工具不能审为只读','服务定义声明该工具具有破坏性。','请改选「设备动作，逐次批准」或对应的固定工作流能力。'),
 mcp_known_destructive_risk_required:copy('破坏性工具必须保留破坏性风险等级','服务声明该工具具有破坏性，不能降级为普通写入。','请将风险选择为「破坏性，二次确认」后重试。'),
 invalid_manual_mcp_target_mapping:copy('目标字段映射不符合要求','设备动作工具须在定义中禁用额外未声明参数（additionalProperties: false），且目标字段须为字符串数组或节点地址字符串字段。','请打开「参数与审核依据」核对字段名（如 targets 或 nodes）与参数定义后重试。'),
 invalid_manual_mcp_binding:copy('工具能力绑定参数无效','手工同步能力绑定缺少有效连接、版本或标准映射配置。','请同步工具列表后重试，并核对能力名称与目标字段。'),
 invalid_mcp_semantic_review:copy('语义审核提交参数无效','能力名称缺失、实际影响选项不受支持，或工具定义本身存在异常。','请填写合法能力名称并选择有效影响类型后重试。'),
 action_provider_identity_unavailable:copy('尚未确认服务端身份版本','当前连接还没有有效的工具握手与服务端版本记录。','请先在卡片上点击「测试连接」并「同步工具列表」后再审核。'),
 manual_mcp_capability_unverified:copy('受控动作能力声明超出允许范围','手动 MCP 能力当前仅支持单次发起（start），不支持未经验证的查证或回滚声明。','请重新打开审核弹窗并按默认能力提交。'),
 serving_tool_unavailable:copy('未找到服务准入或摘流量工具','当前连接目录缺少 clusops_online 或 clusops_offline 定义。','请同步工具列表并确认服务已暴露 clusops 能力域。'),
 action_native_metadata_unavailable:copy('原生动作元数据工具不可用','缺少 clus_tool_schema 或 task_status 定义，无法预演原生能力。','请同步工具列表并确认服务提供完整的元数据工具。'),
 action_native_child_unverified:copy('原生子工具定义未通过核验','目标原生工具缺少破坏性声明或输入定义不完整。','请核对服务端版本并重新同步工具列表。'),
 action_native_route_unavailable:copy('原生动作执行路由不可用','服务端未声明受支持的直接或代理调用方式。','请升级服务端工具或改用逐次批准的设备动作绑定。'),
 mcp_confirmation_unavailable:copy('无法请求用户确认','本次操作未能进入原生确认流程，未发送请求。','请在当前运维助手内重试，并保持会话打开。'),
 mcp_confirmation_denied:copy('未确认 MCP 操作','用户未同意，本次请求未发送。','如确有需要，请重新发起并逐项核对。'),
 mcp_confirmation_stale:copy('操作确认已失效','运维运行代数已变化，本次请求未发送。','请在当前设置下重新核对并确认。'),
 mcp_confirmation_arguments_unsafe:copy('参数无法安全展示','参数包含凭据、控制字符或超出审批显示上限，本次请求未发送。','请缩小操作范围，勿在参数中填写连接凭据。'),
 mcp_confirmation_already_sent:copy('该请求已发送过','原始调用编号已经领用，系统没有重发。','请先查询原调用的执行结果。'),
 credential_unavailable:copy('连接凭据不可用','所选认证方式没有可用凭据。','请检查凭据配置，不要在会话内粘贴密码或密钥。'),
 connection_in_use:copy('MCP 服务仍有未结作业或扫描','当前服务仍关联未结算的操作或设备发现扫描，暂不能删除。','请先核对并结算在途作业或等待扫描结束后再试。'),
 connection_has_pending_drafts:copy('MCP 服务仍有待确认的计划草案','当前服务关联的业务计划尚未完成审批，暂不能删除。','请先在对话卡片中确认或取消该计划草案后再试。'),
 connection_referenced_by_benchmark_preview:copy('MCP 服务已关联不可变的基准测试记录','该服务包含受审计保护的基准预演关联记录，不能直接移除。','可先停用服务，或在「备份与恢复」中重置全部插件数据。'),
 reset_unsettled_work:copy('仍有未结算的作业或占用记录','尚有在途作业、未解除物理占用或未结束等待，默认禁止直接清空。','请先核对处理，或在确认弹窗中勾选强制一并清空本机记录后再重试。'),
 reset_pending_in_progress:copy('已登记全部数据重置','当前实例正在等待退出以完成数据清空，暂不能创建备份或恢复。','请退出并重启 DSH 完成重置，或先取消待执行的重置。'),
 invalid_reset_scopes:copy('重置范围无效','未选择有效的重置数据类别。','请至少勾选一项要清空的数据类别后重试。'),
 reset_scope_referenced_by_history:copy('所选配置仍被历史记录引用','当前保留的会话或历史记录仍引用了要清空的 MCP 服务，无法单独删除。','请同时勾选「会话、任务与执行轨迹」后重新执行重置。'),
 reset_templates_require_conversations:copy('模板/Skill/记忆需与会话记录一并重建','受不可变审计保护约束，单独清空模板、Skill 或记忆需要同步重建业务库。','请同时勾选「会话、任务与执行轨迹」后重试。'),
 assistant_attachment_unsupported:copy('不支持的文件格式','所选文件格式不在当前受理范围之内。','请改用表格（.xlsx/.xls/.ods/.csv/.tsv）、文档（.docx/.doc/.pptx/.ppt/.pdf）、常见文本或受控制品格式后重试。'),
 assistant_attachment_too_large:copy('超出单文件大小上限','超出单文件 10 GB 上限（选文件即拦截），无法作为会话附件导入。','请移除或替换为合规文件。'),
 assistant_attachment_duplicate:copy('已添加同名同大小文件','当前草稿已包含相同文件名与大小的附件。','请移除重复项或更换文件后再试。'),
 assistant_attachment_invalid_path:copy('文件名或路径非法','文件名包含控制字符、路径分隔符或不可用字符。','请重命名文件为安全文件名后重新选择。'),
 assistant_attachment_receipt_invalid:copy('附件上传回执无效','宿主未能核验所选文件的原生上传回执（可能已过期或会话已变化）。','请移除该附件后重新选择上传。'),
 assistant_attachment_invalid_utf8:copy('文本文件编码不受支持','该文本文件不是合法 UTF-8 编码或包含空字节/危险脚本标签。','请转换为 UTF-8 纯文本后重试。'),
 sftp_space_insufficient:copy('远端暂存空间不足','目标暂存目录可用空间低于所需空间（需 ≥ 2 × 文件大小）。','请切换至大容量磁盘目录（如 /data/staging）或清理过期暂存后重试。'),
 sftp_checksum_mismatch:copy('远端文件校验不一致','SFTP 上传完成后远端 SHA256 校验与本地不匹配，临时文件已丢弃。','请检查网络链路与磁盘健康后重新投递。'),
 mcp_staging_unsupported:copy('当前 MCP 连接不支持自动文件投递','该传输方式未配置伴生上传端点或制品库地址。','请改用 SSH MCP 连接，或手动提供远端可访问路径 / 制品库 URL。'),
 mcp_staging_path_requires_confirmation:copy('本地文件外发需用户确认','提示词直接指定的本机路径不会静默读取并上传至远端 MCP。','请在「本地文件投递确认」卡片中核对哈希与目标后点击确认。'),
 mcp_staging_web_local_path_blocked:copy('Web 模式无法读取本机路径','当前通过远端 Web 访问，无法直接访问您电脑上的本地路径。','请通过对话框附件按钮选择上传该文件。'),
 credential_scope_violation:copy('凭据作用域不匹配（已拦截）','目标节点不在所选凭据的绑定作用域之内，已阻止跨主机发送凭据。','请在「本地加密凭据库」核对绑定范围，或为目标节点配置专属凭据。'),
 credential_auth_failed:copy('节点认证失败（已触发熔断）','远端返回认证失败或权限拒绝，为防止账号锁定已暂停依赖任务。','请在认证卡片或「本地加密凭据库」更新密码并单节点验证恢复。'),
 credential_plaintext_in_chat:copy('检测到疑似明文密码或私钥','请勿在对话框中直接粘贴密码或私钥原文。','请删除敏感内容，改用安全凭据补录卡或「设置 → MCP 与能力开放 → 本地加密凭据库」。'),
} as const satisfies Record<string,OpsErrorCopy>
const generic=copy('运维请求失败','本次操作未能完成。','请按调用编号核对日志。')
const transportReasons:Readonly<Record<string,string>>={ECONNRESET:'对端重置了连接。',ECONNREFUSED:'对端拒绝连接。',ETIMEDOUT:'等待连接或握手超时。',ENOTFOUND:'无法解析主机名。',EHOSTUNREACH:'目标主机不可达。',AUTHENTICATION:'SSH 认证未通过。'}
const atom=(text:string,n:number)=>text.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu,' ').trim().slice(0,n)
export function lookupOpsError(code:string):OpsErrorCopy|undefined{
 if(code.startsWith('ssh_transport_failed:')){
  const reason=code.slice('ssh_transport_failed:'.length)
  if(reason==='AUTHENTICATION')return copy('SSH 认证失败','服务器拒绝了当前登录凭据。','请核对用户名、认证方式和密码或私钥。')
  const why=Object.hasOwn(transportReasons,reason)?transportReasons[reason]:undefined
  return why?{...opsErrorCatalog.ssh_transport_failed,cause:why}:opsErrorCatalog.ssh_transport_failed
 }
 return Object.hasOwn(opsErrorCatalog,code)?opsErrorCatalog[code as keyof typeof opsErrorCatalog]:undefined
}
export interface OpsErrorContext {connectionName?:string|undefined;toolName?:string|undefined;detail?:string|undefined;callId?:string|undefined;retried?:boolean|number|undefined}
/** detail is a pre-redacted transport description, never raw arguments, stderr or a remote error body. */
export function formatOpsError(code:string,ctx:OpsErrorContext={}):string{
 const safeCode=/^[\w:-]{1,96}$/.test(code)?code:'ops_request_failed'
 const {title,cause,action}=lookupOpsError(safeCode)??generic
 const location=[ctx.connectionName,ctx.toolName].filter((x):x is string=>Boolean(x)).map(x=>atom(x,100)).join(' / ')
 const receipt=ctx.callId&&/^[a-zA-Z0-9-]{1,64}$/.test(ctx.callId)?' (call '+ctx.callId+')':''
 return title+'：'+(location?'「'+location+'」':'')+cause+(ctx.detail?' '+atom(ctx.detail,640):'')+
  (ctx.retried?' 已在发送前重连 1 次。':'')+' '+action+' ['+safeCode+']'+receipt
}
/** Recognize known machine codes only; never echo raw, potentially credential-bearing RPC text. */
export function findOpsError(text:string):string|undefined{
 const tokens=text.match(/[A-Za-z][A-Za-z\d_]*(?::[A-Za-z\d_-]+)?/g)??[]
 return tokens.find(code=>lookupOpsError(code)!==undefined)
}
