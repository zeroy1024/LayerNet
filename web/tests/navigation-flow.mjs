import assert from 'node:assert/strict'
import {chooseNetwork} from './choices.mjs'
import {id,withBrowser,workspace} from './workspace-fixture.mjs'
import {pages} from './workspace-pages.mjs'

await withBrowser(async browser=>{
  const {page,expect,state,writes,go,origin,cleanup}=await workspace(browser)
  const params=()=>Object.fromEntries(new URLSearchParams(new URL(page.url()).hash.split('?')[1]))
  const loaded=async title=>{
    await page.getByRole('tab',{name:title,exact:true,selected:true}).waitFor()
    await page.waitForFunction(t=>document.title.startsWith(t+' ·') &&
      document.querySelector('main')?.innerText.trim() &&
      !document.querySelector('main .loading-line,main [aria-busy=true]'),title)
  }
  try {
    let previous
    for(const [route,title] of pages) {
      await go(route.replace('/','&section='))
      await loaded(title)
      const current=params()
      await page.reload()
      await loaded(title)
      assert.deepEqual(params(),current)
      if(previous) {
        await page.goBack()
        await loaded(previous.title)
        assert.deepEqual(params(),previous.params)
        await page.goForward()
        await loaded(title)
        assert.deepEqual(params(),current)
      }
      previous={title,params:current}
    }
    console.log('✓ '+pages.length+' 个页面的直达链接、刷新、后退和前进')
    await go('nodes&detail='+state.network.nodes[0].id)
    await page.locator('.node-inspector').waitFor()
    await chooseNetwork(page,state.other.name)
    await expect.poll(params).toEqual({view:'nodes',network:state.other.id,section:''})
    await page.goBack()
    await page.locator('.node-inspector').waitFor()
    await page.keyboard.press('Control+k')
    await page.getByLabel('搜索网络、节点或功能',{exact:true}).fill('Laptop')
    await page.getByRole('option',{name:/Laptop/}).click()
    await page.getByRole('table',{name:'VPN 设备'}).waitFor()
    assert.deepEqual(params(),{view:'vpn',network:state.network.id,vpn_network:id(6),focus:id(7)})
    await page.getByRole('tab',{name:'VPN 网络'}).click()
    await expect.poll(params).toEqual({view:'vpn',network:state.network.id})
    for(const [query,label,target] of [
      [state.network.nodes[0].ip+':8080','HTTP',id(2)],
      [state.network.nodes[1].ip,'工作站访问',id(4)],
    ]) {
      await page.keyboard.press('Control+k')
      await page.getByLabel('搜索网络、节点或功能',{exact:true}).fill(query)
      await page.getByRole('option',{name:new RegExp(label)}).click()
      await expect(page.locator('main [data-result=true]')).toContainText(label)
      assert.equal(params().focus,target)
    }
    await page.goto(origin+'/#/?view=nodes&network='+id(999))
    await page.getByText(/所选网络不存在或已删除/).waitFor()
    await page.getByRole('button',{name:'查看全部网络',exact:true}).click()
    await loaded('全部网络')
    await page.setViewportSize({width:390,height:844})
    await page.getByRole('button',{name:'更多',exact:true}).click()
    await page.getByRole('dialog').getByRole('button',{name:'系统',exact:true}).click()
    await loaded('控制面')
    await page.getByRole('dialog').waitFor({state:'hidden'})
    assert.deepEqual(writes,[])
    console.log('✓ 切换网络清除资源定位、搜索 VPN 设备、失效链接和手机菜单')
  } finally {await cleanup()}
})
