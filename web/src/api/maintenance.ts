import {expireSession, read, request, sessionGeneration} from './client.ts'

export type BackupPolicy = {revision:number;enabled:boolean;interval_hours:number;keep_count:number}
export type Schedule = {policy:BackupPolicy;last_at:number|null;next_at:number|null;retry_at:number|null;readable:boolean}
export type Snapshot = {id:string;automatic:boolean;kind:'backup'|'restored';bytes:number;at:number}
type Maintenance = {
  sqlite:boolean;bytes:number;directory:string;files:Snapshot[];schedule:Schedule|null
  admin:{sessions:number;remaining:number|null;events:[number,string][]}
}

const backupPath=(id:string)=>'/backups/'+encodeURIComponent(id)
export const maintenanceApi = {
  status: (signal?:AbortSignal)=>read<Maintenance>('/maintenance',signal),
  create: ()=>request<{id:string}>('/backups','POST',undefined,300_000),
  restore: (id:string)=>request<{id:string}>(backupPath(id)+'/restore','POST',undefined,300_000),
  save: (value:BackupPolicy)=>request<BackupPolicy>('/maintenance/backup-policy','PUT',value,30_000),
  async download(id:string) {
    const owner=sessionGeneration()
    const response=await fetch('/api/v1'+backupPath(id)+'/download',{
      cache:'no-store',redirect:'error',headers:{'X-LayerNet':'1'},
    })
    if(response.status===401)expireSession(owner)
    if(!response.ok)throw Error((await response.json().catch(()=>null))?.error||'备份下载失败')
    return response.blob()
  },
}
