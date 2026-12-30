import type {Portal, VpnClient} from '@/policy'
import {portalLimit} from '@/lib/vpn'
import {Select, SelectTrigger, SelectValue, SelectContent, SelectItem} from '@/components/ui'
import type {Scope} from '@/components/policy-scope'
import {portalLabel} from './portal'

export function gatewayChoices(network:Scope['network'], portals:Portal[]) {
  return portals.map(p=>({
    value:p.id,label:portalLabel(network,p)+(p.enabled?'':' · 停用'),
  }))
}

export function PortalPicker({client,label,change,choices,loads,id}:{
  client:VpnClient; label:string; change:(id:string)=>void; choices:ReturnType<typeof gatewayChoices>
  loads:Map<string,number>; id?:string
}) {
  return <Select items={choices} value={client.portal_id} onValueChange={value=>{if (value) change(value)}}>
    <SelectTrigger className="vpn-choice" aria-label={label} id={id}
      aria-describedby={id && id+'-help'}><SelectValue placeholder="选择网关"/></SelectTrigger>
    <SelectContent>{choices.map(({value,label})=>{
      const blocked=client.enabled && value!==client.portal_id && (loads.get(value)??0)>=portalLimit
      return <SelectItem key={value} value={value} disabled={blocked}>{label}{blocked?' · 已满':''}</SelectItem>
    })}</SelectContent>
  </Select>
}
