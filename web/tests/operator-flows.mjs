// Keep operator workflows independent of real networks and of one another.
import {workspace,withBrowser,id} from './workspace-fixture.mjs'
import {choose,choice} from './choices.mjs'
import assert from 'node:assert/strict'
await withBrowser(async browser=>{
  async function scenario(title,run,options={}) {
    const ui=await workspace(browser,{stream:true,...options})
    const {network,policy,telemetry}=ui.state
    const [a,b,c]=network.nodes
    const emit=kind=>ui.page.evaluate(data=>window.emitUpdate(data),kind+':'+network.id)
    try {
      const expected=await run({...ui,network,policy,telemetry,a,b,c,emit})
      assert.deepEqual(ui.writes,expected??[])
      console.log('✓ '+title)
    } finally {await ui.cleanup()}
  }

  await scenario('入口变更后阻止检查旧目标，重新载入保留来源，停用后不再发起检查',async({
    policy,network,a,b,page,button,go,handlers,path,emit,expect,
  })=>{
    const [service]=policy.services
    const key=path+'/check'
    handlers.set('POST '+key,reply=>reply({revision:network.revision,action:'allow',rule_id:null,reason:'测试允许'}))
    await go('firewall&section=check&focus='+service.id)
    const field=name=>page.getByLabel(name,{exact:true})
    await expect(field('目标 IP')).toHaveValue(a.ip)
    await field('源 IP').fill(b.ip)
    await field('源端口').fill('50000')
    const old={source:b.ip,source_port:50000,destination:a.ip,port:service.bind_port,protocol:'tcp'}
    await button('检查匹配').click()
    await expect(page.getByText('测试允许')).toBeVisible()
    Object.assign(service,{protocol:'udp',bind_port:8011})
    network.revision++
    await emit('node')
    await expect(page.locator('.related-scope')).toContainText('入口已变更')
    await expect(page.getByText('测试允许')).toHaveCount(0)
    await expect(button('检查匹配')).toHaveCount(0)
    await button('载入服务入口').click()
    await expect(field('目标端口')).toHaveValue('8011')
    await expect(field('源 IP')).toHaveValue(b.ip)
    await expect(field('源端口')).toHaveValue('50000')
    await button('检查匹配').click()
    await expect(page.getByText('测试允许')).toBeVisible()
    service.enabled=false
    network.revision++
    await emit('node')
    await expect(page.locator('.related-scope')).toContainText('停用')
    await expect(button('检查匹配')).toHaveCount(0)
    return [old,{...old,port:8011,protocol:'udp'}].map(data=>({key,method:'POST',data}))
  })

  await scenario('规则开关与撤销不发布，已上报的命中计数可回读',async({page,go,telemetry,button,expect})=>{
    telemetry.summary.firewall[id(4)]={packets:73,reporting:1}
    await go('firewall')
    const row=page.getByRole('table',{name:'网络规则'}).locator('tbody tr').first()
    const enabled=row.getByRole('switch',{name:'工作站访问'})
    await expect(row.getByText('73')).toBeVisible()
    await enabled.click()
    await expect(button('预览并发布')).toBeEnabled()
    await expect(row.getByText('将停用',{exact:true})).toBeVisible()
    await expect(row.getByText('当前已启用',{exact:true})).toBeVisible()
    await expect(row.getByText('73')).toBeVisible()
    await button('撤销调整').click()
    await expect(enabled).toBeChecked()
    await expect(row.getByText('73')).toBeVisible()
  })

  await scenario('窄屏待发布栏不遮挡当前开关与实际状态',async({page,go,button,expect})=>{
    await go('firewall')
    const toggle=page.getByRole('switch',{name:'工作站访问'})
    await toggle.tap()
    await expect(button('预览并发布')).toBeEnabled()
    const bar=page.locator('.draft-bar')
    await bar.evaluate(async el=>{await Promise.allSettled(el.getAnimations().map(a=>a.finished))})
    await expect.poll(()=>toggle.evaluate(el=>{
      const status=el.closest('td').getBoundingClientRect()
      const panel=document.querySelector('.draft-bar').getBoundingClientRect()
      return status.bottom<=panel.top && status.top>=document.querySelector('header.topbar').getBoundingClientRect().bottom
    })).toBe(true)
    await toggle.tap()
    await expect(bar).toHaveCount(0)
  },{width:320,height:640,theme:'dark'})

  await scenario('筛选后的批量编辑保留全部目标，未选节点不受影响',async({a,b,c,page,go,button,dialog,expect,handlers,path,network,policy})=>{
    a.mtu_override=1300
    b.mtu_override=null
    c.mtu_override=1280
    handlers.set('POST '+path+'/preview',reply=>reply({affected:[a.id],impacts:{[a.id]:'rebuild'},warnings:[]}))
    await go('nodes')
    for(const n of [a,b])await page.getByRole('checkbox',{name:'选择节点 '+n.name}).check()
    await page.getByLabel('搜索节点',{exact:true}).fill(b.name)
    await expect(page.locator('.node-row')).toHaveCount(1)
    await expect(page.locator('.batch-bar')).toContainText('可见 1 台 · 隐藏 1 台')
    await button('批量修改覆盖配置').click()
    await dialog.getByRole('tab',{name:'组网与中继'}).click()
    await expect(dialog).toContainText('包含筛选范围外的 1 台节点')
    await button('所选节点全部恢复继承',dialog).click()
    await expect(choice(dialog,'延迟优先')).toContainText('继承（')
    await button('预览变更',dialog).click()
    await expect(button('确认发布',dialog)).toBeEnabled()
    await expect(dialog.getByText(a.name+'、'+b.name,{exact:true})).toBeVisible()
    await button('返回修改',dialog).click()
    await expect(button('取消全部恢复继承',dialog)).toBeVisible()
    return [{method:'POST',key:path+'/preview',data:{revision:network.revision,policy,reset_mtu:[a.id]}}]
  })

  await scenario('仅保留当前结果不扩大选择，取消恢复时基础与高级草稿都还在',async({a,b,page,go,button,dialog,expect})=>{
    await go('nodes')
    const select=n=>page.getByRole('checkbox',{name:'选择节点 '+n.name})
    await select(a).check()
    await select(b).check()
    await page.getByLabel('搜索节点',{exact:true}).fill('不匹配')
    await button('查看已选').click()
    await expect(button('仅保留当前结果',dialog)).toHaveCount(0)
    await button('返回',dialog).click()
    await dialog.waitFor({state:'hidden'})
    await page.getByLabel('搜索节点',{exact:true}).fill(b.name)
    await button('查看已选').click()
    await expect(dialog).toContainText(a.name)
    await button('仅保留当前结果',dialog).click()
    await dialog.waitFor({state:'hidden'})
    await button('清空节点搜索').click()
    await expect(select(a)).not.toBeChecked()
    await expect(select(b)).toBeChecked()
    await button('批量修改覆盖配置').click()
    await dialog.getByRole('tab',{name:'组网与中继'}).click()
    await choose(dialog,'延迟优先','统一开启')
    await choose(dialog,'自动端口映射','统一关闭')
    await button('所选节点全部恢复继承',dialog).click()
    await expect(choice(dialog,'自动端口映射')).toContainText('继承（')
    await choose(dialog,'延迟优先','统一关闭')
    await button('取消全部恢复继承',dialog).click()
    await expect(choice(dialog,'延迟优先')).toContainText('统一开启')
    await expect(choice(dialog,'自动端口映射')).toContainText('统一关闭')
  },{width:390,height:844})

  await scenario('草稿顺序和开关独立显示，实际命中按已发布的规则计算',async({policy,telemetry,go,page,button,expect})=>{
    const rule=policy.firewall.rules[0]
    policy.firewall.rules.push({...rule,id:id(40),name:'备用规则',action:'deny',enabled:false})
    telemetry.summary.firewall[rule.id]={packets:127,reporting:2}
    await go('firewall')
    await page.getByRole('switch',{name:'备用规则'}).click()
    await button('下移 工作站访问').click()
    const rows=page.getByRole('table',{name:'网络规则'}).locator('tbody tr')
    await expect(rows.first()).toContainText('将启用')
    await expect(rows.first()).toContainText('当前已停用')
    await expect(rows.first()).toContainText('已发布第 2 条 → 第 1 条')
    await expect(rows.last()).toContainText('127')
    await button('撤销调整').click()
    await expect(rows.first()).toContainText('工作站访问')
    await expect(rows.last()).not.toContainText('将启用')
  })

  await scenario('重新下发提示风险，连续触发只提交一次当前版本',async({a,network,go,button,path,handlers,expect})=>{
    Object.assign(a,{state:'error',error:'同步失败'})
    const key=path+'/nodes/'+a.id+'/retry'
    handlers.set('POST '+key,reply=>reply({accepted:true}))
    await go('nodes&detail='+a.id)
    const retry=button('重新下发已保存配置')
    await expect(retry).toHaveAccessibleDescription(/可能重建此节点的网络实例/)
    await retry.evaluate(el=>{el.click();el.click()})
    await expect(retry).toBeEnabled()
    return [{method:'POST',key,data:{revision:network.revision}}]
  })

  await scenario('路径按双方各自的通道和选路展示，单向缺测仍能选择反向',async({a,b,telemetry,go,page,button,expect})=>{
    const source=telemetry.nodes[0].stats
    source.peers=[]
    source.routes=[{peer_id:2,next_hop:2,ip:b.ip,hostname:b.name,cost:1,latency_ms:45,cidrs:[]}]
    await go('connections&section=path&focus='+a.id+'&peer='+b.id)
    const path=page.locator('.path-direction')
    await expect(path.first()).toContainText('45 ms')
    await expect(path.first()).toContainText('单跳')
    await expect(page.getByRole('table',{name:'客户端路由表'}).locator('[data-label=下一跳]')).toHaveText('单跳')
    await expect(path.last()).toContainText('未上报选路')
    await expect(page.getByRole('table',{name:'双向通道'}).locator('tbody tr')).toHaveCount(1)
    await button('交换起点和终点').click()
    await expect(path.last()).toContainText('45 ms')
  })

  for (const isDefault of [true,null]) {
    const title=isDefault ? '中继选路与默认直连通道分别显示延迟' : '默认通道未知时仍保留直连明细，不把最低延迟当作默认值'
    await scenario(title,async({a,b,telemetry,go,page,button,expect})=>{
      const source=telemetry.nodes[0].stats
      source.peers[0].is_default=isDefault
      source.routes=[{peer_id:2,next_hop:4,via_derp:true,ip:b.ip,hostname:b.name,cost:2,latency_ms:48,cidrs:[]}]
      await go('connections&section=matrix')
      const cell=button(a.name+' 至 '+b.name)
      await expect(cell).toContainText('DERP 中继')
      await expect(cell).toContainText('2 ms')
      await expect(button(b.name+' 至 '+a.name)).not.toContainText('中继')
      await cell.click()
      const first=page.locator('.path-direction').first()
      await expect(first).toContainText('路径延迟 48 ms')
      await expect(first).toContainText('有直连通道，当前选路经中继')
      if (isDefault) {
        await expect(first).toContainText('默认 TCP · 2 ms')
      } else {
        await expect(first).toContainText('默认通道未知')
        await expect(first).not.toContainText('2 ms')
      }
      const forward=page.getByRole('table',{name:'双向通道'}).getByRole('row')
        .filter({has:page.locator('[data-label=方向]').getByText(a.name,{exact:true})})
      await expect(forward.locator('[data-label=通道延迟]')).toHaveText('2 ms')
      await expect(page.locator('.path-direction').last()).not.toContainText('DERP')
    },{width:390,height:844})
  }

  await scenario('列表与详情的通告状态随上报一起失效，未知不会计入未见通告',async({a,b,telemetry,policy,page,dialog,button,go,emit,expect})=>{
    const route=policy.routes.find(r=>r.node_id===b.id)
    telemetry.nodes[0].stats.routes=[{peer_id:2,next_hop:2,ip:b.ip,hostname:b.name,cost:1,latency_ms:2,cidrs:[route.cidr]}]
    await go('routes')
    const cell=page.getByRole('row').filter({has:button(route.name)}).locator('[data-label=预计接收]')
    await expect(cell).toContainText('已通告 1 · 未见通告 5 · 未知 1')
    await button(route.name).click()
    const source=dialog.locator('.route-recipient').filter({hasText:a.name}).first()
    await expect(source).toContainText('已通告')
    telemetry.nodes[0].updated_at-=30
    await emit('stats')
    await expect(source).toContainText('暂无上报')
    await button('关闭详情',dialog).click()
    await expect(cell).toContainText('未见通告 5 · 未知 2')
    await expect(cell).not.toContainText('已通告 1')
  })

  await scenario('从在线节点打开详情，关闭后仍在同一网络',async({a,page,go,button,network,expect})=>{
    await go('nodes&focus=online')
    await expect(page.locator('.node-row')).toHaveCount(7)
    await button(a.name).click()
    await page.locator('.node-inspector').waitFor()
    await expect(page.locator('.node-row')).toHaveCount(7)
    await button('关闭节点详情').click()
    await page.locator('.node-inspector').waitFor({state:'hidden'})
    await expect(page.locator('.node-row')).toHaveCount(7)
    const params=new URLSearchParams(new URL(page.url()).hash.split('?')[1])
    assert.equal(params.get('network'),network.id)
    assert.equal(params.get('focus'),'online')
  })

  await scenario('跨页选择矩阵两端，路径没有串用节点',async({page,go,network,button,expect})=>{
    await go('connections&section=matrix')
    await choose(page,'来源节点范围','17 – 32')
    await choose(page,'目标节点范围','33 – 48')
    const [from,to]=[network.nodes[16],network.nodes[32]]
    await button(from.name+' 至 '+to.name).click()
    const pair=page.locator('.path-direction').first()
    await expect(pair).toContainText(from.name)
    await expect(pair).toContainText(to.name)
    await page.goBack()
    await page.locator('.ln-matrix').waitFor()
    await expect(button(from.name+' 至 '+to.name)).toBeVisible()
  },{size:64})

  await scenario('当前异常不混入历史恢复，跨出首页八台节点仍能定位网关和丢包方向',async({network,a,b,page,telemetry,responses,path,go,button,dialog,expect,emit})=>{
    const gateway=network.nodes[10]
    Object.assign(gateway,{online:false,state:'offline'})
    Object.assign(network.nodes[8],{state:'error',error:'模拟下发失败'})
    network.resources={subnets:{[gateway.id]:['10.56.0.0/16']},gateways:[gateway.id],overrides:{},
      routes:{enabled:1,total:1},services:{enabled:0,total:0},firewall:{enabled:1,total:1},vpn:{enabled:0,total:0}}
    network.degraded=1
    telemetry.nodes[1].stats.peers[0].loss_rate=.08
    telemetry.nodes[1].quality={[a.id]:{state:'degraded',pair_state:'degraded',reason:'active',alert_loss:.08,peak_loss:.12}}
    responses[path+'/events'].events.unshift({id:8,kind:'recovered',node_id:a.id,at:telemetry.at,message:'早前链路恢复'})
    await go('overview')
    const summary=page.getByRole('region',{name:'网络异常摘要'})
    await expect(summary).toContainText('需要关注 · 3 项')
    await expect(summary).toContainText('涉及 1 台网关')
    await expect(page.locator('.overview-graph .react-flow__node')).toHaveCount(8)
    await button('查看异常').click()
    await expect(dialog.getByRole('button',{name:/查看节点/}).first()).toHaveAccessibleName('查看节点 '+gateway.name)
    await button('查看节点 '+gateway.name,dialog).click()
    await expect(page.locator('.node-inspector h2')).toHaveText(gateway.name)
    await go('activity&section=alerts')
    await expect(page.getByRole('heading',{name:/异常与恢复记录/})).toContainText('1')
    await expect(summary).toContainText('3 项')
    await button('查看异常').click()
    await button('查看路径 '+b.name+' 至 '+a.name,dialog).click()
    await expect(page.locator('.path-direction').first()).toContainText('8%')
    await go('overview')
    Object.assign(gateway,{online:true,state:'applied'})
    Object.assign(network.nodes[8],{state:'applied',error:null})
    network.degraded=0
    telemetry.nodes[1].stats.peers[0].loss_rate=0
    telemetry.nodes[1].quality={}
    await emit('node')
    await expect(summary).toHaveCount(0)
  },{size:12})
})
