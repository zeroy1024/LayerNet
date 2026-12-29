// Render one Docker acceptance snapshot from stdin. Never start or contact a server.
import {chrome} from './browser-path.mjs'
import {strict as assert} from 'node:assert'
import {access, mkdir, mkdtempDisposable, realpath} from 'node:fs/promises'
import {join} from 'node:path'
import {json} from 'node:stream/consumers'
import {fileURLToPath} from 'node:url'
import {history} from '../src/lib/traffic.ts'

const root = fileURLToPath(new URL('../../', import.meta.url))
const output = join(root, '.local/docker-lab')
const dist = join(root, 'web/dist')
const origin = 'https://layernet.invalid'

function validate({overview, telemetry, samples}) {
  assert.ok(overview.mode === 'managed' && overview.networks.length === 1)
  const [network] = overview.networks
  const ids = new Set(network.nodes.map(n=>n.id))
  assert.ok(ids.size === 8 && network.nodes.length === 8 && network.nodes.every(n=>n.online))
  assert.ok(telemetry.nodes.length === 8 && Array.isArray(samples.samples))
  const peers = new Map()
  for (const {id,online,stats} of telemetry.nodes) {
    assert.ok(ids.delete(id) && online && Number.isInteger(stats?.peer_id))
    peers.set(stats.peer_id, id)
  }
  assert.equal(peers.size, 8)
  const pairs = new Set()
  let source, channels = 0
  for (const {id,stats} of telemetry.nodes) {
    const connected = new Set(stats.peers.map(p=>peers.get(p.peer_id)).filter(to=>to && to!==id))
    for (const to of connected) pairs.add([id,to].sort().join(':'))
    if (connected.size > channels) {
      channels = connected.size
      source = id
    }
  }
  assert.ok(pairs.size > 0, '未上报可确认的节点间直连')
  const relays = new Set()
  for (const {id,stats} of telemetry.nodes) {
    for (const route of stats.routes) {
      const to = peers.get(route.peer_id) ?? network.nodes.find(n=>n.ip===route.ip)?.id
      const key = [id,to].sort().join(':')
      if (to && to!==id && route.peer_id!==route.next_hop && !pairs.has(key)) relays.add(key)
    }
  }
  const readings = new Map(telemetry.nodes.map(n=>[n.id,n.stats.peers]))
  const direct = (from,to)=>readings.get(from).filter(p=>peers.get(p.peer_id)===to)
  const adjacent = network.nodes.filter(n=>n.id!==source).map(n=>({
    name:n.name, reports:[...direct(source,n.id),...direct(n.id,source)],
  })).filter(n=>n.reports.length)
  return {network, source, count:pairs.size, relay:relays.size, adjacent}
}

async function routes(context, network, {overview, telemetry, samples}) {
  const base = '/api/v1/networks/' + encodeURIComponent(network.id)
  const {points,nodes}=history(samples.samples,network.nodes.map(n=>n.id),Math.floor(Date.now()/60000))
  // Offline snapshots deliberately omit policy. Use only the advertised
  // prefixes captured in the overview. The lab revokes VPN before capture.
  const routes=Object.entries(network.resources?.subnets??{}).flatMap(([node_id,prefixes])=>
    prefixes.map(cidr=>({node_id,cidr,id:node_id+'-'+cidr,enabled:true,name:'代理子网'})))
  const responses = new Map([
    [base+'/policy', {routes,vpn:[]}],
    ['/api/v1/session', {authenticated:true}], ['/api/v1/networks', overview],
    [base+'/telemetry', telemetry], [base+'/samples', samples],
    [base+'/samples?overview=true', {points,nodes:[...nodes].map(([node_id,row])=>({node_id,...row}))}],
  ])
  for (const node of network.nodes) {
    responses.set(base+'/samples?node_id='+encodeURIComponent(node.id),{samples:samples.samples.filter(s=>s.node_id===node.id)})
  }
  await context.routeWebSocket('**/*', socket=>socket.close())
  await context.route('**/*', async route=>{
    const req = route.request()
    const url = new URL(req.url())
    if (req.method()!=='GET' || url.origin!==origin) return route.abort()
    const path = url.pathname
    if (responses.has(path+url.search)) return route.fulfill({json:responses.get(path+url.search)})
    if (url.search) return route.abort()
    if (path==='/' || path==='/mark.svg' || /^\/assets\/[\w-]+\.(js|css)$/.test(path)) {
      const file = join(dist, path==='/' ? 'index.html' : path)
      if (await realpath(file).catch(()=>null) === file) return route.fulfill({path:file})
    }
    return route.abort()
  })
}

async function inspectLinks(page,canvas,selected,adjacent) {
  const related = canvas.locator('.react-flow__edge.is-related:not(.is-relay)')
  await related.nth(adjacent.length-1).waitFor({state:'attached'})
  assert.equal(await related.count(),adjacent.length)
  const delay = canvas.locator('button.link-delay')
  if (adjacent.every(n=>n.reports.every(p=>p.latency_ms!=null))) {
    await delay.filter({hasText:/\d\s*ms/}).first().waitFor()
  }
  function verify(text) {
    const peer = adjacent.find(n=>text.includes(n.name))
    assert.ok(peer && text.includes(selected.name))
    if (peer.reports.every(p=>p.latency_ms!=null)) assert.match(text,/\d\s*ms/)
    if (peer.reports.every(p=>p.loss_rate!=null)) assert.match(text,/\d\s*%/)
    if (peer.reports.every(p=>p.protocol)) assert.ok(peer.reports.some(p=>text.includes(p.protocol.toUpperCase())))
  }
  const panel = page.getByRole('dialog',{name:'链路质量',exact:true})
  async function checkQuality() {
    await panel.waitFor()
    verify(await panel.innerText())
    await panel.getByRole('button',{name:'关闭',exact:true}).last().click()
    await panel.waitFor({state:'hidden'})
    await canvas.getByRole('button',{name:'聚焦节点 '+selected.name,pressed:true,exact:true}).waitFor()
  }
  // Mesh edges share midpoints. Click a visible segment, not an overlapping
  // label or a different line drawn on top of it.
  const hit = await related.locator('.react-flow__edge-path').evaluateAll(paths=>{
    for (const path of paths) {
      const edge = path.closest('.react-flow__edge')
      for (const t of [.35,.65,.25,.75,.45,.55]) {
        const point = path.getPointAtLength(path.getTotalLength()*t).matrixTransform(path.getScreenCTM())
        const x = Math.round(point.x), y = Math.round(point.y)
        if (edge.contains(document.elementFromPoint(x,y))) return {x,y}
      }
    }
  })
  assert.ok(hit,'没有可直接点击的关联链路')
  await page.mouse.move(hit.x,hit.y)
  const tip = page.locator('[data-slot=tooltip-content]').filter({hasText:selected.name})
  await tip.waitFor()
  verify(await tip.innerText())
  await page.mouse.click(hit.x,hit.y)
  await checkQuality()
  const labels = await delay.evaluateAll(buttons=>buttons.map(b=>b.getAttribute('aria-label')))
  const index = labels.findIndex(text=>adjacent.some(n=>text?.includes('与 '+n.name+' 的链路质量')))
  assert.ok(index>=0, '聚焦节点的直连延迟标签缺失')
  await delay.nth(index).click()
  await checkQuality()
}

async function capture(context, snapshot) {
  const {network,source,count,relay,adjacent} = validate(snapshot)
  await routes(context,network,snapshot)
  const page = context.pages()[0] ?? await context.newPage()
  page.setDefaultTimeout(12_000)
  let failed = false
  page.on('pageerror',()=>{failed=true})
  await page.goto(origin+'/#/?view=connections')
  const section = page.locator('.ln-connect')
  await page.getByRole('tab',{name:'网络拓扑',selected:true}).waitFor()
  await section.getByText('8 / 8 个节点在线 · 8 个节点已上报').waitFor()
  await section.getByText(count+' 对直连'+(relay?' · '+relay+' 对中继':''),{exact:true}).waitFor()
  await section.locator('.ln-endpoint[data-online=true]').nth(7).waitFor()
  await section.locator('.react-flow__edge-path').nth(count+relay-1).waitFor({state:'attached'})
  assert.equal(await section.locator('.react-flow__edge.is-relay').count(),relay)
  assert.equal(await section.locator('.ln-traffic').count(),0)
  assert.equal(await page.getByRole('table',{name:'链路矩阵'}).count(),0)
  await page.evaluate(()=>document.fonts.ready)
  const endpoints = section.locator('.ln-endpoint')
  const selected = network.nodes.find(n=>n.id===source)
  const canvas = section.locator('.ln-canvas')
  const point = canvas.getByRole('button',{name:'聚焦节点 '+selected.name,exact:true})
  assert.equal(await point.getAttribute('aria-pressed'),'false')
  await point.click()
  await section.locator('.ln-inspector .ln-traffic').waitFor()
  await inspectLinks(page,canvas,selected,adjacent)
  const rects = await endpoints.evaluateAll(items=>items.map(el=>el.getBoundingClientRect().toJSON()))
  for(const [index,a] of rects.entries())for(const b of rects.slice(index+1)){
    assert.ok(a.right<=b.left || b.right<=a.left || a.bottom<=b.top || b.bottom<=a.top, '拓扑节点重叠')
  }

  async function screenshot(name) {
    await page.mouse.move(0,0)
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
    assert.ok(!failed && !await page.locator('pre,[role=alert],[role=dialog],.toast').count())
    assert.ok(!/tcp:\/\/|private[_ ]?key|token|[a-f0-9]{64}|[a-z0-9+/]{43}=/i.test(await section.innerText()))
    // Exclude the management address.
    const {x,y,width,height} = await section.boundingBox()
    await page.screenshot({path:join(output,name), animations:'disabled',
      clip:{x:x-20,y:y-18,width:width+40,height:height+36}})
  }
  await screenshot('topology.png')
  await canvas.locator('button.link-delay').first().click()
  const quality=page.getByRole('dialog',{name:'链路质量'})
  const endpointsShown=await quality.locator('h3:has(span)').first().locator('span').allTextContents()
  assert.equal(endpointsShown.length,2)
  await quality.getByRole('button',{name:'分析路径'}).click()
  const forward=section.getByRole('combobox',{name:'来源节点'})
  const target=section.getByRole('combobox',{name:'目标节点'})
  const verifyPair=async (a,b)=>{
    await page.getByRole('tab',{name:'路径分析',selected:true}).waitFor()
    await forward.getByText(a,{exact:false}).waitFor()
    await target.getByText(b,{exact:false}).waitFor()
    assert.equal(await section.locator('.path-direction').count(),2)
  }
  await verifyPair(...endpointsShown)
  await section.getByRole('button',{name:'交换起点和终点'}).click()
  await verifyPair(endpointsShown[1],endpointsShown[0])
  await page.reload()
  await verifyPair(endpointsShown[1],endpointsShown[0])
  await page.getByRole('tab',{name:'链路矩阵'}).click()
  await page.getByRole('tab',{name:'链路矩阵',selected:true}).waitFor()
  await section.locator('.ln-canvas').waitFor({state:'hidden'})
  const matrix = section.getByRole('table',{name:'链路矩阵'})
  await matrix.locator('button.ln-connected').first().waitFor()
  assert.equal(await matrix.locator('tbody td').count(),64)
  assert.ok(await section.locator('.ln-matrix').evaluate(el=>el.scrollWidth<=el.clientWidth))
  if (!await matrix.locator('.ln-connected').filter({hasText:/ms$/}).count()) {
    await section.getByRole('button',{name:'协议'}).click()
  }
  await matrix.locator('.ln-connected').filter({hasText:/\w/}).first().waitFor()
  await screenshot('matrix.png')
  console.log('✓ 8 个在线节点 · '+count+' 对直连 · 聚焦、链路质量、路径方向及刷新恢复 · topology.png 和 matrix.png')
}

async function run() {
  process.umask(0o077)
  const snapshot = await json(process.stdin)
  assert.ok(!/"(private_key|token|management_url|network_secret|client_config)"\s*:/i.test(JSON.stringify(snapshot)))
  await Promise.all([access(chrome), access(join(dist,'index.html')), mkdir(output,{recursive:true})])
  await using work = await mkdtempDisposable(join(output,'browser-'))
  const dir = work.path
  Object.assign(process.env,{
    TMPDIR:dir, TMP:dir, TEMP:dir, HOME:dir,
    XDG_CACHE_HOME:join(dir,'cache'), XDG_CONFIG_HOME:join(dir,'config'),
    PLAYWRIGHT_BROWSERS_PATH:join(dir,'browsers'), DEBUG:'', PWDEBUG:'',
  })
  const {chromium} = await import('playwright')
  const context = await chromium.launchPersistentContext(join(dir,'chrome-profile'), {
    executablePath:chrome,
    args:['--disable-background-networking','--no-proxy-server','--disable-sync','--host-resolver-rules=MAP * ~NOTFOUND'],
    handleSIGINT:false, handleSIGTERM:false, handleSIGHUP:false,
    headless:true, serviceWorkers:'block', acceptDownloads:false,
    locale:'zh-CN', reducedMotion:'reduce', viewport:{width:1500,height:1150}, deviceScaleFactor:2,
  })
  const signals = ['SIGHUP','SIGINT','SIGTERM']
  const close = ()=>void context.close()
  for (const signal of signals) process.once(signal,close)
  try {
    await capture(context,snapshot)
  } finally {
    for (const signal of signals) process.off(signal,close)
    await context.close()
  }
}

run().catch(error=>{
  // Never print a response body or JSON parser excerpts.
  console.error('Docker 连接视图验收失败 ·',error.name,error.stack?.match(/docker-view\.mjs:\d+:\d+/)?.[0] || '')
  process.exitCode=1
})
