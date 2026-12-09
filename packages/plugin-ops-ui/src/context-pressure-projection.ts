import type {Context} from '@deepseek-ai/cordis'
import type {ProjectionDefinition} from '@deepseek-ai/dsh-session-projection'
import {z} from 'zod'

const dimension=z.enum(['tokens','bytes'])
const nonnegative=z.number().nonnegative()
const pressureSchema=z.object({
 estimated:nonnegative,reserve:nonnegative,window:nonnegative,tokenCeiling:nonnegative,
 bytes:nonnegative,byteCeiling:nonnegative,runtimeBytes:nonnegative,runtimeEstimated:nonnegative,
 ratio:nonnegative,limiting:dimension,exceeded:z.array(dimension),
}).nullable()
const recordSchema=z.object({sessionId:z.string(),pressure:pressureSchema})
type Pressure=z.infer<typeof pressureSchema>
type State={sessionId:string;pressure:Pressure}

declare module '@deepseek-ai/dsh-session-projection/types' {
 interface SessionProjectionMap {cluskitOpsContextPressure:Pressure}
}

export const opsContextPressureProjection={
 key:'cluskitOpsContextPressure',
 stateVersion:1,
 stateSchema:z.object({sessionId:z.string(),pressure:pressureSchema}),
 init:header=>({sessionId:header.id,pressure:null}),
 apply:(state,event)=>{
  if(String(event.type)!=='plugin:cluskit/context-pressure'||event.ignorable!==true)return state
  const record=recordSchema.safeParse(event.data)
  return record.success&&record.data.sessionId===state.sessionId?{...state,pressure:record.data.pressure}:state
 },
 wire:{viewSchema:pressureSchema,view:state=>state.pressure},
} satisfies ProjectionDefinition<'cluskitOpsContextPressure',State>

export function installOpsContextPressureProjection(ctx:Context){
 return ctx.sessionProjections.register(opsContextPressureProjection)
}
