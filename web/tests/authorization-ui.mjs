import assert from 'node:assert/strict'

// Pure UI contract. Only the synthetic member can be revoked or reissued here.
export async function authorizationChecks(context,origin,network,step) {
  const {expect}=await import('playwright/test')
  const page=await context.newPage()
  const errors=[]
  page.setDefaultTimeout(8000)
  page.on('pageerror',e=>errors.push(e.message))
  const net=structuredClone(network)
  const node=net.nodes[0]
  net.nodes=[node]
  const base='/api/v1/networks/'+net.id
  const member=base+'/nodes/'+node.id
  const policy={defaults:{latency_first:false,magic_dns:false,udp_punch:true,tcp_punch:true,relay:false},
    overrides:{},network_options:{secure_mode:true},peers:[],services:[],routes:[],vpn:[],
    firewall:{default_action:'allow',rules:[]}}
  const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true})
  const item=name=>page.getByRole('menuitem',{name:name+' '+node.name,exact:true})
  const panel=page.getByRole('alertdialog')
  const checkWidth=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1 &&
    [...document.querySelectorAll('[data-slot=alert-dialog-content]')].every(el=>el.scrollWidth<=el.clientWidth+1)))
  const writes=[]
  let fail=false
  await page.route(origin+'/api/v1/**',async route=>{
    const req=route.request(),path=new URL(req.url()).pathname
    const json=data=>route.fulfill({json:data})
    if (req.method()==='GET') {
      if (path==='/api/v1/networks') return json({mode:'managed',networks:[net],management_addr:'127.0.0.1:22020'})
      if (path===base+'/policy') return json(policy)
      if (path===base+'/telemetry') return json({nodes:[]})
      if (path==='/api/v1/status') return json({et:'2.7.2'})
      return route.fallback()
    }
    if (req.method()==='POST' && [member+'/revoke',member+'/rotate'].includes(path)) {
      writes.push(path)
      assert.deepEqual(req.postDataJSON(),{revision:net.revision})
      if (fail) return route.fulfill({status:409,json:{error:'授权变更未完成'}})
      net.revision++
      node.revision++
      const revoke=path.endsWith('/revoke')
      Object.assign(node,{revoked:revoke,online:false,state:revoke?'offline':'waiting',applied_revision:null})
      return revoke?route.fulfill({status:204}):json({node,management_url:'mock-address'})
    }
    errors.push(req.method()+' '+path)
    return route.abort()
  })
  try {
    for (const mobile of [false,true]) {
      step((mobile?'移动端深色':'桌面浅色')+' 撤销在线节点、重新授权')
      Object.assign(node,{online:true,observing:false,revoked:false,state:'applied',applied_revision:node.revision})
      if (mobile) {
        policy.network_options.credentials={[node.id]:{expiry_unix:2000000000,allow_relay:false,reusable:true}}
        await page.setViewportSize({width:320,height:640})
        await page.emulateMedia({colorScheme:'dark'})
      }
      await page.goto(origin+'/#/?view=nodes&network='+net.id)
      await page.reload()
      const table=page.getByRole('table',{name:'网络内节点'})
      const menu=button('节点操作 '+node.name)
      await table.getByText('在线',{exact:true}).waitFor()
      await menu.click()
      await expect(item('轮换管理凭据')).toBeDisabled()
      await expect(item('轮换管理凭据')).toHaveAttribute('data-variant','destructive')
      await expect(item('删除节点')).toBeDisabled()
      await expect(item('撤销授权')).toHaveAttribute('data-variant','destructive')
      await item('撤销授权').click()
      await panel.getByText(/P2P 直连或 DERP/).waitFor()
      if (mobile) await panel.getByText(/正式节点也将同步凭证变更/).waitFor()
      await checkWidth()
      await button('取消',panel).click()
      await expect(panel).toHaveCount(0)
      assert.equal(writes.length,0)
      await menu.click()
      await item('撤销授权').click()
      fail=true
      await button('撤销授权',panel).click()
      await panel.getByText('授权变更未完成').waitFor()
      fail=false
      await button('撤销授权',panel).click()
      await table.getByText('已撤销授权',{exact:true}).waitFor()
      await expect(panel).toHaveCount(0)
      await menu.click()
      await expect(item('撤销授权')).toHaveCount(0)
      await expect(item('重新授权')).toHaveAttribute('data-variant','default')
      await item('重新授权').click()
      await panel.getByText(/节点身份密钥将更新/).waitFor()
      await checkWidth()
      await expect(button('确认重新授权',panel)).toHaveAttribute('data-variant','default')
      await button('确认重新授权',panel).click()
      const dialog=page.getByRole('dialog')
      await dialog.getByRole('checkbox',{name:'我已保存管理地址'}).check()
      await button('完成',dialog).click()
      await table.getByText('待接入',{exact:true}).waitFor()
      assert.deepEqual(writes.splice(0),[member+'/revoke',member+'/revoke',member+'/rotate'])
    }
    assert.deepEqual(errors,[])
    console.log('✓ 在线节点撤销确认、错误处理、撤销状态与重新授权在桌面和移动端通过')
  } finally { await page.close() }
}
