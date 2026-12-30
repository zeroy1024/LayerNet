import type {ReviewFact} from '@/components/review'
import type {Change} from '@/components/publish'
import type {Network} from '../../api/networks.ts'
import type {Policy,Route} from '../../api/policy.ts'
import {addressNumber as ipv4,privateOrSharedAddress,routeCidrError,routeMappingError} from '../../lib/network-fields.ts'
import {entranceRules} from '../../lib/firewall.ts'
import {lookup,upsert} from '../../lib/policy/resources.ts'
import {routeAssignment,type Assignment} from '../../lib/route-assignment.ts'
import {updateRoute} from '../../lib/route-plan.ts'
import {vpnOverlapError} from '../../lib/vpn.ts'
import {bindScope,wildcard,type Entry,type ForwardingIndex} from './forwarding-index.ts'

function addressError(entry:Entry) {
  if ('cidr' in entry) return entry.cidr ? routeCidrError(entry.cidr,true) : ''
  const target = entry.target_ip.trim()
  if (target) {
    const ip = ipv4(target)
    if (ip===undefined || !privateOrSharedAddress(ip)) return '请输入私有 IPv4 地址或 100.64.0.0/10 内的地址。'
  }
  return ''
}

function save(policy:Policy,item: Entry) {
  return 'cidr' in item ?
    updateRoute(policy,item) :
    {...policy, services:upsert(policy.services, item)}
}
export function facts(network:Network,item:Entry, before?:Entry):ReviewFact[] {
  const node=lookup(network,item.node_id)
  const oldNode=before && lookup(network,before.node_id)
  const status=(value:Entry)=>value.enabled?'启用':'停用'
  const state:ReviewFact=['状态',status(item),before && status(before)]
  if ('cidr' in item) {
    const old=before && 'cidr' in before ? before : undefined
    return [
      ['网关节点',node,oldNode],
      ['通告网段',item.mapped_cidr || item.cidr,old && (old.mapped_cidr || old.cidr)],
      ['实际网段',item.mapped_cidr || old?.mapped_cidr ? item.cidr : undefined,old?.cidr],
      state,
    ]
  }
  const old=before && 'bind_ip' in before ? before : undefined
  return [
    ['监听节点',node,oldNode],
    ['协议',item.protocol.toUpperCase(),old?.protocol.toUpperCase()],
    ['监听地址',item.bind_ip+':'+item.bind_port,old && old.bind_ip+':'+old.bind_port],
    ['转发目标',item.target_ip+':'+item.target_port,old && old.target_ip+':'+old.target_port],
    state,
  ]
}

export function entryDraft(index:ForwardingIndex,entry:Entry,assignment?:Assignment){
  const {network,policy,allowsVirtual,serviceConflict,virtualRange}=index
  const original='cidr' in entry ? policy.routes.find(r=>r.id===entry.id) : policy.services.find(s=>s.id===entry.id)
  const allocation='cidr' in entry ?
    routeAssignment(updateRoute(policy,{...entry,name:entry.name.trim()}),entry,network.nodes,assignment) : undefined
  const draft='target_ip' in entry ? save(policy,{
    ...entry,name:entry.name.trim(),bind_ip:entry.bind_ip.trim(),target_ip:entry.target_ip.trim(),
  }) : allocation?.draft
  const gateway = network.nodes.find(node=>node.id === entry.node_id)
  const overlap=(cidr?:string)=>entry.enabled && cidr ? vpnOverlapError(policy,cidr) : ''
  const error = (addressError(entry) || ('cidr' in entry ? overlap(entry.cidr) : ''))
  const mappingError = 'cidr' in entry && (routeMappingError(entry.cidr,entry.mapped_cidr) || overlap(entry.mapped_cidr))
  const virtualIp = gateway?.ip
  const service = 'bind_ip' in entry ? entry : undefined
  function bindAddressError(value:string) {
    const trimmed = value.trim()
    if (!trimmed) return ''
    const ip = ipv4(trimmed)
    if (ip===undefined || (trimmed!==wildcard && ((ip>>>24)===0 || (ip>>>24)>=224)))
      return '请填写 0.0.0.0 或有效的单播 IPv4 地址。'
    if (virtualRange(ip) && trimmed!==virtualIp) return '虚拟网段内只能绑定监听节点自己的虚拟 IP。'
    return ''
  }
  const bindError = service && bindAddressError(service.bind_ip)
  const conflict = service && !bindError && serviceConflict(service)
  const bindValue = service?.bind_ip.trim() ?? ''
  const bindStatus = bindValue && bindScope(bindValue,virtualIp)
  const entrance = service && virtualIp && !bindError && !conflict && service.bind_port &&
    allowsVirtual(service.node_id) && (bindValue===wildcard || bindValue===virtualIp)
    ? entranceRules(policy.firewall.rules,service,virtualIp,policy.firewall.objects) : null
  const bindNotice = !service || bindError || conflict || !bindValue ? '' :
    bindValue===wildcard ? '将监听所有 IPv4 接口，可能包含公网接口。请在宿主机防火墙中限制访问来源。' :
    bindValue===virtualIp ? '该端口将监听虚拟网络地址，请核对宿主机的来源限制。' :
    !bindValue.startsWith('127.') ? '请填写监听节点已有的 IPv4 地址，并在宿主机防火墙中限制访问来源。' : ''
  return {original,allocation,draft,gateway,error,mappingError,virtualIp,service,bindError,conflict,bindValue,bindStatus,entrance,bindNotice}
}

export type EntryChange=Change & {route?:Route}

export function entryChange(index:ForwardingIndex,item:Entry,remove:boolean):EntryChange {
  const {network,policy,impact}=index
  const label='cidr' in item?'路由':'服务'
  const title = (remove ? '删除' : item.enabled ? '停用' : '启用') + label
  const nextItem = {...item, enabled:!item.enabled}
  const impactText = impact(nextItem, remove)
  return {
    title, danger:remove, stop:!remove && item.enabled,
    subject:item.name,
    facts:remove ? facts(network,item) : facts(network,nextItem,item),
    description: (remove ? '删除后无法撤销。' : 'target_ip' in item && item.enabled ? '停用后该端口将停止转发。' : '')+impactText,
    route:'cidr' in item ? nextItem as Route : undefined,
    draft:remove ? ('cidr' in item ? updateRoute(policy,item,true) : {...policy,services:policy.services.filter(x=>x.id!==item.id)}) :
      save(policy,nextItem),
  }
}
