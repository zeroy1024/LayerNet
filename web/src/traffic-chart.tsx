import {useEffect, useEffectEvent, useMemo, useRef} from 'react'
import {color, graphic, init, use, type EChartsCoreOption} from 'echarts/core'
import {GridComponent, TooltipComponent} from 'echarts/components'
import {LineChart} from 'echarts/charts'
import {CanvasRenderer} from 'echarts/renderers'
import {bytes, rate, total, type Point} from './lib/traffic'

use([LineChart,GridComponent,TooltipComponent,CanvasRenderer])

type ChartMode = 'node' | 'throughput' | 'trend'
const clock = new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
const seconds = new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'})

export default function TrafficChart({data, name, mode='node',shortSeries=false}:{
  data:Point[]; name:string; mode?:ChartMode; shortSeries?:boolean
}) {
  const container = useRef<HTMLDivElement>(null)
  const instance = useRef<ReturnType<typeof init> | null>(null)
  const trend = mode==='trend'
  const throughput = mode==='throughput'
  const labels = useMemo(()=>trend ? [] : data.map(p=>(shortSeries ? seconds : clock).format(Math.round(p.minute*60_000))),[data,shortSeries,trend])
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
    const short = el.clientWidth < 440
    const axisLabel = {color:token('muted'),margin:space(2),hideOverlap:true}
    const splitLine = {lineStyle:{type:'solid',color:token('chart-grid')}}
    const formatValue = throughput ? rate : bytes
    const option:EChartsCoreOption = {
      animation:false,
      textStyle:{color:token('ink'),fontFamily:css.fontFamily},
      grid:{outerBoundsMode:'same',top:space(2),bottom:space(1),left:0,right:space(1)},
      tooltip:{
        trigger:'axis',renderMode:'richText',confine:true,
        textStyle:{color:token('popover-foreground'),fontFamily:css.fontFamily},
        backgroundColor:token('popover'),borderColor:token('border'),borderWidth:1,borderRadius:parseFloat(token('radius-md')),
        padding:space(3),shadowColor:token('popover-shadow'),shadowBlur:space(4),shadowOffsetY:space(1),
        axisPointer:{type:'line',lineStyle:{color:token('muted'),type:'dashed'}},
        valueFormatter:(n:number|null)=>n==null || !Number.isFinite(n) ? '—' : formatValue(n),
      },
      xAxis:{type:'category',boundaryGap:false,axisTick:{show:false},
        axisLine:{show:false},
        data:labels,axisLabel:{...axisLabel,interval:Math.floor(data.length/(short?2:4))-1,showMaxLabel:true,
          formatter:(label:string,index:number)=>throughput && index===data.length-1 ? '现在' : label}},
      yAxis:{type:'value',min:0,axisLabel:{...axisLabel,formatter:formatValue},splitNumber:short?3:4,splitLine},
      series:throughput ? (['tx','rx'] as const).map(key=>{
        const stroke=token(key==='tx'?'plot-up':'plot-down')
        const values=data.map(p=>p[key])
        // Keep a lone sample visible without drawing a line across missing reports.
        const isolated=(i:number)=>values[i]!=null && values[i-1]==null && values[i+1]==null
        const hasIsolated=values.some((_,i)=>isolated(i))
        return {
          type:'line',name:key==='tx'?'上行':'下行',data:values,connectNulls:false,
          color:stroke,lineStyle:{width:1.75},smooth:0.18,smoothMonotone:'x',
          showSymbol:hasIsolated,showAllSymbol:true,symbol:'circle',
          symbolSize:hasIsolated ? (_:number,{dataIndex}:{dataIndex:number})=>isolated(dataIndex)?5:0 : 6,
          areaStyle:{opacity:1,color:new graphic.LinearGradient(0,0,0,1,[
            {offset:0,color:color.modifyAlpha(stroke,0.16)},
            {offset:1,color:color.modifyAlpha(stroke,0.015)},
          ])},
        }
      }) : (['rx','tx'] as const).map((key,i)=>({
        type:'line',name:i?'发送':'接收',data:data.map(p=>p[key]),connectNulls:false,
        color:token(i?'blue':'green'),showSymbol:true,symbolSize:3,lineStyle:{width:1.5},areaStyle:{opacity:0.075},
      })),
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
  useEffect(()=>{update()},[data,mode])
  const label = trend ? name+(shortSeries ? ' 近 15 分钟平均收发速率' : ' 近 15 分钟每分钟收发量') : throughput ?
    name+' 近 '+(shortSeries ? 15 : data.length)+' 分钟上行与下行速率折线图' : name+' 近 '+data.length+' 分钟收发流量'
  return <div className={trend?'overview-trend':throughput?'overview-lines':'ln-plot'} ref={container} role="img" aria-label={label}/>
}
