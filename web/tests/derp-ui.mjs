import assert from 'node:assert/strict'

// A fresh page and in-memory policy. Neither the map request nor any
// preview/publish request from this page reaches a backend.
export async function derpChecks(context,origin,network,step) {
  const {expect}=await import('playwright/test')
  const page=await context.newPage()
  const errors=[]
  page.setDefaultTimeout(8500)
  page.on('pageerror',e=>errors.push(e.message))
  const net=structuredClone(network)
  for (const node of net.nodes) Object.assign(node,{
    online:true,observing:false,state:'applied',applied_revision:node.revision,
  })
  const first='derp://relay.example:443'
  const second='derp://hk.example:443'
  const source='https://maps.example:9443/map?v=1'
  const base='/api/v1/networks/'+net.id
  const link=origin+'/#/?view=network&section=derp&network='+net.id
  const panel=page.locator('[data-slot=sheet-content]')
  const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true})
  const master=page.getByRole('switch',{name:'DERP 中继总开关'})
  const addressSwitch=page.getByRole('switch',{name:'地址开关 '+first,exact:true})
  const single=page.locator('[data-slot=alert-dialog-content], [data-slot=dialog-content]')
  const check=name=>panel.getByRole('checkbox',{name,exact:true})
  const submit=button('预览变更',panel)
  const confirm=button('确认发布',panel)
  const cancel=async()=>{
    await button('取消',panel).click()
    await panel.waitFor({state:'hidden'})
  }
  const overflow=async()=>{
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1 &&
      [...document.querySelectorAll('.body-fields,.derp,.derp-candidates,.derp-summary')].every(el=>el.scrollWidth<=el.clientWidth+1)))
  }
  let policy,preview,commits=0
  const sources=[]
  await page.route(origin+'/api/v1/**',async route=>{
    const req=route.request(),path=new URL(req.url()).pathname
    const json=data=>route.fulfill({json:data})
    if (req.method()==='GET') {
      if(path==='/api/v1/networks')return json({mode:'managed',networks:[net],management_addr:'127.0.0.1:22020'})
      if(path===base+'/policy')return json(policy)
      if(path===base+'/telemetry')return json({nodes:[{id:net.nodes[0].id,revision:net.nodes[0].revision,updated_at:Date.now()/1000,online:true,
        stats:{derp_overlay:true,routes:[{via_derp:true}],peers:[]}}]})
      return route.fallback()
    }
    if(req.method()==='POST' && path===base+'/derp-map') {
      sources.push(req.postDataJSON().source)
      return json({skipped:2,endpoints:[
        {url:'derp://RELAY.example',enabled:true},{url:second,enabled:true,region:'香港'},
        {url:'derp://sjc.example:8443',enabled:true,region:'San Jose'},
      ]})
    }
    if(req.method()==='POST' && path===base+'/preview') {
      preview=req.postDataJSON().policy
      return json({affected:[],impacts:{},warnings:[]})
    }
    if(req.method()==='PUT' && path===base+'/policy') {
      const body=req.postDataJSON()
      if(JSON.stringify(body.policy)!==JSON.stringify(preview) || body.revision!==net.revision) errors.push('预览和发布不一致')
      policy=body.policy
      net.revision++
      commits++
      return json(policy)
    }
    errors.push(req.method()+' '+path)
    return route.abort()
  })
  try {
    for(const mobile of [false,true]) {
      step((mobile?'移动端深色':'桌面浅色')+' DERP 配置、导入与回读')
      if(mobile){
        await page.setViewportSize({width:320,height:640})
        await page.emulateMedia({colorScheme:'dark'})
      }
      const previous=commits
      policy={defaults:{latency_first:false,magic_dns:false,udp_punch:true,tcp_punch:true,relay:false},
        overrides:{},network_options:{secure_mode:true,dns:{domain:'test.lan'}},peers:[],services:[],routes:[],vpn:[],
        firewall:{default_action:'allow',rules:[]}}
      await page.goto(link)
      await page.reload()
      await expect(master).toBeDisabled()
      await button('添加中继地址').click()
      const input=panel.getByLabel('中继地址',{exact:true})
      await input.fill('https://relay.example')
      await expect(button('保存修改',panel)).toBeDisabled()
      await input.fill('derp://Relay.example/')
      await panel.getByLabel('地区（可选）').fill('香港')
      await check('同时开启 DERP 中继').click()
      await expect(submit).toBeEnabled()
      await expect(check('同时开启网络安全模式')).toHaveCount(0)
      await overflow()
      await submit.click()
      await confirm.click()
      await panel.waitFor({state:'hidden'})
      assert.equal(commits,previous+1)
      assert.deepEqual(policy.network_options,{dns:{domain:'test.lan'},secure_mode:true,
        derp:{enabled:true,endpoints:[{url:first,enabled:true,region:'香港'}]}})
      await expect(master).toBeChecked()
      await page.getByRole('tab',{name:'接入安全'}).click()
      await page.getByText(/托管网络强制启用安全模式/).waitFor()
      await expect(button('关闭安全模式')).toHaveCount(0)
      await page.getByRole('tab',{name:'组网与中继'}).click()
      await button('添加中继地址').click()
      await input.fill('derp://RELAY.EXAMPLE')
      await panel.getByText(/此地址已存在/).waitFor()
      await expect(submit).toBeDisabled()
      await cancel()
      await button('编辑 '+first).click()
      await panel.getByLabel('地区（可选）').fill('九龙')
      await submit.click()
      await confirm.click()
      await panel.waitFor({state:'hidden'})
      await page.getByText('九龙',{exact:true}).waitFor()
      await button('导入 DERP Map').click()
      const field=panel.getByLabel('DERP Map 来源',{exact:true})
      await field.fill('http://maps.example')
      await button('解析地图').click()
      await panel.getByRole('alert').waitFor()
      await field.fill(source)
      await button('解析地图').click()
      await panel.getByText(/可添加 2 个 · 重复 1 个 · 地图跳过 2 个/).waitFor()
      await expect(submit).toBeDisabled()
      assert.equal(sources.at(-1),source)
      await panel.getByLabel('筛选地图').fill('香港')
      await check('选择筛选结果').click()
      await expect(check('选择 '+second)).toBeChecked()
      await overflow()
      await submit.click()
      await expect(confirm).toBeEnabled()
      assert.deepEqual(preview.network_options.derp.endpoints.map(e=>e.url),[first,second])
      await expect(panel.getByRole('heading',{name:'新增地址（1）'})).toBeVisible()
      await expect(panel.locator('[data-slot=collapsible-trigger]')).toHaveCount(0)
      await expect(panel.getByText(second,{exact:true})).toBeVisible()
      await overflow()
      assert.equal(commits,previous+2)
      await button('返回修改').click()
      await expect(check('选择 '+second)).toBeChecked()
      await button('更换来源').click()
      await expect(submit).toBeDisabled()
      const file='{"Regions":{}}'
      await panel.getByLabel('DERP Map 文件').setInputFiles({name:'derp.json',mimeType:'application/json',buffer:Buffer.from(file)})
      await check('选择 '+second).click()
      assert.equal(sources.at(-1),file)
      await submit.click()
      await confirm.click()
      await button('删除 '+second).waitFor()
      await button('删除 '+second).click()
      await button('删除中继地址',single).click()
      await button('删除 '+second).waitFor({state:'hidden'})
      await addressSwitch.click()
      await single.locator('.body-fields').getByText(/同时关闭 DERP/).waitFor()
      await button('停用中继地址',single).click()
      await expect(master).toBeDisabled()
      assert.equal(policy.network_options.secure_mode,true)
      await addressSwitch.click()
      await button('启用中继地址',single).click()
      await single.waitFor({state:'hidden'})
      await master.click()
      await button('启用 DERP 中继',single).click()
      await expect(master).toBeChecked()
      policy.network_options.credentials={[net.nodes[1].id]:{expiry_unix:2000000000,reusable:false,allow_relay:false}}
      await page.reload()
      await button('查看下发范围与路由').click()
      await page.getByText('凭证节点 · 不下发',{exact:true}).waitFor()
      await page.getByText('1 条',{exact:true}).waitFor()
      await overflow()
      assert.equal(commits,previous+7)
    }
    assert.deepEqual(errors,[])
    console.log('✓ DERP 桌面与移动端、接入安全、导入筛选、预览发布、凭证排除、路由')
  } finally { await page.close() }
}
