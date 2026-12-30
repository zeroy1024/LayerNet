import assert from 'node:assert/strict'
import {withBrowser,workspace} from './workspace-fixture.mjs'

// Block only the actual page/overlay chunk. A successful test requires a
// download attempt, a working recovery control and no network mutation.
await withBrowser(async browser=>{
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
