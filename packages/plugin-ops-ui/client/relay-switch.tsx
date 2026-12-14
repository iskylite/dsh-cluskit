import {useSyncExternalStore} from 'react'
import {Switch,Toast,Tooltip} from '@deepseek-ai/dsh-client-ui-primitives'
import {DshSelect} from './dsh-select.tsx'
import {installers,type Installer} from './relay-installer.ts'
import type {RelayControl} from './relay.ts'
import './relay-switch.css'

const hints={
 off:'转发所有会话的公网 HTTP/HTTPS 请求，密钥和数据会经过这台电脑。仅在可信设备上启用。',
 starting:'正在等待本地程序连接，点击取消',
 on:'本地转发已连接，点击停止并恢复服务器直连',
 stopping:'正在等待已有请求结束',
 disconnected:'本地转发已断开，点击关闭并恢复服务器直连',
}
const labels={off:'本地转发',starting:'等待连接',on:'本地转发',stopping:'正在停止',disconnected:'已断开'}
const downloads=(Object.keys(installers) as Installer[]).map(value=>({value,label:installers[value],group:'下载安装包'}))

export function RelaySwitch({control}:{control:RelayControl}){
 const {state,busy,bundled,error,notice}=useSyncExternalStore(control.subscribe,control.snapshot,control.snapshot)
 if(state==='unavailable')return null
 const menu=state==='off'&&bundled
 return <>
  <div className="cluskit-relay" data-state={state}>
   {menu?<DshSelect<Installer|''> label="本地转发" value="" options={downloads} variant="composer" pending={busy}
    onChange={value=>{if(value)control.download(value)}}
    footer={{label:'已安装，直接启动',run:()=>void control.toggle(true)}}/>:
    <span aria-live="polite">{labels[state]}</span>}
   <Tooltip label={hints[state]} side="top" portal>
    <span>
     <Switch label={state==='off'||state==='on'?'本地转发':'本地转发，'+hints[state]}
      checked={state==='on'} disabled={busy||state==='stopping'} onChange={()=>void control.toggle()}/>
    </span>
   </Tooltip>
  </div>
  {error&&<Toast text={error} onDone={control.dismiss}/>}
  {notice&&<Toast text={notice} holdMs={7000} onDone={control.dismiss}/>}
 </>
}
