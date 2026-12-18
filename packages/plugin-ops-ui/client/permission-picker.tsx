import {useCallback,useEffect,useState,type ReactNode} from 'react'
import {
 Button,
 IconChevronDownOutlineRegular,
 Menu,
 PermissionIconAutoReviewMedium,
 PermissionIconAutoReviewRegular,
 PermissionIconFullAccessMedium,
 PermissionIconFullAccessRegular,
 PermissionIconReadOnlyMedium,
 PermissionIconReadOnlyRegular,
 PermissionIconWorkspaceWriteMedium,
 PermissionIconWorkspaceWriteRegular,
 RiskConfirmation,
 type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type {PermissionMode} from '../src/policy.ts'

export interface PermissionPickerProps {
 sessionId:string
 call:<T>(method:string,request:object)=>Promise<T>
 disabled?:boolean
}

const MODE_META:Record<PermissionMode,{label:string;badge?:string;desc:string;menuIcon:ReactNode;triggerIcon:ReactNode}>={
 'read-only':{
  label:'仅可查看',
  desc:'仅允许只读 MCP 与查台账，全面阻断集群与工作区写操作。',
  menuIcon:<PermissionIconReadOnlyRegular/>,
  triggerIcon:<PermissionIconReadOnlyMedium/>,
 },
 'workspace-write':{
  label:'工作区内修改',
  desc:'允许修改本地工作区报告与草稿文件，写入远端集群仍须弹审批卡。',
  menuIcon:<PermissionIconWorkspaceWriteRegular/>,
  triggerIcon:<PermissionIconWorkspaceWriteMedium/>,
 },
 'full-access':{
  label:'完全权限',
  desc:'放行常规写变更与待调试新机重启；仍守住在役节点、物理锁、不可逆销毁与交付签收红线。',
  menuIcon:<PermissionIconFullAccessRegular/>,
  triggerIcon:<PermissionIconFullAccessMedium/>,
 },
 'auto-review':{
  label:'自动审查',
  badge:'EXP',
  desc:'只读工具零阻塞直放，写集群 / 重启 / 压测由运行时自动弹单卡审批。',
  menuIcon:<PermissionIconAutoReviewRegular/>,
  triggerIcon:<PermissionIconAutoReviewMedium/>,
 },
}

const ORDER:PermissionMode[]=['read-only','workspace-write','full-access','auto-review']

const FULL_ACCESS_DESCRIPTION=[
 '在「完全权限」下，助手将自动批准常规配置写入、BMC 复位及「待调试」新机的批量重启与压测（仅影响运维助手，不影响普通会话）。',
 '',
 '以下硬性安全护栏始终生效，绝不绕过：',
 '1. 设置中未启用的 MCP 服务或工具 — 绝对拒绝调用',
 '2. 物理设备互斥锁冲突 / 身份冲突覆盖 — 强制拦截',
 '3. 在役节点隔离/重启/独占压测 · 不可逆销毁 · 正式交付签收 — 保留单卡确认',
 '4. 外部感知自动任务永远仅只读；用户显式要求先确认的指令必尊重',
].join('\n')

/**
 * V2 §5.5 运维助手独立 4 档权限选择器（挂载于 Composer `conversation.input.permission` 槽位，
 * 1:1 对齐 DSH 原生 PermissionSelect 菜单、盾牌图标、EXP 徽标与 RiskConfirmation 安全护栏弹窗）。
 */
export function AssistantPermissionPicker({sessionId,call,disabled}:PermissionPickerProps){
 const [mode,setMode]=useState<PermissionMode>('auto-review')
 const [open,setOpen]=useState(false)
 const [confirmFull,setConfirmFull]=useState(false)
 const [acknowledged,setAcknowledged]=useState(false)
 const [busy,setBusy]=useState(false)

 useEffect(()=>{
  let cancelled=false
  void call<{mode:PermissionMode}>('getPermissionMode',{sessionId})
   .then(res=>{if(!cancelled&&res?.mode)setMode(res.mode)})
   .catch(()=>{})
  return ()=>{cancelled=true}
 },[sessionId,call])

 const applyMode=useCallback(async(next:PermissionMode,confirmedFullAccess=false)=>{
  setBusy(true)
  try{
   const res=await call<{mode:PermissionMode}>('setPermissionMode',{sessionId,mode:next,confirmedFullAccess})
   if(res?.mode)setMode(res.mode)
   setOpen(false)
   setConfirmFull(false)
   setAcknowledged(false)
  }catch{
   // Keep current mode on error
  }finally{
   setBusy(false)
  }
 },[sessionId,call])

 const pick=useCallback((id:string)=>{
  const next=id as PermissionMode
  setOpen(false)
  if(next===mode)return
  if(next==='full-access'){
   setAcknowledged(false)
   setConfirmFull(true)
   return
  }
  void applyMode(next,false)
 },[mode,applyMode])

 const items:MenuEntry[]=ORDER.map(item=>{
  const meta=MODE_META[item]
  return {
   id:item,
   icon:meta.menuIcon,
   label:meta.badge?(
    <span className="cluskit-perm-option-label" aria-label={`${meta.label} ${meta.badge}`}>
     <span className="cluskit-perm-option-text">{meta.label}</span>
     <span className="cluskit-perm-badge">{meta.badge}</span>
    </span>
   ):meta.label,
  }
 })

 const current=MODE_META[mode]
 return <div className="cluskit-permission-picker" data-permission-mode={mode}>
  <Menu
   open={open}
   items={items}
   selectedId={mode}
   onSelect={pick}
   onClose={()=>setOpen(false)}
   side="top"
   portal
   anchor={
    <Button
     size="sm"
     variant="ghost"
     className="cluskit-perm-trigger"
     disabled={disabled||busy||confirmFull}
     aria-label={`访问模式，当前：${current.label}`}
     title={current.desc}
     data-testid="cluskit-permission-trigger"
     onClick={()=>setOpen(v=>!v)}
    >
     <span className="cluskit-perm-icon" aria-hidden="true">{current.triggerIcon}</span>
     <span className="cluskit-perm-label">{current.label}</span>
     <span className="cluskit-perm-chevron" data-open={open?'true':'false'} aria-hidden="true">
      <IconChevronDownOutlineRegular/>
     </span>
    </Button>
   }
  />
  {confirmFull&&<RiskConfirmation
   open
   title="切换到「完全权限」模式？"
   description={FULL_ACCESS_DESCRIPTION}
   acknowledgeLabel="我了解并愿意在当前会话启用「完全权限」"
   cancelLabel="取消"
   closeLabel="关闭"
   confirmLabel="确认切换"
   acknowledged={acknowledged}
   disabled={Boolean(disabled)||busy}
   onAcknowledgedChange={setAcknowledged}
   onCancel={()=>{setConfirmFull(false);setAcknowledged(false)}}
   onConfirm={()=>void applyMode('full-access',true)}
  />}
 </div>
}
