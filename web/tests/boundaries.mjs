// Run the real development bundle (including StrictMode's effect replay).
// Every API request is intercepted. No running control plane is needed.
import {chrome} from './browser-path.mjs'
import assert from 'node:assert/strict'
import {mkdir,mkdtempDisposable} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import sample from '../src/example.json' with {type:'json'}
import {choice,choose} from './choices.mjs'
import {vpnNetworks} from './vpn-networks.mjs'
import {nodeVpn} from './node-vpn.mjs'
import {nodeRemoval} from './node-removal-ui.mjs'

const root=fileURLToPath(new URL('../',import.meta.url))
const local=join(root,'../.local')
await mkdir(local,{recursive:true})
await using tmp=await mkdtempDisposable(join(local,'boundary-ui-'))
Object.assign(process.env,{HOME:tmp.path,TMPDIR:tmp.path,TEMP:tmp.path,TMP:tmp.path,
  XDG_CACHE_HOME:join(tmp.path,'cache'),XDG_CONFIG_HOME:join(tmp.path,'config')})
const {createServer}=await import('vite')
const {chromium,expect}=await import('playwright/test')
const server=await createServer({root,configLoader:'native',cacheDir:join(tmp.path,'vite'),
  server:{host:'127.0.0.1',port:0,hmr:false,watch:null}})
let context
try {
  await server.listen()
  // Each run has an empty Vite cache. Finish the entry's static transforms
  // and dependency bundles before timing the first real browser navigation.
  const client=server.environments.client
  await client.transformRequest('/src/main.tsx')
  await client.waitForRequestsIdle()
  const optimizer=client.depsOptimizer
  if (optimizer) {
    await optimizer.scanProcessing
    await Promise.all(optimizer.metadata.depInfoList.map(dep=>dep.processing))
  }
  const origin='http://127.0.0.1:'+server.httpServer.address().port
  context=await chromium.launchPersistentContext(join(tmp.path,'profile'),{
    executablePath:chrome,
    args:['--disable-background-networking','--no-proxy-server','--disable-sync'],
    headless:true,serviceWorkers:'block',acceptDownloads:false,reducedMotion:'reduce',
  })
  const page=context.pages()[0]??await context.newPage()
  page.setDefaultTimeout(10000)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  const button=(name,scope=page)=>scope.getByRole('button',{name,exact:true})
  const dialog=page.getByRole('dialog')
  const net={id:'local',name:'Local',revision:1,cidr:'10.42.0.0/16',mtu:1380,
    nodes:sample.nodes.slice(0,3).map((n,i)=>({...n,revision:1,applied_revision:i===0?1:null,
      online:i!==1,state:['applied','waiting','error'][i],effective_mtu:1380,observing:false,revoked:false}))}
  const a=net.nodes[0]
  const makeRule=name=>({id:crypto.randomUUID(),name,enabled:true,sources:['*'],destinations:['*'],
    protocols:['tcp'],ports:'123',action:'allow'})
  const policy={...sample.policy,routes:[],overrides:{},network_options:{},
    defaults:{...sample.policy.defaults,magic_dns:true,advanced:{exit_nodes:[a.ip],enable_exit_node:true}},
    firewall:{default_action:'allow',rules:[makeRule('本地规则')]}}
  const base='/api/v1/networks/local'
  const go=async view=>{
    await page.goto(origin+'/#/?network=local&view='+view)
  }
  let profileRequests=0
  let holdPolicy
  const importSizes=[]
  await context.route('**/*',async route=>{
    const req=route.request()
    const {origin:site,pathname:path}=new URL(req.url())
    if (site!==origin) return route.abort()
    if (!path.startsWith('/api/')) return route.continue()
    const json=data=>route.fulfill({json:data})
    if (req.method()==='GET') {
      if (path==='/api/v1/session') return json({authenticated:true})
      if (path==='/api/v1/stream') return route.fulfill({contentType:'text/event-stream',body:': keepalive\n\n'})
      if (path==='/api/v1/networks') return json({networks:[net],management_addr:'127.0.0.1:1'})
      if (path===base+'/policy') {
        if (holdPolicy) await holdPolicy.promise
        return json(policy)
      }
      if (path===base+'/telemetry') return json({nodes:[]})
    }
    if (req.method()==='POST' && path===base+'/vpn/device/profile') {
      if (++profileRequests===1) return route.fulfill({status:409,json:{error:'测试响应，请重试'}})
      return json({config:'test fixture'})
    }
    if (req.method()==='POST' && path==='/api/v1/import/preview') {
      importSizes.push(req.postDataBuffer().length)
      return json({affected:[],impacts:{},warnings:[]})
    }
    errors.push(req.method()+' '+path)
    return route.abort()
  })

  await go('firewall')
  const moveUp=button('上移 本地规则')
  await expect(moveUp).toBeDisabled()
  await moveUp.hover()
  await expect(page.locator('[data-slot=tooltip-content][data-open]')).toHaveText('上移')
  await page.mouse.move(0,0)
  const ruleSwitch=page.getByRole('switch',{name:'本地规则'})
  await expect(ruleSwitch).toBeChecked()
  await ruleSwitch.click()
  await expect(ruleSwitch).not.toBeChecked()
  await page.getByText(/发布或撤销后可编辑/).waitFor()
  for (const name of ['添加规则','编辑 本地规则','删除 本地规则']) await expect(button(name)).toBeDisabled()
  await expect(choice(page,'默认策略')).toBeDisabled()
  await expect(button('预览并发布')).toBeEnabled()
  await button('访问检查').click()
  await expect(dialog).toContainText('仅检查已发布规则')
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
  await page.getByRole('tab',{name:'地址对象'}).click()
  const discard=page.getByRole('alertdialog',{name:'放弃未保存的修改？'})
  await button('取消',discard).click()
  await discard.waitFor({state:'hidden'})
  await expect(button('预览并发布')).toBeEnabled()
  policy.firewall.rules.push(makeRule('另一窗口新增'))
  net.revision++
  await page.getByText(/规则已在其他处更新/).waitFor()
  await expect(button('另一窗口新增')).toBeVisible()
  for (const name of ['本地规则','添加规则','编辑 本地规则','删除 本地规则','下移 本地规则','预览并发布'])
    await expect(button(name)).toBeDisabled()
  await expect(choice(page,'默认策略')).toBeDisabled()
  await expect(ruleSwitch).toBeDisabled()
  await button('撤销调整').click()
  await expect(button('另一窗口新增')).toBeEnabled()
  console.log('✓ 旧排序和开关草稿无法覆盖新版本的规则')

  const field=name=>dialog.getByLabel(name,{exact:true})
  const originalSize=page.viewportSize()
  for (const width of [1280,390,320]) {
    await page.setViewportSize({width,height:844})
    await button('添加规则').click()
    await field('规则名称').fill('允许 SSH')
    await field('源地址').fill(a.name)
    await field('目标地址').fill('10.42.0.0/24')
    await expect(button('预览变更',dialog)).toBeDisabled()
    await field('源地址').fill('*, '+a.ip)
    await expect(dialog.getByText(/必须单独使用/)).toBeVisible()
    await field('源地址').fill(a.ip)
    await expect(dialog.getByText(a.name,{exact:true})).toBeVisible()
    await field('源端口').fill('60000-50000')
    await expect(button('预览变更',dialog)).toBeDisabled()
    await field('源端口').fill('50000-60000')
    await field('目标端口').fill('22')
    await expect(button('预览变更',dialog)).toBeEnabled()
    const protocol=choice(dialog,'协议')
    const tags=dialog.locator('.acl-protocol-tags [data-slot=badge]')
    const removeProtocol=name=>button('移除协议 '+name,dialog)
    const list=page.getByRole('listbox')
    const option=name=>list.getByRole('option',{name,exact:true})
    const selected=list.getByRole('option',{selected:true})
    await expect(tags).toHaveText(['TCP'])
    await expect(removeProtocol('TCP')).toHaveCount(0)
    await choose(dialog,'协议','UDP',{multiple:true})
    await expect(tags).toHaveText(['TCP','UDP'])
    await removeProtocol('TCP').click()
    await expect(tags).toHaveText(['UDP'])
    await expect(list).toBeHidden()
    await expect(protocol).toBeFocused()
    await expect(removeProtocol('UDP')).toHaveCount(0)
    await choose(dialog,'协议','TCP',{multiple:true})
    await expect(tags).toHaveText(['TCP','UDP'])
    await expect(field('源端口')).toHaveValue('50000-60000')
    await expect(field('目标端口')).toHaveValue('22')
    await protocol.press('Enter')
    await expect(list.getByRole('option')).toHaveText(['任意','TCP','UDP','ICMP'])
    await option('ICMP').click()
    await expect(selected).toHaveText(['TCP','UDP','ICMP'])
    await page.keyboard.press('Escape')
    await expect(tags).toHaveText(['TCP','UDP','ICMP'])
    assert.ok(await tags.evaluateAll(items=>items.every(tag=>tag.offsetTop===items[0].offsetTop)))
    await expect(field('源端口')).toHaveCount(0)
    await removeProtocol('ICMP').press('Enter')
    await expect(tags).toHaveText(['TCP','UDP'])
    await expect(field('源端口')).toHaveValue('')
    await expect(field('目标端口')).toHaveValue('')
    await protocol.press('Enter')
    await expect(selected).toHaveText(['TCP','UDP'])
    await option('任意').click()
    await expect(selected).toHaveText(['任意'])
    await page.keyboard.press('Escape')
    await expect(tags).toHaveText(['任意'])
    await expect(removeProtocol('任意')).toHaveCount(0)
    await expect(field('源端口')).toHaveCount(0)
    await expect(field('目标端口')).toHaveCount(0)
    await protocol.click()
    await option('UDP').click()
    await expect(selected).toHaveText(['UDP'])
    await option('TCP').click()
    await option('UDP').click()
    await expect(selected).toHaveText(['TCP'])
    await option('TCP').click()
    await expect(selected).toHaveText(['TCP'])
    await page.keyboard.press('Escape')
    await expect(tags).toHaveText(['TCP'])
    await expect(field('源端口')).toHaveValue('')
    await expect(field('目标端口')).toHaveValue('')
    assert.ok(await dialog.locator('.body-fields').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    if(process.env.LAYERNET_SHOTS==='1') await dialog.screenshot({path:join(local,'rule-'+width+'.png')})
    await button('取消',dialog).click()
    await dialog.waitFor({state:'hidden'})
    await button('访问检查').click()
    const main=page.getByRole('dialog',{name:'访问检查'})
    await main.getByLabel('源 IP').fill(a.ip)
    await main.getByLabel('目标 IP').fill('*')
    await expect(button('检查匹配')).toBeDisabled()
    await main.getByLabel('目标 IP').fill(net.nodes[1].ip)
    await main.getByLabel('源端口').fill('50000')
    await expect(button('检查匹配')).toBeEnabled()
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
    if(process.env.LAYERNET_SHOTS==='1') await page.screenshot({path:join(local,'check-'+width+'.png')})
    await choose(main,'协议','ICMP')
    await expect(main.getByLabel('源端口')).toHaveCount(0)
    await expect(main.getByLabel('目标端口')).toHaveCount(0)
    await button('关闭',main).click()
    await main.waitFor({state:'hidden'})
  }
  await page.setViewportSize(originalSize)
  console.log('✓ 防火墙桌面和窄屏地址识别、通配互斥、双端口与 ICMP')

  await go('nodes')
  await page.getByRole('checkbox',{name:'选择节点 '+a.name}).check()
  await button('批量修改覆盖配置').click()
  await dialog.getByRole('tab',{name:'组网与中继'}).click()
  await choose(dialog,'延迟优先','统一开启')
  holdPolicy=Promise.withResolvers()
  net.revision++
  await dialog.getByText(/网络版本已更新/).waitFor()
  await expect(button('预览变更',dialog)).toBeDisabled()
  await expect(choice(dialog,'延迟优先')).toContainText('统一开启')
  holdPolicy.resolve()
  await dialog.getByText(/正在读取节点配置/).waitFor({state:'hidden'})
  await expect(choice(dialog,'延迟优先')).toContainText('统一开启')
  await expect(button('预览变更',dialog)).toBeDisabled()
  await button('取消',dialog).click()
  await dialog.waitFor({state:'hidden'})
  console.log('✓ 批量编辑保留旧草稿，新策略读取期间和完成后均不能提交旧版')

  await go('network&section=dns')
  await page.getByText(/已开启 3 \/ 3 个节点 · 1 个在线已同步/).waitFor()
  await go('nodes&detail='+a.id)
  await expect(button(a.name+' 出口网关')).toContainText('提供出口 · 继承默认')
  delete policy.defaults.advanced
  await go('network&section=general')
  await expect(page.getByText('自动分配固定 IPv4',{exact:true})).toBeVisible()
  await expect(button('使用客户端 DHCP')).toHaveCount(0)
  await button('编辑地址池').click()
  const automatic=dialog.getByRole('checkbox',{name:'自动分配新节点地址'})
  await expect(automatic).toBeChecked()
  await automatic.click()
  await expect(automatic).not.toBeChecked()
  await button('取消',dialog).click()
  await dialog.waitFor({state:'hidden'})
  await go('connections&section=topology&focus=missing')
  await page.getByText(/拓扑链接中的节点已移除/).waitFor()
  await expect(page).toHaveURL(/section=topology/)
  await expect(page.locator('.ln-traffic')).toHaveCount(0)
  await button('返回网络拓扑').click()
  await choice(page,'拓扑节点').waitFor()
  await expect(page).not.toHaveURL(/focus=/)
  await go('vpn')
  await expect(button('新建 VPN 网络')).toBeEnabled()
  await expect(button('新建入口')).toHaveCount(0)
  console.log('✓ DNS 回读数量、出口排除自身、固定地址池与失效流量链接')

  policy.vpn=[{id:'entry',name:'入口',node_id:a.id,enabled:true,listen_port:51820,endpoint:'test.invalid:51820'}]
  policy.vpn_networks=[{id:'pool',name:'Mobile',cidr:'10.86.0.0/24',enabled:true,portal_ids:['entry'],
    clients:[{id:'device',portal_id:'entry',ip:'10.86.0.100',enabled:true,name:'设备'}]}]
  net.revision++
  await go('vpn&vpn_network=pool')
  await expect(page.getByRole('table',{name:'VPN 设备'})).toContainText('设备')
  await button('配置文件').click()
  await button('获取配置',dialog).click()
  await dialog.getByText('测试响应，请重试').waitFor()
  await button('获取配置',dialog).click()
  await expect(button('下载 .conf',dialog)).toBeEnabled()
  await button('查看配置',dialog).click()
  await expect(dialog.locator('pre')).toHaveText('test fixture')
  net.revision++
  await dialog.getByText(/配置已更新，请关闭后重新选择设备/).waitFor()
  await expect(dialog.locator('pre')).toHaveCount(0)
  await expect(button('下载 .conf',dialog)).toBeDisabled()
  await button('关闭',dialog.locator('[data-slot=dialog-footer]')).click()
  await dialog.waitFor({state:'hidden'})
  await go('vpn&vpn_network=missing')
  await page.getByText(/找不到这个 VPN 网络/).waitFor()
  await expect(button('配置文件')).toHaveCount(0)
  await expect(button('添加设备')).toHaveCount(0)
  assert.equal(profileRequests,2)
  console.log('✓ StrictMode 下 VPN 设备配置读取可重试，版本变更后旧配置失效，失效网络链接不会打开其他设备')

  net.nodes=Array.from({length:512},(_,i)=>({...a,ip:'10.42.'+Math.floor((i+1)/256)+'.'+((i+1)%256),
    name:'node-'+(i+1),id:crypto.randomUUID()}))
  net.revision++
  await go('connections&section=matrix')
  // Load the replacement fixture without racing the previous overview's polling interval.
  await page.reload()
  const matrix=page.getByRole('table',{name:'链路矩阵'})
  await expect(matrix.locator('td')).toHaveCount(256)
  await choose(page,'来源节点范围','497 – 512')
  await expect(button('node-512 至 node-1',matrix)).toBeVisible()
  await choose(page,'目标节点范围','17 – 32')
  await expect(button('node-512 至 node-32',matrix)).toBeVisible()
  await expect(matrix.locator('td')).toHaveCount(256)
  console.log('✓ 512 节点矩阵按行列独立翻页，单页仅渲染 256 格')

  await go('import')
  const file=buffer=>page.getByLabel('选择网络草稿文件').setInputFiles({name:'draft.json',mimeType:'application/json',buffer})
  await file(Buffer.alloc(2*1024*1024+1,32))
  await page.getByText('文件超过 2 MiB。').waitFor()
  const large=count=>{
    const draft=structuredClone(sample)
    draft.policy.network_options={dns:{zones:[{origin:'test.lan',records:Array.from({length:count},(_,i)=>({
      name:'test-'+i,kind:'TXT',value:'x'.repeat(4096),
    }))}]}}
    return Buffer.from(JSON.stringify(draft))
  }
  await file(large(256))
  await button('校验导入').click()
  await page.getByText('紧凑 JSON 草稿超过 1 MiB。').waitFor()
  await button('更换草稿').click()
  const raw=large(150)
  await file(Buffer.concat([raw,Buffer.alloc(2*1024*1024-raw.length,32)]))
  await button('校验导入').click()
  await dialog.getByText('确认导入网络').waitFor()
  assert.equal(importSizes.length,1)
  assert.ok(importSizes[0]>512*1024 && importSizes[0]<1024*1024)
  assert.deepEqual(errors,[])
  console.log('✓ 源文件 2 MiB、紧凑请求 1 MiB 两项独立限制')
  await nodeRemoval(context,origin)
  await nodeVpn(context,origin)
  await vpnNetworks(context,origin,process.env.LAYERNET_SHOTS==='1'?join(local,'tmp'):undefined)
} finally {
  await context?.close()
  await server.close()
}
