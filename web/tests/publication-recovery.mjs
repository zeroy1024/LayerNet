import assert from 'node:assert/strict'
import {withBrowser,workspace} from './workspace-fixture.mjs'

const preview={affected:[],impacts:{},warnings:[]}

await withBrowser(async browser=>{
  for(const kind of ['network','node','policy']){
    const {page,dialog,button,go,cleanup,writes,state,handlers,path,expect}=await workspace(browser,{stream:true})
    const node=state.network.nodes[0]
    const commit=kind==='policy'?'PUT':'PATCH'
    // The first write reaches the transport but its outcome is unknown.
    // Simulate the same exception as the browser timeout without a real delay.
    await page.addInitScript(method=>{
      const send=window.fetch
      window.attempts=[]
      window.fetch=(url,init)=>{
        if(init?.method===method) {
          window.attempts.push(JSON.parse(init.body))
          if(window.attempts.length===1)return Promise.reject(new DOMException('Timed out','TimeoutError'))
        }
        return send(url,init)
      }
    },commit)
    let rejected=false
    handlers.set('POST '+path+'/preview',reply=>{
      if(rejected)return reply(preview)
      rejected=true
      return reply({error:'首次检查失败'},409)
    })
    const held=Promise.withResolvers()
    const expected=kind==='network'?path:kind==='node'?path+'/nodes/'+node.id:path+'/policy'
    handlers.set(commit+' '+expected,async reply=>{await held.promise;return reply(kind==='node'?node:kind==='network'?state.network:state.policy)})
    const approve=button('确认发布',dialog)
    try{
      if(kind==='node'){
        await go('nodes&detail='+node.id)
        await button('节点配置').click()
        await button('单独设置',dialog).click()
        await dialog.locator('input[name=mtu]').fill('1320')
        await button('预览变更',dialog).click()
      }else if(kind==='network'){
        await go('network&section=general')
        await page.locator('input[name=mtu]').fill('1400')
        await page.getByRole('button',{name:/预览变更/}).click()
      }else{
        await go('firewall')
        await page.getByRole('switch',{name:'工作站访问'}).click()
        await button('预览并发布').click()
      }
      await dialog.getByText(/首次检查失败/).waitFor()
      await expect(approve).toBeDisabled()
      assert.deepEqual(writes.map(w=>w.method),['POST'])
      await button('重新检查',dialog).click()
      await expect(approve).toBeEnabled()
      assert.deepEqual(writes[0],writes[1])
      await approve.click()
      await dialog.getByText(/请求超时/).waitFor()
      await expect(approve).toBeEnabled()
      assert.equal(await page.evaluate(()=>window.attempts.length),1)
      assert.ok(writes.every(w=>w.key===path+'/preview'))
      assert.deepEqual(writes.map(w=>w.method),kind==='policy'?['POST','POST']:['POST','POST','POST'])
      await approve.click()
      await expect.poll(()=>writes.at(-1).method).toBe(commit)
      await dialog.press('Escape')
      await expect(button('提交中…',dialog)).toBeDisabled()
      held.resolve()
      await dialog.waitFor({state:'hidden'})
      const attempts=await page.evaluate(()=>window.attempts)
      assert.deepEqual(attempts,[writes.at(-1).data,writes.at(-1).data])
      assert.equal(writes.filter(w=>w.method===commit).length,1)
      console.log('✓ '+kind+' 预览失败、超时无自动重提、显式重试内容一致、写入期间禁止误关')
    }finally{
      held.resolve()
      await cleanup()
    }
  }

  const {page,dialog,button,go,cleanup,writes,state,handlers,path,expect}=await workspace(browser,{stream:true})
  try{
    const [a,b,c]=state.network.nodes
    a.mtu_override=1300
    b.mtu_override=null
    c.mtu_override=1250
    handlers.set('POST '+path+'/preview',reply=>reply(preview))
    handlers.set('PUT '+path+'/policy',reply=>reply(state.policy))
    await go('nodes')
    for(const n of [a,b])await page.getByRole('checkbox',{name:'选择节点 '+n.name}).check()
    await button('批量修改覆盖配置').click()
    await button('所选节点全部恢复继承',dialog).click()
    await page.evaluate(()=>window.dispatchEvent(new Event('offline')))
    await button('预览变更',dialog).click()
    await dialog.getByText(/网络连接中断/).waitFor()
    await expect(button('确认发布',dialog)).toBeDisabled()
    assert.deepEqual(writes,[])
    await page.evaluate(()=>window.dispatchEvent(new Event('online')))
    await expect(button('确认发布',dialog)).toBeEnabled()
    await button('返回修改',dialog).click()
    await expect(button('取消全部恢复继承',dialog)).toBeVisible()
    await button('预览变更',dialog).click()
    await expect(button('确认发布',dialog)).toBeEnabled()
    await button('确认发布',dialog).click()
    await dialog.waitFor({state:'hidden'})
    assert.deepEqual(writes.map(w=>w.method),['POST','POST','PUT'])
    assert.deepEqual(writes[0].data.reset_mtu,[a.id])
    assert.deepEqual(writes[1].data,writes[0].data)
    assert.deepEqual(writes[2].data,writes[0].data)
    console.log('✓ 离线暂停、恢复后重新预览、返回修改，批量 MTU 仅重置已选且独立设置的节点')
  }finally{await cleanup()}
})
