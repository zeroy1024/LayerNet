// Authenticate once per browser, then allow read-only access to the selected loopback preview.
import {readFileSync} from 'node:fs'
import {chrome} from './browser-path.mjs'
import {strict as assert} from 'node:assert'
import {access, mkdir, mkdtempDisposable, realpath} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {overviewChecks} from './overview.mjs'
import {choose,expectValue,reviewChoices} from './choices.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const local = join(root, '.local')
const views = [
  ['networks', /全部网络|网络管理/, '新建网络', '网络名称'],
  ['overview', /实时吞吐/],
  ['nodes', /网络内节点|网络节点/, '接入节点', '节点名称'],
  ['connections', /网络连接|网络拓扑/],
  ['routes', /子网路由|路由管理/, '新增路由', '路由名称'],
  ['routes&section=exit', /出口网关|提供出口/],
  ['services', /端口转发|服务管理/, '发布服务', '服务名称'],
  ['firewall', /访问规则|防火墙/, '添加规则', '规则名称'],
  ['vpn', /VPN 网络/, '新建 VPN 网络', 'VPN 网络名称'],
  ['vpn&section=gateways', /接入网关/],
  ['activity', /事件与日志|配置版本/],
  ['network', /^常规与地址$/, '编辑地址池', '起始地址'],
  ['network&section=mesh', /组网与中继/],
  ['network&section=dns', /DNS 管理/],
  ['network&section=security', /接入安全/],
  ['network&section=engine', /引擎默认/],
  ['system&section=gateway', /^Gateway$/],
  ['system&section=account', /账户与安全/],
  ['system&section=appearance', /界面外观/],
  ['system&section=maintenance', /系统维护/],
  ['import', /导入网络|选择网络草稿/],
  ['system', /控制面|系统设置/],
]
const interactionsOnly = process.env.LAYERNET_INTERACTIONS === '1'
const reduced = process.env.LAYERNET_REDUCED_MOTION === '1'
const sizes = interactionsOnly ? [[1440,900]] : [[1440, 900], [820, 1024], [390, 844], [320, 640]]
let step = '启动'
const issues = new Set()

function target() {
  const arg = process.argv[2] ?? ''
  assert.ok(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/?$/.test(arg) && process.argv.length === 3,
    '用法：node web/tests/design-review.mjs http://127.0.0.1:<端口>')
  return new URL(arg).origin
}

async function guard(context, origin) {
  await context.routeWebSocket('**/*', socket => socket.close())
  await context.route('**/*', async route => {
    const req = route.request()
    const url = new URL(req.url())
    if (req.method() !== 'GET' || url.origin !== origin) {
      issues.add(step + ' · 拦截了非 GET 或外部请求')
      return route.abort()
    }
    // No need to keep a streaming request open during the layout review.
    if (url.pathname === '/api/v1/stream') return route.fulfill({contentType:'text/event-stream',body:''})
    try {
      const response = await route.fetch({maxRedirects:0})
      if (response.status() >= 300 && response.status() < 400) {
        issues.add(step + ' · 拦截了重定向')
        return route.abort()
      }
      await route.fulfill({response})
    } catch {
      await route.abort().catch(()=>{})
    }
  })
}

const button = (parent,name) => parent.getByRole('button', {name,exact:typeof name === 'string'}).first()

async function activate(locator, touch, trial = false) {
  await locator.waitFor()
  const rect = await locator.boundingBox()
  const min = touch ? 32 : 24
  if (!rect || Math.min(rect.width,rect.height) < min - 0.5) {
    const size = rect ? Math.round(rect.width)+' × '+Math.round(rect.height) : '不可见'
    issues.add(step + ' · 操作区域 ' + size + '，最小边应达到 ' + min + 'px')
  }
  if (touch) await locator.tap({trial})
  else await locator.click({trial})
}

async function layout(page, overlay=false) {
  // The portal can be visible while Base UI still has its entry offset.
  // Wait for that state to clear before sampling the active transitions.
  if (overlay) await page.waitForFunction(()=>{
    const panel=document.querySelector('[data-slot=dialog-content],[data-slot=sheet-content],[data-slot=alert-dialog-content]')
    return panel && !panel.hasAttribute('data-starting-style') && !panel.hasAttribute('data-ending-style')
  })
  const result = await page.evaluate(async overlay => {
    await document.fonts.ready
    if (overlay) {
      const panel = document.querySelector('[data-slot=dialog-content],[data-slot=sheet-content],[data-slot=alert-dialog-content]')
      if (panel) {
        await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
        await Promise.allSettled(panel.getAnimations().map(a=>a.finished))
      }
    }
    await new Promise(resolve => requestAnimationFrame(()=>requestAnimationFrame(resolve)))
    const root = document.documentElement
    const viewport = document.getElementById('page-viewport')
    const excess = Math.max(root.scrollWidth, document.body.scrollWidth, viewport.scrollWidth) - root.clientWidth
    const reserved = [...document.querySelectorAll('[data-scroll-viewport]')].some(el=>{
      if (!el.clientWidth || !el.clientHeight) return false
      const css = getComputedStyle(el)
      const x = el.offsetWidth-el.clientWidth-parseFloat(css.borderLeftWidth)-parseFloat(css.borderRightWidth)
      const y = el.offsetHeight-el.clientHeight-parseFloat(css.borderTopWidth)-parseFloat(css.borderBottomWidth)
      return x>1 || y>1
    })
    // Wide tables and matrices can scroll locally. The whole page and form
    // fields must still fit, even if an ancestor is hiding overflow.
    const bounds = el => {
      const {left,right,top,bottom} = el.getBoundingClientRect()
      return left >= -1 && right <= root.clientWidth+1 && top >= -1 && bottom <= innerHeight+1
    }
    const dialog = overlay && document.querySelector('[data-slot=dialog-content],[data-slot=sheet-content],[data-slot=alert-dialog-content]')
    const clipped = dialog && [...dialog.querySelectorAll('input,textarea,button,[role="combobox"]')]
      .filter(el=>el.clientWidth > 2 && el.clientHeight > 2).some(el => {
        const rect = el.getBoundingClientRect()
        const area = dialog.getBoundingClientRect()
        return rect.left < area.left-1 || rect.right > area.right+1
      })
    const surfaces = document.querySelectorAll('.body-fields,.summary,.ln-form,[data-slot=alert],tr[data-slot=table-row]')
    const misaligned = [...surfaces].some(el=>{
      const css = getComputedStyle(el)
      if (css.display === 'table-row' || !el.clientWidth) return false
      const inset = [css.paddingTop,css.paddingRight,css.paddingBottom,css.paddingLeft].map(parseFloat)
      return inset.some(px => px !== inset[0] || px % 4 !== 0)
    })
    const visiblePanels = [...document.querySelectorAll('main [role=tabpanel]')].filter(panel=>panel.getClientRects().length)
    const misplaced = [...document.querySelectorAll('[role=tablist]')].some(tabs=>{
      if(!tabs.getClientRects().length) return false
      const active=tabs.querySelector('[role=tab][aria-selected=true]')
      const [panel]=visiblePanels
      if(!active || visiblePanels.length!==1 || active.getAttribute('aria-controls')!==panel.id ||
        panel.getAttribute('aria-labelledby')!==active.id) return true
      const main=panel.closest('main'), css=getComputedStyle(main)
      const contentWidth=main.clientWidth-parseFloat(css.paddingLeft)-parseFloat(css.paddingRight)
      const bar=tabs.getBoundingClientRect(), body=panel.getBoundingClientRect()
      return main.contains(tabs) || body.top+viewport.scrollTop<bar.bottom-1 || body.width<contentWidth-1 ||
        [...tabs.querySelectorAll('[role=tab]')].some(tab=>tab.scrollWidth>tab.clientWidth+1)
    })
    const stackedToolbar = innerWidth >= 1024 && [...document.querySelectorAll('.feature-actions:has(> .resource-search)')].some(bar => {
      const items = [...bar.children].filter(el => el.getClientRects().length)
      if (items.length < 2) return false
      const cy = el => { const r = el.getBoundingClientRect(); return r.top + r.height / 2 }
      const first = cy(items[0])
      return items.some(el => Math.abs(cy(el) - first) > 8)
    })
    return {excess, reserved, misaligned, misplaced, stackedToolbar, dialog:!overlay || (dialog && bounds(dialog) && !clipped)}
  }, overlay)
  if (result.excess > 1) issues.add(step + ' · 横向溢出 ' + result.excess + 'px')
  if (result.reserved) issues.add(step+' · 滚动条占用了内容区域')
  if (result.misplaced) issues.add(step+' · 顶部标签与正文面板未关联、遮挡或宽度不足')
  if (result.misaligned) issues.add(step + ' · 容器四边内距未按 4px 等距对齐')
  if (result.stackedToolbar) issues.add(step + ' · 桌面端工具栏搜索框与操作按钮异常纵向换行')
  if (!result.dialog) issues.add(step + ' · 弹层或其控件超出可视范围')
}

async function form(page, action, label, touch) {
  step += ' · ' + action
  await activate(button(page.getByRole('main'),action),touch)
  const dialog = page.locator('[data-slot=dialog-content], [data-slot=alert-dialog-content], [data-slot=sheet-content]')
  const field = dialog.getByLabel(label).and(dialog.locator('input, textarea')).first()
  await field.waitFor()
  await layout(page,true)
  const close = button(dialog,'关闭')
  const box = await close.boundingBox()
  const target = page.viewportSize().width <= 760 ? 44 : 36
  assert.ok(box && Math.min(box.width,box.height) >= target, '关闭按钮热区过小')
  const input = label === '起始地址' ? '10.42.0.108' : 'Lab-Review'
  await field.fill(input)
  await expectValue(field,input)
  await page.keyboard.press('Tab')
  assert.ok(await dialog.evaluate(el=>el.contains(document.activeElement)), '键盘焦点离开弹层')
  if (action==='节点配置') {
    // Closing a dirty sheet asks for confirmation. Cancel once to check the
    // input survived, then discard explicitly before leaving the inspector.
    const prompt=page.getByRole('alertdialog',{name:'放弃未保存的修改？'})
    await activate(close,touch)
    await activate(button(prompt,'取消'),touch)
    await prompt.waitFor({state:'hidden'})
    await expectValue(field,input)
    await activate(close,touch)
    await activate(button(prompt,'放弃修改'),touch)
    await prompt.waitFor({state:'hidden'})
  } else await activate(button(dialog,'取消'),touch)
  await dialog.waitFor({state:'hidden'})
}

async function login(context, origin, touch, colorScheme) {
  const page = await context.newPage()
  try {
    page.setDefaultTimeout(9000)
    page.on('pageerror',()=>issues.add(step+' · 登录脚本异常'))
    await page.emulateMedia({colorScheme})
    await page.route(origin+'/api/v1/session',route=>route.request().method() === 'GET'
      ? route.fulfill({json:{authenticated:false}})
      : route.fallback())
    await page.goto(origin+'/#/?view=networks',{waitUntil:'domcontentloaded'})
    await page.getByRole('heading',{name:/登录控制面/}).waitFor()
    const token = page.getByLabel('管理员凭据',{exact:true})
    assert.ok(await token.getAttribute('type') === 'password', '登录凭据未隐藏')
    await token.fill('design-review')
    await activate(button(page,'登录'),touch,true)
    await layout(page)
  } finally {
    await page.close()
  }
}

async function longNames(page, origin, data, network) {
  const sample = structuredClone(data)
  const item = sample.networks.find(n => n.id === network.id)
  item.name = 'A'.repeat(48)
  item.nodes[0].name = 'W'.repeat(32)
  const url = origin+'/api/v1/networks'
  // Override display text in this tab only. No network writes are permitted.
  await page.route(url,route => route.request().method() === 'GET'
    ? route.fulfill({json:sample}) : route.fallback())
  await page.reload()
  for (const name of [item.name, item.nodes[0].name]) {
    const label = page.getByRole('table').getByText(name,{exact:true}).filter({visible:true}).first()
    await label.waitFor()
    assert.ok(await label.evaluate(el=>{
      const button = el.closest('button')
      if (!button) return false
      const a = el.getBoundingClientRect(), b = button.getBoundingClientRect()
      return a.top >= b.top-1 && a.bottom <= b.bottom+1 && el.scrollWidth <= el.clientWidth+1
    }), '长名称超出按钮')
    await layout(page)
    if (name === item.name) await label.click()
  }
  await layout(page)
}

async function review(page, origin, width, height, touch) {
  step = width + 'px · 读取预览'
  const [response] = await Promise.all([
    page.waitForResponse(origin+'/api/v1/networks'),
    page.goto(origin,{waitUntil:'domcontentloaded'}),
  ])
  const data = await response.json()
  const network = data.networks?.find(item=>item.nodes.length === 8)
  assert.ok(network,'请指定已预置 8 节点的本机预览')
  const url = view => origin+'/#/?view='+view+'&network='+encodeURIComponent(network.id)
  const main = page.getByRole('main')
  const nodeName = node => main.getByText(node.name,{exact:true}).filter({visible:true}).first()
  await page.getByRole('tab',{name:'网络概览',selected:true}).waitFor()

  const selectTab = async name => {
    await activate(page.getByRole('tab',{name,exact:true}),touch)
    await page.getByRole('tab',{name,exact:true,selected:true}).waitFor()
    await main.getByRole('tabpanel',{name,exact:true}).waitFor()
    await layout(page)
  }
  const colors = () => page.evaluate(()=>[document.documentElement, document.body,
    document.querySelector('main')].map(el=>{
      const style=getComputedStyle(el)
      return style.backgroundColor+' '+style.color
    }).join('|'))
  const light = await colors()
  const darkButton = button(page,/切换深色|深色外观|深色模式/)
  const lightButton = button(page,/切换浅色|浅色外观|浅色模式/)
  for (const theme of ['浅色','深色']) {
    if (theme === '深色') {
      step = width + 'px · 深色切换'
      await activate(darkButton,touch)
      await lightButton.waitFor()
      await layout(page)
      assert.ok(await colors() !== light, '主题切换未改变页面配色')
      await page.reload()
      await lightButton.waitFor()
      assert.ok(await colors() !== light, '刷新后未保留深色外观')
    }
    step = width + 'px · ' + theme + ' · 登录页'
    await login(page.context(),origin,touch,theme === '浅色' ? 'light' : 'dark')
    for (const [view, heading, action, field] of views) {
      step = width + 'px · ' + theme + ' · ' + view
      await page.goto(url(view),{waitUntil:'domcontentloaded'})
      await main.getByRole('heading',{name:heading}).first().waitFor()
      await layout(page)
      if (view==='firewall') {
        assert.equal(await page.getByRole('tab',{name:'访问检查'}).count(),0)
        await activate(button(main,'访问检查'),touch)
        const check=page.getByRole('dialog',{name:'访问检查'})
        await check.waitFor()
        await layout(page,true)
        await activate(button(check,'关闭'),touch)
        await check.waitFor({state:'hidden'})
      }
      if (view === 'overview') {
        const extended=(width===1440 && theme==='浅色') || (width===320 && theme==='深色')
        await overviewChecks(page,network,touch,extended,label=>{step=width+'px · '+theme+' · '+label})
      }
      if (view === 'nodes') {
        await page.getByRole('tab',{name:'全部节点',selected:true}).waitFor()
        for (const node of network.nodes) await nodeName(node).waitFor()
        const search = main.getByLabel('搜索节点').first()
        const [match, other] = network.nodes.toSorted((a,b)=>b.ip.length-a.ip.length)
        await search.fill(match.ip)
        await nodeName(other).waitFor({state:'hidden'})
        await nodeName(match).waitFor()
        await search.fill('')
        await nodeName(other).waitFor()
        await choose(main,'节点状态','待接入',{touch})
        const waiting=network.nodes.filter(n=>n.state==='waiting')
        const hint=main.getByText(/在 EasyTier 客户端填入已保存的管理地址/)
        if (waiting.length) {
          await hint.waitFor()
          for (const node of waiting) await nodeName(node).waitFor()
        } else {
          await main.getByText('当前没有待接入的节点',{exact:true}).waitFor()
          assert.equal(await hint.count(),0)
        }
        await choose(main,'节点状态','全部状态',{touch})
        await nodeName(match).waitFor()
        await activate(button(main,match.name),touch)
        const inspector = main.getByRole('region',{name:'节点详情'})
        await inspector.waitFor()
        await inspector.getByRole('heading',{name:match.name,exact:true}).waitFor()
        await layout(page)
        if (width >= 1200) {
          await main.getByRole('table',{name:'网络内节点'}).waitFor()
          await activate(button(main,other.name),touch)
          await inspector.getByRole('heading',{name:other.name,exact:true}).waitFor()
        }
        await form(page,'节点配置','节点名称',touch)
        await activate(button(inspector,'关闭节点详情'),touch)
        await inspector.waitFor({state:'hidden'})
        await main.getByRole('table',{name:'网络内节点'}).waitFor()
      }
      if (view==='networks') {
        assert.equal(await main.getByRole('table',{name:'网络内节点'}).count(),0)
        const networkButton = main.getByRole('table',{name:'全部网络'}).getByRole('button')
          .filter({has:page.getByText(network.name,{exact:true})})
        await activate(networkButton,touch)
        await page.getByRole('tab',{name:'网络概览',selected:true}).waitFor()
        await choose(page,'切换网络','管理全部网络',{touch})
        await main.getByRole('table',{name:'全部网络'}).waitFor()
        await activate(button(main,'查看 '+network.name+' 的节点'),touch)
        await main.getByRole('table',{name:'网络内节点'}).waitFor()
        assert.equal(await main.getByRole('table',{name:'全部网络'}).count(),0)
        await activate(button(main,'返回全部网络'),touch)
        await main.getByRole('table',{name:'全部网络'}).waitFor()
      }
      if (view === 'connections') {
        assert.equal(await page.getByRole('tab',{name:'节点流量'}).count(),0)
        for (const mode of ['链路矩阵','路径分析','网络拓扑']) {
          step = width + 'px · ' + theme + ' · ' + mode
          await selectTab(mode)
          if (mode === '链路矩阵') await main.getByRole('table',{name:mode}).waitFor()
          if (mode === '路径分析') await main.getByRole('heading',{name:/的路由表/}).waitFor()
          if (mode === '网络拓扑') await main.getByRole('combobox',{name:'拓扑节点'}).waitFor()
        }
      }
      if (view==='network') {
        await main.getByLabel('网络名称').waitFor()
        await main.getByRole('button',{name:'编辑地址池'}).waitFor()
        await selectTab('组网与中继')
        assert.equal(await main.getByLabel('默认 MTU').count(),0)
        if (theme==='浅色' && width===1440) {
          await page.reload()
          await page.getByRole('tab',{name:'组网与中继',selected:true}).waitFor()
          await page.goBack()
          await page.getByRole('tab',{name:'常规与地址',selected:true}).waitFor()
          await page.goForward()
          await page.getByRole('tab',{name:'组网与中继',selected:true}).waitFor()
        }
        await selectTab('常规与地址')
      }
      if (view==='network&section=engine') {
        const group = button(main,'直连与打洞')
        const search = main.getByLabel('搜索引擎参数')
        const limit = main.getByLabel('接收限速（B/s）',{exact:true})
        await activate(group,touch)
        await search.fill('传输与性能')
        await limit.fill('0')
        assert.equal(await limit.getAttribute('aria-invalid'),'true')
        await search.fill('没有这个参数')
        await main.getByText('没有匹配的引擎参数。').waitFor()
        assert.ok(await button(main,/预览变更/).isDisabled())
        await activate(button(main,'接收限速（B/s）'),touch)
        assert.equal(await limit.inputValue(),'0')
        await activate(button(main,'放弃更改'),touch)
        await activate(button(main,'清除搜索'),touch)
        assert.equal(await group.getAttribute('aria-expanded'),'true')
        await layout(page)
      }
      if (view==='system&section=gateway') {
        const address = main.getByRole('textbox',{name:'接入地址'})
        const original = await address.inputValue()
        await address.fill(original==='gateway.example.test:443'?'gateway.example.test:8443':'gateway.example.test:443')
        await button(main,/^(保存设置|预览变更)$/).waitFor()
        await layout(page)
        await activate(button(main,'取消'),touch)
        assert.ok(await address.inputValue()===original,'取消后应恢复接入地址')
        assert.equal(await button(main,/^(保存设置|预览变更)$/).count(),0)
      }
      if (view==='system&section=maintenance') {
        await activate(button(main,/系统日志/),touch)
        await main.getByText('控制面启动',{exact:true}).waitFor()
        await layout(page)
        // Creation now writes immediately. This preview must remain read-only.
        assert.ok(await button(main,'创建备份').isEnabled())
      }
      if (view==='routes' || view==='routes&section=exit') {
        assert.equal(await main.locator('table[aria-label="路由接收"], table[aria-label="使用出口"]').count(),0)
        await activate(button(main,'策略设置'),touch)
        const sheet=page.getByRole('dialog',{name:/策略设置/})
        await sheet.waitFor()
        await layout(page,true)
        await activate(button(sheet,'取消'),touch)
        await sheet.waitFor({state:'hidden'})
      }
      if (view==='activity') {
        await activate(button(main,/异常告警/),touch)
        await activate(button(main,'操作记录'),touch)
        await selectTab('配置版本')
        await main.getByRole('table',{name:'配置版本'}).waitFor()
        assert.equal(await main.getByRole('table',{name:'事件记录'}).count(),0)
      }
      if (view==='system') {
        await selectTab('界面外观')
        assert.equal(await main.getByText('管理员认证').count(),0)
      }
      if (action) await form(page,action,field,touch)
    }
    if ((width===1440 && theme==='浅色') || (width===320 && theme==='深色')) {
      await reviewChoices(page,url,network,touch,label=>{step=width+'px · '+theme+' · '+label})
    }
    step = width + 'px · ' + theme + ' · 导航'
    const nav = page.getByRole('navigation',{name:'控制面'})
    if (width <= 390 || await button(nav,'更多').isVisible()) {
      assert.ok(!await button(nav,'收起侧栏').isVisible())
      await activate(button(nav,'更多'),touch)
      const menu = page.getByRole('dialog',{name:'更多功能'})
      await menu.waitFor()
      await layout(page,true)
      for (const label of ['服务','防火墙','VPN','活动','设置','系统']) {
        await button(menu,label).waitFor()
      }
      assert.equal(await menu.getByRole('button',{name:/^(导入|网络设置)$/}).count(),0)
      await activate(button(menu,'系统'),touch)
      await menu.waitFor({state:'hidden'})
    } else {
      const railWidth = () => nav.evaluate(async el=>{
        await Promise.allSettled(el.getAnimations().map(a=>a.finished))
        return el.offsetWidth
      })
      const expanded = await railWidth()
      await activate(button(nav,'收起侧栏'),touch)
      assert.ok(await railWidth() < expanded)
      assert.equal(await nav.locator('.rail-label:visible').count(),0)
      if (!touch) {
        await button(nav,'系统').hover()
        await page.locator('[data-slot=tooltip-content]').filter({hasText:'系统'}).waitFor()
      }
      await activate(button(nav,'系统'),touch)
      await activate(button(nav,'展开侧栏'),touch)
      assert.equal(await railWidth(),expanded)
    }
    await main.getByRole('heading',{name:'控制面',exact:true}).first().waitFor()
    assert.equal(await page.getByRole('tab',{name:/常规与地址|组网与中继|引擎默认|网络默认|节点覆盖|地址分配|地址管理|网络配置/}).count(),0)
    await selectTab('账户与安全')
    await main.getByText('管理员认证',{exact:true}).waitFor()
    await selectTab('界面外观')
    await button(main,'跟随系统').waitFor()
    await activate(button(nav,'概览'),touch)
    await page.getByRole('tab',{name:'网络概览',selected:true}).waitFor()
    await choose(page,'切换网络','管理全部网络',{touch})
    await main.getByRole('heading',{name:views[0][1]}).first().waitFor()
    assert.ok(new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('view') === 'networks',
      '返回网络页后 URL 未更新')
    await activate(button(main,'导入网络'),touch)
    await main.getByRole('heading',{name:/导入网络|选择网络草稿/}).first().waitFor()
  }
  await activate(lightButton,touch)
  await darkButton.waitFor()
  await layout(page)
  assert.ok(await colors() === light,'浅色未恢复')
  step = width+'px · 跟随系统外观'
  await page.goto(url('system'))
  await selectTab('界面外观')
  await activate(button(main,'跟随系统'),touch)
  assert.equal(await button(main,'跟随系统').getAttribute('aria-pressed'),'true')
  await page.emulateMedia({colorScheme:'dark'})
  await lightButton.waitFor()
  await page.emulateMedia({colorScheme:'light'})
  await darkButton.waitFor()
  await page.goto(url('networks'))
  if (width <= 960) {
    step = width+'px · 长名称'
    await longNames(page,origin,data,network)
  }
  console.log(width+' × '+height+' · 登录、双主题、'+views.length+' 个页面、导航及表单已检查')
}

async function run() {
  const origin = target()
  assert.ok(!process.stdin.isTTY,'请通过 make review-ui 启动隔离审查环境')
  const admin = readFileSync(0,'utf8').trim()
  assert.ok(admin.length>=32,'缺少临时管理员凭据')
  process.umask(0o077)
  await access(chrome)
  await mkdir(local,{recursive:true})
  assert.equal(await realpath(local),local,'临时目录必须在项目内')
  await using work = await mkdtempDisposable(join(local,'design-review-'))
  const dir = work.path
  Object.assign(process.env,{
    HOME:dir,TMPDIR:dir,TMP:dir,TEMP:dir,DEBUG:'',PWDEBUG:'',
    XDG_CACHE_HOME:join(dir,'cache'),XDG_CONFIG_HOME:join(dir,'config'),
    PLAYWRIGHT_BROWSERS_PATH:join(dir,'browsers'),
  })
  const {chromium} = await import('playwright')
  for (const [width,height] of sizes) {
    const touch = width < 1024
    const context = await chromium.launchPersistentContext(join(dir,'chrome-'+width),{
      executablePath:chrome, headless:true, locale:'zh-CN', reducedMotion:reduced?'reduce':'no-preference',
      ignoreDefaultArgs:['--hide-scrollbars'],
      args:['--disable-background-networking','--no-proxy-server','--disable-sync',
        '--disable-component-update','--disable-extensions','--disable-default-apps',
        '--disable-quic','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
      acceptDownloads:false,serviceWorkers:'block',hasTouch:touch,isMobile:touch,
      viewport:{width,height},colorScheme:'light',
    })
    try {
      const auth = await context.request.post(origin+'/api/v1/login',{
        headers:{'X-LayerNet':'1'},data:{token:admin},maxRedirects:0,
      })
      assert.equal(auth.status(),200,'临时控制面登录失败')
      await guard(context,origin)
      const page = context.pages()[0] ?? await context.newPage()
      page.setDefaultTimeout(9000)
      page.on('pageerror',()=>issues.add(step+' · 脚本异常'))
      if (interactionsOnly) {
        const {interactions} = await import('./ui-interactions.mjs')
        await interactions(page,origin,label=>{step=label})
      } else {
        await review(page,origin,width,height,touch)
      }
    } finally {
      await context.close()
    }
  }
  if (issues.size) throw Error('发现 '+issues.size+' 项问题')
  console.log('✓ 只读页面检查通过')
}

run().catch(error=>{
  for (const issue of issues) console.error(issue)
  const source = error.stack?.match(/(?:design-review|ui-interactions|choices|overview)\.mjs:\d+:\d+/)?.[0]
  // Never print selector call logs, page data, node names, or API responses.
  const detail = error.name === 'TimeoutError' ? '交互等待超时' : String(error.message).split('\n')[0]
  console.error('界面复查未通过 ·',step,source ?? '',detail)
  process.exitCode=1
})
