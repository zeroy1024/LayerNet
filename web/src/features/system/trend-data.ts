import type {Measurement} from '../../api/system.ts'

export type Metric='cpu'|'rss'|'p95'
export type Sample={at:number;value:number;peak:number;peakAt:number}
type Gap={at:number;value:null}

export function trendSamples(points:Measurement[],field:Metric,day:boolean) {
  const interval=day?300:30
  const cadence=day?60:5
  const data:(Sample|Gap)[]=[]
  let count=0, sum=0
  let bucket:Sample|undefined
  for(const point of points){
    const {at}=point
    const value=point[field]
    // Split before reducing. A hole inside one time bucket still breaks the line.
    if(bucket && at-bucket.at>cadence*1.5){
      data.push({at:(bucket.at+at)/2,value:null})
      bucket=undefined
    }
    if(value==null || !Number.isFinite(value)){
      if(data.at(-1)?.value!==null)data.push({at,value:null})
      bucket=undefined
      continue
    }
    // Wall-clock boundaries keep completed buckets stable as the window rolls.
    if(!bucket || Math.floor(at/interval)!==Math.floor(bucket.at/interval)){
      bucket={at,value,peak:value,peakAt:at}
      data.push(bucket)
      count=1
      sum=value
      continue
    }
    count++
    sum+=value
    bucket.at=at
    if(value>bucket.peak){
      bucket.peak=value
      bucket.peakAt=at
    }
    bucket.value=field==='cpu'?sum/count:field==='rss'?value:bucket.peak
  }
  return data
}

export function trendTicks(start:number,end:number,width:number,compact:boolean) {
  const span=end-start
  const seconds=span<300
  const capacity=seconds?Math.floor(width/60):width>=260?5:width>=190?4:3
  const count=Math.min(span+1,compact?3:5,Math.max(2,capacity))
  // Anchor regular ticks to the latest sample. The first and last samples
  // of a full window are usually one sampling period less than an hour/day apart.
  const duration=span>=86340 && span<=86400?86400:span>=3595 && span<=3600?3600:span
  const step=duration/Math.max(1,count-1)
  return Array.from({length:count},(_,i)=>{
    const at=i===0?start:end-Math.round((count-1-i)*step)
    const ratio=end===start ? 0.5 : (at-start)/(end-start)
    return {ratio,time:new Date(at*1000).toTimeString().slice(0,seconds?8:5)}
  })
}
