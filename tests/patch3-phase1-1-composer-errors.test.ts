import {describe,expect,it} from 'vitest'
import {formatOpsError,lookupOpsError} from '../packages/plugin-ops-store/src/error-catalog.ts'
import {COMPOSER_MAX_FILE_BYTES,describeComposerSubmitError,validateComposerFiles} from '../packages/plugin-ops-ui/client/assistant-composer.tsx'
import {UiCallError} from '../packages/plugin-ops-ui/client/model.ts'

describe('Patch 3 Phase 1.1: error catalog & composer static pre-validation',()=>{
 it('maps attachment, staging, and credential errors to actionable Chinese copy',()=>{
  const codes=[
   'assistant_attachment_unsupported',
   'assistant_attachment_too_large',
   'assistant_attachment_duplicate',
   'assistant_attachment_invalid_path',
   'assistant_attachment_receipt_invalid',
   'assistant_attachment_invalid_utf8',
   'sftp_space_insufficient',
   'sftp_checksum_mismatch',
   'mcp_staging_unsupported',
   'credential_scope_violation',
   'credential_auth_failed',
   'credential_plaintext_in_chat',
  ]
  for(const code of codes){
   const entry=lookupOpsError(code)
   expect(entry,code).toBeDefined()
   expect(entry!.title.length).toBeGreaterThan(0)
   expect(entry!.cause.length).toBeGreaterThan(0)
   expect(entry!.action.length).toBeGreaterThan(0)
  }
 })

 it('passes through real error codes instead of generic fallback message',()=>{
  const msg=describeComposerSubmitError(new UiCallError('assistant_attachment_unsupported'),{hasTarget:false,hasAttachments:true})
  expect(msg).toContain('不支持的文件格式')
  expect(msg).toContain('assistant_attachment_unsupported')

  const msgFromText=describeComposerSubmitError(new Error('failed: sftp_space_insufficient on /var/tmp'),{hasTarget:false,hasAttachments:true})
  expect(msgFromText).toContain('远端暂存空间不足')
  expect(msgFromText).toContain('sftp_space_insufficient')

  const fallback=describeComposerSubmitError(new Error('boom'),{hasTarget:false,hasAttachments:true})
  expect(fallback).toContain('请检查附件格式或大小')
 })

 it('validates file size (>10 GiB), duplicates, and invalid filenames before draft staging',()=>{
  const okFile={name:'sn-ip.xlsx',size:2*1024*1024} as File
  const dupFile={name:'sn-ip.xlsx',size:2*1024*1024} as File
  const hugeFile={name:'firmware.bin',size:COMPOSER_MAX_FILE_BYTES+1} as File
  const badNameFile={name:'bad/name.bin',size:100} as File
  const res=validateComposerFiles([okFile,dupFile,hugeFile,badNameFile],[])
  expect(res.accepted).toHaveLength(1)
  expect(res.accepted[0]!.name).toBe('sn-ip.xlsx')
  expect(res.rejected.map(r=>r.code)).toEqual([
   'assistant_attachment_duplicate',
   'assistant_attachment_too_large',
   'assistant_attachment_invalid_path',
  ])
  expect(res.rejected[1]!.message).toContain('10 GB')
 })
})
