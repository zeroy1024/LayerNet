import type {Gateway, Network, NetworkNode} from '@/api'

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
  onSuccess: (text:string) => void
  openResource: (view:'routes'|'services'|'firewall'|'vpn'|'connections', networkId:string, nodeId:string, section?:'topology'|'receive'|'exit'|'consumers'|'socks5')=>void
}
