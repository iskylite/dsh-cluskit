import {isIP} from 'node:net'

// Conversation may explain a local path or network literal. A reusable
// experience must additionally be portable across sites. Both reject secrets.
export function assertNoCredentials(text:string):void {
  const value=text.normalize('NFKC').replace(/%([0-9a-f]{2})/gi,(_,hex:string)=>String.fromCharCode(parseInt(hex,16)))
  if(/-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:Bearer|Authorization\s*:\s*Basic)\s+[A-Za-z0-9_.+/=-]+|\b(?:AKIA[0-9A-Z]{16}|sk-(?:proj-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{24,})\b/i.test(value)||
    /(?:密码|口令|令牌|(?:access[_-]?)?token|passwd|password|secret|api[_-]?key)["']?\s*[:=]\s*[^\s<]|:\/\/[^\s/]+:[^\s/]+@/i.test(value))
    throw Error('rsi_invalid_or_sensitive_text')
}

export function assertPortableExperience(text:string):void {
  // Apply identically at ingestion, replay, signature, and every later use.
  // Do not replace the original artifact: guidance may cite a scoped artifact
  // identifier, never a machine-local temporary/private pathname.
  const value=text.normalize('NFKC').replace(/%([0-9a-f]{2})/gi,(_,hex:string)=>String.fromCharCode(parseInt(hex,16)))
  assertNoCredentials(text)
  const path=value.replaceAll('\\','/')
  if(/\/(?:tmp|private|root|home|users|run|volumes|var\/(?:tmp|run|folders)|dev\/shm|\.ssh|\.aws)(?:\/|\b)|(?:~|\$(?:\{?(?:HOME|TMPDIR|TMP|TEMP)\}?)|%(?:USERPROFILE|TEMP|TMP)%|\b[A-Za-z]:)\/|(?:^|\s)\/\/[^/]/i.test(path))
    throw Error('rsi_invalid_or_sensitive_text')
  const ipv4=value.match(/(?:\d{1,3}\.){3}\d{1,3}/g)??[]
  const ipv6=value.match(/[0-9a-f:.]+/gi)??[]
  if(ipv4.some(ip=>isIP(ip))||ipv6.some(ip=>ip.includes(':')&&isIP(ip.replace(/^:(?!:)|\.+$/g,''))))
    throw Error('rsi_invalid_or_sensitive_text')
}
