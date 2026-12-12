export const skillBodyByteLimit=32*1024
export function assertSkillBody(body:unknown):asserts body is string{
 if(typeof body!=='string'||!body.trim()||Buffer.byteLength(body,'utf8')>skillBodyByteLimit)throw Error('skill_body_size_invalid')
}
