import type {ReactNode} from 'react'
import {Hexagon, Route, ShieldCheck, Waypoints} from 'lucide-react'
import type {NodeInfo} from '@/lib/node-info'
import './node-symbol.css'

const icons = {
  '普通节点': Hexagon,
  '子网网关': Route,
  'VPN 网关': ShieldCheck,
  '子网及 VPN 网关': Waypoints,
}

export function NodeSymbol({role,className='avatar',online,children}:{
  role?:NodeInfo['role']; className?:string; online?:boolean; children?:ReactNode
}) {
  const Icon = role ? icons[role] : Hexagon
  return <span className={'node-symbol '+className} data-role={role} data-online={online} aria-hidden>
    <Icon/>{children}
  </span>
}
