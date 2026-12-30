import type {ChangeNotice} from '@/lib/policy/deployment'
import type {Gateway, Network, NetworkNode} from '@/api'

export const retryNotice='请先排查失败原因。重新下发使用已保存的配置，可能重建此节点的网络实例。'

export interface NodesProps {
  gateway?: Gateway
  network: Network
  initialStatus?: 'waiting'
  focus?: string
  vpnFocus?: boolean
  overviewError?: string
  retryOverview: ()=>void
  openVpnNetwork: (id:string,focus?:string)=>void
  detail?: string
  showDetail: (id?: string) => void
  open: (node: NetworkNode) => void
  create: () => void
  allNetworks: () => void
  remove: (node:NetworkNode) => void
  rotate: (node:NetworkNode) => void
  revoke?: (node:NetworkNode) => void
  onSuccess:ChangeNotice
  openResource: (view:'routes'|'services'|'firewall'|'vpn'|'connections', networkId:string, nodeId:string, section?:'topology'|'receive'|'exit'|'consumers'|'socks5')=>void
}
