// Compare full request bodies. The test server never accepts an unplanned write.
import assert from 'node:assert/strict'
import {withBrowser,workspace} from './workspace-fixture.mjs'

await withBrowser(async browser=>{
  const run=async work=>{
    const ui=await workspace(browser)
    const {state:{network,policy},handlers,path}=ui
    const preview={affected:[],impacts:Object.fromEntries(network.nodes.map(n=>[n.id,'unchanged'])),warnings:[]}
    handlers.set('POST '+path+'/preview',reply=>reply(preview))
    handlers.set('PUT '+path+'/policy',reply=>reply(policy))
    handlers.set('PATCH '+path,reply=>reply(network))
    handlers.set('PATCH '+path+'/nodes/'+network.nodes[0].id,reply=>reply(network.nodes[0]))
    try {await work({...ui,network,policy,preview})} finally {await ui.cleanup()}
  }
  await run(async({page,go,button,path,network,policy,writes})=>{
    await go('network&section=general')
    await page.getByLabel('网络名称',{exact:true}).fill('Review-Renamed')
    await button('保存修改').click()
    await button('保存修改').waitFor({state:'hidden'})
    assert.deepEqual(writes,[{method:'PATCH',key:path,data:{
      revision:network.revision,name:'Review-Renamed',mtu:network.mtu,cidr:network.cidr,policy,
    }}])
  })
  await run(async({page,go,button,dialog,path,network,policy,writes,expect})=>{
    await go('network&section=general')
    await page.locator('input[name=mtu]').fill('1400')
    await page.getByRole('button',{name:/预览变更/}).click()
    const approve=button('确认发布',dialog)
    await expect(approve).toBeEnabled()
    const data={revision:network.revision,policy}
    const fields={name:network.name,mtu:1400,cidr:network.cidr}
    const preview={method:'POST',key:path+'/preview',data:{...data,network:fields}}
    assert.deepEqual(writes,[preview])
    await approve.click()
    await dialog.waitFor({state:'hidden'})
    assert.deepEqual(writes,[preview,{method:'PATCH',key:path,data:{...data,...fields}}])
  })
  await run(async({go,button,dialog,path,network,policy,writes,expect,handlers})=>{
    const node=network.nodes[0]
    await go('nodes&detail='+node.id)
    await button('节点配置').click()
    await button('单独设置',dialog).click()
    await dialog.locator('input[name=mtu]').fill('1320')
    await button('预览变更',dialog).click()
    const approve=button('确认发布',dialog)
    await expect(approve).toBeEnabled()
    const fields={revision:node.revision,mtu_override:1320,name:node.name,ip:node.ip}
    const preview={method:'POST',key:path+'/preview',data:{revision:network.revision,policy,node:{id:node.id,...fields}}}
    const commit={method:'PATCH',key:path+'/nodes/'+node.id,data:{...fields,network_revision:network.revision,policy}}
    assert.deepEqual(writes,[preview])
    const held=Promise.withResolvers()
    handlers.set('PATCH '+commit.key,async reply=>{
      await held.promise
      return reply({error:'模拟版本冲突'},409)
    })
    await approve.click()
    await expect(approve.or(button('提交中…',dialog))).toBeDisabled()
    await dialog.press('Escape')
    assert.ok(await dialog.isVisible())
    held.resolve()
    await dialog.getByText('模拟版本冲突',{exact:true}).waitFor()
    // A failed mutation re-enables the original preview query. It must
    // inspect the same draft again without a second write.
    await expect.poll(()=>writes.length).toBe(3)
    await button('返回修改',dialog).click()
    await expect(dialog.locator('input[name=mtu]')).toHaveValue('1320')
    assert.deepEqual(writes,[preview,commit,preview])
  })
  await run(async({page,go,button,dialog,path,network,policy,writes,expect})=>{
    await go('firewall')
    await page.getByRole('switch',{name:'工作站访问'}).click()
    assert.deepEqual(writes,[])
    await button('预览并发布').click()
    const next=structuredClone(policy)
    next.firewall.rules[0].enabled=false
    const data={policy:next,revision:network.revision}
    const preview={method:'POST',key:path+'/preview',data}
    const approve=button('确认发布',dialog)
    await expect(approve).toBeEnabled()
    assert.deepEqual(writes,[preview])
    await approve.click()
    await dialog.waitFor({state:'hidden'})
    assert.deepEqual(writes,[preview,{method:'PUT',key:path+'/policy',data}])
  })
  await run(async({go,dialog,button,writes,path,handlers,expect,preview})=>{
    const held=Promise.withResolvers()
    handlers.set('POST '+path+'/preview',async reply=>{await held.promise;return reply(preview)})
    try {
      await go('network&section=general')
      await button('编辑地址池').click()
      await dialog.getByRole('checkbox',{name:'自动分配新节点地址'}).click()
      await dialog.locator('form').evaluate(form=>{form.requestSubmit();form.requestSubmit()})
      await expect(button('提交中…',dialog)).toBeDisabled()
      await dialog.press('Escape')
      await expect(dialog).toBeVisible()
      held.resolve()
      await dialog.waitFor({state:'hidden'})
      assert.deepEqual(writes.map(w=>w.method),['POST','PUT'])
      assert.deepEqual(writes[0].data,writes[1].data)
      console.log('✓ 同一帧重复提交只发出一次直接预览和一次策略写入')
    } finally {held.resolve()}
  })
  for (const kind of ['save','rebuild','warning']) {
    await run(async({go,dialog,button,writes,path,handlers,network,expect})=>{
      const first=network.nodes[0].id
      handlers.set('POST '+path+'/preview',reply=>reply({
        affected:kind==='save'?[]:[first], warnings:kind==='warning'?['需确认影响']:[],
        impacts:{[first]:kind==='rebuild'?'rebuild':'patch'},
      }))
      await go('network&section=general')
      await button('编辑地址池').click()
      await dialog.getByRole('checkbox',{name:'自动分配新节点地址'}).click()
      await button('保存修改',dialog).click()
      if(kind!=='save') {
        const approve=button('确认发布',dialog)
        await expect(approve).toBeEnabled()
        assert.equal(writes.length,1)
        await approve.click()
      }
      await dialog.waitFor({state:'hidden'})
      assert.deepEqual(writes.map(w=>[w.method,w.key]),[['POST',path+'/preview'],['PUT',path+'/policy']])
      assert.deepEqual(writes[0].data,writes[1].data)
      assert.equal(writes[0].data.policy.ipv4_pool.automatic,false)
    })
  }
  console.log('✓ 直接保存、重建升级确认、受影响节点伴随警告时升级确认均只提交一次')
  console.log('✓ 网络改名、MTU 联合预览、节点双版本、冲突保留草稿、防火墙本地草稿与提交请求等价')
})
