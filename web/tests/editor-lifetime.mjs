// All delays and version changes are fixture-controlled. No shared user data.
import assert from 'node:assert/strict'
import {choose} from './choices.mjs'
import {workspace,withBrowser} from './workspace-fixture.mjs'

await withBrowser(async browser=>{
  const failures=[]
  async function scenario(name,run) {
    const ui=await workspace(browser,{stream:true})
    const {page,state:{network},expect,writes}=ui
    page.setDefaultTimeout(4000)
    const [a,b]=network.nodes
    const emit=event=>page.evaluate(e=>window.emitUpdate(e),event)
    const inspector=page.getByRole('region',{name:'节点详情'})
    const selected=node=>expect(page.locator('.node-inspector h2')).toHaveText(node.name)
    try {
      await run({...ui,emit,network,a,b,inspector,selected})
      assert.equal(writes.filter(w=>w.method!=='POST'||(!w.key.endsWith('/retry')&&!w.key.endsWith('/preview'))).length,0)
      console.log('✓ '+name)
    } catch(error) {
      failures.push(name)
      console.error('FAIL '+name+' '+error.message.split('\n')[0])
    } finally {await ui.cleanup()}
  }
  await scenario('节点切换不继承重试错误',async({page,go,button,handlers,inspector,selected,path,expect,writes,a,b})=>{
    Object.assign(a,{state:'error',error:'同步失败'})
    const held=Promise.withResolvers()
    handlers.set('POST '+path+'/nodes/'+a.id+'/retry',async reply=>{
      await held.promise
      return reply({error:'原节点的操作失败'},409)
    })
    await go('nodes&detail='+a.id)
    await button('重新下发已保存配置',inspector).click()
    await expect.poll(()=>writes.length).toBe(1)
    await button('下一个节点',inspector).click()
    await selected(b)
    const finished=page.waitForResponse(res=>res.url().endsWith('/retry'))
    held.resolve()
    await (await finished).finished()
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))
    await expect(inspector.getByText('原节点的操作失败')).toHaveCount(0)
  })
  await scenario('详情前进后退不会重开旧身份编辑器',async({page,go,button,dialog,inspector,selected,network,emit,expect,a,b})=>{
    await go('nodes&detail='+a.id)
    await selected(a)
    await button('下一个节点',inspector).click()
    await selected(b)
    await button('节点身份',inspector).click()
    await dialog.getByText('编辑节点身份',{exact:true}).waitFor()
    await page.goBack()
    await selected(a)
    await dialog.waitFor({state:'hidden'})
    network.revision++
    const refreshed=page.waitForResponse(r=>r.url().endsWith('/policy'))
    await emit('config:'+network.id)
    await refreshed
    await page.goForward()
    await selected(b)
    await expect(dialog).toHaveCount(0)
    await expect(button('节点身份',inspector)).toBeEnabled()
  })
  await scenario('总览读取失败时批量编辑保留输入且禁止预览',async({page,go,button,handlers,dialog,emit,expect,a})=>{
    await go('nodes')
    await page.getByRole('checkbox',{name:'选择节点 '+a.name}).check()
    await button('批量修改覆盖配置').click()
    await choose(dialog,'延迟优先','统一开启')
    await expect(button('预览变更',dialog)).toBeEnabled()
    handlers.set('GET /networks',reply=>reply({error:'模拟总览异常'},503))
    await emit('refresh')
    await page.locator('main').getByText(/模拟总览异常/).first().waitFor()
    await expect(button('预览变更',dialog)).toBeDisabled()
    await expect(dialog.getByRole('combobox',{name:'延迟优先'})).toContainText('统一开启')
    handlers.delete('GET /networks')
    await emit('refresh')
    await expect(button('预览变更',dialog)).toBeEnabled()
  })
  await scenario('无效对端输入仍触发离页保护',async({page,go,button,expect})=>{
    await go('network&section=mesh')
    await button('高级设置').click()
    await button('添加对端').click()
    const input=page.locator('.ln-peer-row input').first()
    await input.fill('unfinished')
    await page.getByRole('tab',{name:'常规与地址'}).click()
    const prompt=page.getByRole('alertdialog',{name:'放弃未保存的修改？'})
    await prompt.waitFor()
    await button('取消',prompt).click()
    await expect(input).toHaveValue('unfinished')
    await button('移除对端 1').click()
    await page.getByRole('tab',{name:'常规与地址'}).click()
    await expect(page.getByLabel('网络名称',{exact:true})).toBeVisible()
  })
  await scenario('地图来源尚未转换为策略时关闭保护输入',async({page,go,button,expect})=>{
    await go('network&section=mesh')
    await button('导入 DERP Map').click()
    const input=page.getByLabel('DERP Map 来源',{exact:true})
    await input.fill('{"draft":true}')
    await page.keyboard.press('Escape')
    const prompt=page.getByRole('alertdialog',{name:'放弃未保存的修改？'})
    await prompt.waitFor()
    await button('取消',prompt).click()
    await expect(input).toHaveValue('{"draft":true}')
  })
  await scenario('另一窗口保存 Gateway 后保留本地输入并提示版本更新',async({page,go,button,state,emit,expect})=>{
    await go('system&section=gateway')
    const input=page.getByRole('textbox',{name:'接入地址'})
    await input.fill('client.test:1234')
    state.gateway.settings={...state.gateway.settings,address:'other.test:1234',revision:2}
    await emit('refresh')
    await button('重新载入').waitFor()
    await expect(input).toHaveValue('client.test:1234')
    await expect(button('保存设置')).toBeDisabled()
    await button('重新载入').click()
    await expect(input).toHaveValue('other.test:1234')
  })
  await scenario('直接保存等待预览期间版本变化不再发起写入',async({page,go,dialog,button,network,path,handlers,writes,expect,emit})=>{
    const held=Promise.withResolvers()
    handlers.set('POST '+path+'/preview',async reply=>{
      await held.promise
      return reply({affected:[],impacts:{},warnings:[]})
    })
    handlers.set('PUT '+path+'/policy',reply=>reply({error:'过期的请求'},409))
    await go('network&section=general')
    await button('编辑地址池').click()
    await dialog.getByRole('checkbox',{name:'自动分配新节点地址'}).click()
    await button('保存修改',dialog).click()
    await expect.poll(()=>writes.length).toBe(1)
    network.revision++
    await emit('config:'+network.id)
    await page.locator('main .feature-head').filter({hasText:'v'+network.revision}).waitFor()
    held.resolve()
    await dialog.getByText(/网络版本已更新/).waitFor()
    assert.deepEqual(writes.map(w=>w.method),['POST'])
  })
  await scenario('勾选与筛选跨遥测刷新保持，直连计数和跳转使用最新节点',async({page,go,button,state,network,a,b,emit,expect})=>{
    state.telemetry.nodes[0].direct=1
    await go('nodes')
    await button(a.name+' 直连 1').waitFor()
    const select=n=>page.getByRole('checkbox',{name:'选择节点 '+n.name,exact:true})
    await select(a).check()
    const filter=page.getByLabel('搜索节点',{exact:true})
    await filter.fill(b.name)
    await select(b).check()
    await filter.fill('')
    await expect(select(a)).toBeChecked()
    state.telemetry.nodes[0].direct=2
    await emit('stats:'+network.id)
    await button(a.name+' 直连 2').waitFor()
    await expect(select(a)).toBeChecked()
    await expect(select(b)).toBeChecked()
    await button(a.name+' 直连 2').click()
    await page.getByRole('tab',{name:'网络拓扑',selected:true}).waitFor()
    const params=new URLSearchParams(new URL(page.url()).hash.split('?')[1])
    assert.equal(params.get('network'),network.id)
    assert.equal(params.get('focus'),a.id)
  })
  assert.deepEqual(failures,[])
})
