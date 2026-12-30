import type {Stats} from '../api/telemetry.ts'
import type {Link} from './connectivity.ts'
import type {LinkRates} from './link-traffic.ts'
import {rate} from './traffic.ts'

export function millis(value:number|null|undefined) {
  return value == null ? '—' : Number(value.toFixed(2)) + ' ms'
}

export function percent(value:number|null) {
  return value == null ? '—' : Number((value*100).toFixed(2))+'%'
}

// The selected next hop is directional. A channel can be present while
// the route uses a relay, and one hop alone is not an observed channel.
export function routeLabel(route:Stats['routes'][number]|undefined,directChannels:number) {
  if (!route) return '未上报选路'
  if (route.via_derp) return 'DERP 中继'
  if (route.next_hop!==route.peer_id) return '经中继'
  return directChannels?'直连':'单跳'
}

export function channelLabel(peer:Stats['peers'][number]) {
  const method = peer.hole_punched == null ? '直连方式未知' : peer.hole_punched ? '打洞直连' : '普通直连'
  return (peer.protocol.toUpperCase() || '协议未知') + ' · ' + method
}

export function flowRate(link:Link,traffic:LinkRates,from:string) {
  const sample=from===link.source ? traffic.forward : traffic.reverse
  return rate(sample ? sample.bytesPerSecond*8 : null)
}
