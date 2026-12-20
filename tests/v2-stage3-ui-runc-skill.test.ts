import {describe,expect,it} from 'vitest'
import {
 clusbenchRuncCatalog,configmgtCatalog,RESET_REQUIRED_INSTANCES,REBOOT_REQUIRED_INSTANCES,
} from '../packages/plugin-cluskit-ops/src/config-template-catalog.ts'
import {
 normalizeMcpOfficialSkill,createLocalSkillOverlay,evaluateSkillOverlayDrift,evaluateMultiFileSkillEnablement,
} from '../packages/plugin-rsi-eval/src/skill-overlay.ts'
import {userBubbleDisplayLabel,userBubbleV2Labels} from '../packages/plugin-ops-ui/client/assistant-bubbles.tsx'
import {dockKinds} from '../packages/plugin-ops-ui/client/dock-pages.tsx'

describe('V2 Stage 3: UI purification, clusbench.runc catalog, and Skill overlay/sync',()=>{
 it('registers dedicated V2 rightbar tabs including cluskit-trace-detail and cluskit-resource-ledger',()=>{
  expect(dockKinds['cluskit-matter-detail']).toBe('任务详情')
  expect(dockKinds['cluskit-trace-detail']).toBe('步骤详情')
  expect(dockKinds['cluskit-resource-ledger']).toBe('资源台账')
  expect(dockKinds['cluskit-worker-projection']).toBe('Worker 实时投影')
  expect(dockKinds['cluskit-skill-eval']).toBe('Skill 评测')
 })

 it('exposes all 6 V2 user bubble delivery feedback states',()=>{
  expect(Object.keys(userBubbleV2Labels)).toHaveLength(6)
  expect(userBubbleDisplayLabel('sending')).toBe('发送中')
  expect(userBubbleDisplayLabel('delivered_main')).toBe('已直答')
  expect(userBubbleDisplayLabel('routed_task')).toBe('已投递到任务')
  expect(userBubbleDisplayLabel('created_task')).toBe('已创建任务')
  expect(userBubbleDisplayLabel('waiting_confirm')).toBe('等待确认')
  expect(userBubbleDisplayLabel('delivery_failed')).toBe('未能处理')
 })

 it('aligns firmware postaction boundaries and clusbench.runc catalog without hpc.efficiency.yaml',()=>{
  expect(RESET_REQUIRED_INSTANCES).toContain('bmc')
  expect(REBOOT_REQUIRED_INSTANCES).toContain('bios')
  expect(REBOOT_REQUIRED_INSTANCES).not.toContain('bmc')
  expect(configmgtCatalog.some(x=>JSON.stringify(x).includes('hpc.efficiency.yaml'))).toBe(false)

  expect(clusbenchRuncCatalog.some(x=>x.tool==='runc_case_list')).toBe(true)
  expect(clusbenchRuncCatalog.some(x=>x.tool==='runc_exec'&&x.defaultArgs.dry_run===true)).toBe(true)
 })

 it('syncs MCP official skill:// read-only and detects upstream_digest drift on RSI local_overlay',()=>{
  const v1=normalizeMcpOfficialSkill({
   skillUri:'skill://cluskit-ops/bmc-firmware',
   connectionId:'conn-cluskit',
   title:'BMC 固件更新规范',
   markdown:'# BMC Firmware\nUpdate BMC only requires BMC RESET.',
  })
  expect(v1.readOnly).toBe(true)

  const overlay=createLocalSkillOverlay({
   overlayId:'overlay-bmc-local',
   official:v1,
   localMarkdown:'## Local Note\nCheck POD1 Redfish timeout first.',
  })
  expect(overlay.extendsRef).toBe('mcp:skill://cluskit-ops/bmc-firmware')
  expect(evaluateSkillOverlayDrift(overlay,v1).drifted).toBe(false)

  const v2=normalizeMcpOfficialSkill({
   skillUri:'skill://cluskit-ops/bmc-firmware',
   connectionId:'conn-cluskit',
   title:'BMC 固件更新规范 v2',
   markdown:'# BMC Firmware v2\nCheck active bank before BMC RESET.',
  })
  const status=evaluateSkillOverlayDrift(overlay,v2)
  expect(status.drifted).toBe(true)
  expect(status.reason).toBe('upstream_digest_changed')
 })

 it('lifts multi-file Skill enable deadlock when scripts/ are present as read-only archives',()=>{
  const res=evaluateMultiFileSkillEnablement([
   {path:'SKILL.md',role:'main',sizeBytes:1024},
   {path:'scripts/check_ib.sh',role:'script',sizeBytes:512},
   {path:'references/guide.md',role:'reference',sizeBytes:2048},
  ])
  expect(res.eligible).toBe(true)
  expect(res.archivedScriptCount).toBe(1)

  const missingMain=evaluateMultiFileSkillEnablement([
   {path:'scripts/check_ib.sh',role:'script',sizeBytes:512},
  ])
  expect(missingMain.eligible).toBe(false)
  expect(missingMain.reason).toBe('missing_main_skill_md')
 })
})
