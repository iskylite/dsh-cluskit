import { execve } from 'node:process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve, dirname } from 'node:path'
import { installProfile, privateHome } from './install-profile.ts'
const home = privateHome()
installProfile(home, 'clusclaw-web')
const manifest = createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json')
const bin = resolve(dirname(manifest), JSON.parse(readFileSync(manifest,'utf8')).bin.dsh)
execve!(process.execPath,[process.execPath,bin,'--profile','clusclaw-web','--host','127.0.0.1','--port','3080',...process.argv.slice(2)],{...process.env, DSH_HOME:home} as Record<string,string>)
