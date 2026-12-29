import {useEffect, useEffectEvent, useRef} from 'react'
import {color, graphic, init, use, type EChartsCoreOption} from 'echarts/core'
import {GridComponent, TooltipComponent} from 'echarts/components'
import {LineChart} from 'echarts/charts'
import {CanvasRenderer} from 'echarts/renderers'
import {mirrorTraffic, total, trafficTimeAxis, type Point} from './lib/traffic'

use([LineChart,GridComponent,TooltipComponent,CanvasRenderer])

type ChartMode = 'node' | 'throughput' | 'trend'

export default function TrafficChart({data, name, mode='node',shortSeries=false}:{
  data:Point[]; name:string; mode?:ChartMode; shortSeries?:boolean
}) {
  const container = useRef<HTMLDivElement>(null)
  const instance = useRef<ReturnType<typeof init> | null>(null)
  const trend = mode==='trend'
  const throughput = mode==='throughput'
  const update = useEffectEvent(()=>{
    const chart = instance.current
    const el = container.current
    if (!el || !chart) return
    const css = getComputedStyle(el)
    const token = (name:string)=>css.getPropertyValue('--'+name).trim()
    const space = (steps:number)=>steps * parseFloat(token('s1'))
    if (trend) {
      chart.setOption({
        animation:false,
        grid:{top:2,bottom:2,left:2,right:2},
        xAxis:{type:'category',data:data.map(p=>p.minute),show:false,boundaryGap:false},
        yAxis:{type:'value',min:0,show:false},
        series:[{
          type:'line',silent:true,data:data.map(total),connectNulls:false,
          color:token('blue'),lineStyle:{width:1.5},areaStyle:{opacity:0.08},
          showAllSymbol:true,symbol:'circle',symbolSize:2,
        }],
      })
      return
    }
    const {labels,ticks} = trafficTimeAxis(data,shortSeries,el.clientWidth)
    const axisLabel = {color:token('muted'),margin:space(2),hideOverlap:true}
    const splitLine = {lineStyle:{type:'solid',color:token('chart-grid')}}
    const {tx,rx,interval,formatValue} = mirrorTraffic(data,labels,throughput)
    const option:EChartsCoreOption = {
      animation:false,
      textStyle:{color:token('ink'),fontFamily:css.fontFamily},
      grid:{outerBoundsMode:'same',top:space(2),bottom:space(1),left:0,right:space(1)},
      tooltip:{
        trigger:'axis',order:'seriesAsc',renderMode:'richText',confine:true,
        textStyle:{color:token('popover-foreground'),fontFamily:css.fontFamily},
        backgroundColor:token('popover'),borderColor:token('border'),borderWidth:1,borderRadius:parseFloat(token('radius-md')),
        padding:space(3),shadowColor:token('popover-shadow'),shadowBlur:space(4),shadowOffsetY:space(1),
        axisPointer:{type:'line',lineStyle:{color:token('muted'),type:'dashed'}},
        valueFormatter:formatValue,
      },
      xAxis:{type:'category',position:'bottom',boundaryGap:false,axisTick:{show:false},
        axisLine:{show:true,onZero:true,lineStyle:{color:token('outline')}},
        data:labels,axisLabel:{...axisLabel,showMaxLabel:true,interval:(i:number)=>ticks.has(i),
          formatter:(_:string,i:number)=>ticks.get(i)??''}},
      yAxis:{type:'value',min:-2*interval,max:2*interval,interval,axisLabel:{...axisLabel,formatter:formatValue},splitLine},
      series:(['tx','rx'] as const).map(key=>{
        const up=key==='tx'
        const values=up ? tx : rx
        const name=throughput ? (up?'上行':'下行') : (up?'发送':'接收')
        const stroke=token(up?'plot-up':'plot-down')
        // Keep a lone sample visible without drawing a line across missing reports.
        const isolated=(i:number)=>values[i].value!=null && values[i-1]?.value==null && values[i+1]?.value==null
        const hasIsolated=values.some((_,i)=>isolated(i))
        return {
          type:'line',name,data:values,connectNulls:false,
          color:stroke,lineStyle:{width:1.75},smooth:0.18,smoothMonotone:'x',
          showSymbol:hasIsolated,showAllSymbol:true,symbol:'circle',
          symbolSize:hasIsolated ? (_:number,{dataIndex}:{dataIndex:number})=>isolated(dataIndex)?5:0 : 6,
          areaStyle:{origin:0,opacity:1,color:new graphic.LinearGradient(0,up?0:1,0,up?1:0,[
            {offset:0,color:color.modifyAlpha(stroke,0.24)},
            {offset:1,color:color.modifyAlpha(stroke,0.025)},
          ])},
        }
      }),
    }
    chart.setOption(option)
  })
  useEffect(()=>{
    const el = container.current
    if (!el) return
    const resize = new ResizeObserver(()=>{
      const chart = instance.current
      if (!chart || (el.clientWidth===chart.getWidth() && el.clientHeight===chart.getHeight())) return
      chart.resize()
      update()
    })
    const theme = new MutationObserver(()=>update())
    function show(element:HTMLDivElement) {
      instance.current=init(element)
      resize.observe(element)
      theme.observe(document.documentElement,{attributeFilter:['class']})
      update()
    }
    function hide() {
      theme.disconnect()
      resize.disconnect()
      instance.current?.dispose()
      instance.current=null
    }
    // Long rankings should only retain canvases for visible rows.
    const visible = trend ? new IntersectionObserver(([entry])=>{
      if (entry.isIntersecting && !instance.current) show(el)
      else if (!entry.isIntersecting) hide()
    }) : null
    if (visible) visible.observe(el)
    else show(el)
    return ()=>{ visible?.disconnect(); hide() }
  },[trend])
  useEffect(()=>{update()},[data,mode,shortSeries])
  const label = trend ? name+(shortSeries ? ' 近 15 分钟平均收发速率' : ' 近 15 分钟每分钟收发量') : throughput ?
    name+' 近 '+(shortSeries ? 15 : data.length)+' 分钟速率镜像面积图，上方为上行，下方为下行' :
    name+' 近 '+data.length+' 分钟流量镜像面积图，上方为发送，下方为接收'
  return <div className={trend?'overview-trend':throughput?'overview-lines':'ln-plot'} ref={container} role="img" aria-label={label}/>
}
