import type {Network} from '../../api/networks.ts'
import type {Policy,VpnNetwork} from '../../api/policy.ts'
import {deviceRoutes,sameDeviceRoutes,splitRoutes,vpnCidrError,vpnRoutesError} from '../../lib/vpn.ts'
import {upsert} from '../../lib/policy/resources.ts'

export function networkDraft(network:Network,policy:Policy,initial:VpnNetwork,edit:VpnNetwork,routes:string){
  const existing=policy.vpn_networks?.some(n=>n.id===initial.id)
  const added=edit.portal_ids.filter(key=>!initial.portal_ids.includes(key))
  const removed=initial.portal_ids.filter(key=>!edit.portal_ids.includes(key))
  // Toggling a gateway off and back on must restore the original draft, including its order.
  const portal_ids=[...initial.portal_ids.filter(key=>!removed.includes(key)),...added]
  const value={...edit,name:edit.name.trim(),allowed_ips:splitRoutes(routes),portal_ids}
  const detaching=removed.length>0
  const inUse=initial.clients.some(c=>removed.includes(c.portal_id))
  const draft={...policy,vpn_networks:upsert(policy.vpn_networks??[],value)}
  const conflict=value.cidr && vpnCidrError(network.cidr,policy,value)
  const error=!value.cidr || conflict ? '' : vpnRoutesError(network.cidr,draft,value.allowed_ips)
  const affected=existing && value.cidr && !conflict && !error && value.clients.some(client=>!client.allowed_ips?.length) &&
    !sameDeviceRoutes(deviceRoutes(network.cidr,policy,initial),deviceRoutes(network.cidr,draft,value))
  const warning=affected ? '变更后，请为受影响的设备重新下载并导入配置。' : ''
  const unchangedRoutes=value.cidr===initial.cidr && value.allowed_ips.join()===(initial.allowed_ips??[]).join()
  return {existing,added,removed,value,detaching,inUse,draft,conflict,error,affected,warning,unchangedRoutes}
}
