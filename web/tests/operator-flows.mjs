// Keep operator workflows independent of real networks and of one another.
import {workspace,withBrowser,id} from './workspace-fixture.mjs'
import {choose} from './choices.mjs'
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

  await scenario('规则开关与撤销不发布，已上报的命中计数可回读',async({page,go,telemetry,button,expect})=>{
    telemetry.summary.firewall[id(4)]={packets:73,reporting:1}
    await go('firewall')
    const row=page.getByRole('table',{name:'网络规则'}).locator('tbody tr').first()
    const enabled=row.getByRole('switch',{name:'工作站访问'})
    await expect(row.getByText('73')).toBeVisible()
    await enabled.click()
    await expect(button('预览并发布')).toBeEnabled()
    await button('撤销调整').click()
    await expect(enabled).toBeChecked()
    await expect(row.getByText('73')).toBeVisible()
  })

  await scenario('筛选后的批量编辑保留全部目标，未选节点不受影响',async({a,b,c,page,go,button,dialog,expect,handlers,path,network,policy})=>{
    a.mtu_override=1300
    b.mtu_override=null
    c.mtu_override=1280
    handlers.set('POST '+path+'/preview',reply=>reply({affected:[a.id],impacts:{[a.id]:'rebuild'},warnings:[]}))
    await go('nodes')
    for(const n of [a,b])await page.getByRole('checkbox',{name:'选择节点 '+n.name}).check()
    await page.getByLabel('搜索节点',{exact:true}).fill(b.name)
    await expect(page.locator('.node-row')).toHaveCount(1)
    await button('批量修改覆盖配置').click()
    await button('所选节点全部恢复继承',dialog).click()
    await button('预览变更',dialog).click()
    await expect(button('确认发布',dialog)).toBeEnabled()
    await expect(dialog.getByText(a.name+'、'+b.name,{exact:true})).toBeVisible()
    await button('返回修改',dialog).click()
    await expect(button('取消全部恢复继承',dialog)).toBeVisible()
    return [{method:'POST',key:path+'/preview',data:{revision:network.revision,policy,reset_mtu:[a.id]}}]
  })

  await scenario('路径按双方各自的通道和选路展示，单向缺测仍能选择反向',async({a,b,telemetry,go,page,button,expect})=>{
    const source=telemetry.nodes[0].stats
    source.peers=[]
    source.routes=[{peer_id:2,next_hop:2,ip:b.ip,hostname:b.name,cost:1,latency_ms:45,cidrs:[]}]
    await go('connections&section=path&focus='+a.id+'&peer='+b.id)
    const path=page.locator('.path-direction')
    await expect(path.first()).toContainText('45 ms')
    await expect(path.last()).toContainText('未上报选路')
    await expect(page.getByRole('table',{name:'双向通道'}).locator('tbody tr')).toHaveCount(1)
    await button('交换起点和终点').click()
    await expect(path.last()).toContainText('45 ms')
  })

  await scenario('从在线节点打开详情，关闭后仍在同一网络',async({a,page,go,button,network,expect})=>{
    await go('nodes&focus=online')
    await expect(page.locator('.node-row')).toHaveCount(7)
    await button(a.name).click()
    await page.locator('.node-inspector').waitFor()
    await button('关闭节点详情').click()
    await page.locator('.node-inspector').waitFor({state:'hidden'})
    assert.equal(new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('network'),network.id)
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
  },{size:64})
})
