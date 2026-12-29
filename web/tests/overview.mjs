import assert from 'node:assert/strict'
import {choice, choose} from './choices.mjs'

// A finite pulse may be waiting to start, finish, or disappear while we
// observe it. Only count visible dots moving toward the reported endpoint.
async function movingDirections(markers) {
  const progress=markers.map(el=>{
    const canvas=el.closest('.react-flow')
    const point=id=>canvas.querySelector('.react-flow__node[data-id="'+id+'"]').getBoundingClientRect()
    const a=point(el.dataset.from),b=point(el.dataset.to)
    return ()=>{
      if (!el.isConnected || getComputedStyle(el).opacity==='0') return NaN
      const {x,y,width,height}=el.getBoundingClientRect()
      return (x+width/2)*(b.x-a.x)+(y+height/2)*(b.y-a.y)
    }
  })
  const previous=progress.map(read=>read())
  const advances=markers.map(()=>0)
  for(let frame=0;frame<6;frame++){
    await new Promise(resolve=>requestAnimationFrame(resolve))
    progress.forEach((read,i)=>{
      const position=read()
      if(position>previous[i])advances[i]++
      previous[i]=position
    })
  }
  return markers.flatMap((el,i)=>{
    if (advances[i]<2 || !el.isConnected) return []
    const style=getComputedStyle(el)
    if (!el.matches('ellipse') || style.stroke!=='none' || style.pointerEvents!=='none' ||
        style.animationIterationCount!=='1') return ['异常动画样式']
    return [el.dataset.from+'>'+el.dataset.to]
  })
}

export async function packetChecks(context,origin,lab,network,step) {
  const {expect}=await import('playwright/test')
  const page=await context.newPage()
  const errors=[]
  page.on('pageerror',()=>errors.push('概览或拓扑脚本异常'))
  page.setDefaultTimeout(9000)
  const nodes=network.nodes.map(n=>({...n,online:true,state:'applied'})).sort((a,b)=>a.id.localeCompare(b.id))
  const api=origin+'/api/v1/networks'
  const button=name=>page.getByRole('button',{name,exact:true})
  const map=page.locator('.overview-graph'),full=page.locator('.ln-canvas')
  const packets=canvas=>canvas.locator('.ln-packet:visible')
  let rate=null
  const peer=(peer_id,tx_bytes_per_sec,rx_bytes_per_sec)=>({
    peer_id,tx_bytes_per_sec,rx_bytes_per_sec,tx_bytes:900000,rx_bytes:800000,
    protocol:'udp',hole_punched:true,latency_ms:7,loss_rate:0,
  })
  // Nine active pairs exceed both historical cutoffs. The final direction
  // has only a receiver report. Leave a zero-rate peer and a relay alongside.
  const tx=[[0,4],[1,3],[1,4],[1,7],[2,5],[3,4],[4,5],[5,6]]
  const all=[...tx,[6,2]].map(([a,b])=>nodes[a].id+'>'+nodes[b].id)
  let fixedTime
  const telemetry=(updated_at=fixedTime??Math.floor(Date.now()/1000)-(rate==null?1:0))=>({nodes:nodes.map((n,i)=>({
    id:n.id,revision:n.revision,online:true,updated_at,stats:{
      peer_id:i+1,rx_bytes:800000,tx_bytes:900000,udp_nat_type:null,tcp_nat_type:null,firewall:null,vpn:null,
      peers:[
        ...tx.filter(([a])=>a===i).map(([,b])=>peer(b+1,rate,0)),
        ...(i===1?[peer(6,0,0)]:i===2?[peer(7,0,rate)]:[]),
      ],
      routes:i===0?[{peer_id:3,ip:nodes[2].ip,hostname:nodes[2].name,next_hop:5,cost:2,latency_ms:18,cidrs:[]}]:[],
    },
  }))})
  async function directions(canvas,expected=all) {
    const seen=new Set()
    await expect.poll(async()=>{
      for (const key of await packets(canvas).evaluateAll(movingDirections)) seen.add(key)
      return [...seen].sort()
    },{timeout:8000,intervals:[100,200,300]}).toEqual([...expected].sort())
  }
  try {
    step('拓扑首帧与无增量链路')
    // Drive the real stream consumer without reloading the canvas or its animations.
    await page.addInitScript(()=>{
      const fetch=window.fetch
      window.fetch=(url,init)=>{
        if(url!=='/api/v1/stream')return fetch(url,init)
        const stream=new ReadableStream({start(controller){
          window.reportStats=id=>controller.enqueue(new TextEncoder().encode('data: stats:'+id+'\n\n'))
          init.signal.addEventListener('abort',()=>controller.close(),{once:true})
        }})
        return Promise.resolve(new Response(stream,{headers:{'Content-Type':'text/event-stream'}}))
      }
    })
    const report=()=>page.evaluate(id=>window.reportStats(id),network.id)
    await page.route(api,r=>r.request().method()==='GET'
      ?r.fulfill({json:{...lab,networks:[{...network,nodes}]}}):r.fallback())
    await page.route(api+'/'+network.id+'/telemetry',r=>r.request().method()==='GET'
      ?r.fulfill({json:telemetry()}):r.fallback())
    // Give both area series a continuous history even on a fresh network.
    await page.route(api+'/'+network.id+'/samples?overview=true',r=>{
      if (r.request().method()!=='GET') return r.fallback()
      const now=Math.floor(Date.now()/60000)
      const points=Array.from({length:15},(_,i)=>({minute:now-15+i,tx:6000+i*100,rx:3000+i*100}))
      return r.fulfill({json:{points,nodes:[],peaks:{}}})
    })
    await page.route(api+'/'+network.id+'/samples?node_id=*',r=>{
      const node_id=new URL(r.request().url()).searchParams.get('node_id')
      const now=Math.floor(Date.now()/60000)
      const samples=Array.from({length:16},(_,i)=>({node_id,minute:now-15+i,tx:i*1024,rx:i*2048,counter_epoch:'current'}))
      return r.fulfill({json:{samples}})
    })
    await page.emulateMedia({reducedMotion:'no-preference'})
    const overview=origin+'/#/?view=overview&network='+network.id
    await page.goto(overview)
    await page.locator('html:not(.dark)').waitFor()
    await expect(map.locator('.ln-link')).toHaveCount(all.length+2)
    await expect(packets(map)).toHaveCount(0)
    // A stable link count alone misses a one-frame loss of handle bounds:
    // the paths can be recreated under the same IDs and cancel all flights.
    const initialEdges=await map.evaluateHandle(el=>[...el.querySelectorAll('path.react-flow__edge-path')])
    rate=8192
    await report()
    for(const mobile of [false,true]){
      step((mobile?'移动端深色':'桌面浅色')+'拓扑流量方向、聚焦与链路详情')
      if(mobile){
        await page.setViewportSize({width:320,height:640})
        await page.emulateMedia({colorScheme:'dark'})
        await page.goto(overview)
        await page.locator('html.dark').waitFor()
      }
      // Axis hover repaints the gradient with ECharts' emphasis colors.
      const plot=page.locator('.overview-lines canvas').first()
      await plot.hover()
      const box=await plot.boundingBox()
      await page.mouse.move(box.x+box.width*0.8,box.y+box.height/2,{steps:10})
      await plot.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))
      assert.deepEqual(errors,[],'实时吞吐图悬停重绘异常')
      await map.scrollIntoViewIfNeeded()
      await directions(map)
      if (!mobile) {
        assert.ok(await initialEdges.evaluate((paths,count)=>paths.length===count && paths.every(p=>p.isConnected),all.length+2),
          '概览在遥测更新时重建了连线')
        await initialEdges.dispose()
      }
      await expect(map.locator('.ln-link .react-flow__edge-path').first()).toHaveAttribute('d',/[QC]/i)
      await button('聚焦节点 '+nodes[0].name).click()
      await expect(map.locator('.is-dim')).toHaveCount(all.length)
      assert.ok(await map.evaluate(el=>{
        const boxes=Array.from(el.querySelectorAll('.map-node,.link-delay,.ln-motion,.react-flow__attribution'),
          item=>item.getBoundingClientRect()).filter(b=>b.width)
        return boxes.every((a,i)=>boxes.slice(i+1).every(b=>
          a.right<=b.left || b.right<=a.left || a.bottom<=b.top || b.bottom<=a.top))
      }),'聚焦后概览拓扑的节点、延迟或控件发生重叠')
      await expect(map.locator('.is-dim .ln-packet:visible')).toHaveCount(0)
      await directions(map,[all[0]])
      const delay=button('查看与 '+nodes[4].name+' 的链路质量，7 ms')
      await delay.hover()
      const tip=page.locator('.ln-link-tip')
      await expect(tip.locator('strong')).toHaveText(nodes[0].name+' → '+nodes[4].name)
      await expect(tip).toContainText('UDP')
      await expect(tip.locator('.ln-link-speed > span')).toHaveText(['发送65.54 Kbps','接收0 bps'])
      assert.ok(await tip.evaluate(el=>el.scrollWidth<=el.clientWidth),'链路提示内容超出边界')
      await delay.click()
      const dialog=page.getByRole('dialog',{name:'链路质量'})
      const rates=dialog.locator('.link-rates > div')
      await expect(rates.first()).toContainText(nodes[0].name+' → '+nodes[4].name)
      await expect(rates.locator('strong')).toHaveText(['65.54 Kbps','0 bps'])
      await dialog.getByRole('button',{name:'关闭',exact:true}).last().click()
      await dialog.waitFor({state:'hidden'})
      await button('查看完整拓扑').click()
      await expect(page.locator('.ln-inspector .ln-plot')).toHaveAccessibleName(new RegExp('^'+nodes[0].name+' 近 '))
      await expect(page.locator('.ln-traffic-foot')).toContainText('45 KB')
      // The section stays mounted while the gateway policy replaces the initial canvas.
      await page.locator('.ln-connect').evaluate(el=>el.scrollIntoView({block:'start'}))
      await expect(full).toBeInViewport()
      await directions(full,[all[0]])
      await button('取消聚焦').click()
      await expect(page.locator('.ln-traffic')).toHaveCount(0)
      await directions(full)
      await expect(full.locator('.ln-link .react-flow__edge-path').first()).toHaveAttribute('d',/[QC]/i)
      await button('暂停流量动画').click()
      await expect(packets(full)).toHaveCount(0)
      await button('播放流量动画').click()
      await directions(full)
      await page.emulateMedia({reducedMotion:'reduce'})
      await expect(packets(full)).toHaveCount(0)
      await page.emulateMedia({reducedMotion:'no-preference'})
      await directions(full)
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    }
    step('新采样和零速率都让在途光点保持原来的动画')
    await page.setViewportSize({width:1440,height:900})
    fixedTime=Math.floor(Date.now()/1000)-3
    const refresh=async()=>{
      const response=page.waitForResponse(api+'/'+network.id+'/telemetry')
      await report()
      await (await response).finished()
      await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))
    }
    await refresh()
    // Keep a reference to the actual animation, not just the direction:
    // replacing a moving ellipse with a new one would otherwise pass.
    const flight=await page.waitForFunction(()=>{
      const canvas=document.querySelector('.ln-canvas')
      const motion=canvas.getAnimations({subtree:true}).find(a=>
        a.animationName==='ln-transfer' && a.startTime!=null && a.currentTime>0 && a.currentTime<750)
      return motion && {motion,start:motion.startTime,finished:motion.finished.then(()=>true,()=>false)}
    })
    for (const speed of [128,0]) {
      rate=speed
      fixedTime++
      await refresh()
      const continuing=await flight.evaluate(({motion,start})=>
        motion.effect.target.isConnected && motion.startTime===start && motion.playState==='running')
      assert.ok(continuing,'更新速率时光点被移除或重播')
    }
    const launches=await full.evaluateHandle(canvas=>{
      let count=0
      const record=e=>{if(e.animationName==='ln-transfer')count++}
      canvas.addEventListener('animationstart',record)
      return ()=>{canvas.removeEventListener('animationstart',record);return count}
    })
    assert.ok(await flight.evaluate(({finished})=>finished),'速率归零后在途动画未正常抵达')
    await expect(packets(full)).toHaveCount(0,{timeout:6500})
    assert.equal(await launches.evaluate(stop=>stop()),0,'速率归零后仍在发射新光点')
    await flight.dispose()
    await launches.dispose()

    step('隐藏页面和过期采样停止发射')
    rate=8192
    fixedTime=undefined
    await refresh()
    await directions(full)
    const hide=hidden=>page.evaluate(hidden=>{
      for(const [key,value] of [['hidden',true],['visibilityState','hidden']]){
        if(hidden)Object.defineProperty(document,key,{configurable:true,value})
        else delete document[key]
      }
      document.dispatchEvent(new Event('visibilitychange'))
    },hidden)
    await hide(true)
    await expect(packets(full)).toHaveCount(0,{timeout:6500})
    await hide(false)
    await directions(full)
    fixedTime=Math.floor(Date.now()/1000)-30
    await refresh()
    await expect(full.locator('.ln-link')).toHaveCount(0)
    await expect(packets(full)).toHaveCount(0,{timeout:6500})
    assert.deepEqual(errors,[])
    console.log('✓ 九对链路双画布流向、跨采样连续性、归零与过期、隐藏、聚焦、移动深色和减少动态效果')
  } finally {
    await page.close()
  }
}

export async function overviewChecks(page,network,touch,interactions,step) {
  const {expect} = await import('playwright/test')
  const home=page.locator('.network-overview')
  const press=(el,options)=>touch ? el.tap(options) : el.click(options)
  const button=name=>page.getByRole('button',{name,exact:true})
  const active=name=>page.getByRole('tab',{name,selected:true,exact:true}).waitFor()
  const nodes=home.locator('.map-node')
  await active('网络概览')
  await expect(nodes).toHaveCount(8)
  await expect(home.getByRole('table',{name:'节点流量'}).locator('tbody tr')).toHaveCount(8)
  const activity=home.getByRole('region',{name:'事件与日志'})
  const viewAll=activity.getByRole('button',{name:'查看全部',exact:true})
  await expect(viewAll).toBeVisible()
  await expect(activity.getByRole('list').or(activity.getByText('暂无网络事件',{exact:true}))).toBeVisible()
  await expect(activity.getByRole('button')).toHaveCount(1)
  await expect(home.getByRole('heading',{name:/连接分布|当前告警|路由网关|网络资源/})).toHaveCount(0)
  assert.ok(await home.evaluate(async el=>{
    await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))
    const bounds=s=>el.querySelector(s).getBoundingClientRect()
    const chart=bounds('.overview-throughput'), graph=bounds('.overview-graph')
    const events=bounds('.overview-events'), usage=bounds('.overview-usage')
    const points=Array.from(el.querySelectorAll('.map-node .map-symbol'),n=>n.getBoundingClientRect())
    if (innerWidth>960) {
      if (chart.left<graph.right-1 || Math.abs(chart.left-usage.left)>1 ||
        Math.abs(events.right-usage.left)>1 || Math.abs(events.top-usage.top)>1 || events.top<chart.bottom-1) return false
    } else if (chart.bottom>graph.top+1 || graph.bottom>events.top+1 || events.bottom>usage.top+1) return false
    return points.every((a,i)=>a.left>=graph.left && a.right<=graph.right && a.top>=graph.top && a.bottom<=graph.bottom &&
      points.slice(i+1).every(b=>a.right<=b.left || b.right<=a.left || a.bottom<=b.top || b.bottom<=a.top))
  }), '概览布局或拓扑节点位置异常')
  if (!interactions) return
  const node=network.nodes[2]
  const panel=page.getByRole('dialog',{name:'节点配置',exact:true})
  const focusButton=canvas=>canvas.getByRole('button',{name:'聚焦节点 '+node.name,exact:true})
  async function focusChecks(canvas,initial) {
    const point=focusButton(canvas)
    const focused=value=>expect(point).toHaveAttribute('aria-pressed',String(value))
    await focused(initial)
    if (!initial) await press(point)
    await focused(true)
    await expect(panel).toHaveCount(0)
    // Some read-only previews have no connected clients.
    const related=await canvas.locator('.react-flow__edge.is-related').count()
    if (related) {
      await expect(canvas.locator('button.link-delay')).toHaveCount(related)
      await press(canvas.locator('button.link-delay').first())
      const quality=page.getByRole('dialog',{name:'链路质量',exact:true})
      await expect(quality).toContainText(node.name)
      await press(quality.getByRole('button',{name:'关闭',exact:true}).last())
      await quality.waitFor({state:'hidden'})
      await focused(true)
    }
    await press(point)
    await focused(false)
    await expect(canvas.locator('.react-flow__edge.is-related,button.link-delay')).toHaveCount(0)
    await press(point)
    await focused(true)
    await press(canvas.locator('.react-flow__pane'),{position:{x:8,y:8}})
    await focused(false)
    await expect(panel).toHaveCount(0)
  }
  step('概览拓扑选中节点后保留图例')
  const graph=home.locator('.overview-graph')
  const legend=home.locator('.map-legend')
  const legendLayout=()=>legend.evaluate(el=>[el.innerText,el.offsetTop,el.offsetHeight])
  await expect(legend).toBeVisible()
  const initialLegend=await legendLayout()
  await focusChecks(graph,false)
  await press(focusButton(graph))
  await expect(focusButton(graph)).toHaveAttribute('aria-pressed','true')
  await expect(legend).toBeVisible()
  assert.deepEqual(await legendLayout(),initialLegend)
  await expect(home.getByRole('button',{name:/^(详情|配置|取消聚焦)$/})).toHaveCount(0)
  step('展开完整拓扑保留聚焦，重复选择与点空白复原')
  await press(button('查看完整拓扑'))
  await active('网络拓扑')
  const inspector=page.getByRole('complementary',{name:'拓扑节点信息'})
  await expect(inspector.getByRole('heading',{name:node.name,exact:true})).toBeVisible()
  for (const name of ['详情','配置','取消聚焦']) {
    await expect(inspector.getByRole('button',{name,exact:true})).toBeVisible()
  }
  const traffic=inspector.getByRole('region',{name:'节点流量'})
  await expect(traffic).toBeVisible()
  await expect(inspector.getByRole('heading',{name:'节点连接信息'})).toBeVisible()
  await expect(inspector.getByText('最近采集',{exact:true})).toBeVisible()
  assert.ok(await inspector.evaluate(el=>{
    if (el.scrollWidth>el.clientWidth+1) return false
    if (innerWidth<=960) return true
    const canvas=document.querySelector('.ln-canvas').getBoundingClientRect()
    const side=el.getBoundingClientRect()
    const bottom=innerHeight-parseFloat(getComputedStyle(document.querySelector('main')).paddingBottom)
    const style=getComputedStyle(el)
    return style.overflowY==='auto' && parseFloat(style.paddingRight)>=16 && Math.abs(side.height-canvas.height)<=1 &&
      Math.abs(side.bottom-bottom)<=1 && document.documentElement.scrollHeight<=innerHeight+1 &&
      document.getElementById('page-viewport').scrollHeight<=innerHeight+1
  }),'桌面拓扑应占满剩余高度，超出部分仅在右侧栏滚动')
  step('完整拓扑的配置与详情入口')
  await press(inspector.getByRole('button',{name:'配置',exact:true}))
  await panel.waitFor()
  await expect(panel.getByLabel('节点名称',{exact:true})).toHaveValue(node.name)
  await press(panel.getByRole('button',{name:'关闭',exact:true}).last())
  await panel.waitFor({state:'hidden'})
  await press(inspector.getByRole('button',{name:'详情',exact:true}))
  await page.getByRole('region',{name:'节点详情'}).getByRole('heading',{name:node.name}).waitFor()
  await page.goBack()
  await active('网络拓扑')
  await focusChecks(page.locator('.ln-canvas'),true)
  await expect(traffic).toHaveCount(0)
  await expect(page).not.toHaveURL(/focus=/)
  await page.goBack()
  await active('网络概览')
  step('概览吞吐区间与节点排行')
  if (!touch) {
    const hint=home.getByLabel('流量统计说明')
    const tip=page.locator('[data-slot=tooltip-content]').filter({hasText:'历史速率'})
    await hint.hover()
    await expect(tip).toBeVisible()
    await hint.click()
    await expect(tip).toBeVisible()
    await home.getByRole('heading',{name:'实时吞吐'}).hover()
    await expect(tip).toBeHidden()
  }
  await choose(page,'流量时间范围','近 1 小时',{touch})
  await expect(choice(page,'流量时间范围')).toContainText('近 1 小时')
  await press(button('24 小时'))
  await page.getByRole('button',{name:'24 小时',pressed:true}).waitFor()
  await press(button('查看 '+node.name+' 的流量'))
  await active('网络拓扑')
  await expect(focusButton(page.locator('.ln-canvas'))).toHaveAttribute('aria-pressed','true')
  await expect(choice(inspector,'拓扑节点')).toHaveText(node.name)
  await expect(traffic).toBeInViewport()
  await choose(traffic,'节点流量时间范围','近 6 小时',{touch})
  await expect(choice(traffic,'节点流量时间范围')).toContainText('近 6 小时')
  step('全局搜索与事件日志入口')
  if (touch) await press(choice(page,'全局搜索'))
  else await page.keyboard.press('Control+k')
  await page.getByLabel('搜索网络、节点或功能',{exact:true}).fill('常规与地址')
  await press(page.getByRole('option').filter({hasText:'常规与地址'}))
  await active('常规与地址')
  await page.getByRole('spinbutton',{name:'默认 MTU（字节）',exact:true}).waitFor()
  await press(button('概览'))
  await press(viewAll)
  await active('事件与日志')
  await page.getByRole('button',{name:'全部',exact:true,pressed:true}).waitFor()
}
