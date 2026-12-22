import {CredentialVault,isAuthFailureMessage} from './credential-vault.ts'

const SECRET_PLACEHOLDER_RE=/\{\{\$secret:([A-Za-z0-9_.:-]+)\}\}/g

/**
 * Extract target node/object references from MCP tool call arguments so
 * last-hop Secret Bypass Injection can enforce `target ∈ cred.scope` strictly.
 */
export function extractTargetRefs(args:unknown):string[]{
 const out=new Set<string>()
 const walk=(v:unknown,key?:string)=>{
  if(v===null||v===undefined)return
  if(typeof v==='string'){
   if(key&&/^(?:target|targets|node|nodes|host|hosts|object_?ref|object_?refs|ip|bmc_?ip|ip_range)$/i.test(key)){
    for(const part of v.split(/[,\s]+/).map(s=>s.trim()).filter(Boolean))out.add(part)
   }
   return
  }
  if(Array.isArray(v)){
   for(const item of v)walk(item,key)
   return
  }
  if(typeof v==='object'){
   for(const [k,val] of Object.entries(v as Record<string,unknown>))walk(val,k)
  }
 }
 walk(args)
 return [...out]
}

export interface SecretInjectionResult{
 /** Arguments ready for wire transmission ONLY (never log, persist, or pass back to LLM!). */
 wireArgs:unknown
 /** Resolved plaintext secrets keyed by synthetic slot label so `scrub()` strips every echo. */
 scrubValues:Record<string,string>
 /** Credential IDs injected during this call (used for circuit-breaking on auth failures). */
 injectedCredIds:string[]
}

/**
 * Patch 3 §5.2 Secret Bypass Injection:
 * - Resolves `{{$secret:cred_id}}` and `{{$secret:once_id}}` placeholders (plus optional schema `format: "password"` handles)
 * - Strictly validates `every target ∈ cred.scope` before unsealing (throws `credential_scope_violation`)
 * - Never mutates caller's original `args` object (so redacted audit logs keep the placeholder!)
 */
export function injectSecretsForWire(
 args:unknown,
 vault:CredentialVault,
 inputSchema?:Record<string,unknown>,
):SecretInjectionResult{
 const scrubValues:Record<string,string>={}
 const injectedCredIds:string[]=[]
 const targets=extractTargetRefs(args)
 let seq=0

 const resolveHandle=(handle:string):string=>{
  if(handle.startsWith('once_')){
   const slot=vault.consumeOnceSecret(handle,targets[0])
   if(!slot)throw new Error('credential_unavailable')
   // Verify every target matches the one-time slot's allowed scope.
   if(slot.targetRefs.length>0){
    for(const t of targets){
     if(!slot.targetRefs.includes(t))throw new Error('credential_scope_violation')
    }
   }
   seq+=1
   scrubValues[`cred_${seq}`]=slot.secret
   if(slot.passphrase)scrubValues[`cred_pass_${seq}`]=slot.passphrase
   return slot.secret
  }

  // Persistent credential from ops_credentials: enforce target ∈ cred.scope!
  if(targets.length>0){
   for(const t of targets){
    if(!vault.isTargetInScope(handle,t)){
     throw new Error('credential_scope_violation')
    }
   }
  }
  const unsealed=vault.unsealForGateway(handle)
  if(!unsealed)throw new Error('credential_unavailable')
  if(unsealed.cred.status==='auth_failed')throw new Error('credential_auth_failed')
  if(!unsealed.secret)throw new Error('credential_unavailable')
  injectedCredIds.push(handle)
  seq+=1
  scrubValues[`cred_${seq}`]=unsealed.secret
  if(unsealed.passphrase)scrubValues[`cred_pass_${seq}`]=unsealed.passphrase
  return unsealed.secret
 }

 const props=(inputSchema?.properties&&typeof inputSchema.properties==='object'?inputSchema.properties:{}) as Record<string,{format?:string}>

 const transform=(v:unknown,propKey?:string):unknown=>{
  if(typeof v==='string'){
   // Schema-declared format:"password" holding a bare opaque handle (cred_* / once_*).
   if(propKey&&props[propKey]?.format==='password'&&/^(?:cred|once)_[A-Za-z0-9_-]{6,64}$/.test(v)){
    return resolveHandle(v)
   }
   if(v.includes('{{$secret:')){
    return v.replace(SECRET_PLACEHOLDER_RE,(_match,handle:string)=>resolveHandle(handle))
   }
   return v
  }
  if(Array.isArray(v))return v.map(item=>transform(item,propKey))
  if(v&&typeof v==='object'){
   const out:Record<string,unknown>={}
   for(const [k,val] of Object.entries(v as Record<string,unknown>)){
    out[k]=transform(val,k)
   }
   return out
  }
  return v
 }

 const wireArgs=transform(args)
 return {wireArgs,scrubValues,injectedCredIds:[...new Set(injectedCredIds)]}
}

export function notifyAuthFailureIfMatched(
 vault:CredentialVault,
 injectedCredIds:readonly string[],
 errorText:string,
 threshold=1,
):boolean{
 if(!injectedCredIds.length||!isAuthFailureMessage(errorText))return false
 let tripped=false
 for(const credId of injectedCredIds){
  const res=vault.recordAuthFailure(credId,'auth_failed',threshold)
  if(res.tripped)tripped=true
 }
 return tripped
}
