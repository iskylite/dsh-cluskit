import {useLayoutEffect,useState,type ReactNode,type ComponentProps} from 'react'
import {Button,DisclosureRow,IconChevronDownOutlineRegular,Modal} from '@deepseek-ai/dsh-client-ui-primitives'
import {MultilineField} from './multiline-field.tsx'
import './ops-content-controls.css'

export function OpsDisclosure({title,openTitle,aside,children,className,onOpenChange,defaultOpen=false}:{title:string;openTitle?:string;aside?:ReactNode;children:ReactNode;className?:string;onOpenChange?:(open:boolean)=>void;defaultOpen?:boolean}){
 const [open,show]=useState(defaultOpen)
 return <DisclosureRow className={['cluskit-content-disclosure',className].filter(Boolean).join(' ')}
  title={open&&openTitle?openTitle:title} headerAccessory={aside} icon={<IconChevronDownOutlineRegular size={16}/>} open={open} expandable expandOnRowClick previewChevron={false}
  onToggle={()=>{show(!open);onOpenChange?.(!open)}}>{children}</DisclosureRow>
}

export function OpsTextArea({className,...props}:ComponentProps<'textarea'>){
 return <MultilineField {...props} className={['cluskit-content-textarea',className].filter(Boolean).join(' ')}/>
}

type Confirmation={title:string;description:string;confirmLabel:string;key:string}
type ConfirmProps=Omit<ComponentProps<typeof Button>,'onClick'> & {confirmation?:Confirmation|undefined;onConfirm:()=>void}

/** Only a second, explicit user action may send the same request they reviewed. */
export function ConfirmAction({confirmation,onConfirm,disabled=false,children,...props}:ConfirmProps){
 const [reviewed,setReviewed]=useState<string|null>(null)
 const open=!disabled&&reviewed!==null&&reviewed===confirmation?.key
 const close=()=>setReviewed(null)
 useLayoutEffect(()=>{if(!open&&reviewed!==null)setReviewed(null)},[open,reviewed])
 return <>
  <Button type="button" {...props} disabled={disabled} onClick={()=>{
   if(disabled)return
   if(confirmation)setReviewed(confirmation.key)
   else onConfirm()
  }}>{children}</Button>
  {confirmation&&<Modal open={open} closeLabel="关闭" onClose={close} tone="warning"
    title={confirmation.title} description={confirmation.description}
    footer={<><Button variant="outline" data-modal-autofocus onClick={close}>取消</Button>
     <Button variant="primary" disabled={!open} onClick={()=>{if(open){close();onConfirm()}}}>{confirmation.confirmLabel}</Button></>}/>}
 </>
}
