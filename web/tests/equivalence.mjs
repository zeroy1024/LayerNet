import {pages} from './workspace-pages.mjs'
// Do not update the reference during comparisons. Keep the exact browser
// viewport and accessibly named actions stable across source moves.
import assert from 'node:assert/strict'
import {readFile, writeFile, mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {id, withBrowser, workspace} from './workspace-fixture.mjs'

const [mode,filter='']=process.argv.slice(2)
const directory='/work/visual'
assert.ok(['capture-web','compare-web'].includes(mode))
const capture=mode==='capture-web'
const sizes=[[1440,900],[820,1024],[390,844],[320,640],[760,900],[761,900],[960,900],[961,900]]
const boundary=new Set(['nodes','routes','firewall','connections/matrix','vpn','network/general'])
let count=0
const mismatches=[]
const selected=name=>!filter||name.includes(filter)
async function check(name,extension,content) {
  const file=name+'.'+extension
  const reference=join(directory,file)
  if(capture) {
    try {await writeFile(reference,content,{flag:'wx'});return}
    catch(e){if(e.code!=='EEXIST')throw e}
  }
  const baseline=await readFile(reference)
  if(!baseline.equals(content)) {
    mismatches.push(file)
    await mkdir(join(directory,'differences'),{recursive:true})
    await writeFile(join(directory,'differences',file),content)
  }
}

async function snapshot(page,name) {
  if(!selected(name)) return
  await page.mouse.move(0,0)
  await page.evaluate(()=>document.fonts.ready)
  const grab=()=>page.screenshot({animations:'disabled',caret:'hide',scale:'css'})
  let image=await grab(),stable=false
  for(let n=0;n<10;n++) {
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))
    const next=await grab()
    if(image.equals(next)){stable=true; break}
    image=next
  }
  assert.ok(stable,'画面未稳定 '+name)
  await check(name,'png',image)
  await check(name,'aria',Buffer.from(await page.locator('body').ariaSnapshot()))
  count++
}

async function exerciseBatch(browser,width,height,theme) {
  const prefix=width+'-'+theme+'-batch-'
  if(!['selection','edit','review'].some(scene=>selected(prefix+scene)))return
  const {page,go,dialog,button,state,handlers,path,writes,expect,cleanup}=await workspace(browser,{width,height,theme,stream:true})
  try {
    const [a,b,c]=state.network.nodes
    a.mtu_override=1300
    b.mtu_override=null
    c.mtu_override=1250
    handlers.set('POST '+path+'/preview',reply=>reply({affected:[a.id],impacts:{[a.id]:'rebuild'},warnings:[]}))
    await go('nodes')
    for(const node of [a,b])await page.getByRole('checkbox',{name:'选择节点 '+node.name}).check()
    const edit=button('批量修改覆盖配置')
    await expect(edit).toBeEnabled()
    await snapshot(page,prefix+'selection')
    await edit.click()
    await button('所选节点全部恢复继承',dialog).click()
    const preview=button('预览变更',dialog)
    await expect(preview).toBeEnabled()
    await snapshot(page,prefix+'edit')
    await preview.click()
    await expect(button('确认发布',dialog)).toBeEnabled()
    await snapshot(page,prefix+'review')
    assert.deepEqual(writes.map(w=>[w.method,w.key,w.data.revision,w.data.reset_mtu]),[
      ['POST',path+'/preview',state.network.revision,[a.id]],
    ])
  } finally {await cleanup()}
}

// Use a fresh workspace so new data and operator actions cannot alter any
// of the 400 reference scenes from before the workflow changes.
async function exerciseWorkflows(browser,width,height,theme) {
  const prefix=width+'-'+theme+'-workflow-'
  const scenes=['alerts','service','targets','draft','deployment']
  if(width<=760)scenes.push('card')
  if(!scenes.some(scene=>selected(prefix+scene)))return
  const {page,go,dialog,button,state,handlers,path,writes,expect,cleanup}=await workspace(browser,{width,height,theme,stream:true})
  const {network,policy,telemetry}=state
  const [a,b,c]=network.nodes
  c.state='offline'
  network.degraded=1
  telemetry.nodes[0].stats.peers[0].loss_rate=.08
  telemetry.nodes[0].quality={[b.id]:{state:'degraded',pair_state:'degraded',reason:'active',alert_loss:.08,peak_loss:.08}}
  const shot=scene=>snapshot(page,prefix+scene)
  try {
    if(width<=760 && selected(prefix+'card')) {
      await go('nodes')
      await button('关联资源 '+a.name).click()
      await expect(button(a.name+' 服务 1')).toBeVisible()
      await shot('card')
    }
    if(selected(prefix+'alerts')) {
      await go('activity&section=alerts')
      await button('查看异常').click()
      await expect(button('查看路径 '+a.name+' 至 '+b.name,dialog)).toBeVisible()
      await shot('alerts')
      await button('关闭详情',dialog).click()
      await dialog.waitFor({state:'hidden'})
    }
    if(selected(prefix+'service')) {
      await go('services')
      await button(policy.services[0].name).click()
      await expect(button('查看监听节点事件',dialog)).toBeVisible()
      await shot('service')
      await button('关闭详情',dialog).click()
      await dialog.waitFor({state:'hidden'})
    }
    if(selected(prefix+'targets')) {
      await go('connections&section=matrix')
      await button('切换到列表').click()
      await page.getByRole('checkbox',{name:'仅看丢包超限'}).check()
      await expect(page.getByRole('table',{name:'单节点链路'})).toContainText('8%')
      await shot('targets')
    }
    assert.deepEqual(writes,[])
    if(selected(prefix+'draft') || selected(prefix+'deployment')) {
      await go('firewall')
      await page.getByRole('switch',{name:policy.firewall.rules[0].name}).click()
      await expect(page.getByText('将停用',{exact:true})).toBeVisible()
      await shot('draft')
      assert.deepEqual(writes,[])
      if(selected(prefix+'deployment')) {
        const affected=[a,b,c]
        handlers.set('POST '+path+'/preview',reply=>reply({
          affected:affected.map(n=>n.id),impacts:Object.fromEntries(affected.map(n=>[n.id,'patch'])),warnings:[],
        }))
        handlers.set('PUT '+path+'/policy',reply=>{
          network.revision++
          for(const n of affected)n.revision++
          policy.firewall.rules[0].enabled=false
          a.applied_revision=a.revision
          Object.assign(b,{state:'error',error:'模拟节点拒绝配置'})
          return reply(policy)
        })
        await button('预览并发布').click()
        await button('确认发布',dialog).click()
        await dialog.waitFor({state:'hidden'})
        await expect(page.getByRole('region',{name:'最近发布'})).toContainText('已同步 1 / 3 台')
        await button('查看进度').click()
        await expect(dialog).toContainText('模拟节点拒绝配置')
        await page.getByRole('status').filter({hasText:'已保存'}).first().waitFor({state:'hidden'})
        await shot('deployment')
        assert.deepEqual(writes.map(w=>[w.method,w.key]),[['POST',path+'/preview'],['PUT',path+'/policy']])
      }
    }
  } finally {await cleanup()}
}

async function exercise(browser,width,height,theme) {
  const prefix=width+'-'+theme+'-'
  const full=sizes.slice(0,4).some(([w])=>width===w)
  const {page,go,dialog,button,state,responses,handlers,path,writes,expect,origin,cleanup}=await workspace(browser,{width,height,theme,stream:true})
  const first=state.network.nodes[0]
  const shot=scene=>snapshot(page,prefix+scene)
  async function visit(key,title) {
    await go(key.replace('/','&section='))
    await page.waitForFunction(t=>document.title.startsWith(t+' ·') && document.querySelector('main')?.innerText.trim() &&
      !document.querySelector('main .loading-line,main [aria-busy=true]'),title)
    await page.evaluate(()=>document.getElementById('page-viewport').scrollTo(0,0))
  }
  try {
    if(full && selected(prefix+'login')) {
      responses['/session']={authenticated:false}
      await page.goto(origin+'/')
      await button('登录').waitFor()
      await shot('login')
      responses['/session']={authenticated:true}
      await page.goto('about:blank')
    }
    for(const [key,title] of pages) {
      const scene=key.replace('/','-')
      const overview=key==='overview'
      if(!full&&!boundary.has(key) || !selected(prefix+scene) && !(overview&&selected(prefix+'overview-ready')))continue
      if(overview){
        // A stable screenshot can still be a loading placeholder. Exercise
        // both states without depending on module speed or arbitrary delays.
        const held=Promise.withResolvers()
        await page.route(/\/assets\/traffic-chart-[^/]+\.js$/,async route=>{
          await held.promise
          return route.continue()
        },{times:1})
        try{
          await visit(key,title)
          await page.locator('.react-flow__node').first().waitFor()
          await page.getByText('正在载入流量图…',{exact:true}).waitFor()
          await shot(scene)
        }finally{held.resolve()}
        await page.locator('.throughput-plot canvas').first().waitFor()
        await shot('overview-ready')
        continue
      }
      await visit(key,title)
      if(key==='connections/topology')await page.locator('.react-flow__node').first().waitFor()
      await shot(scene)
    }
    if(full && selected(prefix+'firewall-check')) {
      await visit('firewall','访问规则')
      await button('访问检查').click()
      await page.getByRole('dialog',{name:'访问检查'}).waitFor()
      await shot('firewall-check')
      await button('关闭',dialog).click()
      await dialog.waitFor({state:'hidden'})
    }
    if(full&&selected(prefix+'vpn-devices')) {
      await visit('vpn&vpn_network='+id(6),'VPN 网络')
      await page.getByRole('table',{name:'VPN 设备'}).waitFor()
      await shot('vpn-devices')
    }
    if(full && (!filter||filter.includes('editor')||filter.includes('detail')||filter.includes('preview'))) {
      await visit('nodes&detail='+first.id,'全部节点')
      await page.locator('.node-inspector').waitFor()
      await shot('node-detail')
      await button('节点配置').click()
      const nodeName=dialog.getByLabel('节点名称',{exact:true})
      await expect(nodeName).toBeFocused()
      // Verify the entry focus above. Capture with the caret out of the
      // editable control so cursor compositing cannot change edge pixels.
      await dialog.getByRole('heading',{name:'节点配置',exact:true}).focus()
      await expect(nodeName).not.toBeFocused()
      await shot('node-editor')
      await dialog.getByRole('textbox',{name:'节点名称',exact:true}).fill('Node-Edited')
      await button('单独设置',dialog).click()
      await dialog.locator('input[name=mtu]').fill('1320')
      handlers.set('POST '+path+'/preview',reply=>reply({affected:[first.id],impacts:{[first.id]:'rebuild'},warnings:['需要重建网络实例']}))
      await button('预览变更',dialog).click()
      await dialog.getByText('需要重建网络实例',{exact:true}).waitFor()
      await expect(button('确认发布',dialog)).toBeEnabled()
      await shot('node-preview')
      assert.equal(writes.length,1)
      assert.deepEqual(writes[0],{method:'POST',key:path+'/preview',data:{
        revision:state.network.revision,policy:state.policy,node:{id:first.id,revision:first.revision,name:'Node-Edited',ip:first.ip,mtu_override:1320},
      }})
      await button('返回修改',dialog).click()
      await button('取消',dialog).click()
      await dialog.waitFor({state:'hidden'})
      for(const [key,title,action] of [['routes','子网路由','新增路由'],['firewall','访问规则','添加规则'],['vpn','VPN 网络','新建 VPN 网络']]){
        await visit(key,title)
        await button(action).click()
        await dialog.waitFor()
        await shot(key+'-editor')
        await button('取消',dialog).click()
        await dialog.waitFor({state:'hidden'})
      }
    }
    const states=full&&(!filter||filter.includes('state'))
    if(states) {
      await visit('nodes&detail='+first.id,'全部节点')
      await button('节点配置').click()
      await button('单独设置',dialog).click()
      await dialog.locator('input[name=mtu]').fill('1320')
      const pending=Promise.withResolvers()
      handlers.set('POST '+path+'/preview',reply=>reply({affected:[first.id],impacts:{[first.id]:'rebuild'},warnings:[]}))
      handlers.set('PATCH '+path+'/nodes/'+first.id,async reply=>{
        await pending.promise
        return reply({error:'模拟提交失败'},409)
      })
      await button('预览变更',dialog).click()
      await button('确认发布',dialog).click()
      await expect(button('提交中…',dialog)).toBeDisabled()
      await shot('state-submitting')
      pending.resolve()
      await dialog.getByText('模拟提交失败',{exact:true}).waitFor()
      await expect(button('确认发布',dialog)).toBeEnabled()
      await shot('state-error')
      state.network.revision++
      await page.evaluate(id=>window.emitUpdate('config:'+id),state.network.id)
      await dialog.getByText(/此配置已被更新/).waitFor()
      await expect(button('确认发布',dialog)).toHaveCount(0)
      await expect(button('查看最新配置',dialog)).toBeEnabled()
      await expect(dialog.getByRole('alert')).toHaveCount(1)
      await shot('state-stale')
    }
    assert.equal(writes.filter(w=>w.key!==path+'/preview').length,states?1:0)
  } finally {await cleanup()}
  if(full) {
    await exerciseBatch(browser,width,height,theme)
    await exerciseWorkflows(browser,width,height,theme)
  }
  console.log('FE '+prefix+'completed '+count+' snapshots, differences '+mismatches.length)
}
await withBrowser(async browser=>{
  for (const [width,height] of sizes) for (const theme of ['light','dark']) await exercise(browser,width,height,theme)
})
assert.ok(count>0,'未匹配页面')
if(!filter)assert.equal(count,(28+13+3)*8+6*8+5*8+4)
assert.deepEqual(mismatches,[],'请核对 .local/web-baseline/ux-v1/differences '+mismatches.join(', '))
console.log('✓ '+count+' 张固定视口截图与可访问性树核对完成，仅使用模拟数据')
