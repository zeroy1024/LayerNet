// Runs inside design-review's loopback-only context. Browser writes are
// answered by these fixtures or rejected by the context's GET-only guard.
import assert from 'node:assert/strict'
import {choose,chooseNetwork,expectValue,openNetworks} from './choices.mjs'
import {packetChecks} from './overview.mjs'
import {matrixChecks} from './matrix.mjs'
import {advancedImport} from './advanced-import.mjs'
import {derpChecks} from './derp-ui.mjs'
import {authorizationChecks} from './authorization-ui.mjs'

export async function interactions(page,origin,step) {
  const button=(name,parent=page)=>parent.getByRole('button',{name,exact:true}).first()
  const panel=page.locator('[data-slot=dialog-content],[data-slot=alert-dialog-content],[data-slot=sheet-content]')
  const waitClosed=()=>panel.waitFor({state:'detached'})
  async function escape() {
    await page.keyboard.press('Escape')
    await waitClosed()
  }
  const go=async view=>{
    await page.goto(origin+'/#/?view='+view)
    await page.locator('main').waitFor()
  }
  const switches={pool:false,session:false,comparison:false}
  let checkCount=0,imports=0,activations=0
  const writes=[]
  const resumeActivation=Promise.withResolvers()
  const resumeImport=Promise.withResolvers()
  const fail=route=>route.fulfill({status:503,json:{error:'模拟读取失败'}})
  const json=(route,data)=>route.fulfill({json:data})
  const netPath='/api/v1/networks'
  const loaded=page.waitForResponse(origin+netPath)
  await go('networks')
  const lab=await (await loaded).json()
  assert.ok(!('mode' in lab))
  const network=lab.networks.find(n=>n.nodes.length===8)
  assert.ok(network)
  await packetChecks(page.context(),origin,lab,network,step)
  await matrixChecks(page.context(),origin,network,step)
  await derpChecks(page.context(),origin,network,step)
  await authorizationChecks(page.context(),origin,network,step)
  // Only synthetic responses are changed below.
  const openNodes=()=>page.getByRole('table',{name:'全部网络'}).getByRole('button',{name:'查看 '+network.name+' 的节点'}).click()
  async function showVersions(){
    await page.getByRole('tab',{name:'事件与日志',selected:true}).waitFor()
    assert.equal(await page.getByRole('combobox',{name:'活动筛选'}).count(),0)
    await page.getByRole('tab',{name:'配置版本'}).click()
    await page.getByRole('tab',{name:'配置版本',selected:true}).waitFor()
    await page.getByRole('table',{name:'配置版本'}).waitFor()
    assert.equal(await page.getByRole('table',{name:'事件记录'}).count(),0)
  }
  const observed=network.nodes[0]
  Object.assign(observed,{observing:true,name:'ReviewNode',online:true,state:'applied'})
  const offline=network.nodes[1]
  Object.assign(offline,{observing:false,online:false,state:'offline',name:'OfflineNode'})
  const member=network.nodes[2]
  Object.assign(member,{observing:false,online:true,state:'applied'})
  await page.route('**/api/v1/**',async route=>{
    const req=route.request(),url=new URL(req.url())
    if(url.origin!==origin)return route.fallback()
    const path=url.pathname.slice('/api/v1'.length)
    if(req.method()==='GET'){
      if(path==='/networks')return json(route,lab)
      if(lab.gateway && path==='/status')return json(route,{
        management_addr:lab.management_addr,management_listen:lab.management_addr,sqlite:true,version:'0.1.0',et:'2.7.2',online:6,revisions:1,
      })
      if(lab.gateway && path==='/networks/'+network.id+'/telemetry')return json(route,{
        nodes:[{id:member.id,revision:member.revision,online:true,updated_at:Math.floor(Date.now()/1000),stats:{
          gateway:'connected',
          peer_id:42,peers:[],routes:[],rx_bytes:0,tx_bytes:0,udp_nat_type:null,tcp_nat_type:null,firewall:null,vpn:null,
        }}],
      })
      if(path==='/session' && switches.session)return fail(route)
      if(path.endsWith('/policy') && switches.pool)return fail(route)
      if(/\/history\/\d+$/.test(path)&&switches.comparison)return fail(route)
      return route.fallback()
    }
    if(req.method()==='POST' && path.endsWith('/activate')){
      activations++
      await resumeActivation.promise
      return json(route,{})
    }
    if(req.method()==='POST' && path==='/import/preview')return json(route,{warnings:[],affected:[]})
    if(req.method()==='POST' && path==='/import'){
      imports++
      await resumeImport.promise
      return json(route,{network:{name:'Review'},enrollments:[
        {node:{id:'01',name:'Test01',ip:'192.0.2.1'},management_url:'mock-address'}]})
    }
    if(req.method()==='POST' && path.endsWith('/check')){
      if(checkCount++ === 0)return json(route,{revision:network.revision,action:'allow',rule_id:null,reason:'模拟旧结论'})
      return fail(route)
    }
    if(req.method()==='POST'&&path.endsWith('/preview'))return json(route,{affected:[],warnings:[]})
    writes.push(req.method())
    return fail(route)
  })
  await page.reload()
  await button('新建网络').waitFor()
  step('动效与键盘焦点')
  await page.evaluate(()=>{
    window.transitions=[]
    document.addEventListener('transitionrun',event=>{
      const slot=event.target.classList.contains('toast')?'toast':event.target.dataset.slot
      if(slot)window.transitions.push([slot,event.propertyName,event.target.hasAttribute('data-ending-style')])
    })
  })
  async function motion(label,slot,reduce=false,menuAction){
    await page.emulateMedia({reducedMotion:reduce?'reduce':'no-preference'})
    await page.evaluate(()=>{window.transitions=[]})
    const trigger=button(label)
    await trigger.focus()
    await page.keyboard.press('Enter')
    if (menuAction) await page.getByRole('menuitem',{name:menuAction,exact:true}).press('Enter')
    await panel.waitFor()
    await panel.evaluate(async el=>{
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
      await Promise.allSettled(el.getAnimations().map(a=>a.finished))
    })
    await escape()
    const events=await page.evaluate(slot=>window.transitions.filter(([name,prop])=>name===slot&&prop==='transform'),slot)
    assert.deepEqual(events.map(e=>e[2]),reduce?[]:[false,true],label+' 的进退场不符合动效偏好')
    await page.waitForFunction(el=>el===document.activeElement,await trigger.elementHandle())
  }
  for(const reduce of [false,true]){
    await motion('新建网络','dialog-content',reduce)
    assert.equal(await button('节点操作 OfflineNode').count(),0)
    await openNodes()
    await motion('配置','sheet-content',reduce)
    await motion('节点操作 OfflineNode','alert-dialog-content',reduce,'删除节点 OfflineNode')
    await openNetworks(page)
    await button('新建网络').waitFor()
  }
  await page.emulateMedia({reducedMotion:'no-preference'})
  await button('新建网络').click()
  await button('创建网络',panel).click()
  const name=panel.getByLabel('网络名称')
  await panel.locator('[data-slot=field-error]').first().waitFor()
  assert.equal(await name.getAttribute('aria-invalid'),'true')
  assert.ok(await name.evaluate(el=>el.getAttribute('aria-describedby')?.split(' ').some(id=>document.getElementById(id)?.textContent)))
  await escape()
  console.log('✓ Dialog、Sheet、AlertDialog 进退场、减少动态效果、回焦、字段错误关联')

  step('配置预览连续输入')
  const main=page.getByRole('main')
  await button('设置',main).click()
  await main.getByLabel('网络名称').fill('ReviewOnly')
  await button('保存修改',main).waitFor()
  await main.getByLabel('默认 MTU（字节）',{exact:true}).fill(String(network.mtu===1390 ? 1380 : 1390))
  await main.getByRole('button',{name:/预览变更/}).first().dblclick({delay:40})
  const confirm=button('确认发布',panel)
  await confirm.waitFor()
  await page.keyboard.down('Enter')
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await confirm.click({trial:true})
  assert.deepEqual(writes,[],'预览步骤产生了写入请求')
  await escape()
  await button('放弃更改',main).click()
  step('手动对端与关联节点')
  await page.getByRole('tab',{name:'组网与中继',exact:true}).click()
  await page.getByRole('heading',{name:'监听与对端'}).waitFor()
  assert.equal(await page.getByText(/Gateway · 仅限正式节点/).count(),0)
  const advanced=button('高级设置',main)
  assert.equal(await advanced.getAttribute('aria-expanded'),'false')
  assert.equal(await button('添加对端',main).count(),0)
  await advanced.click()
  await main.getByRole('heading',{name:/手动对端（Peers）/}).waitFor()
  await button('添加对端',main).click()
  const addr='tcp://192.0.2.1:31010'
  const item=main.getByLabel('对端地址 1',{exact:true})
  await item.fill(addr)
  const owner=network.nodes[2]
  await choose(main,'关联节点 1',owner.name+' · '+owner.ip)
  await button('添加对端',main).click()
  await main.getByLabel('对端地址 2',{exact:true}).fill(addr)
  await main.getByText(/对端地址不能重复/).waitFor()
  await advanced.click()
  await item.waitFor({state:'hidden'})
  assert.ok(await main.getByRole('button',{name:/预览变更/}).first().isDisabled())
  await advanced.click()
  await expectValue(item,addr)
  // A field can already be visible while the panel is still expanding.
  // Verify the actual removal before collapsing and observing the POST.
  await main.locator('.ln-peer-settings [data-slot=collapsible-content]').evaluate(async el=>{
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
    await Promise.allSettled(el.getAnimations().map(animation=>animation.finished))
  })
  await button('移除对端 2',main).click()
  await main.getByLabel('对端地址 2',{exact:true}).waitFor({state:'detached'})
  await expectValue(item,addr)
  const previewPeers=main.getByRole('button',{name:/预览变更/}).first()
  assert.ok(await previewPeers.isEnabled(),'移除重复对端后应恢复预览')
  await advanced.click()
  await item.waitFor({state:'hidden'})
  assert.ok(await previewPeers.isEnabled(),'折叠后同一草稿应继续允许预览')
  const [request]=await Promise.all([
    page.waitForRequest(r=>r.url().endsWith('/preview')&&r.method()==='POST'),
    previewPeers.click(),
  ])
  const payload=request.postDataJSON()
  assert.deepEqual(payload.policy.peers,[addr])
  assert.deepEqual(payload.policy.peer_owners,{[addr]:owner.id})
  await button('确认发布',panel).click({trial:true})
  await escape()
  await button('放弃更改',main).click()
  console.log('✓ 手动对端、节点关联、重复地址校验和折叠后的预览')
  step('节点详情页直接接管与请求锁定')
  await openNetworks(page)
  await openNodes()
  await choose(page,'节点状态','待接管')
  await button('ReviewNode').waitFor()
  assert.equal(await button('OfflineNode').count(),0)
  await choose(page,'节点状态','离线')
  await button('OfflineNode').waitFor()
  assert.equal(await button('ReviewNode').count(),0)
  await choose(page,'节点状态','全部状态')
  await button('ReviewNode').click()
  await button('确认接管并开启同步').click()
  await panel.getByLabel(/输入节点名/).fill('ReviewNode')
  const activation=page.waitForRequest(r=>r.url().endsWith('/activate'))
  await button('确认并开启同步',panel).click()
  await activation
  await page.keyboard.press('Escape')
  assert.equal(await panel.getAttribute('data-ending-style'),null)
  assert.ok(await panel.getByLabel(/输入节点名/).isDisabled())
  resumeActivation.resolve()
  await waitClosed()
  assert.equal(activations,1)
  step('通知生命周期')
  await page.waitForFunction(()=>window.transitions.some(([slot,prop])=>slot==='toast'&&prop==='opacity'))
  // Base UI exposes toast actions to assistive technology on expansion.
  await page.locator('.toast').hover()
  await button('关闭提示').click()
  await page.locator('.toast').waitFor({state:'detached'})
  assert.ok(await page.evaluate(()=>window.transitions.some(([slot,prop,end])=>slot==='toast'&&prop==='opacity'&&end)))
  console.log('✓ 双击和按住 Enter 不会跨步发布，接管等待期间锁定抽屉，通知正常进退场')

  step('失效书签')
  await go('firewall&network=missing-test')
  await page.getByText(/所选网络不存在/).waitFor()
  assert.equal(await button('添加规则').count(),0)
  await chooseNetwork(page,network.name,{empty:true})
  await page.getByRole('tab',{name:'访问检查'}).click()
  const flow=page.getByRole('main')
  assert.ok(new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('network')===network.id,
    '失效书签重新选择的网络不匹配')
  step('检查失败后清除旧结论')
  await flow.getByLabel('源 IP').fill('192.0.2.1')
  await flow.getByLabel('源端口').fill('49152')
  await flow.getByLabel('目标 IP').fill('192.0.2.2')
  await button('检查匹配',flow).click()
  await flow.getByText('模拟旧结论').waitFor()
  await button('检查匹配',flow).click()
  await flow.getByText(/模拟读取失败/).waitFor()
  assert.equal(await flow.getByText('模拟旧结论').count(),0)
  assert.equal(await button('从检查结果添加规则',flow).count(),0)
  await page.getByRole('tab',{name:'访问规则'}).click()

  step('重复比较版本时读取失败')
  await go('activity')
  await showVersions()
  const compare=button('比较与恢复')
  await compare.click()
  await button('确认恢复',panel).click({trial:true})
  await escape()
  switches.comparison=true
  await compare.click()
  await panel.getByText(/模拟读取失败/).waitFor()
  assert.ok(await button('确认恢复',panel).isDisabled())
  switches.comparison=false
  await button('重新比较',panel).click()
  await button('确认恢复',panel).click({trial:true})
  await escape()
  step('会话状态读取失败')
  switches.session=true
  await go('system&section=account')
  await page.getByText(/模拟读取失败/).waitFor()
  assert.equal(await page.getByText('仅本机免登录').count(),0)
  switches.session=false
  step('地址分配策略暂不可用')
  switches.pool=true
  await go('nodes')
  await button('接入节点').click()
  await panel.getByText(/模拟读取失败/).waitFor()
  assert.ok(await button('生成管理地址',panel).isDisabled())
  switches.pool=false
  await button('重试',panel).click()
  await panel.getByLabel('虚拟 IPv4（可选）').waitFor()
  await escape()
  console.log('✓ 失效网络、旧结论、历史版本、会话、地址池异常与重试')

  step('折叠区过渡')
  await go('import')
  const toggle=button('从 EasyTier Web 导出')
  await toggle.click()
  await page.waitForFunction(()=>window.transitions.some(([slot,prop])=>slot==='collapsible-content'&&prop==='height'))
  const content=page.locator('[data-slot=collapsible-content]')
  await content.evaluate(el=>Promise.allSettled(el.getAnimations().map(a=>a.finished)))
  await toggle.click()
  await content.waitFor({state:'hidden'})
  assert.ok(await page.evaluate(()=>window.transitions.some(([slot,prop,end])=>slot==='collapsible-content'&&prop==='height'&&end)))
  step('高级配置导入白名单')
  await advancedImport(page)
  step('导入中切页与凭据保护')
  await button('加载 8 节点示例').click()
  await button('高级设置').waitFor()
  assert.equal(await button('高级设置').getAttribute('aria-expanded'),'false')
  assert.equal(await button('添加对端').count(),0)
  await button('校验导入').dblclick({delay:30})
  const approve=button('确认创建独立网络',panel)
  await approve.click({trial:true})
  assert.equal(imports,0)
  const submit=page.waitForRequest(r=>r.url().endsWith('/import'))
  await approve.click()
  await submit
  await page.keyboard.press('Escape')
  await go('networks')
  resumeImport.resolve()
  await panel.getByText('网络已创建').waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await panel.getAttribute('data-ending-style'),null)
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
    writeText:async()=>{throw new Error('Permission denied')},
  }}))
  await button('复制地址 Test01',panel).click()
  await panel.getByText(/无法写入剪贴板/).waitFor()
  await button('显示 Test01 的管理地址',panel).click()
  await expectValue(panel.getByRole('textbox'),'mock-address')
  assert.ok(await button('完成',panel).isDisabled())
  await panel.getByRole('checkbox').check()
  await button('完成',panel).click()
  await waitClosed()
  assert.equal(imports,1)
  console.log('✓ 导入提交期间切页仍保留结果，复制受阻可手动查看，保存前不能关闭')

  step('手机导航和筛选')
  await page.setViewportSize({width:320,height:640})
  await motion('更多','sheet-content')
  step('移动端 Gateway 状态与实际直连')
  lab.gateway={address:'tcp://gateway.example.test:22020',relay_data:false}
  await go('system')
  await page.getByText(lab.management_addr,{exact:true}).waitFor()
  await page.getByText('仅转发信令',{exact:true}).waitFor()
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await go('network&section=mesh&network='+network.id)
  const gatewayRow=page.locator('main .settings-row').filter({has:page.getByText('Gateway',{exact:true})})
  await gatewayRow.getByText('仅转发信令',{exact:true}).waitFor()
  await gatewayRow.getByText(/^仅限正式节点/).waitFor()
  await gatewayRow.getByText(/^1 台已连接(?: ·|$)/).waitFor()
  await go('nodes&network='+network.id+'&detail='+member.id)
  const field=name=>page.locator('dl > div').filter({has:page.getByText(name,{exact:true})}).locator('dd')
  await field('Gateway').filter({hasText:/^已连接$/}).waitFor()
  assert.equal(await field('直连通道').textContent(),'0 条')
  assert.equal(await field('直连节点').textContent(),'0 个')
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  delete lab.gateway
  console.log('✓ 移动端 Gateway 入口、节点连接状态与实际直连独立显示')
  await go('activity')
  await showVersions()
  await page.setViewportSize({width:1440,height:900})
  step('策略刷新失败保留草稿')
  await go('routes')
  await button('新增路由').click()
  await panel.getByLabel('路由名称').fill('ReviewDraft')
  switches.pool=true
  network.revision++
  await panel.getByText(/网络版本已更新/).waitFor()
  await expectValue(panel.getByRole('textbox',{name:'路由名称'}),'ReviewDraft')
  assert.ok(await button('预览变更',panel).isDisabled())
  await page.keyboard.press('Escape')
  await button('放弃修改',page.getByRole('alertdialog')).click()
  await waitClosed()
  await page.getByText(/模拟读取失败/).first().waitFor()
  assert.deepEqual(writes,[],'出现未预期的写入请求')
  console.log('✓ 手机导航、活动筛选、策略刷新失败保留草稿并禁止提交')
}
