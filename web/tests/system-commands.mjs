import assert from 'node:assert/strict'
import {withBrowser,workspace,now} from './workspace-fixture.mjs'

const preview={affected:[],impacts:{},warnings:[]}
await withBrowser(async browser=>{
  async function scenario(run) {
    const ui=await workspace(browser,{stream:true})
    try{await run(ui)}finally{await ui.cleanup()}
  }
  await scenario(async({state,go,writes,handlers,responses,path,button,dialog,expect})=>{
    const {network,policy}=state
    const current={...network,policy}
    const key=path+'/history/9'
    responses[key]={revision:network.revision,current,snapshot:{...current,mtu:1300},preview,blocked:null}
    handlers.set('POST '+key+'/restore',reply=>reply({error:'模拟恢复冲突'},409))
    await go('activity&section=versions')
    await button('比较与恢复').click()
    await button('确认恢复',dialog).click()
    await dialog.getByText(/模拟恢复冲突/).waitFor()
    await expect(button('确认恢复',dialog)).toBeDisabled()
    await button('重新比较',dialog).click()
    await expect(button('确认恢复',dialog)).toBeEnabled()
    assert.deepEqual(writes,[{method:'POST',key:key+'/restore',data:{revision:network.revision}}])
    await button('取消',dialog).click()
    console.log('✓ 版本恢复发生冲突后必须重新比较，取消不重发')
  })
  await scenario(async({go,button,page,dialog,handlers,writes,expect})=>{
    const held=Promise.withResolvers()
    handlers.set('POST /import/preview',async reply=>{await held.promise;return reply(preview)})
    try{
      await go('import')
      await button('加载 8 节点示例').click()
      const name=page.getByLabel('新网络名称',{exact:true})
      await name.fill('Retained')
      await button('校验导入').click()
      await expect.poll(()=>writes.length).toBe(1)
      await go('networks')
      await page.getByRole('table',{name:'全部网络'}).waitFor()
      const received=page.waitForResponse(r=>r.url().endsWith('/import/preview'))
      held.resolve()
      await (await received).finished()
      await go('import')
      await expect(name).toHaveValue('Retained')
      await expect(button('校验导入')).toBeEnabled()
      await expect(dialog).toHaveCount(0)
      assert.deepEqual(writes.map(w=>w.key),['/import/preview'])
      console.log('✓ 切页保留导入草稿，离页后完成的校验不能打开旧确认弹窗')
    } finally {held.resolve()}
  })
  await scenario(async({go,button,dialog,handlers,writes,expect})=>{
    handlers.set('POST /import/preview',reply=>reply(preview))
    handlers.set('POST /import',reply=>reply({error:'模拟创建异常'},409))
    await go('import')
    await button('加载 8 节点示例').click()
    await button('校验导入').click()
    const confirm=button('确认创建独立网络',dialog)
    await confirm.click()
    await dialog.getByText(/模拟创建异常/).waitFor()
    await expect(confirm).toBeDisabled()
    await button('返回修改',dialog).click()
    await expect(button('校验导入')).toBeEnabled()
    assert.deepEqual(writes.map(w=>w.key),['/import/preview','/import'])
    assert.deepEqual(writes[0].data,writes[1].data)
    console.log('✓ 导入预览与创建内容相同，创建失败需返回草稿重新校验')
  })
  await scenario(async({go,button,page,handlers,writes,state,expect})=>{
    await go('system&section=gateway')
    const input=page.locator('#et-address')
    const value='example.invalid:1234'
    await input.fill(value)
    handlers.set('PUT /gateway',reply=>reply({error:'模拟保存失败'},409))
    await button('保存设置').click()
    await page.getByText(/模拟保存失败/).waitFor()
    await expect(input).toHaveValue(value)
    await expect(button('保存设置')).toBeEnabled()
    assert.deepEqual(writes,[{method:'PUT',key:'/gateway',data:{...state.gateway.settings,address:value}}])
    console.log('✓ Gateway 写入失败后保留输入和原版本')
  })
  await scenario(async({go,page,button,dialog,responses,handlers,writes,expect})=>{
    const info=responses['/maintenance']
    info.files=[{id:'base',automatic:false,kind:'backup',bytes:10,at:now-400}]
    handlers.set('PUT /maintenance/backup-policy',reply=>reply({error:'模拟备份计划冲突'},409))
    handlers.set('POST /backups/base/restore',reply=>reply({error:'模拟副本生成失败'},409))
    await go('system&section=maintenance')
    const toggle=page.getByRole('switch',{name:'启用自动备份'})
    await expect(toggle).not.toBeChecked()
    await toggle.click()
    await expect(toggle).toBeChecked()
    await button('保存策略').click()
    await page.getByText('模拟备份计划冲突').waitFor()
    await expect(button('保存策略')).toBeEnabled()
    await button('生成恢复副本').click()
    await button('确认生成恢复副本',dialog).click()
    await dialog.getByText(/模拟副本生成失败/).waitFor()
    await expect(button('确认生成恢复副本',dialog)).toBeEnabled()
    assert.deepEqual(writes.map(w=>[w.method,w.key]),[['PUT','/maintenance/backup-policy'],['POST','/backups/base/restore']])
    assert.deepEqual(writes[0].data,{...info.schedule.policy,enabled:true})
    console.log('✓ 自动备份计划与恢复副本分别处理失败，互不替代、不自动重试')
  })
})
