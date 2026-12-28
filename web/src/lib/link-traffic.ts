import type {Link} from './connectivity'

type Report = Link['reports'][number]
export type Direction = {bytesPerSecond:number; at:number}
export type LinkRates = {forward:Direction|null; reverse:Direction|null}

function sample(report:Report|undefined,key:'tx_bytes_per_sec'|'rx_bytes_per_sec'):Direction|null {
  if (!report) return null
  let total:number|null=null
  for (const channel of report.channels) {
    const value=channel[key]
    if (value!=null && Number.isFinite(value) && value>=0) total=(total??0)+value
  }
  return total==null ? null : {bytesPerSecond:total,at:report.updatedAt}
}

// Both peers can report the same bytes. Prefer the sender, including a
// measured zero. Use the receiver only when there is no fresh TX sample.
export function linkTraffic(links:Link[],now:number) {
  const rates=new Map<string,LinkRates>()
  let expires=Infinity
  for (const {id,source,direct,reports} of links) {
    if (!direct) continue
    let a:Report|undefined, b:Report|undefined
    for (const report of reports) {
      if (!report.channels.length || !report.updatedAt || Math.abs(now-report.updatedAt)>=15) continue
      expires=Math.min(expires,report.updatedAt+15)
      if (report.from===source) a=report
      else b=report
    }
    const forward=sample(a,'tx_bytes_per_sec')??sample(b,'rx_bytes_per_sec')
    const reverse=sample(b,'tx_bytes_per_sec')??sample(a,'rx_bytes_per_sec')
    if (forward==null && reverse==null) continue
    rates.set(id,{forward,reverse})
  }
  return {rates,expires}
}

// The reported rate controls the mean spacing of dots, never their start
// time. Compress the range so sparse traffic stays sparse on a busy mesh.
export function packetInterval(bytesPerSecond:number) {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond<=0) return 0
  return Math.min(90_000,Math.max(1100,6000/Math.log2(1+bytesPerSecond/512)))
}

export function linkIntensity(rates?:LinkRates) {
  const load=(rates?.forward?.bytesPerSecond??0)+(rates?.reverse?.bytesPerSecond??0)
  return load/(load+1024)
}
