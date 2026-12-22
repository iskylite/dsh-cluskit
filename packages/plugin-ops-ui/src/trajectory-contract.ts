export const activityModules=['user','assistant','timer','external','router','runtime','worker','tool','mcp','watchdog','analyst','file','parse','stage'] as const
export const activitySources=['user','schedule','external','system','unknown'] as const
export const activityStatuses=['registered','triggered','accepted','proposed','waiting','running','dispatched','received','partial','verified','unknown','failed','cancelled','replied','observed','completed'] as const
export type ActivityModule=typeof activityModules[number]
export type ActivitySource=typeof activitySources[number]
export type ActivityStatus=typeof activityStatuses[number]
export type AssistantActivityFilter={
 from?:number;to?:number;taskId?:string;unlinked?:boolean;scheduleId?:string;batchId?:string
 source?:ActivitySource;module?:ActivityModule;status?:ActivityStatus;search?:string;view?:'all'|'pending'|'exception'
 hideModelUsage?:boolean
}
export type AssistantActivityQuery={sessionId:string;filter?:AssistantActivityFilter;before?:string;after?:string;selectedId?:string}
export type AssistantActivityDetail={label:string;value:string}
export type AssistantActivityEvent={
 id:string;at:number;occurredAt?:number;module:ActivityModule;source:ActivitySource;status:ActivityStatus
 title:string;summary:string;details?:AssistantActivityDetail[]
 taskId?:string;taskCode?:string;taskTitle?:string;scheduleId?:string;batchId?:string
 operationId?:string;receiptId?:string;inputId?:string;messageId?:string
}
export type AssistantActivityOptions={
 tasks:{id:string;code?:string;title:string}[];schedules:{id:string;title:string}[];batches:{id:string;scheduleId:string;at:number}[]
}
export type AssistantActivityPage={
 items:AssistantActivityEvent[];total:number;before?:string;after:string;newCount:number;hasMoreNew:boolean
 options:AssistantActivityOptions;selected?:AssistantActivityEvent
}
