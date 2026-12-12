import {expect,it,vi} from 'vitest'
import {MultilineField} from '../packages/plugin-ops-ui/client/multiline-field.tsx'
import {SettingsTextarea} from '../packages/plugin-ops-ui/client/settings-controls.tsx'
import {OpsTextArea} from '../packages/plugin-ops-ui/client/ops-content-controls.tsx'

vi.mock('@deepseek-ai/dsh-client-ui-primitives',()=>({}))

for(const [name,field,layout] of [
 ['settings',SettingsTextarea,'ck-settings-textarea'],
 ['operations',OpsTextArea,'cluskit-content-textarea'],
] as const){
 it(name+' keeps exact controlled text, caller events, labels and form constraints',()=>{
  const value='  {\n  "key": "中文"\n}\n---\n说明: |\n  A\tB  \n'
  const props={id:'body',name:'body',value,rows:4,maxLength:8192,required:true,readOnly:true,
   'aria-label':'说明','aria-invalid':true,'aria-describedby':'help error',onChange:vi.fn(),
   onCompositionStart:vi.fn(),onCompositionEnd:vi.fn(),onKeyDown:vi.fn(),onFocus:vi.fn()}
  const wrapper=field({...props,className:'extra'})
  expect(wrapper.type).toBe(MultilineField)
  const input=MultilineField(wrapper.props)
  expect(input.type).toBe('textarea')
  expect(input.props).toEqual({...props,className:'cluskit-multiline '+layout+' extra'})
  expect(props.onChange).not.toHaveBeenCalled()
 })
 it(name+' leaves Tab, Escape, Enter, IME and autofill to the host without owning secrets',()=>{
  const props={name:'privateKey',autoComplete:'off',spellCheck:false,disabled:true,'data-secret':true}
  const input=MultilineField(field(props).props)
  expect(input.type).toBe('textarea')
  expect(input.props).toEqual({...props,className:'cluskit-multiline '+layout})
  for(const key of ['value','defaultValue','autoFocus','onChange','onKeyDown','onInput','onCompositionEnd'])
   expect(input.props).not.toHaveProperty(key)
 })
}
