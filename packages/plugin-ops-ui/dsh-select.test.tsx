import {type ComponentProps,isValidElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {Button,Menu} from '@deepseek-ai/dsh-client-ui-primitives'
import {expect,it,vi} from 'vitest'
import {DshSelect} from './client/dsh-select.tsx'

// Node resolves DSH's server face. Capture the public client boundary here;
// m9-native and m11-policy exercise the real Menu focus walk in the browser.
vi.mock('@deepseek-ai/dsh-client-ui-primitives',()=>({
 Button:vi.fn(()=>null),Menu:vi.fn(()=>null),IconChevronDownOutlineRegular:()=>null,
}))

function render(props:Partial<ComponentProps<typeof DshSelect<string>>>={}){
 const change=vi.fn(),configure=vi.fn()
 renderToStaticMarkup(<DshSelect label="来源" value="" onChange={change}
  options={[{value:'',label:'未指定'},{value:'frozen',label:'未审核',disabled:true},{value:'action:footer',label:'默认'}]}
  footer={{label:'配置',run:configure}} {...props}/>)
 const menu=vi.mocked(Menu).mock.calls.at(-1)![0]
 if(!isValidElement<ComponentProps<typeof Button>>(menu.anchor))throw Error('missing Menu trigger')
 expect(menu.anchor.type).toBe(Button)
 return {menu,trigger:menu.anchor.props,change,configure}
}

it('uses a standard field Button and a checked Menu item even for an empty-string key',()=>{
 const {trigger,menu,change,configure}=render()
 expect(trigger).toMatchObject({variant:'outline',size:'md','aria-label':'来源：未指定','aria-haspopup':'menu','aria-expanded':false})
 expect(menu).toMatchObject({selectedId:'option:',minWidthFromAnchor:true,portal:true,side:'bottom',autoFocus:true})
 menu.onSelect!('option:');menu.onSelect!('option:frozen');menu.onSelect!('unknown')
 expect(change).not.toHaveBeenCalled()
 menu.onSelect!('option:action:footer')
 expect(change.mock.calls).toEqual([['action:footer']])
 expect(configure).not.toHaveBeenCalled()
 menu.onSelect!('action:footer')
 expect(configure).toHaveBeenCalledOnce()
})

it('uses the compact composer Button and does not submit a display fallback as a real value',()=>{
 const {trigger,menu,change}=render({variant:'composer',options:[],portal:false})
 expect(trigger).toMatchObject({variant:'ghost',size:'sm','aria-label':'来源'})
 expect(menu).toMatchObject({items:[],minWidthFromAnchor:false,portal:false,side:'top',autoFocus:false})
 menu.onSelect!('option:')
 expect(change).not.toHaveBeenCalled()
})

it.each(['pending','disabled'] as const)('blocks late selection and footer when %s, retaining focusability only while pending',state=>{
 const {trigger,menu,change,configure}=render({[state]:true})
 expect(trigger.disabled).toBe(state==='disabled')
 expect(trigger['aria-disabled']).toBe(state==='pending'?true:undefined)
 expect(menu.open).toBe(false)
 menu.onSelect!('option:action:footer');menu.onSelect!('action:footer')
 expect(change).not.toHaveBeenCalled();expect(configure).not.toHaveBeenCalled()
})
