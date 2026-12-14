export const installers={
 'darwin-universal.zip':'macOS',
 'windows-amd64.exe':'Windows x64',
 'windows-arm64.exe':'Windows ARM64',
 'linux-amd64.run':'Linux x64',
 'linux-arm64.run':'Linux ARM64',
}
export type Installer=keyof typeof installers
type Platform=Pick<Navigator,'platform'|'userAgent'|'maxTouchPoints'>&{
 userAgentData?:{platform:string;getHighEntropyValues?:(keys:string[])=>Promise<{architecture?:string}>}
}

export async function detectInstaller(browser:Platform):Promise<Installer|undefined>{
 const hints=browser.userAgentData
 const platform=hints?.platform||browser.platform
 if(/Android|iPhone|iPad|iPod|CrOS/i.test(browser.userAgent))return
 if(/^Mac/i.test(platform))return browser.maxTouchPoints>1?undefined:'darwin-universal.zip'
 if(!/^(Win|Linux)/i.test(platform))return
 let arch:string|undefined
 try{arch=(await hints?.getHighEntropyValues?.(['architecture']))?.architecture}catch{/* Optional browser hint. */}
 const arm=/arm|aarch64/i.test(arch||platform+' '+browser.userAgent)
 if(/^Win/i.test(platform))return arm?'windows-arm64.exe':'windows-amd64.exe'
 return arm?'linux-arm64.run':'linux-amd64.run'
}

// This per-origin flag records a download attempt or explicit user choice.
// Browsers do not reliably expose whether an OS protocol handler is installed.
const key='cluskit.ai-relay.setup'
export function browserSetup(){
 let seen=false
 return {
  needed(){
   if(seen)return false
   try{return window.localStorage.getItem(key)!=='1'}catch{return true}
  },
  remember(){
   seen=true
   try{window.localStorage.setItem(key,'1')}catch{/* Keep the in-memory choice. */}
  },
  detect:()=>detectInstaller(navigator),
  download(file:Installer){
   window.location.assign('/ops-ai-relay/download/ops-ai-relay-'+file)
  },
 }
}
