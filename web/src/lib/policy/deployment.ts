import type {Network,NetworkNode} from '../../api/networks.ts'

type Target = {id:string;revision?:number;instance?:string}
export type Deployment = {network:string;revision:number;targets:Target[]}
export type ChangeNotice = (text:string,delivery?:Deployment)=>void
export type DeploymentLog = Map<string,Deployment[]>

// The commit checks the network revision, increments it once and advances
// only members with changed runtime configuration. See persist_members and
// publish_member on the server. Never count a refresh of the previous version.
export function deployment(base:Network,affected?:readonly string[]):Deployment|undefined {
  if(!affected?.length)return
  const members=new Map(base.nodes.map(n=>[n.id,n]))
  const targets=[...new Set(affected)].map(id=>{
    const node=members.get(id)
    return node?{id,revision:node.revision+1,instance:node.instance_id}:{id}
  })
  return {network:base.id,revision:base.revision+1,targets}
}

// Keep just the identity and version of the last five changes per network
// in this workspace session. Late replies must not displace a newer change.
export function recordDeployment(log:DeploymentLog,next:Deployment) {
  const previous=log.get(next.network)??[]
  const items=[next,...previous.filter(item=>item.revision!==next.revision)]
    .sort((a,b)=>b.revision-a.revision).slice(0,5)
  return new Map(log).set(next.network,items)
}

export const deliveryStates = {
  failed:'同步失败',pending:'同步中',offline:'等待上线',waiting:'待接入',observing:'待接管',
  revoked:'已撤销授权',missing:'节点已移除',superseded:'已被新版本替代',unknown:'待确认',applied:'已同步',
}
type DeliveryState = keyof typeof deliveryStates

function deliveryState(target:Target,node:NetworkNode|undefined,verified:boolean):DeliveryState {
  if(!verified || target.revision==null)return 'unknown'
  if(!node)return 'missing'
  if(node.revoked)return 'revoked'
  if(node.revision>target.revision || node.instance_id!==target.instance)return 'superseded'
  if(node.revision!==target.revision)return 'unknown'
  if(node.observing)return 'observing'
  if(node.state==='waiting')return 'waiting'
  if(!node.online || node.state==='offline')return 'offline'
  if(node.state==='error')return 'failed'
  if(node.state==='applied' && node.applied_revision===target.revision)return 'applied'
  return 'pending'
}

export function deploymentProgress(item:Deployment,network:Network,unavailable=false) {
  const current=network.id===item.network
  const verified=current && !unavailable && network.revision>=item.revision
  const nodes=new Map((current?network.nodes:[]).map(n=>[n.id,n]))
  const states=Object.keys(deliveryStates) as DeliveryState[]
  const counts=new Map<DeliveryState,number>()
  const rows=item.targets.map(target=>{
    const node=nodes.get(target.id)
    const state=deliveryState(target,node,verified)
    counts.set(state,(counts.get(state)??0)+1)
    return {target,state,node}
  })
  rows.sort((a,b)=>states.indexOf(a.state)-states.indexOf(b.state))
  const applied=counts.get('applied')??0
  const failed=counts.get('failed')??0
  const rest=states.filter(k=>k!=='applied' && counts.has(k))
    .map(k=>deliveryStates[k]+' '+counts.get(k)+' 台')
  return {rows,applied,failed,verified,rest,total:rows.length}
}
