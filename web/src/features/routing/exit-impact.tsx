import type {Policy} from '@/policy'
import {exitOrder, providesExit, removeExitReferences} from '@/lib/route-selection'
import {Checkbox, Label} from '@/components/ui'
import type {Scope} from '@/components/policy-scope'

// Stopping a provider and removing it from ordered lists are independent.
// Use the same impact calculation for one gateway and the network default.
export function providerImpact(scope:Scope,proposal:Policy,cleanup:boolean) {
  const {network,policy}=scope
  const stopped=new Set(network.nodes.filter(n=>providesExit(policy,n) && !providesExit(proposal,n)).map(n=>n.ip))
  const referenced=(ip:string)=>stopped.has(ip)
  const impacted=network.nodes.filter(n=>exitOrder(proposal,n).some(referenced))
  const inDefaults=exitOrder(proposal).some(referenced)
  const hasReferences=impacted.length>0 || inDefaults
  const draft=cleanup && hasReferences ? removeExitReferences(proposal,stopped) : proposal
  const detail=hasReferences && <p className="notice">
    影响 {impacted.length} 台使用节点{impacted.length?' · '+impacted.map(n=>n.name).join('、'):''}{inDefaults?'，含网络默认出口列表':''}。
    {cleanup?'将同时移除这些出口的引用。':'保留原有出口顺序，使用这些出口的流量可能中断。'}
  </p>
  return {draft,detail}
}

export function CleanupChoice({checked,change}:{checked:boolean;change:(checked:boolean)=>void}) {
  return <Label className="route-choice">
    <Checkbox checked={checked} onCheckedChange={change}/>同时清理出口列表中的引用
  </Label>
}
