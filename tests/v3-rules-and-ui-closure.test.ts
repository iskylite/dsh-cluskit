import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {describe,expect,it} from 'vitest'
import {
 checkConfigUpdatePrerequisites,
 isPackageRequiredConfigItem,
 validateConfigBaselineDefinition,
} from '../packages/plugin-ops-store/src/config-management.ts'
import {isReadOnlyConfigNodeCall} from '../packages/plugin-ops-ui/src/assistant-workers.ts'

const root=process.cwd()
const read=(rel:string)=>readFileSync(resolve(root,rel),'utf8')

describe('V3 decoupled business rules & UI closure',()=>{
 it('requires packagePath for firmware/driver/package items but not for pure parameter items',()=>{
  expect(isPackageRequiredConfigItem({group:'os',instance:'sysctl.vm.swappiness'})).toBe(false)
  expect(isPackageRequiredConfigItem({group:'bmc',instance:'ntpservice'})).toBe(false)
  expect(isPackageRequiredConfigItem({group:'driver',instance:'dcu_driver'})).toBe(true)
  expect(isPackageRequiredConfigItem({group:'fw',instance:'bios_version'})).toBe(true)
  expect(isPackageRequiredConfigItem({group:'custom',instance:'item',itemKind:'package'})).toBe(true)

  const paramOnly=checkConfigUpdatePrerequisites([
   {group:'os',instance:'sysctl.vm.swappiness',want:'10'},
  ])
  expect(paramOnly.ok).toBe(true)
  expect(paramOnly.missingPackagePaths).toEqual([])
  expect(paramOnly.missingTargetValues).toEqual([])

  const missingParamValue=checkConfigUpdatePrerequisites([
   {group:'bmc',instance:'ntpservice',want:''},
  ])
  expect(missingParamValue.ok).toBe(false)
  expect(missingParamValue.missingTargetValues).toEqual(['bmc.ntpservice'])

  const missingPkg=checkConfigUpdatePrerequisites([
   {group:'driver',instance:'dcu_driver',want:'24.1'},
  ])
  expect(missingPkg.ok).toBe(false)
  expect(missingPkg.missingPackagePaths).toEqual(['driver.dcu_driver'])

  const validPkg=checkConfigUpdatePrerequisites([
   {group:'driver',instance:'dcu_driver',want:'',packagePath:'/opt/packages/dcu-24.1.run'},
  ])
  expect(validPkg.ok).toBe(true)

  const def=validateConfigBaselineDefinition({
   schema:'cluskit2-config-baseline/v1',
   entries:[
    {domain:'inband',group:'driver',instance:'dcu_driver',capability:'updatable',postaction:'REBOOT',want:'',itemKind:'driver',packagePath:'/opt/packages/dcu.run'},
    {domain:'outband',group:'bmc',instance:'ntpservice',capability:'updatable',postaction:'NONE',want:'ntp.internal',itemKind:'param'},
   ],
  })
  expect(def.entries[0]?.packagePath).toBe('/opt/packages/dcu.run')
 })

 it('recognizes read-only config_node check_node/gather_node calls without update_baseline',()=>{
  expect(isReadOnlyConfigNodeCall('mcp__cluskit2-mcp__config_node',{operation:'check_node'})).toBe(true)
  expect(isReadOnlyConfigNodeCall('config_node',{arguments:{operation:'gather_node',update_baseline:false}})).toBe(true)
  expect(isReadOnlyConfigNodeCall('config_node',{operation:'check_node',update_baseline:true})).toBe(false)
  expect(isReadOnlyConfigNodeCall('config_node',{operation:'update_node'})).toBe(false)
 })

 it('unblocks baseline-free ad-hoc benchmarks in assistant-inbox.ts',()=>{
  const src=read('packages/plugin-ops-store/src/assistant-inbox.ts')
  expect(src).toContain('adHocBenchmark:true')
  expect(src).toContain('无基线标准 · 仅实测')
  expect(src).not.toContain("reply='请明确一个节点或 POD 名称，以及一个已发布的基准方案名称。尚未创建任务或下发作业。'")
 })

 it('recognizes config_node/config_check via hasReadOnlyConfigSource',()=>{
  const runtime=read('packages/plugin-cluskit-ops/src/config-template-runtime.ts')
  const cardsDomains=read('packages/plugin-ops-ui/src/cards-domains.ts')
  expect(runtime).toContain('hasReadOnlyConfigSource():boolean')
  expect(runtime).toContain("input.operation='gather_node'")
  expect(runtime).toContain('input.update_baseline=false')
  expect(cardsDomains).toContain('configTemplates?.hasReadOnlyConfigSource?.()')
 })

 it('auto-groups admitted nodes into POD assets and membership edges',()=>{
  const identity=read('packages/plugin-cluster-ledger/src/identity.ts')
  expect(identity).toContain("createAsset(tx, 'pod', podKey")
  expect(identity).toContain("INSERT INTO asset_topology_relations")
  expect(identity).toContain("'membership', 'physical_parent'")
 })

 it('removes redundant brief bubble above A2UI cards and wires dock-refresh',()=>{
  const cards=read('packages/plugin-ops-ui/src/cards.ts')
  expect(cards).toContain('return `\\x60\\x60\\x60action-card\\n${JSON.stringify(fields)}\\n\\x60\\x60\\x60\\n`')
  expect(cards).not.toContain('${fields.brief}\\n\\n\\x60\\x60\\x60action-card')

  const bizCards=read('packages/plugin-ops-ui/client/biz-cards.tsx')
  const uiInv=read('packages/plugin-ops-ui/client/ui-invalidation.ts')
  const dockPages=read('packages/plugin-ops-ui/client/dock-pages.tsx')
  const ledger=read('packages/plugin-ops-ui/client/resource-ledger-tab.tsx')
  expect(uiInv).toContain("new CustomEvent(DOCK_REFRESH_EVENT")
  expect(bizCards).toContain('emitUiInvalidation(')
  expect(bizCards).toContain('subscribeUiInvalidation(')
  expect(dockPages).toContain("addEventListener('cluskit-ui:dock-refresh'")
  expect(ledger).toContain("addEventListener('cluskit-ui:dock-refresh'")
 })

 it('keeps resource ledger as sticky-first-column real table with EntityDetailShell',()=>{
  const ledger=read('packages/plugin-ops-ui/client/resource-ledger-tab.tsx')
  const dockCss=read('packages/plugin-ops-ui/client/dock.css')
  const bizCss=read('packages/plugin-ops-ui/client/biz-cards.css')
  expect(ledger).not.toContain('cluskit-ledger-narrow-cards')
  expect(ledger).toContain('cluskit-ledger-table-wrap')
  expect(ledger).toContain('<EntityDetailShell')
  expect(ledger).toContain('+ 新增 POD')
  expect(dockCss).toContain('position:sticky;left:0')
  expect(ledger).toContain('maxHeight={260}')
  expect(bizCss).not.toContain('.cluskit-resource-ledger .cluskit-ledger-wide-wrap { display: none; }')
 })
})
