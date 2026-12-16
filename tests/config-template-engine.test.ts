import {describe,expect,it} from 'vitest'
import {configInstanceDef,configmgtCatalog,catalogGroups,REBOOT_REQUIRED_INSTANCES} from '../packages/plugin-cluskit-ops/src/config-template-catalog.ts'
import {applySafetyMargin,applySeedingSelection,buildBaselineSeedingDraft,diffSeedingDraft,evaluateConfigBaseline,hpcEfficiencyBaseline,parseHpcEfficiencyYaml,performanceBaselineFromSamples,previewConfigUpdate,selectOnlyBlankAndNew,summarizeConfigDiff} from '../packages/plugin-cluskit-ops/src/config-template-engine.ts'

const definition={schema:'cluskit2-config-baseline/v1' as const,entries:[
 {domain:'outband' as const,group:'BMCConfig',instance:'bmc_snmptrap_notification',capability:'updatable' as const,postaction:'NONE' as const,want:{ServiceEnabled:true}},
 {domain:'inband' as const,group:'os',instance:'os_kernel_version',capability:'check_only' as const,postaction:'NONE' as const,want:'5.10.134'},
 {domain:'inband' as const,group:'dcu',instance:'hydcu_driver_version',capability:'updatable' as const,postaction:'REBOOT' as const,want:'6.3.22'},
]}
describe('Cluskit2-MCP aligned config template catalog and seeding engine',()=>{
 it('catalog uses only real configmgt instances and capability metadata',()=>{
  expect(configmgtCatalog.length).toBeGreaterThan(30)
  expect(configInstanceDef('bmc_snmptrap_notification')).toMatchObject({domain:'outband',capability:'updatable',postaction:'NONE'})
  expect(configInstanceDef('bmc_ntp_service')).toBeTruthy()
  expect(configInstanceDef('esw_snmptrap_notification')).toBeTruthy()
  for(const name of ['bmc','bios','x40_dcuvbios_fw_version','shca'])expect(configInstanceDef(name)).toMatchObject({group:'BMCFirmware',postaction:'REBOOT'})
  expect(configInstanceDef('os_kernel_version')).toMatchObject({capability:'check_only'})
  expect(configInstanceDef('selinux_status')).toMatchObject({capability:'updatable',postaction:'REBOOT'})
  expect(configInstanceDef('hydcu_driver_version')?.postaction).toBe('REBOOT')
  expect(REBOOT_REQUIRED_INSTANCES).toContain('selinux_status')
  expect(catalogGroups('outband').length).toBeGreaterThan(1)
  expect(configInstanceDef('bmc_power_policy')).toBeUndefined()
 })
 it('evaluates diffs, marks reboot and check_only waiver eligibility',()=>{
  const rows=evaluateConfigBaseline(definition,{bmc_snmptrap_notification:{ServiceEnabled:false},os_kernel_version:'5.10.134'})
  expect(rows.map(r=>r.status)).toEqual(['different','match','missing'])
  expect(summarizeConfigDiff(rows)).toMatchObject({total:3,matched:1,different:1,missing:1,requiresReboot:false,checkOnlyDifferent:0})
  const checkOnly=evaluateConfigBaseline(definition,{bmc_snmptrap_notification:{ServiceEnabled:true},os_kernel_version:'5.10.999'})
  expect(summarizeConfigDiff(checkOnly)).toMatchObject({waivable:true,checkOnlyDifferent:1})
  const reboot=previewConfigUpdate(definition,{bmc_snmptrap_notification:{ServiceEnabled:true},os_kernel_version:'5.10.134',hydcu_driver_version:'old'})
  expect(reboot.requiresReboot).toBe(true);expect(reboot.rebootItems).toContain('hydcu_driver_version')
  expect(reboot.digest).toMatch(/^[0-9a-f]{64}$/)
 })
 it('folds 100 / 95 / 90 percent safety margins',()=>{
  expect(applySafetyMargin(312,100)).toBe(312);expect(applySafetyMargin(312,95)).toBe(296.4);expect(applySafetyMargin(312,90)).toBe(280.8)
  expect(()=>applySafetyMargin(312,0)).toThrow('invalid_safety_margin')
  const items=performanceBaselineFromSamples([{metric:'HPL Rmax',value:312,unit:'TFLOPS',qualified:true}],95)
  expect(items[0]).toMatchObject({metric:'HPL Rmax',threshold:296.4,marginPct:95})
 })
 it('parses hpc.efficiency.yaml and derives thresholds',()=>{
  const text=['Version: 0.2','Modify: 2026-07-22','Series:','  - Product: R6250H0','    Platform: CPU','    Model: Hygon C86-4G 7495 64-Core Processor','    Rmax: 5.2 # TFLOPS','    Effi: 0.85','  - Product: R6250H0','    Platform: CPU','    Model: Hygon C86-4G (OPN:7495H)','    Rmax: 6.7','    Effi: 0.87'].join('\n')
  const doc=parseHpcEfficiencyYaml(text)
  expect(doc.version).toBe('0.2');expect(doc.series).toHaveLength(2);expect(doc.series[0]).toMatchObject({product:'R6250H0',rmax:5.2,effi:0.85})
  const b=hpcEfficiencyBaseline(text,95)
  expect(b[0]?.threshold).toBe(4.94);expect(b[0]?.source).toBe('hpc.efficiency.yaml')
 })
 it('builds seeding draft: empty values are anomalies and unchecked by default',()=>{
  const draft=buildBaselineSeedingDraft([{instance:'os_kernel_version',value:'5.10.134'},{instance:'bmc_snmptrap_notification',value:'',state:'empty'}])
  expect(draft.candidates[0]).toMatchObject({selected:true,anomaly:null,capability:'check_only'})
  expect(draft.candidates[1]).toMatchObject({selected:false,anomaly:'empty'})
  expect(draft.anomalies).toHaveLength(1)
  const diff=diffSeedingDraft(definition,draft.candidates)
  expect(diff[0]).toMatchObject({change:'same',selected:false})
  expect(diff[1]).toMatchObject({change:'missing',selected:false})
  const fresh=diffSeedingDraft(definition,[{...draft.candidates[0]!,instance:'default_target',want:'multi-user.target',capability:'updatable',postaction:'NONE',domain:'inband',group:'basic_param',selected:true,anomaly:null}])
  expect(fresh[0]).toMatchObject({change:'new',selected:true})
  expect(selectOnlyBlankAndNew(fresh)[0]?.selected).toBe(true)
  const applied=applySeedingSelection(definition,fresh)
  expect(applied.entries.some(e=>e.instance==='default_target')).toBe(true)
 })
})
