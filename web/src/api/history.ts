import {read,request} from './client.ts'
import {pathOf,type Enrollment,type Network,type NetworkEvent} from './networks.ts'
import type {Policy,Preview} from './policy.ts'

export type Snapshot={name:string;cidr:string;mtu:number;nodes:{id:string;name:string;ip:string;mtu_override:number|null}[];policy:Policy}
export type Revision={revision:number;summary:string;at:number}
export type Diff={revision:number;current:Snapshot;snapshot:Snapshot;blocked:string|null;preview:Preview|null}
export type Imported = {network:Network;enrollments:Enrollment[]}

export const historyApi = {
  events: (net:Network,signal?:AbortSignal)=>read<{events:NetworkEvent[]}>(pathOf(net)+'/events',signal),
  versions: (net:Network,signal?:AbortSignal)=>read<{versions:Revision[]}>(pathOf(net)+'/history',signal),
  compare: (net:Network,rev:number,signal?:AbortSignal)=>read<Diff>(pathOf(net)+'/history/'+rev,signal),
  restore: (net:Network,rev:number,revision:number)=>request<Preview>(pathOf(net)+'/history/'+rev+'/restore','POST',{revision}),
}

export const importApi = {
  preview: (draft:Snapshot)=>request<Preview>('/import/preview','POST',draft),
  create: (draft:Snapshot)=>request<Imported>('/import','POST',draft),
}
