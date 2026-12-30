import type {Network,NetworkNode} from '../../api/networks.ts'
import type {Policy,Settings} from '../../api/policy.ts'
import {cidrError, networkPool, addressNumber, occupiedAddresses} from '../network-fields.ts'
import {vpnOverlapError} from '../vpn.ts'

export type Flags = Partial<Settings>

export function subnetError(cidr:string,network:Network,policy:Policy|undefined) {
  const error=cidrError(cidr)
  if (error || !policy || cidr===network.cidr) return error
  const conflict=vpnOverlapError(policy,cidr)
  if (conflict) return conflict
  const limits=networkPool({cidr})
  const start=addressNumber(limits.start)!, end=addressNumber(limits.end)!
  const outside=(ip:string)=>{
    const value=addressNumber(ip)
    return value===undefined || value<start || value>end
  }
  const address=[...occupiedAddresses(network)].find(outside)
  if(address) return '新网段无法容纳已分配的 '+address+'。请先调整对应节点的地址。'
  const pool=policy.ipv4_pool
  return pool && (outside(pool.start)||outside(pool.end)) ?
    '现有地址池超出新网段。请先在地址管理中调整地址池，或恢复全网段自动分配。' : ''
}

export function policyDraft(policy:Policy,member:NetworkNode|undefined,values:Flags,port:number) {
  if (!member) return {
    ...policy,defaults:{...policy.defaults,...values,advanced:values.advanced},
    listen_port:port===(policy.listen_port??11010)?policy.listen_port:port,
  }
  const overrides={...policy.overrides}
  if(Object.keys(values).length) overrides[member.id]=values
  else delete overrides[member.id]
  return {...policy,overrides}
}
