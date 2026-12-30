import type {Policy} from '../../api/policy.ts'
import type {Dns,Zone} from '../../api/network-options.ts'
import {withOptions} from '../../lib/network-options.ts'

export type DnsEdit =
  | {kind:'magic';enabled:boolean}
  | {kind:'domain';value:string}
  | {kind:'zone';zone:Zone;index:number;remove?:boolean}

export function dnsChange(policy:Policy,edit?:DnsEdit){
  const options=policy.network_options??{}
  const dns=options.dns??{}
  const zones=dns.zones??[]
  const magicDefault=policy.defaults.magic_dns
  const zone=edit?.kind==='zone'?edit:undefined
  const next:Dns={...dns}
  let title='编辑默认域名'
  let description=''
  let draft=policy
  let publishDisabled=false
  if (edit?.kind==='magic') {
    title=edit.enabled?'启用网络默认 Magic DNS':'停用网络默认 Magic DNS'
    description=edit.enabled
      ? '继承默认配置的节点将启用 Magic DNS，自动解析网络主机名与下方自定义 DNS 区域。'
      : '继承默认配置的节点将关闭 Magic DNS；已独立设置的节点不受影响。'
    draft={...policy,defaults:{...policy.defaults,magic_dns:edit.enabled}}
    publishDisabled=edit.enabled===magicDefault
  } else if (edit?.kind==='domain') {
    next.domain=edit.value.trim()||undefined
    description='应用于启用 Magic DNS 的节点。'
    draft=withOptions(policy,{...options,dns:next.domain||next.zones?next:undefined})
    publishDisabled=JSON.stringify(next)===JSON.stringify(dns)
  } else if (zone) {
    const updatedZones=[...zones]
    if(zone.remove) updatedZones.splice(zone.index,1)
    else updatedZones[zone.index]=zone.zone
    next.zones=updatedZones.length?updatedZones:undefined
    title=zone.remove?'删除 DNS 区域':zone.index===zones.length?'新增 DNS 区域':'编辑 DNS 区域'
    description=zone.remove?'区域内的解析记录将一并移除。':'将按以下记录更新解析配置。'
    draft=withOptions(policy,{...options,dns:next.domain||next.zones?next:undefined})
    publishDisabled=JSON.stringify(next)===JSON.stringify(dns)
  }
  return {zone,next,title,description,draft,publishDisabled}
}
