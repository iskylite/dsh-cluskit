/**
 * Cluskit2-MCP configmgt 的只读能力目录（docs/SPEC/10 §二）。
 * 取自 internal/domain/configmgt 的 getter/setter 与 etc/baselines/*.yaml；
 * 这是设置页第 5 分页「基线与组合模板」与回填草案校验用的唯一枚举来源。
 * 严禁在此之外添加「自定义 Shell / YAML 脚本」或虚构的带外字段。
 */
export type ConfigCapability='check_only'|'updatable'
export type ConfigPostAction='NONE'|'RESET'|'REBOOT'
export type ConfigDomain='outband'|'inband'

export interface ConfigFieldDef{name:string;type:'bool'|'string'|'int'|'enum'|'list'|'hash';enumValues?:readonly string[];description?:string}
export interface ConfigInstanceDef{
 domain:ConfigDomain;group:string;instance:string
 capability:ConfigCapability;postaction:ConfigPostAction
 fields:readonly ConfigFieldDef[];description?:string
}

const f=(name:string,type:ConfigFieldDef['type'],enumValues?:readonly string[],description?:string):ConfigFieldDef=>{const d:ConfigFieldDef={name,type};if(enumValues)d.enumValues=enumValues;if(description)d.description=description;return d}

export const configmgtCatalog:readonly ConfigInstanceDef[]=[
 // ---- 带外配置：BMCConfig / ESWConfig（Redfish 对账，postaction NONE） ----
 {domain:'outband',group:'BMCConfig',instance:'bmc_snmptrap_notification',capability:'updatable',postaction:'NONE',
  description:'BMC SNMP Trap 通知（Redfish 对账）',
  fields:[f('ServiceEnabled','bool'),f('TrapVersion','enum',['V1','V2','V3']),f('CommunityName','string'),f('TrapV3User','string'),
   f('AlarmSeverity','list',['Urgency','Critical','NCritical','Info']),f('TrapServer','list',undefined,'IP:Port 列表')]},
 {domain:'outband',group:'BMCConfig',instance:'bmc_ntp_service',capability:'updatable',postaction:'NONE',
  description:'BMC NTP 服务（Redfish 对账）',
  fields:[f('ServiceEnabled','bool'),f('PreferredNtpServer','string'),f('AlternateNtpServer','string'),f('ExtraNtpServer','string'),f('PollIntervalSec','int')]},
 {domain:'outband',group:'ESWConfig',instance:'esw_snmptrap_notification',capability:'updatable',postaction:'NONE',
  description:'交换机 SNMPTrap（{TrapServerAddress} {TrapServerPort} {CommunityName}）',
  fields:[f('value','list',undefined,'每行 {TrapServerAddress} {TrapServerPort} {CommunityName}')]},
 // ---- 带外/硬件固件：BMCFirmware（默认 bmc、bios；可扩展 x40_dcuvbios_fw_version、shca） ----
 {domain:'outband',group:'BMCFirmware',instance:'bmc',capability:'updatable',postaction:'RESET',description:'BMC 固件（ActiveBMC；更新后仅复位 BMC，主机不重启）',fields:[f('version','string')]},
 {domain:'outband',group:'BMCFirmware',instance:'bios',capability:'updatable',postaction:'REBOOT',description:'BIOS 固件（更新后需重启主机）',fields:[f('version','string')]},
 {domain:'outband',group:'BMCFirmware',instance:'x40_dcuvbios_fw_version',capability:'updatable',postaction:'REBOOT',description:'x40 DCU VBIOS 固件（可选；更新后需重启主机）',fields:[f('version','string')]},
 {domain:'outband',group:'BMCFirmware',instance:'shca',capability:'updatable',postaction:'REBOOT',description:'SHCA IB 网卡 hca / 交换机 sw 固件（可选；更新后需重启主机）',fields:[f('kind','enum',['hca','sw']),f('version','string')]},
 // ---- 带内只读：check_only（只有 getter） ----
 {domain:'inband',group:'cpu_memory',instance:'cpu_cores_num',capability:'check_only',postaction:'NONE',fields:[f('value','int')]},
 {domain:'inband',group:'cpu_memory',instance:'cpu_model',capability:'check_only',postaction:'NONE',fields:[f('value','string')]},
 {domain:'inband',group:'cpu_memory',instance:'cpu_threads_num',capability:'check_only',postaction:'NONE',fields:[f('value','int')]},
 {domain:'inband',group:'cpu_memory',instance:'memory_dimm_size',capability:'check_only',postaction:'NONE',fields:[f('value','string')]},
 {domain:'inband',group:'os',instance:'os_version',capability:'check_only',postaction:'NONE',fields:[f('value','string')]},
 {domain:'inband',group:'os',instance:'os_kernel_version',capability:'check_only',postaction:'NONE',fields:[f('value','string')]},
 {domain:'inband',group:'ib',instance:'ib_openibd_status',capability:'check_only',postaction:'NONE',fields:[f('value','string')]},
 {domain:'inband',group:'ib',instance:'ib_hca_pcie_lnk_speed',capability:'check_only',postaction:'NONE',fields:[f('value','string')]},
 {domain:'inband',group:'ib',instance:'ib_hca_pcie_lnk_width',capability:'check_only',postaction:'NONE',fields:[f('value','string')]},
 {domain:'inband',group:'dcu',instance:'hydcu_sclk',capability:'check_only',postaction:'NONE',fields:[f('value','string')]},
 {domain:'inband',group:'dcu',instance:'hydcu_mclk',capability:'check_only',postaction:'NONE',fields:[f('value','string')]},
 {domain:'inband',group:'dcu',instance:'hydcu_pclk',capability:'check_only',postaction:'NONE',fields:[f('value','string')]},
 {domain:'inband',group:'dcu',instance:'hydcu_perf_level',capability:'check_only',postaction:'NONE',fields:[f('value','string')]},
 // ---- 带内支持更新：basic_param / kernel / ib / dcu / 快捷服务 ----
 {domain:'inband',group:'basic_param',instance:'selinux_status',capability:'updatable',postaction:'REBOOT',fields:[f('value','string')]},
 {domain:'inband',group:'basic_param',instance:'default_target',capability:'updatable',postaction:'NONE',fields:[f('value','string')]},
 {domain:'inband',group:'basic_param',instance:'time_zone',capability:'updatable',postaction:'NONE',fields:[f('value','string')]},
 {domain:'inband',group:'basic_param',instance:'tuned_active_profile',capability:'updatable',postaction:'NONE',fields:[f('value','string')]},
 {domain:'inband',group:'basic_param',instance:'ulimits',capability:'updatable',postaction:'NONE',fields:[f('value','string')]},
 {domain:'inband',group:'basic_param',instance:'disabled_service_list',capability:'updatable',postaction:'NONE',fields:[f('value','string')]},
 {domain:'inband',group:'kernel',instance:'sysctl_config',capability:'updatable',postaction:'NONE',fields:[f('value','string')]},
 {domain:'inband',group:'kernel',instance:'kernel_numa_balancing',capability:'updatable',postaction:'NONE',fields:[f('value','string')]},
 {domain:'inband',group:'ib',instance:'ib_driver_version',capability:'updatable',postaction:'REBOOT',fields:[f('value','string')]},
 {domain:'inband',group:'ib',instance:'ib_hca_fw_version',capability:'updatable',postaction:'REBOOT',fields:[f('value','string')]},
 {domain:'inband',group:'dcu',instance:'hydcu_driver_version',capability:'updatable',postaction:'REBOOT',fields:[f('value','string')]},
 {domain:'inband',group:'dcu',instance:'hydcu_vbios_version',capability:'updatable',postaction:'REBOOT',fields:[f('value','string')]},
 {domain:'inband',group:'dcu',instance:'hydcu_hysw_version',capability:'updatable',postaction:'REBOOT',fields:[f('value','string')]},
 {domain:'inband',group:'dcu',instance:'hydcu_boost_profile',capability:'updatable',postaction:'NONE',fields:[f('value','string')]},
 {domain:'inband',group:'service_chronyd',instance:'service_chronyd_master_server',capability:'updatable',postaction:'NONE',fields:[f('value','string')]},
 {domain:'inband',group:'service_chronyd',instance:'service_chronyd_rtcsync',capability:'updatable',postaction:'NONE',fields:[f('value','string')]},
 {domain:'inband',group:'service_chronyd',instance:'service_chronyd_status',capability:'updatable',postaction:'NONE',fields:[f('value','string')]},
 {domain:'inband',group:'service_nfs',instance:'service_nfs_server_exports',capability:'updatable',postaction:'NONE',fields:[f('value','string')]},
 {domain:'inband',group:'service_nfs',instance:'service_nfs_server_status',capability:'updatable',postaction:'NONE',fields:[f('value','string')]},
 {domain:'inband',group:'service_nfs',instance:'service_nfs_client_mount',capability:'updatable',postaction:'NONE',fields:[f('value','string')]},
 {domain:'inband',group:'service_nfs',instance:'service_nfs_client_autostart',capability:'updatable',postaction:'NONE',fields:[f('value','string')]},
]

const byInstance=new Map(configmgtCatalog.map(x=>[x.instance,x]))
export function configInstanceDef(instance:string):ConfigInstanceDef|undefined{return byInstance.get(instance)}
export const configmgtCapabilities:readonly ConfigCapability[]=['check_only','updatable']
export const configmgtPostActions:readonly ConfigPostAction[]=['NONE','RESET','REBOOT']
export const RESET_REQUIRED_INSTANCES:readonly string[]=configmgtCatalog.filter(x=>x.postaction==='RESET').map(x=>x.instance)
export const REBOOT_REQUIRED_INSTANCES:readonly string[]=configmgtCatalog.filter(x=>x.postaction==='REBOOT').map(x=>x.instance)
export function catalogGroups(domain?:ConfigDomain){
 const out=new Map<string,ConfigInstanceDef[]>()
 for(const e of configmgtCatalog)if(!domain||e.domain===domain){const a=out.get(e.group);if(a)a.push(e);else out.set(e.group,[e])}
 return [...out].map(([group,instances])=>({group,instances}))
}

export interface ClusbenchRuncEntry {
 caseId:string
 tool:'runc_case_list'|'runc_exec'
 dryRunSupported:boolean
 description:string
 defaultArgs:Record<string,unknown>
}

/**
 * Cluskit2-MCP 性能测试严格对齐 clusbench.core 与 clusbench.runc（§6.3）。
 * 支持通过 runc_case_list 发现容器化用例，通过 runc_exec(dry_run=true) 预检容器压测参数。
 */
export const clusbenchRuncCatalog:readonly ClusbenchRuncEntry[]=[
 {
  caseId:'runc.discovery.case_list',
  tool:'runc_case_list',
  dryRunSupported:true,
  description:'列出远端 Cluskit2-MCP 已注册的 clusbench.runc 容器压测用例目录（只读）',
  defaultArgs:{},
 },
 {
  caseId:'runc.hpl.container',
  tool:'runc_exec',
  dryRunSupported:true,
  description:'容器化 HPL 算力基准测试（支持 dry_run=true 预演校验）',
  defaultArgs:{case_name:'hpl',dry_run:true},
 },
 {
  caseId:'runc.rccl.container',
  tool:'runc_exec',
  dryRunSupported:true,
  description:'容器化 RCCL/集合通信带宽测试（支持 dry_run=true 预演校验）',
  defaultArgs:{case_name:'rccl',dry_run:true},
 },
 {
  caseId:'runc.stream.container',
  tool:'runc_exec',
  dryRunSupported:true,
  description:'容器化 STREAM 内存带宽测试（支持 dry_run=true 预演校验）',
  defaultArgs:{case_name:'stream',dry_run:true},
 },
]
