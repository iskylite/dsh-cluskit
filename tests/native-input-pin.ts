import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {dirname,join} from 'node:path'

const require=createRequire(new URL('../packages/plugin-ops-ui/package.json',import.meta.url))
export const nativeRoot=dirname(require.resolve('@deepseek-ai/dsh-client-ui-conversation/package.json'))
export const nativeClient=readFileSync(join(nativeRoot,'lib/client.js'))
// Classify the *artifact*, never the observed DOM or hook presence. Dropping the
// adapter on the legacy test fixture must still fail, not turn into a stock pass.
function classify(digest:string){
 switch(digest){
  case '05b10de0d5491d0de4b81484f47f211a8bc559e7c751d47548e6e3e13a420f6a':return 'legacy-bridge'
  // 0.3.0-rc.1 stock InputHub retains its ordinary sendSession sink.
  case '6bc8a50d7032c42eca5ba2b16b73777a5cf3624fb1586ee1b98f0df95b623d53':return 'stock-npm'
  case 'a8c08b1d776473b8e15754b8f9a18d5aa3c9284c71660850c87dfd689a8a0b43':return 'stock-npm'
  case '333b68d6c6ca94e3e1c7ebe81872885958c9e4ebda1e551a570d765d749d70ae':return 'stock-desktop'
  default:throw Error('Unreviewed native conversation client: '+digest)
 }
}
export const nativeFlavor=classify(createHash('sha256').update(nativeClient).digest('hex'))
