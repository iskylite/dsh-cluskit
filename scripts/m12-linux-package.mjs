/** Package a natively sealed Linux runtime. Extract-only: never change the host's services or data. */
import {createHash} from 'node:crypto'
import {createReadStream,createWriteStream} from 'node:fs'
import {mkdtemp,mkdir,rm,readFile,writeFile,link} from 'node:fs/promises'
import {once} from 'node:events'
import {spawn} from 'node:child_process'
import {join,basename,resolve} from 'node:path'
import {pipeline} from 'node:stream/promises'
import {linuxRunName,packageVersionFor} from './m12-desktop-version.mjs'
async function digest(file){const h=createHash('sha256');for await(const b of createReadStream(file))h.update(b);return h.digest('hex')}
function header(sum){return `#!/bin/sh
set -eu
# DeepSeek OPS-HARNESS Linux runtime. Extraction never starts or reconfigures a service.
umask 022
self=$0
offset=$(awk '/^__OPEHARNESS_PAYLOAD_BELOW__$/{ print NR+1; exit }' "$self")
verify() {
  actual=$(tail -n +"$offset" "$self" | sha256sum)
  [ "\${actual%% *}" = '${sum}' ] || { echo 'Package checksum mismatch; not extracting.' >&2; exit 1; }
}
case \${1:-help} in
  --verify) [ "$#" = 1 ] || exit 2; verify; echo 'SHA-256 verified.' ;;
  --extract-to)
    [ "$#" = 2 ] || { echo 'Usage: .run --extract-to NEW_ABSOLUTE_DIRECTORY' >&2; exit 2; }
    case "$2" in /*) ;; *) echo 'Expected an absolute destination.' >&2; exit 2;; esac
    [ ! -e "$2" ] && [ ! -L "$2" ] || { echo 'Destination exists; refusing to overwrite.' >&2; exit 1; }
    verify
    parent=$(dirname "$2")
    destname=$(basename "$2")
    [ -d "$parent" ] || { echo 'Parent directory must exist.' >&2; exit 1; }
    stage=$(mktemp -d "$parent/.opeharness.XXXXXXXX")
    trap 'rm -rf -- "$stage"' EXIT HUP INT TERM
    tail -n +"$offset" "$self" | tar --no-same-owner -xzf - -C "$stage"
    chmod 0755 "$stage"; mv -nT -- "$stage" "$2"
    [ ! -e "$stage" ] || { echo 'Destination was created concurrently; not replacing it.' >&2; exit 1; }
    trap - EXIT HUP INT TERM
    printf 'Installed files: %s\\nDeployment guide: %s/deploy/linux/README.md\\n' "$2" "$2" ;;
  *) printf '%s\\n' 'DeepSeek OPS-HARNESS: --verify | --extract-to NEW_ABSOLUTE_DIRECTORY'; exit 2 ;;
esac
exit 0
__OPEHARNESS_PAYLOAD_BELOW__
`}
const [arg,out]=process.argv.slice(2)
if(!arg||!out)throw Error('Usage: node scripts/m12-linux-package.mjs <sealed-linux-release> <output-dir>')
const release=resolve(arg),output=resolve(out)
const m=JSON.parse(await readFile(join(release,'release.json'),'utf8'))
if(m.platform!=='linux'||!['x64','arm64'].includes(m.arch)||m.product!=='dsh-cluskit'||!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(m.version)||!m.payloadSha256)throw Error('expected sealed production Linux release')
if(output===release||output.startsWith(release+'/'))throw Error('output must be outside release')
// Read the sealed runtime's actual CLI release, not a newer checkout's version.
const upstreamRelease=JSON.parse(await readFile(join(release,'node_modules/@deepseek-ai/dsh/package.json'),'utf8')).version
const final=join(output,linuxRunName(upstreamRelease,m.version,m.arch))
await mkdir(output,{recursive:true})
const tmp=await mkdtemp(join(output,'.m12-linux-package-')),tar=join(tmp,'runtime.tar.gz'),file=join(tmp,'installer.run')
try{
 const child=spawn('tar',['-czf',tar,'-C',release,'.'],{env:{...process.env,COPYFILE_DISABLE:'1'},stdio:'inherit'})
 const [code]=await once(child,'exit');if(code!==0)throw Error('packing tar failed ('+code+')')
 await writeFile(file,header(await digest(tar)),{flag:'wx',mode:0o755})
 await pipeline(createReadStream(tar),createWriteStream(file,{flags:'a'}))
 const sha256=await digest(file)
 await link(file,final) // publication is atomic, and never overwrites an earlier package.
 await writeFile(final+'.sha256',sha256+'  '+basename(final)+'\n',{flag:'wx'})
 console.log(JSON.stringify({file:final,sha256,packageVersion:packageVersionFor(upstreamRelease,m.version),upstreamRelease,version:m.version,payload:m.payloadSha256,host:m.host},null,2))
}finally{await rm(tmp,{recursive:true,force:true})}
