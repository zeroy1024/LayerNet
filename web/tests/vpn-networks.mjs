import assert from 'node:assert/strict'
import {join} from 'node:path'
import sample from '../src/example.json' with {type:'json'}
import {choice,choose} from './choices.mjs'

// Run from boundaries.mjs with an isolated development server. Enforce the
// preview/save contract and select the current gateway in the mock profile.
export async function vpnNetworks(context,origin,shots) {
  const {expect}=await import('playwright/test')
  const page=await context.newPage()
  page.setDefaultTimeout(10000)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  // Chrome reports observer loops as window errors without a JS exception.
  await page.exposeFunction('reportLayoutError',message=>errors.push(message))
  await page.addInitScript(()=>window.addEventListener('error',e=>{
    if (e.message?.startsWith('ResizeObserver')) window.reportLayoutError(e.message)
  }))
  const nodes=sample.nodes.slice(0,2).map(n=>({...n,revision:1,applied_revision:1,online:true,
    state:'applied',observing:false,revoked:false,effective_mtu:1380}))
  const net={...sample,id:'vpn-test',revision:1,nodes}
  delete net.policy
  const legacy={id:crypto.randomUUID(),name:'直属',ip:'10.42.0.60',enabled:true}
  const gateways=nodes.map((n,i)=>({id:crypto.randomUUID(),node_id:n.id,name:'入口'+(i+1),
    listen_port:51820,endpoint:'gateway'+(i+1)+'.invalid:51820',enabled:true,clients:i?[]:[legacy]}))
  let policy={...sample.policy,overrides:{},vpn:gateways,routes:[],network_options:{secure_mode:true}}
  let preview,imported
  let exports=0
  const base='/api/v1/networks/'+net.id
  await page.route(origin+'/api/v1/**',async route=>{
    const req=route.request(),path=new URL(req.url()).pathname
    const json=data=>route.fulfill({json:data})
    if (req.method()==='GET') {
      if(path==='/api/v1/networks') return json({mode:'managed',networks:[net],management_addr:'127.0.0.1:1'})
      if(path===base+'/policy') return json(policy)
      if(path===base+'/telemetry') return json({nodes:policy.vpn.map((p,i)=>{
        const clients=(policy.vpn_networks??[]).flatMap(g=>g.clients).filter(c=>c.portal_id===p.id)
        const vpn=Object.fromEntries([...p.clients,...clients].map(c=>[c.id,{ip:c.ip,state:'online'}]))
        return {id:p.node_id,revision:nodes.find(n=>n.id===p.node_id).revision,online:true,updated_at:Math.floor(Date.now()/1000),
          stats:{peer_id:i+1,rx_bytes:0,tx_bytes:0,peers:[],routes:[],vpn}}
      })})
      if(path==='/api/v1/session' || path==='/api/v1/stream') return route.fallback()
    }
    if (req.method()==='POST' && path===base+'/preview') {
      preview=req.postDataJSON()
      return json({affected:nodes.map(n=>n.id),impacts:{},warnings:[]})
    }
    if (req.method()==='POST' && path==='/api/v1/import/preview') {
      imported=req.postDataJSON()
      return json({affected:[],impacts:{},warnings:[]})
    }
    if (req.method()==='PUT' && path===base+'/policy') {
      const body=req.postDataJSON()
      if (body.revision!==net.revision || JSON.stringify(body)!==JSON.stringify(preview)) errors.push('预览和发布不一致')
      preview=undefined
      net.revision++
      policy=body.policy
      return json(policy)
    }
    const client=policy.vpn_networks?.[0]?.clients[0]
    if (client && req.method()==='POST' && path===base+'/vpn/'+client.id+'/profile') {
      exports++
      const entry=policy.vpn.find(p=>p.id===client.portal_id)
      return json({config:'Endpoint = '+entry.endpoint+'\nAddress = '+client.ip+'/32'})
    }
    errors.push(req.method()+' '+path)
    return route.abort()
  })
  const dialog=page.locator('[data-slot=dialog-content], [data-slot=sheet-content]')
  const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true})
  const input=name=>dialog.getByRole('textbox',{name,exact:true})
  const table=name=>page.getByRole('table',{name,exact:true})
  const tab=(name,selected)=>page.getByRole('tab',{name,exact:true,selected})
  const cancel=async ()=>{
    await button('取消',dialog).click()
    await dialog.waitFor({state:'hidden'})
  }
  const confirm=async ()=>{
    const revision=net.revision
    await dialog.getByText('运行配置变化').waitFor()
    await button('确认发布',dialog).click()
    await dialog.waitFor({state:'hidden'})
    assert.equal(net.revision,revision+1,'应只提交一次完整策略')
  }
  const fits=async ()=>{
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1 &&
      Array.from(document.querySelectorAll('main [data-slot=table-container]')).every(el=>el.scrollWidth<=el.clientWidth+1)),
      page.viewportSize().width+'px 页面横向溢出 '+page.url())
  }
  const capture=async name=>{
    if (!shots) return
    await expect(page.getByRole('dialog')).toHaveCount(0)
    // On mobile the bottom navigation is fixed. Fit the full page into
    // the viewport for this capture, then restore the tested screen size.
    const viewport=page.viewportSize()
    const height=await page.locator('#page-viewport').evaluate(el=>el.scrollHeight)
    if (height>viewport.height) await page.setViewportSize({...viewport,height})
    await page.mouse.move(0,0)
    await page.screenshot({path:join(shots,'vpn-'+name+'-'+viewport.width+'.png'),animations:'disabled'})
    if (height>viewport.height) await page.setViewportSize(viewport)
  }
  const query=()=>new URLSearchParams(new URL(page.url()).hash.split('?')[1])
  const detail=async group=>{
    await expect(button('编辑 VPN 网络')).toBeVisible()
    await expect(page.getByRole('main').getByRole('heading',{name:/^关联接入网关 \d+$/})).toBeVisible()
    assert.equal(query().get('view'),'vpn')
    assert.equal(query().get('network'),net.id)
    assert.equal(query().get('vpn_network'),group.id)
    assert.equal(query().get('section'),null)
    assert.ok(!query().has('portal'))
    await expect(button('返回 VPN 网络')).toBeVisible()
    await expect(table('VPN 网络')).toHaveCount(0)
    await fits()
  }
  const list=async ()=>{
    await button('返回 VPN 网络').click()
    await expect(table('VPN 网络')).toBeVisible()
    for (const key of ['portal','vpn_network','section']) assert.ok(!query().has(key),key+' 未清除')
    await expect(table('VPN 入口')).toHaveCount(0)
    await expect(table('关联接入网关')).toHaveCount(0)
    await expect(table('VPN 设备')).toHaveCount(0)
    await fits()
  }
  const save=async ()=>{
    const revision=net.revision
    await button('保存并应用',dialog).click()
    await dialog.waitFor({state:'hidden'})
    assert.equal(net.revision,revision+1,'应只提交一次完整策略')
  }
  const attach=async (group,index)=>{
    const previous=policy.vpn_networks.find(n=>n.id===group.id)
    await button('关联接入网关').click()
    const pick=choice(dialog,'选择接入网关')
    await pick.click()
    const options=page.getByRole('listbox').getByRole('option')
    await expect(options).toHaveCount(gateways.length-previous.portal_ids.length)
    await options.filter({hasText:nodes[index].name}).click()
    await expect(pick).toContainText(nodes[index].name)
    await expect(dialog).toContainText(gateways[index].endpoint)
    await expect(dialog.locator('input:not(:disabled):not([readonly]):visible')).toHaveCount(0)
    await save()
    const updated=policy.vpn_networks.find(n=>n.id===group.id)
    assert.deepEqual(updated,{...previous,portal_ids:[...previous.portal_ids,gateways[index].id]})
    assert.deepEqual(policy.vpn,gateways,'复用入口不得修改底层配置或直属设备')
    await expect(table('关联接入网关')).toContainText(nodes[index].name)
    await fits()
  }
  const profile=async number=>{
    await button('配置文件').click()
    await button('获取配置',dialog).click()
    await button('查看配置',dialog).click()
    await expect(dialog.locator('pre')).toContainText('gateway'+number+'.invalid:51820')
    await expect(dialog.locator('pre')).toContainText('10.89.0.1/32')
    const [download]=await Promise.all([page.waitForEvent('download'),button('下载 .conf',dialog).click()])
    assert.equal(download.suggestedFilename(),'手机.conf')
    await button('关闭',dialog.locator('[data-slot=dialog-footer]')).click()
    await dialog.waitFor({state:'hidden'})
  }
  const go=view=>page.goto(origin+'/#/?network='+net.id+'&view='+view)
  try {
    await go('vpn')
    await expect(button('新建 VPN 网络')).toBeVisible()
    await expect(button('新建入口')).toHaveCount(0)
    await expect(table('VPN 入口')).toHaveCount(0)
    await button('新建 VPN 网络').click()
    await expect(dialog.getByRole('checkbox',{name:/关联/})).toHaveCount(0)
    await expect(choice(dialog,'选择接入网关')).toHaveCount(0)
    await input('VPN 网络名称').fill('出差')
    await input('VPN 网段').fill('10.42.0.0/24')
    await expect(button('保存并应用',dialog)).toBeDisabled()
    await dialog.getByText(/与现有网段 .* 重叠/).waitFor()
    await input('VPN 网段').fill('10.89.0.0/30')
    await expect(dialog.getByText('2 个可用地址')).toBeVisible()
    await expect(dialog.locator('[data-slot=field-description]:visible')).toHaveCount(0)
    for (const [label,rule] of [['VPN 网段','/16 至 /30'],['默认设备路由（AllowedIPs）','逗号或换行']]) {
      const hint=dialog.getByLabel(label+'说明',{exact:true})
      const tip=page.locator('[data-slot=tooltip-content]').filter({hasText:rule})
      await expect(dialog.getByText(rule)).toBeHidden()
      await expect(input(label)).toHaveAccessibleDescription(new RegExp(rule))
      await hint.hover()
      await expect(tip).toBeVisible()
      await hint.click()
      await expect(tip).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(tip).toBeHidden()
    }
    await input('默认设备路由（AllowedIPs）').fill('10.42.0.0/24')
    await save()
    const travel=policy.vpn_networks[0]
    assert.deepEqual(travel.portal_ids,[])
    assert.deepEqual(travel.clients,[])
    assert.deepEqual(travel.allowed_ips,['10.42.0.0/24'])
    await button('出差',table('VPN 网络')).click()
    await detail(travel)
    await attach(travel,0)
    await attach(travel,1)
    await expect(table('关联接入网关').locator('tbody tr')).toHaveCount(2)
    await expect(button('关联接入网关')).toHaveCount(0)
    await list()
    await page.goBack()
    await detail(travel)
    await page.goForward()
    await expect(table('VPN 网络')).toBeVisible()
    await button('出差',table('VPN 网络')).click()
    await detail(travel)
    await page.reload()
    await detail(travel)
    await button('编辑 VPN 网络').click()
    await expect(input('默认设备路由（AllowedIPs）')).toHaveValue('10.42.0.0/24')
    await expect(dialog.getByRole('checkbox',{name:/关联/})).toHaveCount(0)
    await input('默认设备路由（AllowedIPs）').fill('10.15.0.0/24')
    await expect(button('保存并应用',dialog)).toBeDisabled()
    await cancel()
    await detail(travel)
    await button('添加设备').click()
    await input('设备名称').fill('手机')
    await expect(input('虚拟 IPv4')).toHaveValue('10.89.0.1')
    await expect(choice(dialog,'接入网关')).toContainText('入口1')
    await save()
    const row=table('VPN 设备').getByRole('row').filter({hasText:'手机'})
    await expect(row).toContainText('10.42.0.0/24')
    const removeNetwork=button('删除 VPN 网络')
    await expect(removeNetwork).toHaveAttribute('data-variant','destructive')
    const dangerColor=await removeNetwork.evaluate(el=>getComputedStyle(el).color)
    const removeDevice=button('删除 手机',row)
    await expect(removeDevice).toHaveCSS('color',dangerColor)
    await removeDevice.hover()
    await expect(removeDevice).toHaveCSS('color',dangerColor)
    await expect(button('编辑 手机',row)).not.toHaveCSS('color',dangerColor)
    const saved=policy.vpn_networks[0].clients[0]
    assert.equal(saved.portal_id,gateways[0].id)
    await button('编辑 VPN 网络').click()
    const warning=dialog.getByRole('status').filter({hasText:'重新下载并导入'})
    await expect(warning).toHaveCount(0)
    await input('VPN 网络名称').fill('仅重命名')
    await expect(warning).toHaveCount(0)
    await input('默认设备路由（AllowedIPs）').fill('10.42.0.31/32')
    await expect(warning).toBeVisible()
    await input('默认设备路由（AllowedIPs）').fill('10.42.0.0/24')
    await expect(warning).toHaveCount(0)
    await cancel()
    await profile(1)
    await choose(row,'切换入口 手机','入口2 · '+nodes[1].name)
    await dialog.getByText(/新旧网关都同步/).first().waitFor()
    await confirm()
    await expect(choice(row,'切换入口 手机')).toContainText('入口2')
    assert.deepEqual(policy.vpn_networks[0].clients,[{...saved,portal_id:gateways[1].id}])
    assert.deepEqual(policy.vpn,gateways)
    await profile(2)
    assert.equal(exports,2)
    await button('添加设备').click()
    await input('设备名称').fill('备用')
    await expect(input('虚拟 IPv4')).toHaveValue('10.89.0.2')
    await expect(button('保存并应用',dialog)).toBeEnabled()
    await input('虚拟 IPv4').fill('10.89.0.1')
    await expect(button('保存并应用',dialog)).toBeDisabled()
    await cancel()
    for (const width of [1280,768,360]) {
      await page.setViewportSize({width,height:width===1280?800:720})
      await page.reload()
      await detail(travel)
      await expect(choice(row,'切换入口 手机')).toContainText('入口2')
      await expect(row).toContainText('在线')
      if (width!==768) await capture('devices')
      await list()
      const line=table('VPN 网络').getByRole('row').filter({hasText:'出差'})
      await expect(line.getByText('1 / 1',{exact:true})).toBeVisible()
      await expect(line.getByText('2 个',{exact:true})).toBeVisible()
      await expect(line.getByRole('button')).toHaveCount(2)
      await button('出差',line).click()
      await detail(travel)
      await expect(button('解除关联 '+nodes[1].name)).toBeDisabled()
      await expect(button('解除关联 '+nodes[0].name)).toBeEnabled()
    }
    await list()
    await button('新建 VPN 网络').click()
    await input('VPN 网络名称').fill('居家')
    await input('VPN 网段').fill('10.89.1.0/24')
    await save()
    const home=policy.vpn_networks[1]
    await button('居家',table('VPN 网络')).click()
    await detail(home)
    await attach(home,1)
    assert.deepEqual(policy.vpn_networks.map(g=>g.portal_ids),[gateways.map(p=>p.id),[gateways[1].id]])
    await button('管理网关 '+nodes[1].name).click()
    const gateway=table('VPN 接入网关').getByRole('row').filter({hasText:nodes[1].name})
    await expect(gateway).toHaveAttribute('data-result','true')
    await expect(button('删除网关 '+nodes[1].name,gateway)).toBeDisabled()
    await gateway.getByRole('button',{name:new RegExp('^'+nodes[1].name)}).click()
    const resources=page.getByRole('region',{name:'关联资源'})
    await expect(resources).toBeVisible()
    assert.equal(query().get('view'),'nodes')
    assert.equal(query().get('detail'),nodes[1].id)
    assert.equal(query().get('section'),'vpn')
    await expect(button(nodes[1].name+' VPN 接入网关 1',resources)).toBeInViewport()
    await expect(button(nodes[1].name+' VPN 网络 2',resources)).toContainText('出差、居家')
    await page.goBack()
    await expect(gateway).toBeVisible()
    await page.goBack()
    await detail(home)
    // Only the first network has a device on this shared gateway.
    const unchanged=policy.vpn_networks[0]
    const detach=button('解除关联 '+nodes[1].name)
    await expect(detach).toHaveCSS('color',dangerColor)
    await detach.click()
    await expect(button('确认发布',dialog)).toHaveCSS('color',dangerColor)
    await expect(button('取消',dialog)).not.toHaveCSS('color',dangerColor)
    await confirm()
    assert.deepEqual(policy.vpn_networks,[unchanged,home])
    assert.deepEqual(policy.vpn,gateways)
    await list()
    await expect(table('VPN 网络').getByRole('row').filter({hasText:'居家'}).getByText('0 个',{exact:true})).toBeVisible()
    await capture('networks')
    await page.setViewportSize({width:1280,height:800})
    await fits()
    await capture('networks')
    await page.getByLabel('搜索 VPN 网络',{exact:true}).fill('手机')
    await expect(button('居家',table('VPN 网络'))).toHaveCount(0)
    await expect(button('出差',table('VPN 网络'))).toBeVisible()
    await button('清空网络搜索').click()
    await expect(button('居家',table('VPN 网络'))).toBeVisible()
    await button('出差',table('VPN 网络')).click()
    await expect(choice(row,'切换入口 手机')).toContainText('入口2')
    await profile(2)
    for (const path of ['missing&section=nodes',travel.id+'&portal='+gateways[0].id]) {
      await go('vpn&vpn_network='+path)
      await page.getByText(/找不到这个 VPN 网络/).waitFor()
      await expect(button('关联接入网关')).toHaveCount(0)
      await expect(table('VPN 设备')).toHaveCount(0)
      await list()
    }
    await go('vpn&portal='+gateways[0].id)
    await expect(table('VPN 设备')).toContainText('直属')
    await expect(table('VPN 设备')).not.toContainText('手机')
    await expect(choice(page,'切换入口 直属')).toHaveCount(0)
    assert.equal(exports,3)
    await go('routes&section=manual')
    await page.getByText(/VPN 回程路由/).waitFor()
    await go('network&section=allocation')
    await page.getByRole('heading',{name:'独立 VPN 地址池',exact:true}).waitFor()
    await expect(button('使用客户端 DHCP')).toBeDisabled()
    await expect(table('地址占用')).toContainText('直属')
    await expect(table('地址占用')).not.toContainText('手机')
    await go('firewall')
    await button('添加规则').click()
    await expect(choice(dialog,'来源对象')).toHaveCount(0)
    await input('规则名称').fill('出差 SSH')
    await input('源地址').fill(travel.cidr)
    await expect(dialog.getByText('VPN 网络 · 出差',{exact:true})).toBeVisible()
    await input('源端口').fill('50000-51000')
    await input('目标地址').fill(saved.ip)
    await expect(dialog.getByText('出差 · 手机 · 经 '+nodes[1].name,{exact:true})).toBeVisible()
    await input('目标端口').fill('22')
    await save()
    const [rule]=policy.firewall.rules
    assert.deepEqual(rule.sources,[travel.cidr])
    assert.deepEqual(rule.destinations,[saved.ip])
    assert.equal(rule.source_ports,'50000-51000')
    assert.equal(rule.ports,'22')
    await tab('访问检查').click()
    await page.getByLabel('源 IP',{exact:true}).fill(saved.ip)
    await expect(page.getByText('出差 · 手机 · 经 '+nodes[1].name,{exact:true})).toBeVisible()
    await go('import')
    const draft={...sample,name:'VPN 导入',nodes:sample.nodes.slice(0,2),policy}
    const upload=payload=>page.getByLabel('选择网络草稿文件').setInputFiles({
      name:'draft.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(payload)),
    })
    const invalid=structuredClone(draft)
    delete invalid.policy.vpn_networks[0].clients[0].portal_id
    await upload(invalid)
    await page.getByText(/草稿格式或字段无效/).waitFor()
    await upload(draft)
    await page.getByText(/2 个 VPN 网络/).waitFor()
    await button('校验导入').click()
    await dialog.getByText('确认导入网络').waitFor()
    await expect(dialog.locator('dl div').filter({hasText:'VPN 设备'})).toContainText('2 / 2 启用')
    assert.deepEqual(imported.policy.vpn_networks,policy.vpn_networks)
    assert.deepEqual(imported.policy.firewall,policy.firewall)
    // Check both desktop table densities with long names and a visible delete action.
    // Disabling a device does not release its binding.
    await page.goto('about:blank')
    const longName='OfficeLaptop'.repeat(4)
    Object.assign(policy.vpn_networks[0].clients[0],{name:longName,enabled:false})
    policy.vpn[1].name='HongKong-Gateway-'.repeat(2)
    net.revision++
    await go('vpn&vpn_network='+travel.id)
    await expect(button(longName)).toBeVisible()
    for (const width of [961,1201]) {
      await page.setViewportSize({width,height:740})
      await detail(travel)
      await expect(button('删除 '+longName)).toBeInViewport({ratio:1})
    }
    await expect(button('配置文件')).toBeDisabled()
    await expect(button('解除关联 '+nodes[1].name)).toBeDisabled()
    assert.deepEqual(errors,[])
    console.log('✓ VPN 网络分层导航、浏览器历史、共享接入网关与解除关联、多尺寸、设备切换和下载、直属设备、地址池、规则与导入')
  } finally {await page.close()}
}
