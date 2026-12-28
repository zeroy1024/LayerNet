import assert from 'node:assert/strict'

export async function matrixChecks(context,origin,network,step) {
  const {expect}=await import('playwright/test')
  const page=await context.newPage()
  page.setDefaultTimeout(9000)
  const errors=[]
  page.on('pageerror',()=>errors.push('矩阵脚本异常'))
  const channel=(peer_id,latency_ms,protocol='tcp',loss_rate=0)=>({
    peer_id,latency_ms,protocol,loss_rate,hole_punched:false,tx_bytes:10,rx_bytes:20,
    tx_bytes_per_sec:null,rx_bytes_per_sec:null,
  })
  // Different reporting directions, including both unmeasured and zero RTT.
  const peers=[[channel(2,0)],[channel(1,null),channel(1,17,'udp',.08),channel(1,4.25)],[channel(1,null)]]
  const telemetry={nodes:network.nodes.map((node,i)=>({
    id:node.id,revision:node.revision,online:true,updated_at:Math.floor(Date.now()/1000),
    stats:{peer_id:i+1,tx_bytes:10,rx_bytes:20,peers:peers[i]??[],routes:[]},
  }))}
  const matrix=page.getByRole('table',{name:'链路矩阵'})
  const button=name=>page.getByRole('button',{name,exact:true})
  const cell=(a,b)=>matrix.getByRole('button',{name:network.nodes[a].name+' 至 '+network.nodes[b].name,exact:true})
  const multi=cell(1,0)
  const badge='[data-slot=badge]'
  try {
    await page.route(origin+'/api/v1/networks/'+network.id+'/telemetry',r=>r.request().method()==='GET'
      ?r.fulfill({json:telemetry}):r.fallback())
    for(const mobile of [false,true]){
      step((mobile?'移动端深色':'桌面浅色')+'矩阵最低延迟、通道数和路径详情')
      if(mobile){
        await page.setViewportSize({width:320,height:640})
        await page.emulateMedia({colorScheme:'dark'})
      }
      await page.goto(origin+'/#/?view=connections&section=matrix&network='+network.id)
      await page.locator(mobile?'html.dark':'html:not(.dark)').waitFor()
      await expect(multi.locator(badge)).toHaveText('3')
      await expect(multi).toHaveText(/^3\s*4\.25 ms$/)
      await expect(cell(0,1)).toHaveText('0 ms')
      await expect(cell(0,1).locator(badge)).toHaveCount(0)
      await expect(cell(2,0)).toHaveText('—')
      assert.ok(await multi.evaluate((el,selector)=>{
        const box=el.getBoundingClientRect(),tag=el.querySelector(selector).getBoundingClientRect()
        return tag.width>0 && tag.left>box.left+box.width/2 && tag.top<box.top+box.height/2 &&
          tag.right<=box.right+1 && document.documentElement.scrollWidth<=innerWidth
      },badge),'矩阵角标位置或页面宽度异常')
      if(!mobile){
        await button('丢包').click()
        await expect(multi).toHaveText(/^3\s*8%$/)
        await button('协议').click()
        await expect(multi).toHaveText(/^3\s*TCP\s*\/\s*UDP$/)
        await button('延迟').click()
        await multi.hover()
        const tip=page.locator('[data-slot=tooltip-content]').filter({hasText:network.nodes[1].name})
        await expect(tip).toContainText(/TCP.*—.*UDP.*17 ms.*TCP.*4\.25 ms/s)
      }
      await multi.click()
      await page.getByRole('tab',{name:'路径分析',selected:true}).waitFor()
      const details=page.getByRole('table',{name:'双向通道'})
      await expect(details.locator('[data-label=通道延迟]')).toHaveText(['—','17 ms','4.25 ms','0 ms'])
    }
    assert.deepEqual(errors,[])
    console.log('✓ 矩阵最低延迟、零值和未测、通道角标、悬浮及双向路径详情')
  } finally {
    await page.close()
  }
}
