// All writes are rejected. The detail must never open or submit an editor
// just to inspect a binding, rule or route.
import assert from 'node:assert/strict'
import {workspace,withBrowser,id} from './workspace-fixture.mjs'

await withBrowser(async browser=>{
  for(const [width,height] of [[1440,900],[320,640]]){
    const ui=await workspace(browser,{width,height,theme:width<400?'dark':'light',stream:true})
    const {state:{network,policy,telemetry},go,dialog,page,button,expect,writes}=ui
    const [a,b]=network.nodes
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
      await open('设备目标')
      await expect(dialog).toContainText('在线')
      await button(client.name,dialog).click()
      await expect(page.locator('main [data-result=true]')).toContainText(client.name)
      await open('仅本机')
      await expect(dialog).toContainText('未匹配节点')
      await expect(button('查看路径',dialog)).toHaveCount(0)
      await expect(dialog).not.toContainText('虚拟网入口规则')
      await close()
      await open('本节点目标')
      await expect(dialog).toContainText('可能包含公网接口')
      await expect(button('查看路径',dialog)).toHaveCount(0)
      await close()
      await open(service.name)
      await button('查看路径',dialog).click()
      const direction=page.locator('.path-direction').first()
      await expect(direction).toContainText(a.name)
      await expect(direction).toContainText(b.name)
      assert.deepEqual(writes,[])
      console.log('✓ '+width+'px 服务详情、编辑入口、路由通告、VPN 设备、规则及路径定位，无关联不显示跳转')
    }finally{await ui.cleanup()}
  }
})
