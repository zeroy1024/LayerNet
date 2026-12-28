import {chrome} from './browser-path.mjs'
import {strict as assert} from 'node:assert'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {access, readFile, mkdir, mkdtemp, mkdtempDisposable} from 'node:fs/promises'
import {join, relative} from 'node:path'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {openNetworks} from './choices.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const local = join(root, '.local')
const alive = child => child.exitCode === null && child.signalCode === null
const release = process.argv.includes('--release')

async function consoleOrigin(lab) {
  const lines = createInterface({input:lab.stdout})
  const timer = setTimeout(()=>lines.close(), 170_000)
  try {
    let admin
    for await (const line of lines) {
      const file = line.match(/^临时凭据文件 (.+)$/u)
      if (file && /^lab-[\w-]+\/admin\.token$/u.test(relative(local,file[1]))) {
        admin = (await readFile(file[1],'utf8')).trim()
      }
      // lab.py emits this only after all eight official clients have been verified.
      const match = line.match(/^控制台 (http:\/\/127\.0\.0\.1:\d+) · /u)
      if (match && admin && alive(lab)) return {origin:new URL(match[1]).origin,admin}
    }
    throw Error('隔离客户端联调未完成，未收到本次临时控制台地址')
  } finally {
    clearTimeout(timer)
    lines.close()
  }
}

async function capture(context, lab) {
  const {origin,admin} = await consoleOrigin(lab)
  const login = await context.request.post(origin+'/api/v1/login',{
    headers:{'X-LayerNet':'1'},data:{token:admin},maxRedirects:0,
  })
  assert.equal(login.status(),200)
  const output = process.argv.includes('--new-output') ? await mkdtemp(join(local,'acceptance-')) : local
  await context.route('**/*', route=>{
    const req = route.request()
    const permitted = req.method()==='GET' && new URL(req.url()).origin === origin && alive(lab)
    return permitted ? route.continue() : route.abort()
  })
  const page = context.pages()[0] ?? await context.newPage()
  page.setDefaultTimeout(15_000)
  let pageError = false
  page.on('pageerror',()=>{pageError=true})
  const initial = page.waitForResponse(origin+'/api/v1/networks')
  await page.goto(origin)
  const data = await (await initial).json()
  assert.equal(data.mode, 'managed')
  assert.equal(data.networks.length, 1)
  const [network] = data.networks
  assert.equal(network.nodes.length, 8)
  assert.ok(network.nodes.every(n=>n.online && n.state==='applied' &&
    n.applied_revision===n.revision && n.version?.startsWith('2.7.2') &&
    n.observed_ip===n.ip && n.observed_mtu===n.effective_mtu), '客户端版本或回读不一致')

  async function screenshot(name) {
    await page.mouse.move(0,0)
    await page.evaluate(()=>document.fonts.ready)
    assert.ok(alive(lab) && !pageError)
    assert.equal(await page.locator('pre,[role="alert"],[role="dialog"],.toast').count(), 0)
    assert.ok(!/tcp:\/\/|[a-f0-9]{64}|PrivateKey/i.test(await page.locator('body').innerText()), '拒绝保存含凭据的页面')
    await page.screenshot({path:join(output,name), animations:'disabled', fullPage:true})
    console.log(relative(root,join(output,name)))
  }

  const table = name => page.getByRole('table',{name,exact:true})
  const nodes = table('网络内节点')
  await page.getByRole('tab',{name:'网络概览',selected:true}).waitFor()
  await openNetworks(page)
  await table('全部网络').getByText('8 / 8',{exact:true}).waitFor()
  await table('全部网络').getByRole('button',{name:/路由 5$/}).waitFor()
  assert.equal(await nodes.count(), 0)
  await table('全部网络').getByRole('button',{name:'查看 '+network.name+' 的节点'}).click()
  await nodes.getByText('已同步',{exact:true}).nth(7).waitFor()
  assert.equal(await table('全部网络').count(), 0)
  assert.equal(await nodes.getByText('在线',{exact:true}).count(), 8)
  assert.equal(await nodes.locator('tbody tr').count(), 8)
  await screenshot('eight.png')
  console.log('✓ 8 个官方 2.7.2 客户端在线并回读配置')

  await page.getByRole('navigation',{name:'控制面'}).getByRole('button',{name:'路由',exact:true}).click()
  const routes = table('路由')
  await routes.getByText('已同步',{exact:true}).nth(4).waitFor()
  assert.equal(await routes.getByRole('switch',{checked:true}).count(), 5)
  assert.equal(await routes.locator('tbody tr').count(), 5)
  await screenshot('eight-routes.png')
  console.log('✓ 5 条子网路由启用并完成回读')
  if (process.argv.includes('--chart')) {
    await page.getByRole('navigation',{name:'控制面'}).getByRole('button',{name:'连接',exact:true}).click()
    await page.getByRole('tab',{name:'网络拓扑',selected:true}).waitFor()
    await page.locator('.ln-canvas').waitFor()
    assert.equal(await page.getByRole('combobox',{name:'流量节点'}).count(),0)
    await page.getByRole('tab',{name:'节点流量'}).click()
    await page.getByRole('tab',{name:'节点流量',selected:true}).waitFor()
    await page.locator('.ln-canvas').waitFor({state:'hidden'})
    await page.locator('.ln-plot canvas').first().waitFor({state:'visible',timeout:105_000})
    await screenshot('eight-connections.png')
    console.log('✓ 连续两分钟独立采样，按需载入拓扑和流量图')
  }
}

async function run() {
  process.umask(0o077)
  await Promise.all([access(chrome), access(join(root,'target',release?'release':'debug','layernet-server')),
    access(process.platform==='linux'?'/usr/local/bin/easytier-core':join(local,'bin/easytier-core')), mkdir(local,{recursive:true})])
  await using work = await mkdtempDisposable(join(local,'web-demo-'))
  const dir = work.path
  Object.assign(process.env,{
    TMPDIR:dir, TMP:dir, TEMP:dir, HOME:dir,
    XDG_CACHE_HOME:join(dir,'cache'), XDG_CONFIG_HOME:join(dir,'config'),
    PLAYWRIGHT_BROWSERS_PATH:join(dir,'browsers'), DEBUG:'', PWDEBUG:'',
  })
  const {chromium} = await import('playwright')
  const context = await chromium.launchPersistentContext(join(dir,'chrome-profile'), {
    executablePath:chrome,
    args:['--disable-background-networking','--no-proxy-server','--disable-sync'],
    handleSIGINT:false, handleSIGTERM:false, handleSIGHUP:false,
    headless:true, serviceWorkers:'block', acceptDownloads:false,
    locale:'zh-CN', reducedMotion:'reduce', viewport:{width:1500,height:960},
  })
  const lab = spawn('python3',['-B','-m','scripts.tests.lab','--keep-open',...(release?['--release']:[])], {
    cwd:root, detached:true, stdio:['ignore','pipe','ignore'],
    env:{HOME:dir, TMPDIR:dir, PATH:'/usr/bin:/bin', LANG:'en_US.UTF-8'},
  })
  const exited = once(lab,'exit')
  // Ask only our lab process to unwind its Python ExitStack. Its own private
  // process group is the last resort if a child blocks cleanup.
  const stop = ()=>{ if (alive(lab)) lab.kill('SIGINT') }
  const signals = ['SIGHUP','SIGINT','SIGTERM']
  for (const signal of signals) process.once(signal,stop)
  try {
    await capture(context,lab)
  } finally {
    stop()
    const timeout = setTimeout(()=>{
      if (alive(lab) && lab.pid) process.kill(-lab.pid,'SIGTERM')
    }, 50_000)
    try {
      const [, [code]] = await Promise.all([context.close(), exited])
      assert.equal(code, 0, '本次临时环境未正常结束')
      console.log('✓ 已停止本次控制面和隔离客户端')
    } finally {
      clearTimeout(timeout)
      for (const signal of signals) process.off(signal,stop)
    }
  }
}

run().catch(error=>{
  const source = error.stack?.match(/demo\.mjs:\d+:\d+/)?.[0]
  const message = String(error.message).split('\n')[0].replace(/tcp:\/\/\S+/g,'[已隐藏]')
  console.error('演示验收未通过 ·',message,source || '')
  process.exitCode=1
})
