import assert from 'node:assert/strict'

export const choice = (scope,name) => scope.getByRole('combobox',{name,exact:true})

// Select and Combobox render their lists in a portal outside the form.
export async function choose(scope,name,label,{searchLabel,empty=false,multiple=false,touch=false,keyboard=false}={}) {
  const trigger = choice(scope,name)
  const page = trigger.page()
  if (keyboard) await trigger.press('Enter')
  else if (touch) await trigger.tap()
  else await trigger.click()

  const list = page.getByRole('listbox')
  await list.waitFor()
  if (empty) {
    await list.getByRole('option').first().waitFor()
    assert.equal(await list.getByRole('option',{selected:true}).count(),0,'失效书签不应自动选择其他网络')
  }
  if (searchLabel) await page.getByLabel(searchLabel,{exact:true}).fill(label)
  // Searchable rows show an additional CIDR or IP after the exact name.
  const item = searchLabel
    ? list.getByRole('option').filter({has:page.getByText(label,{exact:true})})
    : list.getByRole('option',{name:label,exact:true})
  if (touch) await item.tap()
  else await item.click()
  if (multiple && await scope.getByRole('combobox',{name,exact:true,expanded:true}).isVisible())
    await page.keyboard.press('Escape')
  await list.waitFor({state:'hidden'})
}

export const chooseNetwork = (page,name,{empty=false}={}) =>
  choose(page,'切换网络',name,{searchLabel:'搜索网络',empty})

export async function openNetworks(page) {
  await choose(page,'切换网络','管理全部网络')
  await page.getByRole('tab',{name:'全部网络',exact:true,selected:true}).waitFor()
}

export async function editNetworkFromList(page,name) {
  const row = page.getByRole('table',{name:'全部网络'}).getByRole('row')
    .filter({has:page.getByText(name,{exact:true})})
  await row.getByRole('button',{name:'设置',exact:true}).click()
  await page.getByRole('tab',{name:'常规与地址',exact:true,selected:true}).waitFor()
  await choice(page,'切换网络').getByText(name,{exact:true}).waitFor()
  const main = page.getByRole('main')
  await expectValue(main.getByLabel('网络名称'),name)
  return main
}

// Reopen the saved network so the editor that submitted the change cannot
// supply a stale value. Return to the list for the caller's next action.
export async function checkDefaultMtu(page,name,mtu) {
  await openNetworks(page)
  const editor = await editNetworkFromList(page,name)
  await expectValue(editor.getByRole('spinbutton',{name:'默认 MTU（字节）',exact:true}),String(mtu))
  await openNetworks(page)
}

export async function expectValue(field,value) {
  // Import only after the runner has isolated Playwright's home and temp dir.
  const {expect} = await import('playwright/test')
  await expect(field).toBeVisible()
  await expect(field).toHaveValue(value)
}

// Exercise the portal, not a hidden form input. The review context blocks writes.
export async function reviewChoices(page,url,network,touch,step) {
  const {expect} = await import('playwright/test')
  const press = el=>touch ? el.tap() : el.click()
  const dialog = page.getByRole('dialog')
  const button = name=>page.getByRole('button',{name,exact:true})
  const list = page.getByRole('listbox')
  const option = text=>list.getByRole('option').filter({hasText:text}).first()
  // Select may retain its labels under a hidden Positioner after unmounting the list.
  const closed = async ()=>{
    await list.waitFor({state:'hidden'})
    await expect(page.locator('[data-slot=combobox-content]:visible,[data-slot=select-content]:visible')).toHaveCount(0)
  }
  const escape = async ()=>{await page.keyboard.press('Escape');await closed()}
  const cancel = async ()=>{
    await press(dialog.getByRole('button',{name:'取消',exact:true}))
    await dialog.waitFor({state:'hidden'})
  }
  async function menu(type) {
    const popup = page.locator('[data-slot='+type+'-content][data-open]')
    await list.waitFor()
    await expect(popup).toBeVisible()
    assert.equal(await page.locator('select,datalist,input[list]').count(),0,'页面出现原生选择控件')
    assert.ok(await popup.evaluate(async el=>{
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
      await Promise.allSettled(el.getAnimations().map(a=>a.finished))
      const r = el.getBoundingClientRect()
      return r.left>=-1 && r.top>=-1 && r.right<=innerWidth+1 && r.bottom<=innerHeight+1 &&
        el.scrollWidth<=el.clientWidth+1
    }),type+' 菜单溢出视口')
  }

  step('网络与拓扑节点')
  await page.goto(url('connections'))
  const trigger = choice(page,'拓扑节点')
  await trigger.waitFor()
  await press(choice(page,'切换网络'))
  await menu('combobox')
  await page.getByLabel('搜索网络',{exact:true}).fill(network.cidr)
  await option(network.name).waitFor()
  await escape()
  const selected = network.nodes[1]
  if (touch) await trigger.tap()
  else await trigger.press('Enter')
  await menu('combobox')
  await expect(list.getByRole('option')).toHaveCount(network.nodes.length)
  const search = page.getByLabel('搜索拓扑节点',{exact:true})
  await search.fill('missing-choice.invalid')
  await page.getByText('没有匹配的节点',{exact:true}).waitFor()
  await search.fill(selected.ip)
  await option(selected.name).waitFor()
  if (touch) await option(selected.name).tap()
  else await search.press('Enter')
  await closed()
  await expect(trigger).toHaveText(selected.name)
  await expect(page.getByRole('region',{name:'节点流量'})).toBeVisible()
  if (!touch) await expect(trigger).toBeFocused()
  await press(trigger)
  await expect(list.getByRole('option',{selected:true})).toContainText(selected.name)
  await escape()

  step('服务协议、监听地址与目标 IPv4')
  await page.goto(url('services'))
  await press(button('发布服务'))
  await press(choice(dialog,'传输协议'))
  await menu('select')
  await press(option('UDP'))
  await closed()
  await expect(choice(dialog,'传输协议').locator('[data-slot=select-value]')).toHaveText('UDP')
  await expect(choice(dialog,'监听地址')).toHaveCount(0)
  await expect(choice(dialog,'目标 IPv4')).toHaveCount(0)
  const bind = dialog.getByLabel('监听地址',{exact:true})
  await expectValue(bind,'127.0.0.1')
  if (await bind.getAttribute('readonly')===null) {
    await bind.fill('0.0.0.0')
    await expect(dialog.getByText(/可能包含公网接口/)).toBeVisible()
  }
  const target = dialog.getByLabel('目标 IPv4',{exact:true})
  await target.fill(selected.name)
  await expect(target).toHaveAttribute('aria-invalid','true')
  await target.fill(selected.ip)
  await expect(target).toHaveAttribute('aria-invalid','false')
  await expect(dialog.getByText('节点 · '+selected.name,{exact:true})).toBeVisible()
  await target.fill('192.168.178.44')
  await expectValue(target,'192.168.178.44')
  await cancel()

  step('防火墙仅接受地址，通配符与具体范围互斥')
  await page.goto(url('firewall'))
  await press(button('添加规则'))
  const sources = dialog.getByLabel('源地址',{exact:true})
  await expect(choice(dialog,'来源对象')).toHaveCount(0)
  await sources.fill(network.nodes[0].name)
  await expect(sources).toHaveAttribute('aria-invalid','true')
  await sources.fill('*, '+selected.ip)
  await expect(dialog.getByText(/必须单独使用/)).toBeVisible()
  await sources.fill(selected.ip)
  await expect(dialog.getByText(selected.name,{exact:true})).toBeVisible()
  await sources.fill('*')
  await expect(sources).toHaveAttribute('aria-invalid','false')
  await expect(dialog.getByText(selected.name,{exact:true})).toHaveCount(0)
  await cancel()

  step('访问检查输入具体 IP、识别关联节点和重置')
  await press(button('访问检查'))
  const main=page.getByRole('dialog',{name:'访问检查'})
  await main.getByRole('heading',{name:'访问检查'}).waitFor()
  await expect(dialog).toHaveCount(1)
  const src=main.getByLabel('源 IP',{exact:true}),dst=main.getByLabel('目标 IP',{exact:true})
  await src.fill(network.nodes[0].ip)
  await dst.fill(selected.ip)
  await expect(main.getByText(selected.name,{exact:true})).toBeVisible()
  await dst.fill('192.168.178.0/24')
  await expect(button('检查匹配')).toBeDisabled()
  await dst.fill('192.168.178.12')
  await main.getByLabel('源端口').fill('45678')
  await press(button('重置'))
  await expectValue(src,'')
  await expectValue(dst,'')
  await expectValue(main.getByLabel('源端口'),'')
  await press(button('关闭'))
  await main.waitFor({state:'hidden'})
  await expect(page.getByRole('tab',{name:'访问规则',selected:true})).toBeVisible()
}
