import type {Configuration, Network} from '../api/networks.ts'
import type {Policy} from '../api/policy.ts'

// A policy cache entry belongs to one observed network revision. Deletion
// checks and non-persistent preview results must not replace that entry.
export const keys = {
  refresh: [['networks'],['events'],['history'],['stats'],['status'],['gateway']] as const,
  networks: ['networks'] as const,
  status: ['status'] as const,
  gateway: ['gateway'] as const,
  maintenance: ['maintenance'] as const,
  session: ['session'] as const,
  incidents: ['control-events'] as const,
  measurements: (range:string)=>['control-history',range] as const,
  policy: (net?:Network)=>['policy',net?.id,net?.revision] as const,
  removal: (net:Network,node?:string)=>['node-removal',net.id,net.revision,node] as const,
  historyFor: (id:string)=>['history',id] as const,
  history: (net:Network)=>['history',net.id,net.revision] as const,
  diff: (net:Network,rev:number,base:number)=>['diff',net.id,rev,base] as const,
  events: (id:string)=>['events',id] as const,
  stats: (id:string)=>['stats',id] as const,
  linkHistory:(net:Network,source:string,target:string,range:string)=>['link-history',net.id,net.revision,source,target,range] as const,
  samples: (id:string,node:string)=>['samples',id,node] as const,
  overviewSamples: (net:Network)=>['samples',net.id,'overview',net.nodes.map(n=>n.id)] as const,
  policyPreview: (net:Network, proposal:{draft:Policy; resetMtu?:string[]}|null)=>
    ['preview',net.id,net.revision,proposal] as const,
  configPreview: (net:Network,config:Configuration|null,draft:Policy|null|undefined)=>
    ['preview',net.id,net.revision,config,draft] as const,
}
