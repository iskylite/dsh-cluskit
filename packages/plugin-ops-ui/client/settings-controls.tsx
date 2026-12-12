import {forwardRef,useState,type InputHTMLAttributes,type ReactNode,type ComponentProps} from 'react'
import {DisclosureRow,IconChevronDownOutlineRegular,Input} from '@deepseek-ai/dsh-client-ui-primitives'
import {MultilineField} from './multiline-field.tsx'

const withClass=(base:string,extra?:string)=>extra?base+' '+extra:base

/** Use the host input's wrapper, not a second border on its inner input. */
export const SettingsInput=forwardRef<HTMLInputElement,InputHTMLAttributes<HTMLInputElement>>(
 function SettingsInput({className,...props},ref){
  return <Input {...props} ref={ref} className={withClass('ck-settings-input',className)} />
 },
)

/** Long-form settings fields use the same borders, focus and label tokens as host Input. */
export function SettingsTextarea({className,...props}:ComponentProps<'textarea'>){
 return <MultilineField {...props} className={withClass('ck-settings-textarea',className)} />
}

export function SettingsDisclosure({title,children,className,testId,open,onOpenChange}:{
 title:string;children:ReactNode;className?:string;testId?:string;open?:boolean;onOpenChange?:(open:boolean)=>void
}){
 const [local,setLocal]=useState(false)
 const shown=open??local
 return <div className={withClass('ck-settings-disclosure',className)} data-testid={testId}>
  <DisclosureRow title={title} icon={<IconChevronDownOutlineRegular size={14}/>} expandOnRowClick
   previewChevron={false} expandable open={shown} onToggle={()=>{if(open===undefined)setLocal(!shown);onOpenChange?.(!shown)}}>
   <div className="ck-settings-disclosure-content">{children}</div>
  </DisclosureRow>
 </div>
}
