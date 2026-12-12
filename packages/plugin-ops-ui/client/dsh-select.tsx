import {useCallback,useEffect,useState,type ReactNode} from 'react'
import {Button,IconChevronDownOutlineRegular,Menu,type MenuEntry} from '@deepseek-ai/dsh-client-ui-primitives'
import './dsh-select.css'

export interface DshSelectOption<T extends string> {
 value:T
 label:string
 title?:string
 icon?:ReactNode
 triggerIcon?:ReactNode
 disabled?:boolean
 group?:string
}

type Props<T extends string>={
 value:T
 label:string
 options:readonly DshSelectOption<T>[]
 onChange:(value:T)=>void
 disabled?:boolean
 pending?:boolean
 variant?:'composer'|'field'
 side?:'top'|'bottom'
 align?:'start'|'end'
 className?:string
 portal?:boolean
 menuBody?:ReactNode
 footer?:{label:string;icon?:ReactNode;run:()=>void}
}

const itemId=(value:string)=>'option:'+value
const actionId='action:footer'

/** Keep interaction, row markup, checkmark and portal placement owned by DSH. */
export function DshSelect<T extends string>({
 value,label,options,onChange,disabled=false,pending=false,variant='field',side=variant==='composer'?'top':'bottom',
 align='end',className,portal=true,menuBody,footer,
}:Props<T>){
 const [requested,setRequested]=useState(false),[keyboardOpen,setKeyboardOpen]=useState(false)
 // Native Menu hands focus back to the trigger after choosing a row. A
 // pending async change must not make it a natively disabled button.
 const unavailable=disabled||pending
 const open=requested&&!unavailable
 const close=useCallback(()=>setRequested(false),[])
 useEffect(()=>{if(unavailable)close()},[unavailable,close])
 const selected=options.find(option=>option.value===value)
 const selectedLabel=selected?.label??label
 const selectedIcon=selected?.triggerIcon??selected?.icon
 const items:MenuEntry[]=[]
 let lastGroup:string|undefined
 for(const option of options){
  if(option.group!==undefined&&option.group!==lastGroup)items.push({type:'label',id:'heading:'+items.length,text:option.group})
  lastGroup=option.group
  items.push({id:itemId(option.value),label:<span className={variant==='field'?'cluskit-dsh-select-option':undefined} title={option.title??option.label}>
     {option.label}
    </span>,...(option.icon===undefined?{}:{icon:option.icon}),...(option.disabled===undefined?{}:{disabled:option.disabled})})
 }
 const actions:MenuEntry[]|undefined=footer===undefined?undefined:[{id:actionId,label:footer.label,...(footer.icon===undefined?{}:{icon:footer.icon})}]
 return <Menu
  className={['cluskit-dsh-select','cluskit-dsh-select--'+variant,className].filter(Boolean).join(' ')}
  open={open} onClose={close} items={items} {...(actions===undefined?{}:{footer:actions})}
  portal={portal} side={side} align={align} autoFocus={variant==='field'||keyboardOpen}
  minWidthFromAnchor={variant==='field'}
  selectedId={itemId(value)}
  onSelect={id=>{
   close()
   if(unavailable)return
   if(id===actionId){footer?.run();return}
   const option=options.find(candidate=>itemId(candidate.value)===id)
   if(option&&!option.disabled&&option.value!==value)onChange(option.value)
  }}
  anchor={<Button variant={variant==='field'?'outline':'ghost'} size={variant==='field'?'md':'sm'}
    className="cluskit-dsh-select-trigger" disabled={disabled}
    aria-haspopup="menu" aria-expanded={open} aria-disabled={pending||undefined} aria-label={selectedLabel===label?label:label+'：'+selectedLabel}
    title={selected?.title??selectedLabel}
    onClick={event=>{if(unavailable)return;setKeyboardOpen(event.detail===0);setRequested(!open)}}
    onKeyDown={event=>{
     if(unavailable||open||event.altKey||event.ctrlKey||event.metaKey||event.nativeEvent.isComposing)return
     if(event.key!=='ArrowDown'&&event.key!=='ArrowUp')return
     event.preventDefault();setKeyboardOpen(true);setRequested(true)
    }}>
   {selectedIcon!==undefined&&<span className="cluskit-dsh-select-icon" aria-hidden="true">{selectedIcon}</span>}
   <span className="cluskit-dsh-select-value">{selectedLabel}</span>
   <span className="cluskit-dsh-select-chevron" aria-hidden="true"><IconChevronDownOutlineRegular/></span>
  </Button>}>
  {menuBody}
 </Menu>
}
