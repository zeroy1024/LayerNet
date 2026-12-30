// Relative measurements on the same container, browser and synthetic data.
// Timings include a paint, not a network round trip to a real ET client.
import assert from 'node:assert/strict'
import {id,withBrowser,workspace} from './workspace-fixture.mjs'

async function measure(browser,size) {
  const {page,cleanup,go,state,button,dialog,writes,handlers,path}=await workspace(browser,{size,stream:true})
  page.setDefaultTimeout(45000)
  const {network,policy,telemetry}=state
  // Non-overlapping rules force a complete scan of prior rules for shadows.
  const count=Math.min(size,128)
  const groups=Array.from({length:Math.min(size,32)},(_,i)=>({
    id:id(3000+i),name:'Group '+i,entries:['192.168.'+i+'.0/24'],
  }))
  policy.firewall={default_action:'allow',objects:groups,rules:Array.from({length:count},(_,i)=>({
    id:id(4000+i),name:'Rule '+i,enabled:true,action:'allow',protocols:['tcp'],ports:'443',
    sources:[network.nodes[i].ip],destinations:['object:'+groups[i%groups.length].id],
  }))}
  const text='a'.repeat(2048)
  policy.network_options={dns:{zones:[{origin:'test.lan',records:Array.from({length:size===512?384:size},(_,i)=>({
    kind:'TXT',name:'t'+i,value:text,
  }))}]}}
  const measurements={size,rules:count,policy_bytes:Buffer.byteLength(JSON.stringify(policy))}
  const paint=()=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))))
  async function measureMs(key,run){
    const start=performance.now()
    await run()
    await paint()
    measurements[key]=Math.round(performance.now()-start)
  }
  try {
    await measureMs('overview_ms',async()=>{
      await go('overview')
      await page.locator('.overview-graph .react-flow__node').first().waitFor()
      await page.waitForFunction(()=>document.querySelectorAll('.react-flow__node').length===8)
    })
    await measureMs('nodes_ms',async()=>{
      await go('nodes')
      await page.waitForFunction(count=>document.querySelectorAll('.node-row').length===count,size)
      await page.getByText('正在读取节点资源…',{exact:true}).waitFor({state:'hidden'})
    })
    const field=page.getByRole('textbox',{name:'搜索节点'})
    await measureMs('filter_ms',async()=>{
      await field.fill(network.nodes[0].name)
      await page.waitForFunction(()=>document.querySelectorAll('.node-row').length===1)
    })
    // A Playwright locator waits on a polling schedule. Keep the end-to-end
    // measurement, and also record the browser frames after the editor click.
    await page.evaluate(()=>{
      function onClick(e){
        if(!e.target.closest('.node-inspector'))return
        document.removeEventListener('click',onClick,true)
        const start=performance.now()
        const observer=new MutationObserver(()=>{
          if (!document.querySelector('[data-slot=sheet-content] input[name=name]'))return
          observer.disconnect()
          requestAnimationFrame(()=>requestAnimationFrame(()=>{
            window.editorPaintMs=Math.round(performance.now()-start)
          }))
        })
        observer.observe(document.body,{childList:true,subtree:true})
      }
      document.addEventListener('click',onClick,true)
    })
    await measureMs('editor_ms',async()=>{
      await button(network.nodes[0].name).click()
      await button('节点配置').click()
      await dialog.locator('input[name=name]').waitFor()
    })
    await page.waitForFunction(()=>window.editorPaintMs!==undefined)
    measurements.editor_paint_ms=await page.evaluate(()=>window.editorPaintMs)
    await button('单独设置',dialog).click()
    await dialog.locator('input[name=mtu]').fill('1320')
    handlers.set('POST '+path+'/preview',reply=>reply({affected:[],impacts:{},warnings:['Benchmark']}))
    await measureMs('preview_ms',async()=>{
      await button('预览变更',dialog).click()
      await dialog.getByText('Benchmark',{exact:true}).waitFor()
    })
    assert.equal(writes.length,1)
    assert.deepEqual(writes[0].data.policy,policy)
    await button('返回修改',dialog).click()
    await button('取消',dialog).click()
    await dialog.waitFor({state:'hidden'})
    await measureMs('matrix_ms',async()=>{
      await go('connections&section=matrix')
      await page.waitForFunction(total=>document.querySelectorAll('[data-layout=matrix] td').length===total,Math.min(size,16)**2)
    })
    await measureMs('firewall_ms',async()=>{
      await go('firewall')
      await page.waitForFunction(count=>document.querySelectorAll('[data-order]').length===count,count)
    })
    const refreshed=page.waitForResponse(r=>r.url().endsWith('/telemetry'))
    telemetry.summary.firewall={[id(4000)]:{packets:73,reporting:1}}
    await measureMs('refresh_ms',async()=>{
      await page.evaluate(id=>window.emitUpdate('stats:'+id),network.id)
      await refreshed
      await page.locator('tbody tr').first().getByText('73',{exact:true}).waitFor()
    })
    await go('activity')
    await page.getByRole('table',{name:'事件记录'}).waitFor()
    await paint()
    measurements.remaining_canvases=await page.locator('canvas').count()
    assert.equal(measurements.remaining_canvases,0)
    const devtools=await page.context().newCDPSession(page)
    await devtools.send('HeapProfiler.collectGarbage')
    measurements.heap_kib=Math.round((await devtools.send('Runtime.getHeapUsage')).usedSize/1024)
    console.log('FE '+JSON.stringify(measurements))
  } finally {await cleanup()}
}

await withBrowser(async browser=>{
  for(const size of [8,64,512]) await measure(browser,size)
})
