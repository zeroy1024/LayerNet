// Keep the original 8/64/512 measurements independent of these heavier
// probes. Compare runs in the same browser image, without concurrent builds.
import assert from 'node:assert/strict'
import {id,now,withBrowser,workspace} from './workspace-fixture.mjs'

const paint=page=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))))

await withBrowser(async browser=>{
  const order=await workspace(browser,{size:512,stream:true})
  const {policy,network}=order.state
  const objects=Array.from({length:32},(_,i)=>({
    id:id(3000+i),name:'Group '+i,entries:['192.168.'+i+'.0/24'],
    children:i%4?[id(2999+i)]:[],
  }))
  policy.firewall={default_action:'allow',objects,rules:Array.from({length:128},(_,i)=>({
    id:id(4000+i),name:'Rule '+i,enabled:true,action:'allow',protocols:['tcp'],ports:'443',
    sources:[network.nodes[i].ip],destinations:['object:'+objects[i%objects.length].id],
  }))}
  order.page.setDefaultTimeout(45000)
  try{
    await order.go('firewall')
    const first=order.page.locator('[data-order]').first()
    await order.expect(first).toHaveAttribute('aria-label','调整顺序 Rule 0',{timeout:45000})
    await paint(order.page)
    const times=[]
    for(let i=0;i<3;i++){
      const start=performance.now()
      await order.button('下移 Rule 0').click()
      await order.expect(first).toHaveAttribute('aria-label','调整顺序 Rule 1')
      await paint(order.page)
      times.push(Math.round(performance.now()-start))
      await order.button('撤销调整').click()
      await order.expect(first).toHaveAttribute('aria-label','调整顺序 Rule 0')
      await paint(order.page)
    }
    assert.deepEqual(order.writes,[])
    console.log('FE order '+JSON.stringify({rules:128,objects:32,reorder_ms:times}))
  }finally{await order.cleanup()}

  const {page,go,cleanup,state,path,responses,expect}=await workspace(browser,{stream:true})
  const node=state.network.nodes[0]
  responses[path+'/samples'].samples=Array.from({length:16},(_,i)=>({
    node_id:node.id,minute:Math.floor(now/60)-15+i,tx:i*1024,rx:i*2048,counter_epoch:'current',
  }))
  const cdp=await page.context().newCDPSession(page)
  try{
    const result=[]
    for(let i=0;i<4;i++){
      await go('connections&section=topology&focus='+node.id)
      await page.locator('.ln-inspector canvas').first().waitFor()
      await expect(page.locator('.react-flow__node-networkNode')).toHaveCount(8)
      const canvas=await page.locator('canvas').count()
      await go('activity')
      await page.getByRole('table',{name:'事件记录'}).waitFor()
      await paint(page)
      assert.equal(await page.locator('.react-flow, canvas').count(),0)
      await cdp.send('HeapProfiler.collectGarbage')
      const {jsEventListeners}=await cdp.send('Memory.getDOMCounters')
      const {usedSize}=await cdp.send('Runtime.getHeapUsage')
      result.push({canvas,remaining:0,listeners:jsEventListeners,heap_kib:Math.round(usedSize/1024)})
    }
    console.log('FE release '+JSON.stringify(result))
  }finally{await cdp.detach();await cleanup()}
})
