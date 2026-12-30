import {workspace,withBrowser} from './workspace-fixture.mjs'
import assert from 'node:assert/strict'

await withBrowser(async browser=>{
  for(const [width,height] of [[320,640],[390,844],[760,820]]){
    const {page,go,button,expect,state:{network,policy},writes,cleanup}=await workspace(browser,{
      stream:true,width,height,theme:width===320?'dark':'light',
    })
    const [node,second]=network.nodes
    const long=network.nodes.at(-1)
    Object.assign(long,{name:'长名称Gateway0123456789'.repeat(3),revoked:true})
    const rows=page.locator('.node-row')
    const row=rows.first()
    const toggle=button('关联资源 '+node.name,row)
    const group=row.getByRole('group',{name:node.name+' 关联资源'})
    try{
      await go('nodes')
      await expect(toggle).toHaveAttribute('aria-expanded','false')
      await expect(group).toHaveCount(0)
      await expect(row).toContainText('全部继承')
      await expect(row).toContainText(node.ip)
      await expect(row).toContainText('已同步')
      await expect(button('配置',row)).toBeVisible()
      const gap=await rows.last().evaluate(el=>{
        const bounds=selector=>el.querySelector(selector).getBoundingClientRect()
        return bounds('.node-presence').left-bounds('.node-identity').right
      })
      assert.ok(gap>=4,'长名称与状态重叠')
      const inset=await row.evaluate(el=>{
        const css=getComputedStyle(el)
        return [css.paddingTop,css.paddingRight,css.paddingBottom,css.paddingLeft].map(parseFloat)
      })
      assert.ok(inset.every(px=>px===inset[0] && px%4===0),'卡片内距未按设计规范等距对齐')
      const collapsed=(await row.boundingBox()).height
      assert.ok(collapsed<180,'普通节点卡片过高 '+collapsed)
      assert.ok((await toggle.boundingBox()).height>=44,'展开按钮热区过小')
      await toggle.tap()
      await expect(group).toBeVisible()
      await expect(toggle).toHaveAttribute('aria-expanded','true')
      await expect(page.locator('.node-inspector')).toHaveCount(0)
      await expect(button(node.name+' 服务 1',group)).toBeVisible()
      await expect(button(node.name+' 防火墙 1',group)).toBeVisible()
      await expect(group.locator('[data-title=路由]')).toHaveText('0')
      await expect(group.getByRole('button',{name:/路由/})).toHaveCount(0)
      assert.ok(await row.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
      await button(node.name+' 服务 1',group).tap()
      await expect(page.getByRole('table',{name:'服务'})).toContainText(policy.services[0].name)
      await expect(page.locator('.related-scope')).toContainText(node.name)
      await page.goBack()
      await expect(group).toBeVisible()
      await toggle.focus()
      await page.keyboard.press('Space')
      await expect(group).toHaveCount(0)
      await page.keyboard.press('Enter')
      await expect(group).toBeVisible()
      await expect(button('关联资源 '+second.name)).toHaveAttribute('aria-expanded','false')
      await page.setViewportSize({width:1024,height:768})
      await expect(toggle).toHaveCount(0)
      await expect(button(node.name+' 服务 1',row)).toBeVisible()
      await page.setViewportSize({width,height})
      await expect(group).toBeVisible()
      await go('nodes&section=pending')
      await expect(rows).toHaveCount(1)
      await expect(rows.getByRole('button',{name:/关联资源/})).toHaveCount(0)
      await expect(rows.getByRole('button',{name:/轮换/})).toBeVisible()
      assert.deepEqual(writes,[])
      console.log('✓ '+width+'px 节点卡片收起 '+collapsed+'px，触控、键盘、返回定位、跨断点切换和待接入操作')
    }finally{await cleanup()}
  }
})
