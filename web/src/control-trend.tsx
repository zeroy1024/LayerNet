import {useEffect,useEffectEvent,useRef} from 'react'
import {init,use} from 'echarts/core'
import {GridComponent,TooltipComponent} from 'echarts/components'
import {LineChart} from 'echarts/charts'
import {CanvasRenderer} from 'echarts/renderers'
import {bytes} from './lib/traffic'
import type {Measurement} from './components/controller'

use([LineChart,GridComponent,TooltipComponent,CanvasRenderer])
export default function Trend({points,field,label,day}:{
  points:Measurement[];field:'cpu'|'rss'|'p95';label:string;day:boolean
}){
  const element=useRef<HTMLDivElement>(null)
  const ref=useRef<ReturnType<typeof init>|null>(null)
  const paint=useEffectEvent(()=>{
    const el=element.current
    if(!el||!ref.current)return
    const css=getComputedStyle(el)
    const token=(key:string)=>css.getPropertyValue('--'+key).trim()
    const clock=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',second:day?undefined:'2-digit',hourCycle:'h23'})
    const data:[number,number|null][]=[]
    const format=(value:number)=>field==='rss'?bytes(value):field==='cpu'?value.toFixed(1)+'%':value+' ms'
    for(const p of points){
      const last=data.at(-1)
      if(last && p.at*1000-last[0]>(day?90000:10000))data.push([last[0]+1000,null])
      data.push([p.at*1000,p[field]])
    }
    ref.current.setOption({
      animation:false,grid:{left:4,right:4,top:6,bottom:20},
      xAxis:{type:'time',axisLabel:{show:false},axisTick:{show:false},axisLine:{show:false},splitLine:{show:false}},
      yAxis:{type:'value',show:false,scale:field==='rss'},
      tooltip:{trigger:'axis',renderMode:'richText',confine:true,padding:6,
        backgroundColor:token('popover'),borderColor:token('border'),textStyle:{color:token('popover-foreground'),fontSize:12},
        formatter:([p]:{value:[number,number|null]}[])=>p?clock.format(p.value[0])+'   '+(p.value[1]==null?'—':format(p.value[1])):''},
      series:[{data,type:'line',color:token('blue'),lineStyle:{width:1.6},areaStyle:{opacity:.08},showSymbol:data.length<3,symbolSize:5,connectNulls:false}],
    })
  })
  useEffect(()=>{
    const el=element.current!
    const chart=ref.current=init(el)
    const resize=new ResizeObserver(()=>chart.resize())
    resize.observe(el)
    const theme=new MutationObserver(()=>paint())
    theme.observe(document.documentElement,{attributeFilter:['class']})
    return ()=>{resize.disconnect();theme.disconnect();chart.dispose();ref.current=null}
  },[])
  useEffect(()=>{paint()},[points,field,day])
  const time=(at:number)=>new Date(at*1000).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false})
  return <div className="controller-trend">
    <div role="img" aria-label={label+'趋势'} ref={element}/>
    <small>{time(points[0].at)}</small><small>{time(points[points.length-1].at)}</small>
  </div>
}
