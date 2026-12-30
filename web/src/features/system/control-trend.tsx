import {useEffect,useEffectEvent,useMemo,useRef,useState} from 'react'
import {init,use} from 'echarts/core'
import {GridComponent,TooltipComponent} from 'echarts/components'
import {LineChart} from 'echarts/charts'
import {CanvasRenderer} from 'echarts/renderers'
import {useCompactLayout} from '@/hooks/use-compact-layout'
import {trendSamples,trendTicks,type Metric} from './trend-data'
import {bytes} from '@/lib/traffic'
import type {Measurement} from '@/api/system'

use([LineChart,GridComponent,TooltipComponent,CanvasRenderer])
export default function Trend({points,field,label,day}:{
  points:Measurement[];field:Metric;label:string;day:boolean
}){
  const element=useRef<HTMLDivElement>(null)
  const ref=useRef<ReturnType<typeof init>|null>(null)
  const compact=useCompactLayout()
  const [width,setWidth]=useState(0)
  const start=points[0].at,end=points[points.length-1].at
  const samples=useMemo(()=>trendSamples(points,field,day),[points,field,day])
  const paint=useEffectEvent(()=>{
    const el=element.current
    if(!el||!ref.current)return
    const css=getComputedStyle(el)
    const token=(key:string)=>css.getPropertyValue('--'+key).trim()
    const clock=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',second:day?undefined:'2-digit',hourCycle:'h23'})
    const format=(value:number)=>field==='rss'?bytes(value):field==='cpu'?value.toFixed(1)+'%':value+' ms'
    const data=samples.map((sample,i)=>({
      value:[sample.at*1000,sample.value],
      // Isolated samples would otherwise disappear between two gaps.
      symbolSize:sample.value!=null && samples[i-1]?.value==null && samples[i+1]?.value==null?5:0,
    }))
    function tooltip(index:number) {
      const sample=samples[index]
      if(!sample || sample.value==null)return '暂无采样'
      const time=clock.format(sample.at*1000)
      const peakTime=clock.format(sample.peakAt*1000)
      if(field==='p95')return peakTime+'\n最高 P95 '+format(sample.peak)
      return time+(field==='cpu'?'  均值 ':'  末值 ')+format(sample.value)+
        '\n'+peakTime+'  峰值 '+format(sample.peak)
    }
    ref.current.setOption({
      animation:false,grid:{left:4,right:4,top:6,bottom:20},
      xAxis:{type:'time',min:(start===end?start-1:start)*1000,max:(start===end?end+1:end)*1000,axisLabel:{show:false},axisTick:{show:false},axisLine:{show:false},splitLine:{show:false}},
      yAxis:{type:'value',show:false,scale:field==='rss'},
      tooltip:{trigger:'axis',renderMode:'html',className:'controller-value',confine:true,padding:[3,5],
        backgroundColor:token('popover'),borderColor:token('border'),textStyle:{color:token('popover-foreground'),fontSize:12},
        position:([x]:number[],_params:unknown,_dom:unknown,_rect:unknown,size:{contentSize:number[]})=>
          [x<el.clientWidth/2?x+10:x-size.contentSize[0]-10,0],
        formatter:([p]:{dataIndex:number}[])=>{
          const content=document.createElement('div')
          content.textContent=p?tooltip(p.dataIndex):''
          return content
        },
      },
      series:[{data,type:'line',color:token('blue'),lineStyle:{width:1.6},areaStyle:{opacity:.08},showSymbol:true,showAllSymbol:true,connectNulls:false}],
    })
  })
  useEffect(()=>{
    const el=element.current!
    const chart=ref.current=init(el)
    const resize=new ResizeObserver(()=>{
      chart.resize()
      setWidth(el.clientWidth)
    })
    resize.observe(el)
    const theme=new MutationObserver(()=>paint())
    theme.observe(document.documentElement,{attributeFilter:['class']})
    return ()=>{resize.disconnect();theme.disconnect();chart.dispose();ref.current=null}
  },[])
  useEffect(()=>{paint()},[samples,field,day,start,end])
  return <div className="controller-trend">
    <div role="img" aria-label={label+'趋势'} ref={element}/>
    {trendTicks(start,end,width,compact).map(({ratio,time})=>
      <small key={ratio} style={{left:ratio*100+'%'}}>{time}</small>)}
  </div>
}
