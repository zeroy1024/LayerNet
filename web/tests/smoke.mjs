import {chrome} from './browser-path.mjs'
import {randomBytes} from 'node:crypto'
import {operations} from './operations.mjs'
import {strict as assert} from 'node:assert'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {access, mkdir, mkdtempDisposable} from 'node:fs/promises'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {resources, serviceBindings} from './resources.mjs'
import {choice, chooseNetwork, openNetworks, checkDefaultMtu, editNetworkFromList, expectValue} from './choices.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const local = join(root, '.local')
const binary = join(root, 'target/debug/layernet-server')
const bindings = process.env.LAYERNET_SERVICE_BINDS === '1'
const et = !bindings && process.env.LAYERNET_BROWSER_ET === '1'
const shots = process.env.LAYERNET_SHOTS === '1'
const endpoint = '/api/v1/networks'
const alive = child => child.exitCode === null && child.signalCode === null

// Only an address announced on this child's own stdout can become a test target.
async function ready(server) {
  const lines = createInterface({input: server.stdout})
  const timer = setTimeout(() => lines.close(), 12_000)
  try {
    for await (const line of lines) {
      const match = line.match(/^LayerNet 仅本机 · HTTP (http:\/\/127\.0\.0\.1:\d+) · ET (127\.0\.0\.1:\d+)$/u)
      if (match) return {origin: match[1], management: match[2]}
    }
    throw Error('未收到临时 LayerNet 服务的启动地址')
  } finally {
    clearTimeout(timer)
    lines.close()
  }
}

async function stop(child, viaStdin = false) {
  if (!child || !alive(child)) return
  const exited = once(child, 'exit')
  if (viaStdin) child.stdin.end()
  else child.kill('SIGINT')
  const timer = setTimeout(() => { if (alive(child)) child.kill('SIGTERM') }, 10_000)
  try { await exited } finally { clearTimeout(timer) }
}

async function run() {
  process.umask(0o077)
  await Promise.all([access(binary), access(chrome), mkdir(local, {recursive: true})])
  await using work = await mkdtempDisposable(join(local, 'web-smoke-'))
  const dir = work.path
  // Playwright consults the temporary directory at import time.
  Object.assign(process.env, {
    TMPDIR: dir, TEMP: dir, TMP: dir, HOME: dir,
    XDG_CACHE_HOME: join(dir, 'cache'), XDG_CONFIG_HOME: join(dir, 'config'),
    PLAYWRIGHT_BROWSERS_PATH: join(dir, 'browsers'), DEBUG: '', PWDEBUG: '',
  })
  const {chromium} = await import('playwright')
  const admin = randomBytes(32).toString('hex')
  const server = spawn(binary, [], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'ignore'],
    env: {
      HOME: dir, TMPDIR: dir, PATH: '/usr/bin:/bin',
      LAYERNET_ADMIN_TOKEN: admin,
      LAYERNET_HTTP_ADDR: '127.0.0.1:0',
      LAYERNET_ET_ADDR: '127.0.0.1:0',
      LAYERNET_DB: join(dir, 'smoke.sqlite'),
    },
  })
  let context, client
  try {
    const {origin, management} = await ready(server)
    context = await chromium.launchPersistentContext(join(dir, 'chrome-profile'), {
      executablePath: chrome,
      args: ['--disable-background-networking', '--no-proxy-server', '--disable-sync'],
      headless: true,
      serviceWorkers: 'block',
      acceptDownloads: process.env.LAYERNET_OPS==='1' && !bindings,
      viewport: {width: 1440, height: 900},
      locale: 'zh-CN',
      reducedMotion: process.env.LAYERNET_REDUCED_MOTION === '1' ? 'reduce' : 'no-preference',
    })
    await context.route('**/*', route => {
      const here = new URL(route.request().url()).origin === origin
      return here && alive(server) ? route.continue() : route.abort()
    })
    const page = context.pages()[0] ?? await context.newPage()
    page.setDefaultTimeout(10_000)
    let pageError = false
    page.on('pageerror', () => { pageError = true })
    const dialogue = page.locator('[data-slot=dialog-content], [data-slot=alert-dialog-content], [data-slot=sheet-content]')
    const button = name => page.getByRole('button', {name, exact: true})
    const panelButton = name => dialogue.getByRole('button', {name, exact: true})
    const nodes = page.getByRole('table', {name: '网络内节点'})
    const row = nodes.getByRole('row').filter({hasText: '10.245.67.1'})
    const networks = page.getByRole('table', {name: '全部网络'})
    const rail = page.getByRole('navigation', {name: '控制面'})
    const go = name => rail.getByRole('button', {name, exact:true}).click()
    const initialResponse = page.waitForResponse(origin + endpoint)
    await page.goto(origin)
    {
      const input=page.getByLabel('管理员凭据',{exact:true})
      await input.fill('wrong')
      await button('登录').click()
      await page.getByText('登录凭据无效').waitFor()
      await input.fill(admin)
      await button('登录').click()
    }
    const initial = await (await initialResponse).json()
    assert.equal(initial.management_addr, management)
    assert.equal(initial.networks.length, 0)
    await page.getByText('创建第一个网络').waitFor()
    console.log('✓ 独立回环端口、全新空库和首屏')

    if(process.env.LAYERNET_OPS==='1' && !bindings){
      await operations(page,local,shots,dir)
      assert.ok(!pageError,'网页抛出异常')
      return
    }
    async function createNetwork(name, cidr) {
      await button('新建网络').click()
      await dialogue.getByLabel('网络名称').fill(name)
      await dialogue.getByLabel('IPv4 地址范围',{exact:true}).fill(cidr)
      await panelButton('创建网络').click()
      await dialogue.waitFor({state: 'hidden'})
      await page.getByText('还没有节点').waitFor()
      const switcher = choice(page,'切换网络')
      assert.equal(await switcher.getByText(name,{exact:true}).innerText(), name)
      assert.equal(await switcher.getAttribute('aria-description'), name+' · '+cidr)
      assert.equal(await networks.count(), 0)
      assert.equal(await button('新建网络').count(), 0)
    }
    async function showNetworks(name) {
      await openNetworks(page)
      await networks.getByRole('row').filter({hasText: name}).getByText('当前').waitFor()
      assert.equal(await nodes.count(), 0)
      assert.equal(await button('接入节点').count(), 0)
    }
    await createNetwork('Loopback', '10.245.67.0/24')
    if(et){
      const headers={'X-LayerNet':'1'}
      const {networks:[network]}=await (await context.request.get(origin+endpoint,{headers})).json()
      const url=origin+endpoint+'/'+network.id+'/policy'
      const policy=await (await context.request.get(url,{headers})).json()
      policy.defaults.advanced={no_tun:true,disable_p2p:true,listener_urls:[]}
      const update=await context.request.put(url,{headers,data:{revision:network.revision,policy}})
      assert.ok(update.ok(),'测试网络必须禁用 TUN 和监听')
      await page.reload()
    }
    await button('接入节点').click()
    await dialogue.getByLabel('节点名称',{exact:true}).fill('local-01')
    const added = page.waitForResponse(response =>
      response.request().method() === 'POST' && response.url().endsWith('/nodes'))
    await panelButton('生成管理地址').click()
    const result = await added
    assert.equal(result.status(), 201)
    if (et) {
      const {management_url: url} = await result.json()
      assert.ok(url.startsWith('tcp://' + management + '/') && !/\s/.test(url), '接入地址不匹配')
      client = spawn('python3', ['-B', '-m', 'scripts.tests.browser_client'], {
        cwd: root, stdio: ['pipe', 'ignore', 'ignore'],
      })
      client.stdin.write(url + '\n')
    }
    await dialogue.getByRole('checkbox',{name:'我已保存管理地址'}).check()
    await panelButton('完成').click()
    await dialogue.waitFor({state: 'hidden'})
    await row.getByText('10.245.67.1', {exact: true}).waitFor()
    if(bindings) {
      assert.ok(!('mode' in initial))
      await go('服务')
      await serviceBindings(page,dialogue)
      assert.ok(!pageError,'网页抛出异常')
      return
    }
    const configure = () => row.getByRole('button', {name:'配置',exact:true}).click()
    async function verify(mtu, mode, hostname) {
      const inherited = mode === '继承'
      await row.getByText(inherited ? '全部继承' : '覆盖 1 项', {exact:true}).waitFor()
      if (et) {
        await row.getByText('已同步').waitFor({timeout: 45_000})
        assert.ok(alive(client), '官方客户端已退出')
      } else {
        await row.getByText('待接入').waitFor()
      }
      await configure()
      const field = dialogue.getByRole('spinbutton',{name:'节点 MTU（字节）',exact:true})
      await expectValue(field,String(mtu))
      assert.equal(await field.isDisabled(), inherited)
      const reading = name => dialogue.locator('dl > div').filter({has:page.getByText(name,{exact:true})}).locator('dd')
      const value = new RegExp('^'+mtu+' B$')
      await reading('目标 MTU').filter({hasText:value}).waitFor()
      if (et) {
        await reading('ET 配置回读 MTU').filter({hasText:value}).waitFor({timeout:45_000})
        if (hostname) await reading('主机名').filter({hasText:new RegExp('^'+hostname+'$')}).waitFor()
      }
      await panelButton('关闭').last().click()
      await dialogue.waitFor({state:'hidden'})
    }
    await verify(1380, '继承')
    console.log('✓ 创建网络、节点、自动分配 IP 和默认配置' + (et ? '，官方 ET 已回读' : ''))

    const detail=page.getByRole('region',{name:'节点详情'})
    await row.getByRole('button',{name:'local-01',exact:true}).click()
    await detail.getByRole('heading',{name:'local-01'}).waitFor()
    await detail.getByRole('heading',{name:'配置核验'}).waitFor()
    assert.equal(await detail.getByRole('heading',{name:'关联资源'}).count(),0)
    assert.equal(await detail.getByRole('button',{name:/VPN 接入网关|VPN 网络|主网直连设备/}).count(),0)
    assert.equal(await dialogue.count(),0)
    assert.equal(await nodes.count(),1)
    if (et) {
      await detail.getByText(/^2\.7\.2/).waitFor()
      await detail.getByRole('button',{name:'节点操作 local-01',exact:true}).click()
      for (const label of ['轮换管理凭据 local-01','删除节点 local-01'])
        assert.ok(await page.getByRole('menuitem',{name:label,exact:true}).isDisabled())
      await page.keyboard.press('Escape')
      await page.getByRole('menu').waitFor({state:'hidden'})
      await button('查看拓扑与流量').click()
      await page.getByRole('tab',{name:'网络拓扑',selected:true}).waitFor()
      const inspector=page.getByRole('complementary',{name:'拓扑节点信息'})
      await inspector.getByRole('heading',{name:'local-01',exact:true}).waitFor()
      await inspector.getByRole('region',{name:'节点流量'}).waitFor()
      await page.goBack()
      await detail.getByRole('heading',{name:'local-01'}).waitFor()
    }

    async function publish(impact) {
      await panelButton('预览变更').click()
      await dialogue.getByText('运行配置变化').waitFor()
      if(impact==='unchanged') {
        await dialogue.getByText('运行配置保持不变。').waitFor()
        await dialogue.getByText('无需更新 · 1 个节点').waitFor()
        await dialogue.getByText('local-02',{exact:true}).waitFor()
      } else {
        await dialogue.locator('.affected-nodes').getByText(et ? impact : '接入后创建实例',{exact:true}).waitFor()
      }
      await panelButton('确认发布').click()
      await dialogue.waitFor({state: 'hidden'})
    }
    await button('节点配置').click()
    await dialogue.getByLabel('节点名称',{exact:true}).fill('local-02')
    await panelButton('保存修改').click()
    await dialogue.waitFor({state:'hidden'})
    await detail.getByRole('heading',{name:'local-02'}).waitFor()
    await button('关闭节点详情',detail).click()
    await detail.waitFor({state:'hidden'})
    await row.getByText('local-02', {exact: true}).waitFor()
    await verify(1380, '继承', 'local-02')
    if (et) console.log('✓ 修改节点名称并核对官方 ET 回读主机名')
    await row.getByRole('button',{name:'配置',exact:true}).click()
    await panelButton('单独设置').click()
    await dialogue.getByRole('spinbutton',{name:'节点 MTU（字节）',exact:true}).fill('1300')
    await publish('重建网络实例')
    await verify(1300, '覆盖')
    const progress=page.getByRole('region',{name:'最近发布'})
    await progress.getByText(et?'已同步 1 / 1 台':'待接入 1 台',{exact:true}).waitFor({timeout:45000})
    await progress.getByRole('button',{name:'查看进度'}).click()
    const target=dialogue.locator('.deployment-member')
    await target.getByText('local-02',{exact:true}).waitFor()
    await target.getByText(et?'已同步':'待接入',{exact:true}).waitFor()
    if(et)assert.match(await target.innerText(),/目标 v(\d+) · 当前 v\1 · 回读 v\1/)
    await panelButton('关闭详情').click()
    await dialogue.waitFor({state:'hidden'})
    console.log(et?'✓ 发布目标版本、当前版本及官方 ET 回读一致':'✓ 未接入的发布目标保持待接入状态')
    await showNetworks('Loopback')
    const editor = await editNetworkFromList(page,'Loopback')
    await editor.getByRole('spinbutton',{name:'默认 MTU（字节）',exact:true}).fill('1360')
    await editor.getByRole('button',{name:/预览变更/}).first().click()
    await dialogue.getByText('运行配置保持不变。').waitFor()
    await dialogue.getByText('无需更新 · 1 个节点').waitFor()
    await dialogue.getByText('local-02',{exact:true}).waitFor()
    await panelButton('确认发布').click()
    await dialogue.waitFor({state: 'hidden'})
    await checkDefaultMtu(page,'Loopback',1360)
    await networks.getByRole('button',{name:'查看 Loopback 的节点'}).click()
    await verify(1300, '覆盖')
    console.log('✓ 预览、发布独立 MTU、修改网络默认值并保留覆盖')

    await configure()
    await panelButton('恢复继承').click()
    await publish('重建网络实例')
    await verify(1360, '继承')
    console.log('✓ 恢复继承' + (et ? '，官方 ET 回读新值' : ''))

    await showNetworks('Loopback')
    await createNetwork('EdgeLab', '10.245.68.0/24')
    await showNetworks('EdgeLab')
    await go('节点')
    await page.getByText('还没有节点').waitFor()
    assert.equal(await nodes.count(), 0)
    await chooseNetwork(page,'Loopback')
    await verify(1360, '继承')
    assert.ok(!pageError, '网页抛出未处理的异常')
    console.log('✓ 切换网络后节点和状态独立')
    if (shots) {
      assert.equal(await page.locator('pre,[data-slot=dialog-content],[data-slot=sheet-content],[data-slot=alert-dialog-content]').count(), 0)
      await page.getByRole('heading', {name: /网络内节点/}).hover()
      // Wait for the transient success notice before capturing the normal table.
      await page.locator('.toast:visible').first().waitFor({state: 'hidden'})
      await page.screenshot({path: join(local, 'console.png'), animations: 'disabled'})
    }
    if (process.env.LAYERNET_RESOURCES === '1') {
      await resources(page, local, shots)
      assert.ok(!pageError, '网页在资源管理流程中抛出未处理的异常')
    }
  } finally {
    await Promise.allSettled([context?.close(), stop(client, true), stop(server)])
  }
}

run().catch(error => {
  const first = String(error.message).split('\n')[0].replace(/tcp:\/\/\S+/g, '[已隐藏]')
  const source = error.stack?.match(/(?:smoke|resources|operations|choices)\.mjs:\d+:\d+/g)?.join(' → ')
  console.error('网页联调未通过 ·', first, source || '')
  if (process.env.LAYERNET_VERBOSE === '1') console.error(error.message)
  process.exitCode = 1
})
