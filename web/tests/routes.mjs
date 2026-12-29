// Run against the current web/dist with "LAYERNET_SHOTS=1 node web/tests/routes.mjs".
// Keep the browser, the preview server and all API fixtures isolated from real networks.
import {chrome} from './browser-path.mjs'
import assert from 'node:assert/strict'
import {mkdir, mkdtempDisposable} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import sample from '../src/example.json' with {type:'json'}
import {choice, choose} from './choices.mjs'

const root=fileURLToPath(new URL('../',import.meta.url))
const local=join(root,'../.local')
const shots=process.env.LAYERNET_SHOTS==='1' && join(local,'route-screens')
await mkdir(shots || local,{recursive:true})
await using work=await mkdtempDisposable(join(local,'route-ui-'))
Object.assign(process.env,{HOME:work.path,TMPDIR:work.path,TEMP:work.path,TMP:work.path,
  XDG_CACHE_HOME:join(work.path,'cache'),XDG_CONFIG_HOME:join(work.path,'config')})
const {preview}=await import('vite')
const {chromium,expect}=await import('playwright/test')
const server=await preview({root,configFile:false,preview:{host:'127.0.0.1',port:0}})
const origin='http://127.0.0.1:'+server.httpServer.address().port
let browser
try {
  browser=await chromium.launch({
    executablePath:chrome,
    args:['--disable-background-networking','--no-proxy-server','--disable-sync'],
  })
  for (const width of [1440,390,320]) await exercise(width)
} finally {
  await Promise.allSettled([browser?.close(),server.close()])
}

async function exercise(width) {
  const mobile=width<600
  const viewport={width,height:mobile?800:900}
  const context=await browser.newContext({viewport,locale:'zh-CN',serviceWorkers:'block',
    colorScheme:mobile?'dark':'light',hasTouch:mobile,reducedMotion:'reduce'})
  const page=await context.newPage()
  const errors=[]
  page.setDefaultTimeout(10000)
  page.on('pageerror',error=>errors.push(error.message))
  const nodes=sample.nodes.map(n=>({...n,revision:1,applied_revision:1,online:true,
    state:'applied',observing:false,revoked:false,effective_mtu:n.mtu_override??sample.mtu}))
  const [client,first,second]=nodes
  const net={...sample,id:'route-test',revision:1,nodes}
  delete net.policy
  let policy={...sample.policy,network_options:{secure_mode:true},
    routes:sample.policy.routes.map((r,i)=>({...r,enabled:i<4}))}
  const [cloud,home,,,disabled]=policy.routes
  const gateway=nodes.find(n=>n.id===home.node_id)
  const peer=nodes.indexOf(gateway)+1
  const base='/api/v1/networks/'+net.id
  let proposed, failPreview=false, failSave=false
  let writes=0
  await context.route('**/*',async route=>{
    const req=route.request()
    const {origin:site,pathname:path}=new URL(req.url())
    if (site!==origin) return route.abort()
    if (!path.startsWith('/api/')) return route.continue()
    const json=data=>route.fulfill({json:data})
    if (req.method()==='GET') {
      if (path==='/api/v1/session') return json({authenticated:true,required:true,mode:'managed'})
      if (path==='/api/v1/stream') return route.fulfill({contentType:'text/event-stream',body:': keepalive\n\n'})
      if (path==='/api/v1/networks') return json({mode:'managed',networks:[net],management_addr:'127.0.0.1:1'})
      if (path===base+'/policy') return json(policy)
      if (path===base+'/telemetry') return json({nodes:nodes.map((n,i)=>({
        id:n.id,revision:n.revision,online:true,updated_at:Math.floor(Date.now()/1000),
        stats:{peer_id:i+1,peers:[],rx_bytes:0,tx_bytes:0,routes:n===second ? [{
          peer_id:peer,next_hop:peer,cost:1,latency_ms:2,ip:gateway.ip,hostname:gateway.name,cidrs:[home.cidr],
        }] : []},
      }))})
    }
    if (req.method()==='POST' && path===base+'/preview') {
      if (failPreview) return route.fulfill({status:503,json:{error:'无法检查路由变更'}})
      proposed=req.postDataJSON()
      return json({affected:nodes.map(n=>n.id),impacts:{},warnings:[]})
    }
    if (req.method()==='PUT' && path===base+'/policy') {
      writes++
      if (failSave) return route.fulfill({status:503,json:{error:'路由发布失败'}})
      const body=req.postDataJSON()
      if (body.revision!==net.revision || JSON.stringify(proposed)!==JSON.stringify(body)) {
        errors.push('发布内容与预览不符或版本过期')
        return route.fulfill({status:409,json:{error:'预览与保存不符'}})
      }
      proposed=undefined
      net.revision++
      policy=body.policy
      return json(policy)
    }
    errors.push(req.method()+' '+path)
    return route.abort()
  })

  const dialog=page.locator('[data-slot=sheet-content], [data-slot=dialog-content], [data-slot=alert-dialog-content]')
  const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true})
  const tab=(name,selected)=>page.getByRole('tab',{name,selected,exact:true})
  const switchTo=async name=>{
    if (mobile) await tab(name).tap()
    else await tab(name).click()
    await expect(tab(name,true)).toBeVisible()
  }
  const table=name=>page.getByRole('table',{name,exact:true})
  const checkbox=name=>dialog.getByRole('checkbox',{name,exact:true})
  const field=name=>dialog.getByRole('textbox',{name,exact:true})
  const advanced=node=>policy.overrides[node.id]?.advanced
  const go=options=>page.goto(origin+'/#/?'+new URLSearchParams({network:net.id,view:'routes',...options}))
  const params=()=>new URLSearchParams(new URL(page.url()).hash.split('?')[1])
  const fits=async ()=>{
    const over=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      'main, main [data-slot=table-container], [data-slot=sheet-content], .body-fields, .route-selection',
    )].filter(el=>el.clientWidth>0 && el.scrollWidth>el.clientWidth+1)
      .map(el=>[el.tagName,el.dataset.slot,el.className,el.clientWidth,el.scrollWidth]))
    assert.deepEqual(over,[],width+'px 出现横向溢出 '+page.url()+' '+JSON.stringify(over))
  }
  const capture=async name=>{
    await fits()
    if (!shots || width===320) return
    await page.mouse.move(0,0)
    await page.locator('[data-slot=toast]:visible').first().waitFor({state:'hidden'})
    const height=await page.locator('#page-viewport').evaluate(el=>el.scrollHeight)
    if (height>viewport.height && !await dialog.count()) await page.setViewportSize({width,height})
    await page.screenshot({path:join(shots,name+'-'+width+'.png'),animations:'disabled'})
    await page.setViewportSize(viewport)
  }
  const publish=async (review=true,action='确认发布')=>{
    const revision=net.revision
    if (review) await button('预览变更',dialog).click()
    if (review) await dialog.getByText('运行配置变化').waitFor()
    await fits()
    await button(action,dialog).click()
    await dialog.waitFor({state:'hidden'})
    assert.equal(net.revision,revision+1)
  }
  const nodeLabel=n=>n.name+' · '+n.ip
  try {
    // Start from the gateway's related routes. Neither path endpoint is the
    // default selection, so a lost URL parameter cannot accidentally pass.
    await go({focus:gateway.id})
    await button(home.name).click()
    await button('查看 '+second.name+' 到 '+gateway.name+' 的路径',dialog).click()
    await expect(tab('路径分析',true)).toBeVisible()
    for (const [key,value] of Object.entries({
      network:net.id,view:'connections',section:'path',focus:second.id,peer:gateway.id,
    })) assert.equal(params().get(key),value)
    await expect(choice(page,'来源节点')).toContainText(second.name)
    await expect(choice(page,'目标节点')).toContainText(gateway.name)
    await expect(page.getByRole('heading',{level:2,name:second.name+' 的路由表'})).toBeVisible()
    await expect(table('客户端路由表')).toContainText(home.cidr)
    await page.goBack()
    await expect(tab('子网路由',true)).toBeVisible()
    assert.equal(params().get('focus'),gateway.id)
    await expect(button(home.name)).toBeVisible()
    await expect(button(cloud.name)).toHaveCount(0)
    await expect(table('路由').locator('tbody tr')).toHaveCount(1)
    const row=table('路由').locator('tbody tr')
    const toggle=row.getByRole('switch',{name:home.name,exact:true})
    await expect(toggle).toBeChecked()
    const actions=row.locator('[data-kind=actions] button')
    await expect(actions).toHaveText(['',''])
    await expect(actions.locator('svg')).toHaveCount(2)
    await expect(button('编辑 '+home.name,row)).toHaveAttribute('data-tone','primary')
    await expect(button('删除 '+home.name,row)).toHaveAttribute('data-tone','danger')
    if (!mobile) {
      const tooltip=page.locator('[data-slot=tooltip-content][data-open]')
      await button('删除 '+home.name,row).hover()
      await expect(tooltip).toHaveText('删除')
      await page.mouse.move(0,0)
      await toggle.focus()
      await page.keyboard.press('Tab')
      await expect(tooltip).toHaveText('编辑')
    }
    await expect(row.getByText('已启用',{exact:true})).toBeVisible()
    failPreview=true
    await toggle.click()
    await expect(dialog.getByRole('alert')).toContainText('无法检查路由变更')
    await expect(button('停用路由',dialog)).toBeDisabled()
    assert.equal(writes,0)
    failPreview=false
    await button('重新检查',dialog).click()
    await expect(button('停用路由',dialog)).toBeEnabled()
    await expect(dialog.locator('[data-slot=collapsible-trigger]')).toHaveCount(0)
    await expect(dialog.locator('.review-fields')).toContainText(home.cidr)
    await expect(dialog.locator('.route-preview')).toContainText(second.name)
    await fits()
    failSave=true
    await button('停用路由',dialog).click()
    await expect(dialog.getByRole('alert')).toContainText('路由发布失败')
    await button('取消',dialog).click()
    await dialog.waitFor({state:'hidden'})
    assert.equal(writes,1)
    failSave=false
    await expect(toggle).toBeChecked()
    await expect(row.getByText('已启用',{exact:true})).toBeVisible()
    await button('编辑 '+home.name,row).click()
    await field('路由名称').fill('本地修改')
    await page.keyboard.press('Escape')
    const leave=page.getByRole('alertdialog')
    await button('取消',leave).click()
    await leave.waitFor({state:'hidden'})
    await expect(field('路由名称')).toHaveValue('本地修改')
    await page.keyboard.press('Escape')
    await button('放弃修改',leave).click()
    await dialog.waitFor({state:'hidden'})
    assert.equal(writes,1)

    await go({section:'manual'})
    await expect(tab('路由接收',true)).toBeVisible()
    assert.equal(await page.locator('html').evaluate(el=>el.classList.contains('dark')),mobile)
    await expect(table('路由接收')).toContainText('全部接收')
    const showPublished=button('查看 '+gateway.name+' 的发布路由')
    await showPublished.click()
    await expect(table('路由接收')).toContainText(home.cidr)
    await showPublished.click()
    await expect(tab('手动路由')).toHaveCount(0)
    await button('编辑网络默认').click()
    const policyHelp=dialog.getByLabel('接收策略说明',{exact:true})
    const policyTip=page.locator('[data-slot=tooltip-content]').filter({hasText:'继承默认策略'})
    const policyField=choice(dialog,'接收策略')
    await expect(policyField).toHaveAccessibleDescription(/继承默认策略/)
    if (mobile) {
      await policyHelp.tap()
      // Wait through the synthetic mouseleave and the hover close delay.
      await page.waitForTimeout(450)
    } else {
      await policyHelp.hover()
      await policyHelp.click()
    }
    await expect(policyTip).toBeVisible()
    await expect(policyField).toHaveAttribute('aria-expanded','false')
    await page.keyboard.press('Escape')
    await expect(policyTip).toBeHidden()
    await expect(policyField).toBeVisible()
    await choose(dialog,'接收策略','指定接收')
    await expect(button('预览变更',dialog)).toBeDisabled()
    await expect(checkbox(disabled.name)).toBeDisabled()
    await checkbox(home.name).click()
    await checkbox(cloud.name).click()
    await fits()
    await publish()
    assert.deepEqual(policy.defaults.advanced,{enable_manual_routes:true,route_ids:[home.id,cloud.id],routes:[]})
    await button('编辑 '+gateway.name+' 路由接收').click()
    await choose(dialog,'接收策略','指定接收')
    await expect(checkbox(home.name)).toHaveCount(0)
    await expect(checkbox(cloud.name)).toBeChecked()
    await publish()
    assert.deepEqual(advanced(gateway).route_ids,[cloud.id],'自身发布的网段不能写入节点覆盖')

    await button('编辑 '+client.name+' 路由接收').click()
    await choose(dialog,'接收策略','指定接收')
    await checkbox(cloud.name).click()
    await button('高级设置',dialog).click()
    await field('额外网段').fill(home.cidr)
    await expect(button('预览变更',dialog)).toBeDisabled()
    const extra='10.89.1.0/24'
    await field('额外网段').fill(extra)
    await capture('receive-editor')
    await publish()
    assert.deepEqual(advanced(client),{enable_manual_routes:true,route_ids:[home.id],routes:[extra]})
    await switchTo('子网路由')
    const enable=table('路由').getByRole('switch',{name:disabled.name,exact:true})
    await expect(enable).not.toBeChecked()
    await enable.press('Space')
    await expect(button('启用路由',dialog)).toBeEnabled()
    await button('取消',dialog).click()
    await dialog.waitFor({state:'hidden'})
    await expect(enable).not.toBeChecked()
    await expect(button(home.name+' 的预计接收节点')).toHaveText('7 台')
    await button(home.name).click()
    await expect(dialog).toContainText('已通告')
    await expect(dialog).toContainText('未见通告')
    const help=dialog.getByLabel('预计接收说明',{exact:true})
    const tip=page.locator('[data-slot=tooltip-content]').filter({hasText:'接收端实时路由表'})
    await expect(dialog.getByLabel('关联配置说明',{exact:true})).toBeVisible()
    await expect(dialog).not.toContainText('接收端实时路由表')
    await expect(tip).toBeHidden()
    if (mobile) {
      await help.tap()
      await expect(tip).toBeVisible()
      await dialog.getByText('发布配置',{exact:true}).tap()
    } else {
      await help.hover()
      await expect(tip).toBeVisible()
      await help.click()
      await expect(tip).toBeVisible()
      await dialog.getByText('发布配置',{exact:true}).hover()
      await expect(tip).toBeHidden()
      await page.keyboard.press('Tab')
      await help.focus()
      await expect(tip).toBeVisible()
      await page.keyboard.press('Escape')
    }
    await expect(tip).toBeHidden()
    await expect(dialog).toBeVisible()
    await expect(field('目标网段')).toHaveCount(0)
    await capture('subnet-detail')
    await button('编辑路由',dialog).click()
    await expect(field('目标网段')).toHaveValue(home.cidr)
    await expect(field('映射网段')).toHaveCount(0)
    await dialog.getByRole('checkbox',{name:'启用地址映射'}).click()
    await field('映射网段').fill('10.90.0.0/16')
    await expect(button('预览变更',dialog)).toBeDisabled()
    const mapped='10.90.0.0/24'
    await field('映射网段').fill(mapped)
    await fits()
    const beforeMap=net.revision
    await publish()
    assert.equal(net.revision,beforeMap+1)
    assert.deepEqual(policy.routes.find(r=>r.id===home.id),{...home,mapped_cidr:mapped})
    await expect(table('路由')).toContainText(mapped)
    await capture('subnets')
    await button(home.name+' 的预计接收节点').click()
    await button('按节点管理',dialog).click()
    await expect(tab('路由接收',true)).toBeVisible()
    await button('查看 '+client.name+' 的预计接收网段').click()
    await expect(table('路由接收')).toContainText(mapped)
    await expect(table('路由接收')).toContainText(extra)
    await capture('receive')
    await page.reload()
    await expect(tab('路由接收',true)).toBeVisible()
    await page.goBack()
    await expect(tab('子网路由',true)).toBeVisible()

    await switchTo('出口网关')
    await expect(tab('出口网关',true)).toBeVisible()
    for (const node of [first,second]) {
      await button('添加出口').click()
      await choose(dialog,'出口节点',nodeLabel(node))
      await publish()
      assert.equal(advanced(node).enable_exit_node,true)
      await expect(table('出口网关')).toContainText(node.name)
    }
    await switchTo('使用出口')
    await button('编辑 '+client.name+' 使用出口').click()
    await choose(dialog,'使用策略','指定出口')
    await expect(button('预览变更',dialog)).toBeDisabled()
    for (const node of [first,second]) await choose(dialog,'添加出口节点',nodeLabel(node))
    await expect(choice(dialog,'添加出口节点')).toBeDisabled()
    await expect(button('上移 '+first.name,dialog)).toBeDisabled()
    await button('上移 '+second.name,dialog).click()
    await expect(button('下移 '+first.name,dialog)).toBeDisabled()
    await capture('exit-order')
    await publish()
    assert.deepEqual(advanced(client).exit_nodes,[second.ip,first.ip])
    await page.reload()
    await expect(tab('使用出口',true)).toBeVisible()
    const user=table('使用出口').getByRole('row').filter({hasText:client.name})
    await expect(user.locator('[data-label=首选出口]')).toHaveText(second.name)
    await expect(user.locator('[data-label=备用出口]')).toHaveText(first.name)
    await capture('consumers')
    await switchTo('出口网关')
    await button('查看使用 '+second.name+' 的节点').click()
    await expect(table('出口网关')).toContainText(client.name)
    await capture('providers')
    await button('停用 '+second.name+' 出口').click()
    await checkbox('同时清理出口列表中的引用').click()
    await expect(page.locator('[data-slot=dialog-content]')).toBeVisible()
    await publish(false,'停用出口')
    assert.deepEqual(advanced(client).exit_nodes,[first.ip])
    await switchTo('路由接收')
    await button('编辑 '+gateway.name+' 路由接收').click()
    await choose(dialog,'接收策略','继承网络默认')
    await publish()
    assert.equal(advanced(gateway)?.route_ids,undefined)
    await switchTo('子网路由')
    await button('删除 '+home.name).click()
    await expect(dialog).toContainText('将同步移除 2 处')
    await publish(false,'删除路由')
    assert.deepEqual(policy.defaults.advanced.route_ids,[cloud.id])
    assert.deepEqual(advanced(client),{enable_manual_routes:true,route_ids:[],routes:[extra],exit_nodes:[first.ip]})
    assert.deepEqual(errors,[])
    console.log('✓ '+width+'px '+(mobile?'深色':'浅色')+' · 路径方向与返回筛选、旧链接、路由接收与继承、通告详情、映射、出口顺序与清理、无横向溢出')
  } finally {
    await context.close()
  }
}
