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

export function channelLabel(peer:Stats['peers'][number]) {
  const method = peer.hole_punched == null ? '直连方式未知' : peer.hole_punched ? '打洞直连' : '普通直连'
  return (peer.protocol.toUpperCase() || '协议未知') + ' · ' + method
}

export function flowRate(link:Link,traffic:LinkRates,from:string) {
  const sample=from===link.source ? traffic.forward : traffic.reverse
  return rate(sample ? sample.bytesPerSecond*8 : null)
}
