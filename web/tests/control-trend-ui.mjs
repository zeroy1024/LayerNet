import {workspace,withBrowser,now} from './workspace-fixture.mjs'
import assert from 'node:assert/strict'

function series(day) {
  const count=day?1440:720
  return Array.from({length:count},(_,i)=>{
    const x=i/count
    const gap=x>=.48 && x<.52
    return {
      at:now-(count-1-i)*(day?60:5),
      cpu:gap?null:3.5+Math.sin(i*3)*1.5+Math.sin(i/27)*.4+(x>.25&&x<.254?12:0),
      rss:gap?null:Math.round((34+Math.sin(i/60)*.2-(x>.8?.7:0))*1048576),
      // One brief delay spike per interval near 60%. Adjacent intervals
      // are one pixel apart on desktop, so cover pointer rounding as well.
      p95:gap?null:x>.59 && x<.61 && i%(day?5:6)===0?75:10+5*Math.floor(1+Math.sin(i/48)),
    }
  })
}

await withBrowser(async browser=>{
  const {page,go,expect,responses,handlers,writes,cleanup}=await workspace(browser,{stream:true,width:390})
  responses['/status'].runtime={at:now,health:'healthy',uptime_seconds:86400,totals:{},alerts:[],
    cpu_percent:3.6,rss_bytes:35000000,http_p95_ms:10,rpc_timeouts_total:0,rpc_calls_total:0,http_inflight:0,streams:1,converging:0}
  const ranges=[]
  handlers.set('GET /status/history',(reply,req)=>{
    const range=new URL(req.url()).searchParams.get('range')
    ranges.push(range)
    return reply({points:series(range==='24h')})
  })
  const charts=page.locator('.controller-trend')
  async function verify(width,height,day) {
    await page.setViewportSize({width,height})
    const labels=charts.first().locator('small')
    await expect.poll(()=>labels.count()).toBe(width<=760?3:width===1440?5:4)
    await expect(charts.locator('canvas')).toHaveCount(3)
    await expect.poll(()=>charts.evaluateAll(items=>items.every(el=>{
      const box=el.getBoundingClientRect()
      const labels=[...el.querySelectorAll('small')].map(e=>e.getBoundingClientRect())
      const canvas=el.querySelector('canvas')
      if(canvas.width!==el.clientWidth || labels.some((r,i)=>r.left<box.left-1 || r.right>box.right+1 ||
        (i && r.left<labels[i-1].right+4)))return false
      const ctx=canvas.getContext('2d')
      const ink=ratio=>ctx.getImageData(Math.floor(canvas.width*ratio),0,1,canvas.height).data.some(v=>v!==0)
      return ink(.32) && !ink(.50) && ink(.70)
    }))).toBe(true)
    await expect(page.locator('.control-series strong')).toHaveText(['3.6%','33.38 MB','10 ms'])
    console.log('✓ '+width+'px '+(day?'24h':'1h')+' '+(await labels.allTextContents()).join(' / '))
  }
  try{
    await go('system')
    await verify(1440,900,false)
    for(const [width,height] of [[820,1024],[390,844],[320,640]])await verify(width,height,false)
    const cpu=charts.first()
    const tip=cpu.locator('.controller-value')
    await cpu.tap({position:{x:45,y:18}})
    await expect(tip).toHaveText(/^\d{2}:\d{2}:\d{2} +\d+\.\d%$/)
    await expect.poll(()=>cpu.evaluate(el=>{
      const box=el.querySelector('.controller-value').getBoundingClientRect()
      return box.bottom<=el.querySelector('small').getBoundingClientRect().top
    })).toBe(true)
    const memory=charts.nth(1)
    await memory.tap({position:{x:45,y:18}})
    await expect(memory.locator('.controller-value')).toHaveText(/^\d{2}:\d{2}:\d{2} +[\d.]+ MB$/)
    await page.getByText('24 小时',{exact:true}).click()
    await expect.poll(()=>ranges.at(-1)).toBe('24h')
    await expect(charts.first().locator('small').nth(1)).toHaveText('08:00')
    await verify(320,640,true)
    await page.emulateMedia({colorScheme:'dark'})
    await verify(390,844,true)
    await verify(820,1024,true)
    await verify(1440,900,true)
    const delay=charts.last()
    const bounds=await delay.boundingBox()
    await page.mouse.move(bounds.x+bounds.width*.603,bounds.y+16)
    await expect(delay.locator('.controller-value')).toHaveText(/^\d{2}:\d{2} +75 ms$/)
    await page.getByText('近 1 小时',{exact:true}).click()
    await expect(charts.first().locator('small').nth(2)).toHaveText('19:30')
    assert.deepEqual(writes,[])
  } finally {await cleanup()}
})
