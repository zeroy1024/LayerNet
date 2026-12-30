import {workspace,withBrowser,now} from './workspace-fixture.mjs'
import {choose} from './choices.mjs'
import assert from 'node:assert/strict'

await withBrowser(async browser=>{
  for (const width of [1440,820,390,320]){
    const {page,go,expect,handlers,state:{network,telemetry},path,button,writes,cleanup}=await workspace(browser,{
      stream:true,width,height:930,theme:width===390?'dark':'light',
    })
    const [a,b]=network.nodes
    const q={state:'partial',pair_state:'partial',reason:'alternate',healthy_channels:1,recovering:false,
      worst_loss:.16,alert_loss:null,detected_at:null,since:null,peak_loss:null,reconnects:1,default_switches:2,active_switches:1}
    const base=telemetry.nodes[0].stats.peers[0]
    const stats={active:true,supported:true,tx_sources:22,tx_repairs:16,tx_source_bytes:5619,tx_repair_bytes:6841,
      recovered:0,rx_sources:5,rx_repairs:1,duplicates:0,invalid_packets:0,delta:null}
    Object.assign(base,{is_default:true,active:true,channel:4,observed_seconds:175,latency_ms:47,jitter_ms:1.74,
      tx_bytes:95026100,rx_bytes:294098,tx_bytes_per_sec:1024*512,rx_bytes_per_sec:100,loss_band:'normal'})
    telemetry.nodes[0].stats.peers.push({...base,channel:5,latency_ms:44,jitter_ms:3.08,protocol:'udp',hole_punched:true,
      tx_bytes:21620,rx_bytes:10612,tx_bytes_per_sec:8,rx_bytes_per_sec:4,is_default:false,active:false,loss_rate:.16,loss_band:'severe',fec:stats})
    telemetry.nodes[0].quality={[b.id]:q}
    Object.assign(telemetry.nodes[1].stats.peers[0],{channel:1,active:true,is_default:true,latency_ms:48,jitter_ms:1.6,
      observed_seconds:172,loss_band:'normal',rx_bytes_per_sec:1024*512,tx_bytes_per_sec:100,rx_bytes:95026100,tx_bytes:294098})
    telemetry.nodes[1].quality={[a.id]:{...q,state:'healthy',reason:'measured',worst_loss:0,reconnects:0,active_switches:0,default_switches:0}}
    telemetry.summary.quality={partial:1,critical:0,degraded:0,healthy:0,unknown:0}
    for(const [i,n] of [a,b].entries())telemetry.nodes[i].stats.routes=[
      {peer_id:2-i,next_hop:2-i,ip:network.nodes[1-i].ip,cost:1,hostname:network.nodes[1-i].name,cidrs:[],latency_ms:48}]
    const requests=[]
    handlers.set('GET '+path+'/link-history',(reply,req)=>{
      const params=new URL(req.url()).searchParams
      const range=params.get('range')
      requests.push([params.get('source'),params.get('target'),range])
      const span=range==='15m'?5:range==='7d'?300:60
      if(params.get('source')===b.id)return reply({at:now,span,points:[]})
      const points=Array.from({length:90},(_,i)=>{
        const at=now-(89-i)*span
        const s={loss:.01,rtt_ms:45,jitter_ms:2.1,bytes_per_sec:1024}
        return {at,gap:i===29,omitted:0,reconnects:i===29?1:0,
          changes:i===29?[{at,text:'默认通道 #2 → #4'}]:[],
          protocols:i<32||i>37?{TCP:s,UDP:{...s,loss:.14+.03*Math.sin(i/4),jitter_ms:2+Math.cos(i/5),
            fec:{recovered:i%4,rx_sources:10,tx_source_bytes:100,tx_repair_bytes:125,sources:2,repairs:1}}}:{}}
      })
      return reply({at:now,span,points})
    })
    try{
      await go('overview')
      await expect(page.locator('.map-legend')).toContainText('部分异常 1 对')
      await expect(page.locator('.overview-graph .ln-link.is-partial')).toHaveCount(1)
      await expect(page.getByRole('region',{name:'网络异常摘要'})).toHaveCount(0)
      await go('connections&section=matrix')
      const link=button(a.name+' 至 '+b.name)
      await button('质量').click()
      await expect(link).toContainText('部分通道异常')
      await button('FEC').click()
      await expect(link).toContainText('1 / 1')
      await button('丢包').click()
      await expect(link).toContainText('16%')
      await choose(page,'丢包统计范围','默认通道')
      await expect(link).toContainText('0%')
      assert.equal(requests.length,0)
      await link.click()
      const chart=page.locator('.ln-quality-chart')
      await expect(chart.locator('canvas')).toHaveCount(1)
      await expect(page.locator('.ln-fec-totals')).toContainText('125%')
      await button('筛选 UDP').click()
      await expect(chart).toHaveAccessibleName('探测丢包趋势 · UDP')
      await button('筛选 UDP').click()
      await expect(chart).toHaveAccessibleName('探测丢包趋势 · TCP / UDP')
      await expect(page.locator('.path-direction').first()).toContainText('部分通道异常')
      await expect(page.locator('.path-direction').first()).toContainText('默认 TCP · 47 ms · 丢包 0%')
      await expect(page.locator('.path-direction').first()).toContainText('最高丢包 16%')
      const table=page.getByRole('table',{name:'双向通道'})
      await expect(table).toContainText('默认 · 活跃')
      await expect(table).toContainText('低流量')
      await expect(table).toContainText('恢复 0 包')
      const fec=page.locator('.ln-fec-reading [data-slot=tooltip-trigger]')
      if(width<1024)await fec.tap()
      else {
        await fec.hover()
        await expect(page.locator('.ln-fec-tip')).toBeVisible()
        await page.mouse.move(1,1)
        await fec.focus()
        await page.keyboard.press('Shift+Tab')
        await page.keyboard.press('Tab')
      }
      await expect(page.locator('.ln-fec-tip')).toContainText('121.75%')
      await page.keyboard.press('Escape')
      await page.getByRole('button',{name:/通道变化/}).click()
      await expect(page.getByText('默认通道 #2 → #4')).toBeVisible()
      await choose(page,'趋势指标','RTT 波动')
      await expect(chart).toHaveAccessibleName(/RTT 波动趋势/)
      await button('7 天').click()
      await expect(page.locator('.ln-protocol-legend')).toContainText('每 5 分钟汇总')
      assert.deepEqual(requests.at(-1),[a.id,b.id,'7d'])
      await expect.poll(()=>page.evaluate(()=>[document.documentElement,document.querySelector('#page-viewport'),document.querySelector('main'),document.querySelector('.ln-quality-tools')].every(n=>!n||n.scrollWidth<=n.clientWidth+1))).toBe(true)
      if(process.env.LINK_SHOT){
        const pane=page.locator('.ln-connect')
        await page.setViewportSize({width,height:await pane.evaluate(el=>el.scrollHeight+260)})
        await page.evaluate(()=>document.fonts.ready)
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
        await pane.screenshot({path:'/work/visual/quality-'+width+'.png'})
        await page.setViewportSize({width,height:930})
      }
      await button('交换起点和终点').click()
      await expect(page.getByText('此方向暂无历史采样。')).toBeVisible()
      assert.deepEqual(requests.at(-1),[b.id,a.id,'7d'])
      assert.deepEqual(writes,[])
      console.log('✓ '+width+'px · 指标切换、FEC 明细、历史刷新与方向隔离')
    }finally{await cleanup()}
  }
})
