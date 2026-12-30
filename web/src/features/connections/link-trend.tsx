import {useEffect,useEffectEvent,useMemo,useRef} from 'react'
import {init,use} from 'echarts/core'
import {GridComponent,TooltipComponent} from 'echarts/components'
import {LineChart} from 'echarts/charts'
import {CanvasRenderer} from 'echarts/renderers'
import type {LinkHistory} from '@/api/telemetry'
import {protocolTone,series,type QualityMetric} from '@/lib/link-quality'
import {millis,percent} from '@/lib/link-format'
import {rate} from '@/lib/traffic'
import {stamp} from '@/lib/time'

use([LineChart,GridComponent,TooltipComponent,CanvasRenderer])

function display(field:QualityMetric,n:number){
  if(field==='loss'||field==='overhead')return percent(n)
  if(field==='bytes_per_sec')return rate(n*8)
  if(field==='recovered')return n+' 包'
  return millis(n)
}

export default function LinkTrend({history,metric,label,protocols}:{
  history:LinkHistory;metric:QualityMetric;label:string;protocols:string[]
}){
  const box=useRef<HTMLDivElement>(null)
  const chart=useRef<ReturnType<typeof init>|null>(null)
  const lines=useMemo(()=>protocols.map(protocol=>({
    protocol,samples:series(history.points,history.span,protocol,metric),
  })).filter(line=>line.samples.some(s=>s.value!=null)),[history,metric,protocols])
  const paint=useEffectEvent(()=>{
    const el=box.current
    if(!el||!chart.current||!lines.length)return
    const css=getComputedStyle(el)
    const token=(key:string)=>css.getPropertyValue('--'+key).trim()
    const first=history.points[0].at,last=history.points[history.points.length-1].at
    const fmt=new Intl.DateTimeFormat('zh-CN',last-first>=86400?
      {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}:
      {hour:'2-digit',minute:'2-digit',second:last-first<300?'2-digit':undefined,hourCycle:'h23'})
    const data=lines.map(({protocol,samples})=>({
      type:'line',name:protocol,connectNulls:false,showAllSymbol:true,
      color:token(protocolTone(protocol)),
      lineStyle:{width:1.8,type:protocol==='UDP'?'dashed':'solid'},
      data:samples.map(({at,value},i)=>({
        value:[1000*at,value],symbolSize:value!=null && samples[i-1]?.value==null && samples[i+1]?.value==null?6:0,
      })),
    }))
    chart.current.setOption({
      animation:false,grid:{left:4,right:6,top:10,bottom:6,containLabel:true},
      xAxis:{type:'time',min:1000*(first===last?first-history.span:first),max:1000*(first===last?last+history.span:last),
        axisLine:{show:false},axisTick:{show:false},splitNumber:el.clientWidth<500?3:6,
        axisLabel:{color:token('sub'),hideOverlap:true,formatter:(n:number)=>fmt.format(n)}},
      yAxis:{type:'value',min:0,splitNumber:3,minInterval:metric==='recovered'?1:undefined,
        axisLabel:{color:token('sub'),formatter:(n:number)=>display(metric,n)},splitLine:{lineStyle:{color:token('line')}}},
      tooltip:{trigger:'axis',confine:true,renderMode:'html',padding:[5,8],className:'controller-value',
        backgroundColor:token('popover'),borderColor:token('border'),textStyle:{color:token('popover-foreground'),fontSize:12},
        formatter:(items:{dataIndex:number}[])=>{
          const div=document.createElement('div')
          if(!items.length)return div
          const i=items[0].dataIndex
          const first=lines[0].samples[i]
          const details=lines.flatMap(l=>{
            const n=l.samples[i]?.value
            return n==null?[]:[l.protocol+' '+display(metric,n)]
          })
          div.textContent=details.length?stamp(first.at)+' · '+details.join(' / '):'缺少采样'
          return div
        }},
      series:data,
    },{notMerge:true})
  })
  const available=!!lines.length
  useEffect(()=>{
    if(!available)return
    const el=box.current!
    const canvas=chart.current=init(el)
    const observer=new ResizeObserver(()=>{canvas.resize();paint()})
    observer.observe(el)
    const theme=new MutationObserver(()=>paint())
    theme.observe(document.documentElement,{attributeFilter:['class']})
    return ()=>{observer.disconnect();theme.disconnect();canvas.dispose();chart.current=null}
  },[available])
  useEffect(()=>{paint()},[lines,metric,history])
  if(!available)return <p className="hint">该时段没有可用的{label}样本。</p>
  return <div className="ln-quality-chart" role="img" aria-label={label+'趋势 · '+lines.map(l=>l.protocol).join(' / ')} ref={box}/>
}
