/** Package the immutable, locally built alpha.4 shell and the sealed Cluskit payload. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, createReadStream, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { desktopDmgName, productVersion, verifyDesktopBundleVersion } from './m12-desktop-version.mjs'

export const desktopHostPin = 'da0d9842537f4ce472691d53ad9467eaa5a0b0a8'
const toolFolder = dirname(fileURLToPath(import.meta.url))
const verifyRevision = source => execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], {encoding:'utf8'}).trim()

function assertSameTree(before, after, { omit = [], links = false } = {}) {
  const left=readdirSync(before,{withFileTypes:true}).filter(row=>!omit.includes(row.name))
  const right=readdirSync(after,{withFileTypes:true}).filter(row=>!omit.includes(row.name))
  if (left.length!==right.length) throw new Error('Runtime tree changed; rebuild the Desktop bundle.')
  for(const entry of left){
    const peer=right.find(row=>row.name===entry.name)
    const a=join(before,entry.name), b=join(after,entry.name)
    if(entry.isDirectory() && peer?.isDirectory())assertSameTree(a,b,{links})
    else if (links && entry.isSymbolicLink() && peer?.isSymbolicLink() && readlinkSync(a)===readlinkSync(b)) continue
    else if(!entry.isFile()||!peer?.isFile()||!readFileSync(a).equals(readFileSync(b)))
      throw new Error('Runtime tree changed; rebuild the Desktop bundle.')
  }
}
function validatePurePackageTree(directory){
  for(const entry of readdirSync(directory,{withFileTypes:true})){
    if(entry.isDirectory())validatePurePackageTree(join(directory,entry.name))
    else if(!entry.isFile() || /\.(?:node|dylib|so|dll|exe)$/iu.test(entry.name))
      throw new Error('First-party packages must be pure files; rebuild the Desktop bundle.')
  }
}
function replaceFirstPartyPayload(source,staged,output,sourceRoot,release){
  const app=realpathSync(source)
  if(basename(app)!=='DeepSeek OPS-HARNESS.app')throw new Error('Expected the signed OPS-HARNESS package.')
  const verify=path=>execFileSync('/usr/bin/codesign',['--verify','--deep','--strict',path],{stdio:'inherit'})
  verify(app)
  const resources=join(app,'Contents','Resources','cluskit')
  const old=JSON.parse(readFileSync(join(resources,'release.json'),'utf8'))
  verifyDesktopBundleVersion(app,release.version)
  for(const field of ['product','version','host','platform','arch','node','lockSha256']){
    if(old[field]!==release[field])throw new Error('Desktop runtime closure changed; rebuild the Desktop bundle.')
  }
  if(!readFileSync(join(resources,'scripts/bootstrap-profile.mjs')).equals(readFileSync(join(staged,'scripts/bootstrap-profile.mjs'))))
    throw new Error('Profile bootstrap changed; rebuild the Desktop bundle.')
  assertSameTree(join(resources,'profiles'),join(staged,'profiles'))
  const scopeNames=base=>readdirSync(base).sort()
  const fromPackages=join(resources,'packages'),toPackages=join(staged,'packages')
  if(JSON.stringify(scopeNames(fromPackages))!==JSON.stringify(scopeNames(toPackages)))
    throw new Error('Product package membership changed; rebuild the Desktop bundle.')
  for (const folder of scopeNames(fromPackages)) {
    assertSameTree(join(fromPackages,folder),join(toPackages,folder),{omit:['dist'],links:true})
    validatePurePackageTree(join(toPackages,folder,'dist'))
  }
  const target=join(output,'DeepSeek OPS-HARNESS.app')
  execFileSync('/usr/bin/ditto',[app,target])
  const targetResources=join(target,'Contents','Resources','cluskit')
  // Only the brand-new copy is changed. Keep the stock runtime and its code signatures
  // byte-identical, replace the first-party data resources, then seal the outer bundle.
  for (const folder of scopeNames(toPackages)) {
    const targetDist=join(targetResources,'packages',folder,'dist')
    rmSync(targetDist,{recursive:true})
    const selected=join(toPackages,folder,'dist')
    execFileSync('/usr/bin/ditto',[selected,targetDist])
    assertSameTree(selected,targetDist)
  }
  execFileSync('/usr/bin/ditto',[join(staged,'release.json'),join(targetResources,'release.json')])
  if(!readFileSync(join(targetResources,'release.json')).equals(readFileSync(join(staged,'release.json'))))
    throw new Error('Fresh release seal missing after reassembly.')
  execFileSync('/usr/bin/codesign',['--force','--sign','-','--timestamp=none','--options','runtime','--entitlements',
    join(sourceRoot,'apps','desktop','scripts','macos-entitlements.plist'),target],{stdio:'inherit'})
  verify(target)
  return target
}

// ---- OPS-HARNESS 品牌资源 ----
// 侧栏词标与首装小窗词标共用一套几何：字母取自 pinned 上游的 BrandWordmark，
// 反色胶囊沿用原生 HARNESS 徽章的高度 14、圆角 2 与上下留白，
// 新增的 O、P 与连字符按原生 H 的笔画厚度（1.232）和字距（1.46）构造。
const CAP_TOP = 8.93205, BASELINE = 16.137, CAP = BASELINE - CAP_TOP, STEM = 1.232
const NATIVE_X0 = { H: 132.848, A: 139.055, R: 146.395, N: 153.096, E: 159.963, S: 166.401 }
const NATIVE_INK = { H: 4.884, A: 5.984, R: 5.522, N: 4.928, E: 4.939, S: 5.291 }
const O_INK = +(NATIVE_INK.H * 744 / 602).toFixed(3), P_INK = +(NATIVE_INK.H * 565 / 602).toFixed(3)
const HYPHEN_INK = +(NATIVE_INK.H * 269 / 602).toFixed(3)
const BADGE_GAP = 1.46, OVERSHOOT = 0.06, P_BOWL = 0.557
/** 首字母墨迹起点：与原生徽章完全一致。 */
const BADGE_INK_X = 132.848
/** 欢迎页相对侧栏坐标的偏移（原生 129.348→274.674、5.5→13.5）。 */
const WELCOME_DX = 145.326, WELCOME_DY = 8
const ORCA_WIDTH = 23.16, ORCA_LEFT = 145.467
// The canonical mono path spans x=13–111 and y≈22–106; center its ink on the badge midline (20.5).
const ORCA_SCALE = ORCA_WIDTH / (111 - 13)
const ORCA_TRANSFORM = `translate(${(ORCA_LEFT - 13 * ORCA_SCALE).toFixed(6)} ${(20.5 - 64 * ORCA_SCALE).toFixed(6)}) scale(${ORCA_SCALE.toFixed(9)})`
const orcaSvgPath = new URL('../packages/bundle-cluskit/assets/orca-mark-mono.svg', import.meta.url)

const formatNumber = value => {
  const text = (Math.round(value * 1000) / 1000).toFixed(3).replace(/\.?0+$/u, '')
  return text === '' || text === '-0' ? '0' : text
}

/** 平移只含绝对命令的路径；原生徽章字形全部满足这一前提。 */
function translatePath(data, dx, dy) {
  const tokens = [...data.matchAll(/([A-Za-z])|(-?\d*\.?\d+(?:[eE][-+]?\d+)?)/gu)].map(match => match[1] ?? Number(match[2]))
  const out = []
  let command = null
  let numbers = []
  const flush = () => {
    if (command === null) return
    const values = [...numbers]
    if (command === 'M' || command === 'L' || command === 'T')
      for (let i = 0; i + 1 < values.length; i += 2) { values[i] += dx; values[i + 1] += dy }
    else if (command === 'H') for (let i = 0; i < values.length; i++) values[i] += dx
    else if (command === 'V') for (let i = 0; i < values.length; i++) values[i] += dy
    else if (command === 'C')
      for (let i = 0; i + 5 < values.length; i += 6) {
        for (const j of [0, 2, 4]) values[i + j] += dx
        for (const j of [1, 3, 5]) values[i + j] += dy
      }
    else if (command === 'S' || command === 'Q')
      for (let i = 0; i + 3 < values.length; i += 4) {
        for (const j of [0, 2]) values[i + j] += dx
        for (const j of [1, 3]) values[i + j] += dy
      }
    else if (command !== 'Z') throw new Error('Unexpected brand glyph command: ' + command)
    out.push(command + values.map(formatNumber).join(' '))
    numbers = []
  }
  for (const token of tokens) {
    if (typeof token === 'string') { flush(); command = token } else numbers.push(token)
  }
  flush()
  return out.join('')
}

const ellipsePath = (cx, cy, rx, ry, counterClockwise) => {
  const sweep = counterClockwise ? 0 : 1
  return `M${formatNumber(cx - rx)} ${formatNumber(cy)}A${formatNumber(rx)} ${formatNumber(ry)} 0 1 ${sweep} ${formatNumber(cx + rx)} ${formatNumber(cy)}A${formatNumber(rx)} ${formatNumber(ry)} 0 1 ${sweep} ${formatNumber(cx - rx)} ${formatNumber(cy)}Z`
}
const circleGlyph = (x0, dy) => {
  const cy = (CAP_TOP + BASELINE) / 2 + dy, rx = O_INK / 2, ry = (CAP + 2 * OVERSHOOT) / 2
  return ellipsePath(x0 + rx, cy, rx, ry, false) + ellipsePath(x0 + rx, cy, rx - STEM, ry - STEM, true)
}
const stemBowlGlyph = (x0, dy) => {
  const top = CAP_TOP + dy, base = BASELINE + dy
  const bowlBottom = top + CAP * P_BOWL, ry = (bowlBottom - top) / 2, rx = P_INK - STEM
  const outer = `M${formatNumber(x0)} ${formatNumber(base)}V${formatNumber(top)}H${formatNumber(x0 + P_INK - rx)}A${formatNumber(rx)} ${formatNumber(ry)} 0 0 1 ${formatNumber(x0 + P_INK - rx)} ${formatNumber(bowlBottom)}H${formatNumber(x0 + STEM)}V${formatNumber(base)}Z`
  const inner = `M${formatNumber(x0 + STEM)} ${formatNumber(top + STEM)}H${formatNumber(x0 + P_INK - rx)}A${formatNumber(rx - STEM)} ${formatNumber(ry - STEM)} 0 0 1 ${formatNumber(x0 + P_INK - rx)} ${formatNumber(bowlBottom - STEM)}H${formatNumber(x0 + STEM)}Z`
  return outer + inner
}
const hyphenGlyph = (x0, dy) =>
  `M${formatNumber(x0)} ${formatNumber(13.453 + dy)}H${formatNumber(x0 + HYPHEN_INK)}V${formatNumber(14.432 + dy)}H${formatNumber(x0)}Z`

const BADGE_SEQUENCE = [['O', O_INK], ['P', P_INK], ['S', NATIVE_INK.S], ['-', HYPHEN_INK], ['H', NATIVE_INK.H],
  ['A', NATIVE_INK.A], ['R', NATIVE_INK.R], ['N', NATIVE_INK.N], ['E', NATIVE_INK.E], ['S', NATIVE_INK.S], ['S', NATIVE_INK.S]]

/** 原生 BrandWordmark 的徽章字形：H A R N E S S。 */
function readBadgeGlyphs(sourceRoot) {
  const wordmark = readFileSync(join(sourceRoot, 'packages', 'client', 'ui-primitives', 'src', 'client', 'BrandWordmark.tsx'), 'utf8')
  const group = wordmark.match(/<g clipPath="url\(#dsh-wordmark-badge-clip\)">([\s\S]*?)<\/g>/u)
  if (group === null) throw new Error('The pinned brand wordmark lost its badge glyphs.')
  const glyphs = [...group[1].matchAll(/<path d="([^"]+)"[^>]*\/>/gu)].map(match => match[1])
  if (glyphs.length !== 7) throw new Error('Unexpected brand badge glyph count: ' + glyphs.length)
  return glyphs
}

/** 排布 OPS-HARNESS，返回各字形的路径、填充规则与墨迹右边缘。 */
function layoutBadge(glyphs, inkStart, dy) {
  const native = { H: glyphs[0], A: glyphs[1], R: glyphs[2], N: glyphs[3], E: glyphs[4], S: glyphs[5] }
  const placed = []
  let x = inkStart
  for (const [letter, ink] of BADGE_SEQUENCE) {
    if (letter === 'O') placed.push({ path: circleGlyph(x, dy), evenOdd: true })
    else if (letter === 'P') placed.push({ path: stemBowlGlyph(x, dy), evenOdd: true })
    else if (letter === '-') placed.push({ path: hyphenGlyph(x, dy), evenOdd: false })
    else placed.push({ path: translatePath(native[letter], x - NATIVE_X0[letter], dy), evenOdd: false })
    x += ink + BADGE_GAP
  }
  return { placed, inkRight: x - BADGE_GAP }
}

/** 胶囊几何：原生左右各 3px 内边距、徽章字形左边缘内缩 0.5、右边缘外扩 0.1。 */
function badgeGeometry(inkStart, inkRight) {
  const clipLeft = inkStart - 0.5
  const clipWidth = +(inkRight - inkStart + 0.6).toFixed(3)
  return { clipLeft, clipWidth, rectLeft: clipLeft - 3, rectWidth: +(clipWidth + 6).toFixed(3) }
}

/**
 * 生成首次安装小窗用的 472×40 品牌 SVG。
 * @param sourceRoot - pinned 上游源码根目录，提供原生词标与欢迎页图形。
 * @returns 替换 apps/desktop/renderer/assets/welcome-brand.svg 的完整文档。
 */
export function opsWelcomeBrand(sourceRoot) {
  const glyphs = readBadgeGlyphs(sourceRoot)
  const original = readFileSync(join(sourceRoot, 'apps', 'desktop', 'renderer', 'assets', 'welcome-brand.svg'), 'utf8')
  const inkStart = BADGE_INK_X + WELCOME_DX
  const { placed, inkRight } = layoutBadge(glyphs, inkStart, WELCOME_DY)
  const geometry = badgeGeometry(inkStart, inkRight)
  const style = /<style>[\s\S]*?<\/style>/u.exec(original)
  if (!style) throw new Error('The pinned welcome wordmark lost its stylesheet.')
  const badgeAt = original.indexOf('<rect x="274.674"')
  if (badgeAt < style.index + style[0].length) throw new Error('The pinned welcome wordmark lost its badge.')
  // 仅保留原生字母：替换旧鱼标，不继承其裁剪定义。
  const head = original.slice(style.index + style[0].length, badgeAt)
  const whaleAt = head.indexOf('<g clip-path="url(#clip0_2141_5628)">')
  if (whaleAt < 0) throw new Error('The pinned welcome wordmark lost its whale mark.')
  const letters = head.slice(0, whaleAt)
  const orca = /<path\b[^>]*\bd="([^"]+)"[^>]*\/>/u.exec(readFileSync(orcaSvgPath, 'utf8'))?.[1]
  if (!orca) throw new Error('The canonical OPS-HARNESS orca path is missing.')
  const top = formatNumber(5.5 + WELCOME_DY)
  // The mark, lettering and badge share one transform; the badge clip follows its group.
  const centerDx = (472 - (ORCA_LEFT + geometry.rectLeft + geometry.rectWidth)) / 2
  return [
    '<svg width="472" height="40" viewBox="0 0 472 40" fill="none" xmlns="http://www.w3.org/2000/svg">',
    style[0],
    `<g transform="translate(${formatNumber(centerDx)} 0)">`,
    letters.trim(),
    `<path d="${orca}" fill-rule="evenodd" clip-rule="evenodd" fill="var(--dsw-alias-label-primary)" transform="${ORCA_TRANSFORM}"/>`,
    `<rect x="${formatNumber(geometry.rectLeft)}" y="${top}" width="${formatNumber(geometry.rectWidth)}" height="14" rx="2" fill="var(--dsw-alias-label-primary)"/>`,
    '<g clip-path="url(#clip1_2141_5628)">',
    ...placed.map(glyph => `<path d="${glyph.path}"${glyph.evenOdd ? ' fill-rule="evenodd"' : ''} fill="var(--dsw-alias-label-primary-inverted)"/>`),
    '</g>',
    '</g>',
    '<defs>',
    '<clipPath id="clip1_2141_5628">',
    `<rect width="${formatNumber(geometry.clipWidth)}" height="14" fill="var(--dsw-alias-label-primary-inverted)" transform="translate(${formatNumber(geometry.clipLeft)} ${top})"/>`,
    '</clipPath>',
    '</defs></svg>',
  ].join('\n') + '\n'
}

/**
 * 把 OPS-HARNESS 风格的欢迎页品牌图写入一次性构建树。
 * 欢迎页由 app.asar 内的 renderer/assets/welcome-brand.svg 提供，上游把它编译进 asar，
 * 因此只能在打包收集文件之前替换源文件，不能事后改 asar（会破坏完整性清单与签名）。
 * @param sourceRoot - pinned 上游源码根目录（打包前的一次性副本）。
 * @returns 写入文件的相对路径与字节数，供发布回执记录。
 */
export function writeOpsWelcomeBrand(sourceRoot) {
  const relative = join('apps', 'desktop', 'renderer', 'assets', 'welcome-brand.svg')
  const target = join(sourceRoot, relative)
  const svg = opsWelcomeBrand(sourceRoot)
  if (![/<svg\b/gu, /<\/svg>/gu, /<style\b/gu, /<\/style>/gu].every(tag => [...svg.matchAll(tag)].length === 1) ||
      !svg.includes('width="76.132"') || svg.includes('width="52"'))
    throw new Error('The packaged welcome brand must contain one SVG, one stylesheet and the OPS-HARNESS badge.')
  writeFileSync(target, svg)
  const written = readFileSync(target, 'utf8')
  if (written !== svg) throw new Error('The packaged welcome brand did not accept the OPS-HARNESS artwork.')
  return {path: relative.split(sep).join('/'), bytes: Buffer.byteLength(written)}
}

/** Derive only About branding from the compiled pinned Mac shell. Leave native quit and attribution text alone. */
export function rebrandDesktopAbout(compiled) {
  const expected = {aboutMenu:8,aboutProduct:8,applicationName:1}, seen = {}
  const contents = compiled.replace(/^(\s*)(aboutMenu|aboutProduct|applicationName): "([^"\r\n]*DeepSeek Harness[^"\r\n]*)",$/gmu,
    (_line,indent,field,label) => {
      seen[field] = (seen[field] ?? 0) + 1
      return `${indent}${field}: "${label.replace('DeepSeek Harness','DeepSeek OPS-HARNESS')}",`
    })
  for (const [field,count] of Object.entries(expected))
    if (seen[field] !== count) throw new Error('Pinned Desktop About marker changed: '+field)
  return contents
}

function writeDesktopAbout(source) {
  const app = join(source,'apps','desktop')
  // Confirm both inputs match the pinned Git blobs, not merely a claimed checkout HEAD.
  for (const [name,expected] of [
    ['src/main.ts','8453e33dfd4643e63c9ceb33d59de27d0d641317'],
    ['src/locale.ts','ea261784b1cb11fb0ba97bacf20273b73a88e7ce'],
  ]) {
    const file=join(app,name),bytes=readFileSync(file)
    const gitBlob=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex')
    if (gitBlob!==expected) throw new Error('Pinned Desktop About source changed: '+name)
  }
  const entry=join(app,'lib','main.js')
  if (realpathSync(entry)!==entry) throw new Error('Packaged Desktop main entry is not in the disposable checkout.')
  writeFileSync(entry,rebrandDesktopAbout(readFileSync(entry,'utf8')))
}

/** A prepackaged app keeps its signed app.asar; only a full build stages and reports a new welcome asset. */
export function prepareWelcomeBrand(source, reusableApp) {
  return reusableApp ? {} : {welcomeBrand: writeOpsWelcomeBrand(source)}
}

export async function packageDesktop(upstream, stage, destination, target = 'dmg', reusableApp) {
  if (process.platform !== 'darwin' || !['x64','arm64'].includes(process.arch) || !['dmg','directory'].includes(target))
    throw new Error('This builder requires a matching macOS build host and a dmg or directory target.')
  if (process.versions.node !== '24.22.3') throw new Error('Build with Node 24.22.3.')
  if (![upstream, stage, destination].every(isAbsolute)) throw new Error('Use absolute input and output paths.')
  const source = realpathSync(upstream), staged = realpathSync(stage), output = resolve(destination)
  const locked = realpathSync(join(toolFolder, '../third_party/deepseek-harness'))
  if (source === locked || source.startsWith(locked + '/')) throw new Error('Prepare the exact upstream source in a separate disposable build directory.')
  if (verifyRevision(source) !== desktopHostPin) throw new Error('Unexpected DeepSeek Harness source commit.')
  const app = join(source, 'apps', 'desktop')
  const built = join(app, '.desktop-build', 'targets', 'mac-'+process.arch)
  if (!['dsh/node_modules/@deepseek-ai/dsh/package.json', 'runtime/versions.json', 'electron'].every(f=>existsSync(join(built,f)))) {
    throw new Error('Complete the pinned upstream package:desktop:dir mac-'+process.arch+' --unsigned first.')
  }
  const release = JSON.parse(readFileSync(join(staged,'release.json'),'utf8'))
  if (release.product !== 'dsh-cluskit' || release.version !== productVersion || release.host !== desktopHostPin || release.node !== '24.22.3' || release.platform !== 'darwin' || release.arch !== process.arch ||
      !/^[0-9a-f]{64}$/u.test(release.payloadSha256))
    throw new Error('Desktop requires a seal from the same pinned Mac platform and architecture.')
  // mkdir the leaf exclusively, even if a concurrent process creates it after validation.
  mkdirSync(dirname(output), { recursive:true })
  mkdirSync(output)
  // The pinned config supplies native archive filters, extra resources and local signing. Never
  // forward publish/signing inputs when preparing an ad-hoc build.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:CSC_|WIN_CSC_|APPLE_|DOWNLOAD_|DSH_DESKTOP_)/iu.test(k)))
  Object.assign(env, {
    CI:'true', CSC_IDENTITY_AUTO_DISCOVERY:'false',
    DSH_DESKTOP_APP_ID:'com.iskylite.dshcluskit', DSH_DESKTOP_UNSIGNED:'1',
    DSH_DESKTOP_TARGET_PLATFORM:'darwin', DSH_DESKTOP_TARGET_ARCH:process.arch,
    DSH_DESKTOP_BUILD_COMMIT:desktopHostPin,
    CLUSKIT_DESKTOP_SOURCE:source, CLUSKIT_DESKTOP_STAGED:staged, CLUSKIT_DESKTOP_OUTPUT:output,
    CLUSKIT_DESKTOP_TARGET:target,
  })
  // 首次安装小窗的品牌图在 electron-builder 收集 renderer 之前写入一次性构建树，
  // 这样 app.asar 的内容哈希、asar 完整性清单与签名都基于最终字节计算。
  const brandReceipt = prepareWelcomeBrand(source, reusableApp)
  if (!reusableApp) writeDesktopAbout(source)
  const buildArgs = ['exec','electron-builder','--config',join(toolFolder,'m12-desktop-builder.mjs'),'--mac','--'+process.arch,'--publish','never']
  if (target==='directory') buildArgs.push('--dir')
  if(reusableApp){
    if(target!=='dmg'||!isAbsolute(reusableApp))throw new Error('Repack requires a signed absolute App path and dmg target.')
    buildArgs.push('--prepackaged',replaceFirstPartyPayload(reusableApp,staged,output,source,release))
  }
  execFileSync('pnpm', buildArgs, {cwd:app,env,stdio:'inherit'})
  if (target==='directory') return {directory:output,version:release.version,...brandReceipt}
  const dmg = join(output,desktopDmgName(release.version,process.arch))
  execFileSync('/usr/bin/hdiutil', ['verify',dmg], {stdio:'inherit'})
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(dmg)) hash.update(chunk)
  const sha256 = hash.digest('hex')
  writeFileSync(dmg+'.sha256',sha256+'  '+basename(dmg)+'\n', {flag:'wx'})
  return {dmg,sha256,version:release.version,host:desktopHostPin,productSource:release.sourceBase,firstPartySha256:release.payloadSha256,...brandReceipt,signed:'adhoc',notarized:false}
}
if (import.meta.main) {
  const [source,stage,dest,target,reusableApp] = process.argv.slice(2)
  if (!source || !stage || !dest) throw new Error('Usage: node scripts/m12-desktop-package.mjs <built-pinned-upstream> <sealed-mac-kit> <new-output> [directory|dmg] [reusable-signed-app]')
  console.log(JSON.stringify(await packageDesktop(source,stage,dest,target,reusableApp),null,2))
}
