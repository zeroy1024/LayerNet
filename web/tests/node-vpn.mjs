import assert from 'node:assert/strict'
import {isDeepStrictEqual} from 'node:util'
import sample from '../src/example.json' with {type:'json'}

// Invoked by boundaries.mjs. A second window publishes the shared networks
// while this window has unsaved changes to the new node's WireGuard listener.
export async function nodeVpn(context,origin) {
  const {expect}=await import('playwright/test')
  const page=await context.newPage()
  page.setDefaultTimeout(10000)
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  const nodes=sample.nodes.slice(0,2).map(n=>({...n,revision:1,applied_revision:1,online:true,
    state:'applied',observing:false,revoked:false,effective_mtu:1380}))
  const net={id:'node-vpn',name:sample.name,cidr:sample.cidr,mtu:sample.mtu,revision:1,nodes}
  const other={id:crypto.randomUUID(),name:'独立节点',node_id:nodes[1].id,listen_port:51820,enabled:true,clients:[]}
  const overrides={[nodes[0].id]:{advanced:{socks5_port:0,enable_exit_node:false,exit_nodes:[]}}}
  let policy={...sample.policy,overrides,routes:[],network_options:{secure_mode:true},vpn:[other]}
  let preview,hold
  let saves=0
  const base='/api/v1/networks/'+net.id
  await page.route(origin+'/api/v1/**',async route=>{
    const req=route.request(),path=new URL(req.url()).pathname
    const json=data=>route.fulfill({json:data})
    if (req.method()==='GET') {
      if (path==='/api/v1/session' || path==='/api/v1/stream') return route.fallback()
      if (path==='/api/v1/networks') return json({mode:'managed',networks:[net],management_addr:'127.0.0.1:1'})
      if (path===base+'/telemetry') return json({nodes:[]})
      if (path===base+'/policy') {
        if (hold) await hold.promise
        return json(policy)
      }
    }
    if (req.method()==='POST' && path===base+'/preview') {
      preview=req.postDataJSON()
      return json({affected:[nodes[0].id],impacts:{},warnings:[]})
    }
    if (req.method()==='PUT' && path===base+'/policy') {
      const body=req.postDataJSON()
      if (body.revision!==net.revision || !isDeepStrictEqual(body,preview)) {
        errors.push('预览与发布内容或版本不一致')
        return route.fulfill({status:409,json:{error:errors.at(-1)}})
      }
      preview=undefined
      net.revision++
      saves++
      policy=body.policy
      return json(policy)
    }
    errors.push(req.method()+' '+path)
    return route.abort()
  })
  const region=page.getByRole('region',{name:'关联资源'})
  const gatewayTable=page.getByRole('table',{name:'VPN 接入网关'})
  const node=nodes[0].name
  const gatewayRow=gatewayTable.getByRole('row').filter({hasText:node})
  const detail=page.getByRole('region',{name:'节点详情'})
  const sheet=page.locator('[data-slot=sheet-content]')
  const button=(name,scope=region)=>scope.getByRole('button',{name,exact:true})
  const field=name=>sheet.getByLabel(name,{exact:true})
  const review=button('预览变更',sheet)
  const confirm=async ()=>{
    const before=saves
    await button('确认发布',sheet).click()
    await sheet.waitFor({state:'hidden'})
    assert.equal(saves,before+1)
  }
  try {
    await page.goto(origin+'/#/?network='+net.id+'&view=network&section=security')
    const identities=page.getByRole('table',{name:'节点接入身份'})
    await button('查看节点 '+node,identities).click()
    await expect(button('节点身份',detail)).toBeVisible()
    await expect(detail).toContainText('节点配置继承网络默认值')
    await expect(region).toHaveCount(0)
    await expect(detail.getByRole('heading',{name:'关联资源'})).toHaveCount(0)
    await button('节点身份',detail).click()
    const limited=sheet.getByRole('checkbox',{name:'使用限时凭证'})
    await limited.click()
    await expect(review).toBeEnabled()
    hold=Promise.withResolvers()
    net.revision++
    await sheet.getByText(/网络版本已更新/).waitFor()
    hold.resolve()
    await sheet.getByText(/正在读取节点配置/).waitFor({state:'hidden'})
    await expect(limited).toBeChecked()
    await expect(review).toBeDisabled()
    await button('取消',sheet).click()
    await sheet.waitFor({state:'hidden'})
    await button('节点操作 '+node,detail).click()
    await expect(page.getByRole('menu')).toBeVisible()
    await expect(page.getByRole('menuitem',{name:'VPN 接入网关'})).toHaveCount(0)
    await page.keyboard.press('Escape')
    await page.goto(origin+'/#/?network='+net.id+'&view=vpn&section=gateways')
    await button('新增接入网关',page).click()
    await expect(field('网关名称')).toHaveValue(nodes[0].name)
    await expect(field('UDP 监听端口')).toHaveValue('51820')
    await expect(sheet.getByRole('checkbox',{name:'启用接入网关'})).toBeChecked()
    for (const port of ['0','65536','5.5']) {
      await field('UDP 监听端口').fill(port)
      await expect(review).toBeDisabled()
    }
    await field('UDP 监听端口').fill('51821')
    for (const address of ['gateway.invalid','gateway.invalid:0','gateway.invalid:65536','0.0.0.0:51821']) {
      await field('外部接入地址（可选）').fill(address)
      await expect(review).toBeDisabled()
    }
    assert.equal(preview,undefined)
    const endpoint='gateway.invalid:51821'
    await field('外部接入地址（可选）').fill(endpoint)
    await review.click()
    await sheet.getByText('运行配置变化').waitFor()
    await confirm()
    const portal=policy.vpn.find(p=>p.node_id===nodes[0].id)
    assert.ok(portal?.id)
    assert.deepEqual(policy.vpn,[other,{id:portal.id,node_id:nodes[0].id,name:nodes[0].name,
      listen_port:51821,endpoint,enabled:true,clients:[]}])
    await page.reload()
    await gatewayRow.getByRole('button',{name:new RegExp('^'+node)}).click()
    const gateway=button(node+' VPN 接入网关 1')
    await expect(gateway).toBeInViewport()
    await expect(gateway).toContainText(node+' · 已启用')
    await expect(region).not.toContainText('51821')
    await expect(region.getByRole('button')).toHaveCount(1)
    await gateway.click()
    await expect(gatewayRow).toHaveAttribute('data-result','true')
    await button('编辑网关 '+node,gatewayRow).click()
    await field('网关名称').fill('本地草稿')
    const rename=button('保存修改',sheet)
    await expect(rename).toBeEnabled()
    const shared={...portal,name:'共享入口',clients:[
      {id:crypto.randomUUID(),name:'直属设备',ip:'10.42.0.30',enabled:true},
    ]}
    const twins=[1,2].map(i=>({
      id:crypto.randomUUID(),name:'移动办公',cidr:'10.1.'+i+'.0/24',enabled:true,portal_ids:[shared.id],
      clients:[{id:crypto.randomUUID(),name:'手机',ip:'10.1.'+i+'.1',enabled:true,portal_id:shared.id}],
    }))
    const groups=[...twins,{id:crypto.randomUUID(),name:'无关网络',cidr:'10.1.3.0/24',
      enabled:true,portal_ids:[other.id],clients:[]}]
    hold=Promise.withResolvers()
    policy={...policy,vpn:[other,shared],vpn_networks:groups}
    net.revision++
    await sheet.getByText(/网络版本已更新/).waitFor()
    await expect(field('网关名称')).toHaveValue('本地草稿')
    await expect(rename).toBeDisabled()
    hold.resolve()
    await expect(sheet).toContainText(twins[0].cidr)
    await expect(field('网关名称')).toHaveValue('本地草稿')
    await expect(rename).toBeDisabled()
    await button('取消',sheet).click()
    await sheet.waitFor({state:'hidden'})
    assert.equal(saves,1)
    assert.equal(preview,undefined)
    await expect(gatewayRow).toContainText('共享入口')
    const confirmation=page.locator('[data-slot=dialog-content]')
    for (const enabled of [false,true]) {
      await expect(button('删除网关 '+node,gatewayRow)).toBeDisabled()
      const action=(enabled?'启用':'停用')+'接入网关'
      const toggle=gatewayRow.getByRole('switch',{name:'网关开关 '+node,exact:true})
      await expect(toggle).toBeChecked({checked:!enabled})
      await toggle.click()
      await expect(button(action,confirmation)).toBeEnabled()
      const body=confirmation.locator('.body-fields')
      for (const g of twins) await expect(body).toContainText(g.cidr)
      await expect(body.locator('dl > div').filter({hasText:'主网直连设备'}).locator('dd')).toHaveText('1 台')
      await expect(body).not.toContainText('无关网络')
      const expected={...policy,vpn:[other,{...shared,enabled}]}
      assert.deepEqual(preview.policy,expected)
      const before=saves
      await button(action,confirmation).click()
      await confirmation.waitFor({state:'hidden'})
      assert.equal(saves,before+1)
      await expect(gatewayRow.getByText(enabled?'已启用':'已停用',{exact:true})).toBeVisible()
      assert.deepEqual(policy,expected)
    }
    await gatewayRow.getByRole('button',{name:new RegExp('^'+node)}).click()
    await expect(gateway).toContainText('共享入口 · 已启用')
    await expect(region.getByRole('button')).toHaveCount(3)
    await button(node+' 主网直连设备 1').click()
    await expect(page.getByRole('table',{name:'VPN 设备'})).toContainText('直属设备')
    await page.goBack()
    for (const g of twins) {
      await button(node+' VPN 网络 2').click()
      await expect(page.getByRole('menuitem')).toHaveCount(2)
      await page.getByRole('menuitem',{name:g.name+' · '+g.cidr,exact:true}).click()
      await page.getByRole('heading',{name:/^接入设备/}).waitFor()
      await expect(page.getByRole('table',{name:'关联接入网关'})).toHaveCount(0)
      const query=new URLSearchParams(new URL(page.url()).hash.split('?')[1])
      assert.equal(query.get('vpn_network'),g.id)
      assert.equal(query.get('focus'),shared.id)
      await expect(page.getByText(g.cidr,{exact:true})).toBeVisible()
      await page.goBack()
      await expect(region).toBeVisible()
    }
    assert.equal(saves,3)
    assert.deepEqual(errors,[])
    console.log('✓ 无关入口隐藏、网关统一创建与校验、旧草稿保护、共享启停和删除限制、同名网络定位')
  } finally {
    hold?.resolve()
    await page.close()
  }
}
