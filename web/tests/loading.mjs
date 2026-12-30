import assert from 'node:assert/strict'
import {withBrowser,workspace} from './workspace-fixture.mjs'

// Block only the actual page/overlay chunk. A successful test requires a
// download attempt, a working recovery control and no network mutation.
await withBrowser(async browser=>{
  {
    const {page,button,responses,origin,handlers,writes,cleanup}=await workspace(browser)
    const chunks=[]
    const requests=[]
    page.on('request',req=>{
      const path=new URL(req.url()).pathname
      if(path.startsWith('/assets/') && path.endsWith('.js'))chunks.push(path)
      if(path.startsWith('/api/'))requests.push(path)
    })
    responses['/session']={authenticated:false}
    handlers.set('POST /login',reply=>reply({authenticated:true}))
    try{
      await page.goto(origin+'/#/?view=activity&section=versions')
      await button('登录').waitFor()
      assert.ok(!chunks.some(f=>/\/(App|activity|restore|import-dialog|nodes)-/.test(f)))
      assert.deepEqual(requests,['/api/v1/session'])
      await page.getByLabel('管理员凭据',{exact:true}).fill('workspace-test')
      await button('登录').click()
      await button('比较与恢复').waitFor()
      assert.ok(chunks.some(f=>f.includes('/App-')))
      assert.ok(chunks.some(f=>f.includes('/activity-')))
      assert.ok(!chunks.some(f=>f.includes('/restore-')||f.includes('/import-dialog-')))
      assert.deepEqual(writes.map(w=>w.key),['/login'])
      console.log('✓ 登录前只读取会话，登录后按书签加载活动页，未打开历史详情时不下载恢复面板')
    }finally{await cleanup()}
  }
  {
    const {page,button,go,dialog,cleanup,writes,handlers,expect}=await workspace(browser)
    const held=Promise.withResolvers()
    let started=false
    await page.route(/\/assets\/import-dialog-[^/]+\.js$/,async route=>{
      started=true
      await held.promise
      return route.continue()
    })
    handlers.set('POST /import/preview',reply=>reply({affected:[],warnings:[],impacts:{}}))
    try{
      await go('import')
      await button('加载 8 节点示例').click()
      await button('校验导入').click()
      await expect.poll(()=>started).toBe(true)
      await go('networks')
      await page.getByRole('table',{name:'全部网络'}).waitFor()
      held.resolve()
      await expect(button('确认创建独立网络',dialog)).toBeEnabled()
      await button('返回修改',dialog).click()
      await dialog.waitFor({state:'hidden'})
      await go('import')
      await button('校验导入').waitFor()
      assert.deepEqual(writes.map(w=>w.key),['/import/preview'])
      console.log('✓ 加载确认面板期间切页不会丢失导入草稿或提交创建请求')
    }finally{held.resolve();await cleanup()}
  }
  {
    const {page,go,state,cleanup,expect,writes}=await workspace(browser)
    const policy=state.policy
    const seed=policy.firewall.rules[0]
    policy.firewall.rules=Array.from({length:40},(_,i)=>({...seed,id:'item-'+i,name:'Rule '+i}))
    const held=Promise.withResolvers()
    let downloading=false
    await page.route(/\/assets\/firewall-[^/]+\.js$/,async route=>{
      downloading=true
      await held.promise
      return route.continue()
    })
    try{
      await go('firewall&focus=item-38')
      await expect.poll(()=>downloading).toBe(true)
      held.resolve()
      const row=page.locator('tr[data-result=true]')
      await expect(row).toContainText('Rule 38')
      await expect(row).toBeInViewport()
      assert.deepEqual(writes,[])
      console.log('✓ 冷加载完成后在长列表中定位关联资源')
    } finally {held.resolve();await cleanup()}
  }
  {
    const {page,go,cleanup,expect,writes}=await workspace(browser)
    const held=Promise.withResolvers()
    let downloading=false
    await page.route(/\/assets\/import-page-[^/]+\.js$/,async route=>{
      downloading=true
      await held.promise
      return route.continue()
    })
    try{
      await go('import')
      await expect.poll(()=>downloading).toBe(true)
      await go('nodes')
      const table=page.getByRole('table',{name:'网络内节点'})
      await table.waitFor()
      const done=page.waitForResponse(/\/assets\/import-page-[^/]+\.js$/)
      held.resolve()
      await (await done).finished()
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
      await expect(table).toBeVisible()
      await expect(page.getByRole('tab',{name:'全部节点',selected:true})).toBeVisible()
      assert.deepEqual(writes,[])
      console.log('✓ 离页后模块才到达时，当前页面不会被原页面替换')
    } finally {held.resolve();await cleanup()}
  }
  for(const kind of ['firewall','config']){
    const {go,button,page,errors,expect,cleanup,dialog,state,writes}=await workspace(browser)
    const chunk=new RegExp('/assets/'+kind+'-[^/]+\\.js$')
    let intercepted=0
    await page.route(chunk,route=>{intercepted++;return route.abort('failed')})
    try{
      await go('nodes&detail='+state.network.nodes[0].id)
      const rail=page.getByRole('navigation',{name:'控制面'})
      await button('节点配置').waitFor()
      if(kind==='firewall'){
        await button('防火墙',rail).click()
        await expect.poll(()=>intercepted).toBeGreaterThan(0)
        await page.getByText('无法加载页面资源。',{exact:true}).waitFor()
        await button('节点',rail).click()
        await page.getByRole('table',{name:'网络内节点'}).waitFor()
        await button('防火墙',rail).click()
        await page.unroute(chunk)
        await button('重新加载页面').click()
        await page.getByRole('table',{name:'网络规则'}).waitFor()
      }else{
        const field=page.getByLabel('搜索节点',{exact:true})
        await field.fill(state.network.nodes[0].name)
        await button('节点配置').click()
        await expect.poll(()=>intercepted).toBeGreaterThan(0)
        await dialog.getByText('无法加载操作面板。',{exact:true}).waitFor()
        await button('关闭',dialog).last().click()
        await dialog.waitFor({state:'hidden'})
        await expect(field).toHaveValue(state.network.nodes[0].name)
        await expect(button('节点配置')).toBeEnabled()
      }
      await expect(rail).toBeVisible()
      assert.deepEqual(writes,[])
      assert.deepEqual(errors,[])
      console.log('✓ '+kind+' 下载失败时工作区可用、可恢复且没有写入')
    }finally{await cleanup()}
  }
})
