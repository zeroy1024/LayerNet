import {CircleAlert} from 'lucide-react'
import {VpnNetworks} from './vpn-networks'
import {VpnGateways} from './vpn-gateways'
import type {Scope} from '@/components/policy-scope'
import {
  Alert, AlertDescription, Button, Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList,
  BreadcrumbPage, BreadcrumbSeparator,
} from '@/components/ui'
import '@/components/resources.css'
import type {OpenVpnNetwork} from './portal'
import {VpnDevices} from './device-list'

export function Vpn({scope,networkId,section,openNetwork,openNode,openGateways}: {
  scope:Scope;networkId?:string;section:string
  openNetwork:OpenVpnNetwork;openNode:(id:string)=>void;openGateways:(focus?:string)=>void
}) {
  if (!networkId) {
    if (section==='gateways')
      return <VpnGateways scope={scope} openNetwork={openNetwork} openNode={openNode}/>
    return <VpnNetworks scope={scope} open={openNetwork} openGateways={openGateways}/>
  }
  const group=scope.policy.vpn_networks?.find(n=>n.id===networkId)
  return <>
    <div className="vpn-trail">
      <Breadcrumb aria-label="VPN 层级">
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink render={<Button variant="link" aria-label="返回 VPN 网络" onClick={()=>openNetwork()}/>}>VPN 网络</BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator/>
          <BreadcrumbItem><BreadcrumbPage>{group?.name??'网络不可用'}</BreadcrumbPage></BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      {group && <span className="mono">{group.cidr}</span>}
    </div>
    {group ? <VpnDevices scope={scope} entry={group}/> : <Alert variant="destructive">
      <CircleAlert/><AlertDescription>当前主网中找不到这个 VPN 网络，请返回列表重新选择。</AlertDescription>
    </Alert>}
  </>
}
