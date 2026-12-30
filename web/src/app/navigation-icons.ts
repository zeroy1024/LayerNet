import {
  Activity, ArrowRightLeft, Hexagon, KeyRound, LayoutGrid, Network, Waypoints,
  Route, Settings, ShieldCheck, SlidersHorizontal, type LucideIcon,
} from 'lucide-react'

import type {View} from '@/lib/navigation'

export const pageIcons:Record<View,LucideIcon> = {
  networks:Network, import:Network, overview:LayoutGrid, nodes:Hexagon,
  connections:Waypoints, routes:Route, services:ArrowRightLeft, firewall:ShieldCheck,
  vpn:KeyRound, activity:Activity, network:SlidersHorizontal, system:Settings,
}
