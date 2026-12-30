// All writes are rejected. The detail must never open or submit an editor
// just to inspect a binding, rule or route.
import assert from 'node:assert/strict'
import {workspace,withBrowser,id} from './workspace-fixture.mjs'

await withBrowser(async browser=>{
  for(const [width,height] of [[1440,900],[320,640]]){
    const ui=await workspace(browser,{width,height,theme:width<400?'dark':'light',stream:true})
    const {state:{network,policy,telemetry},go,dialog,page,button,expect,writes}=ui
    const [a,b]=network.nodes
    const logs=ui.responses[ui.path+'/events'].events
    logs.push({...logs[0],id:2,message:'入口历史异常',kind:'loss'},
      {...logs[0],id:3,node_id:b.id,message:'其他节点异常',kind:'loss'})
    const [service]=policy.services
    const route=policy.routes.find(r=>r.node_id===b.id)
    const client=policy.vpn_networks[0].clients[0]
    const [rule]=policy.firewall.rules
    Object.assign(rule,{destinations:[a.ip],ports:String(service.bind_port)})
    policy.services.push(
      {...service,id:id(90),bind_port:8081,name:'子网目标',target_ip:route.cidr.split('/')[0].replace(/\.0$/,'.22')},
      {...service,id:id(91),bind_port:8082,name:'设备目标',target_ip:client.ip},
      {...service,id:id(92),bind_port:8083,name:'仅本机',bind_ip:'127.0.0.1',target_ip:'192.168.201.8'},
      {...service,id:id(93),bind_port:8084,name:'本节点目标',bind_ip:'0.0.0.0',target_ip:a.ip},
    )
    policy.vpn_networks[0].allowed_ips=[route.cidr]
    policy.firewall.rules.push({...rule,id:id(94),name:'允许子网访问',destinations:[route.cidr]})
    telemetry.nodes[0].stats.routes=[{peer_id:2,next_hop:2,ip:b.ip,hostname:b.name,cost:1,latency_ms:4,cidrs:[route.cidr]}]
    telemetry.nodes[1].stats.vpn={[client.id]:{ip:client.ip,state:'online'}}
    const open=async name=>{
      await go('services')
      await button(name,page.getByRole('table',{name:'服务'})).click()
      await expect(dialog.getByRole('heading',{name,exact:true})).toBeVisible()
      await expect(button('编辑服务',dialog)).toBeVisible()
      await expect(dialog.getByLabel('服务名称')).toHaveCount(0)
      // The sheet enters from outside the viewport. Check the settled panel.
      await expect.poll(()=>dialog.evaluate(el=>{
        const box=el.getBoundingClientRect()
        return box.left>=-1 && box.right<=innerWidth+1 && el.scrollWidth<=el.clientWidth+1
      })).toBe(true)
    }
    const close=async()=>{
      await button('关闭详情',dialog).click()
      await dialog.waitFor({state:'hidden'})
    }
    try{
      await open(service.name)
      await expect(dialog).toContainText(service.target_ip+':'+service.target_port)
      await button('编辑服务',dialog).click()
      await expect(dialog.getByLabel('服务名称')).toHaveValue(service.name)
      await button('取消',dialog).click()
      await dialog.waitFor({state:'hidden'})
      await open(service.name)
      await button(rule.name,dialog).click()
      await expect(page.locator('main [data-result=true]')).toContainText(rule.name)
      await open('子网目标')
      await expect(dialog).toContainText('已通告')
      await button(route.name,dialog).click()
      await expect(page.locator('main [data-result=true]')).toContainText(route.name)
      const openRoute=async()=>{
        await go('routes&focus='+route.id)
        await button(route.name,page.getByRole('table',{name:'路由'})).click()
        await expect(dialog.getByLabel('关联配置说明',{exact:true})).toBeVisible()
      }
      for (const name of ['子网目标','允许子网访问',client.name]) {
        await openRoute()
        await button(name,dialog).click()
        await expect(page.locator('main [data-result=true]')).toContainText(name)
      }
      await openRoute()
      await button(policy.vpn_networks[0].name,dialog).click()
      await expect(page.getByRole('table',{name:'VPN 设备'})).toContainText(client.name)
      await open('设备目标')
      await expect(dialog).toContainText('在线')
      await button(client.name,dialog).click()
      await expect(page.locator('main [data-result=true]')).toContainText(client.name)
      await open('仅本机')
      await expect(dialog).toContainText('未匹配节点')
      await expect(button('查看路径',dialog)).toHaveCount(0)
      await expect(dialog).not.toContainText('虚拟网入口规则')
      await expect(button('检查入口规则',dialog)).toHaveCount(0)
      await close()
      await open('本节点目标')
      await expect(dialog).toContainText('可能包含公网接口')
      await expect(button('查看路径',dialog)).toHaveCount(0)
      await button('检查入口规则',dialog).click()
      await expect(page.getByLabel('目标 IP',{exact:true})).toHaveValue(a.ip)
      await expect(page.getByLabel('目标端口',{exact:true})).toHaveValue('8084')
      await expect(page.getByLabel('源 IP',{exact:true})).toHaveValue('')
      await expect(page.locator('.related-scope')).toContainText('本节点目标')
      assert.ok(!page.url().includes(a.ip))
      await button('手动检查').click()
      await expect(page.getByLabel('目标 IP',{exact:true})).toHaveValue('')
      await go('firewall&section=check&focus='+policy.services[3].id)
      await expect(page.locator('.related-scope')).toContainText('没有虚拟网入口')
      await expect(button('检查匹配')).toHaveCount(0)
      await go('services&focus='+id(95))
      await expect(page.locator('.related-scope')).toContainText('已移除')
      await button('查看全部',page.locator('.related-scope')).click()
      await expect(page.locator('.related-scope')).toHaveCount(0)
      await open(service.name)
      await button('查看监听节点事件',dialog).click()
      const table=page.getByRole('table',{name:'事件记录'})
      await expect(page.locator('.related-scope')).toContainText(a.name)
      await expect(table).toContainText('节点已连接')
      await expect(table).not.toContainText('其他节点异常')
      await page.getByRole('group',{name:'事件类型'}).getByText('异常告警').click()
      await expect(table).toContainText('入口历史异常')
      await expect(table).not.toContainText('节点已连接')
      await expect(table).not.toContainText('其他节点异常')
      await button('查看全部节点').click()
      await expect(table).toContainText('其他节点异常')
      await open(service.name)
      await button('查看路径',dialog).click()
      const direction=page.locator('.path-direction').first()
      await expect(direction).toContainText(a.name)
      await expect(direction).toContainText(b.name)
      assert.deepEqual(writes,[])
      console.log('✓ '+width+'px 服务详情、编辑入口、路由通告、VPN 设备、入口模拟、节点事件及路径定位，无关联不显示跳转')
    }finally{await ui.cleanup()}
  }
})
