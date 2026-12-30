// Served from the production bundle in the loopback-only browser container.
// Only fixed sample data enters screenshots. Unknown API calls fail the run.
import assert from 'node:assert/strict'
import {mkdir, mkdtempDisposable} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {chrome} from './browser-path.mjs'
import sample from '../src/example.json' with {type:'json'}

export const now = 1789992000
export const id = n => '12345678-1234-4321-8123-'+String(n).padStart(12,'0')

export function workspaceData(size=8) {
  const nodes = Array.from({length:size}, (_,i)=>{
    // The imported example already uses non-contiguous addresses in the
    // first /24. Keep generated members in the next part of the /16.
    const input=sample.nodes[i] ?? {id:id(i+1000), name:'Node-'+(i+1),
      ip:'10.42.'+(1+Math.floor((i+2)/256))+'.'+(i+2)%256, mtu_override:null}
    return {...input, revision:3, applied_revision:i===2?null:3, online:i!==2,
      state:i===2?'waiting':'applied', effective_mtu:input.mtu_override??sample.mtu,
      instance_id:input.id, observing:false, revoked:false, observed_ip:input.ip, observed_mtu:input.mtu_override??sample.mtu,
      observed_name:input.name, version:'2.7.2',error:null}
  })
  for(const key of ['id','name','ip'])assert.equal(new Set(nodes.map(n=>n[key])).size,size,'重复的模拟节点 '+key)
  const [a,b]=nodes
  const network={id:id(1),name:'Review',cidr:'10.42.0.0/16',revision:10,mtu:sample.mtu,nodes}
  const policy={...structuredClone(sample.policy),
    routes:sample.policy.routes.map((r,i)=>({...r,enabled:i<3})),
    services:[{id:id(2),name:'HTTP',enabled:true,node_id:a.id,protocol:'tcp',bind_ip:a.ip,bind_port:8080,target_ip:b.ip,target_port:80}],
    firewall:{default_action:'allow',objects:[{id:id(3),name:'工作站',entries:[a.ip]}],
      rules:[{id:id(4),name:'工作站访问',enabled:true,sources:['object:'+id(3)],destinations:[b.ip],protocols:['tcp'],ports:'80',action:'allow'}]},
    vpn:[{id:id(5),name:'入口',node_id:b.id,enabled:true,listen_port:51820,endpoint:'test.invalid:51820'}],
    vpn_networks:[{id:id(6),name:'Mobile',cidr:'10.86.0.0/24',enabled:true,portal_ids:[id(5)],
      clients:[{id:id(7),portal_id:id(5),ip:'10.86.0.2',enabled:true,name:'Laptop'}]}]}
  const other={...network,id:id(8),name:'Empty',cidr:'10.87.0.0/24',nodes:[]}
  const telemetry={at:now,nodes:nodes.map((n,i)=>({
    id:n.id,revision:n.revision,online:n.online,updated_at:n.online?now:0,trend:[],
    stats:n.online?{peer_id:i+1,rx_bytes:500+i,tx_bytes:250+i,rx_bytes_per_sec:0,tx_bytes_per_sec:0,
      udp_nat_type:null,tcp_nat_type:null,peers:i<2?[{peer_id:2-i,protocol:'tcp',hole_punched:false,
        latency_ms:2,loss_rate:0,rx_bytes:500,tx_bytes:250,rx_bytes_per_sec:0,tx_bytes_per_sec:0}]:[],routes:[],firewall:null,vpn:null}:null,
  })),summary:{current:{rx:0,tx:0},peak:{rx:0,tx:0},points:[],direct:1,relay:0,firewall:{}}}
  const gateway={settings:{revision:1,enabled:false,address:'',relay_data:false},listen:'127.0.0.1:1',effective_address:null}
  return {network,other,policy,telemetry,gateway}
}

export async function withBrowser(run) {
  const root=fileURLToPath(new URL('../',import.meta.url))
  const local=join(root,'../.local')
  await mkdir(local,{recursive:true})
  await using tmp=await mkdtempDisposable(join(local,'web-case-'))
  Object.assign(process.env,{HOME:tmp.path,TMPDIR:tmp.path,TEMP:tmp.path,TMP:tmp.path,
    XDG_CACHE_HOME:join(tmp.path,'cache'),XDG_CONFIG_HOME:join(tmp.path,'config')})
  const {preview}=await import('vite')
  const {chromium,expect}=await import('playwright/test')
  const server=await preview({root,configFile:false,preview:{host:'127.0.0.1',strictPort:true,port:4173}})
  let browser
  try {
    browser=await chromium.launch({executablePath:chrome,headless:true,
      // Avoid partial raster tiles leaving subpixel antialiasing from the previous route.
      args:['--disable-background-networking','--disable-sync','--no-proxy-server','--disable-partial-raster']})
    const origin='http://127.0.0.1:'+server.httpServer.address().port
    await run({browser,expect,origin})
  } finally {
    await Promise.allSettled([browser?.close(),server.close()])
  }
}

export async function workspace({browser,expect,origin}, options={}) {
  const {width=1440,height=900,theme='light',size=8}=options
  const context=await browser.newContext({viewport:{width,height},locale:'zh-CN',timezoneId:'Asia/Shanghai',
    reducedMotion:'reduce',hasTouch:width<1024,colorScheme:theme,serviceWorkers:'block',acceptDownloads:false})
  const page=await context.newPage()
  page.setDefaultTimeout(7000)
  await page.clock.setFixedTime(new Date(now*1000))
  if (options.stream) await page.addInitScript(()=>{
    const request=window.fetch.bind(window)
    window.fetch=(input,init)=>{
      if (input!=='/api/v1/stream') return request(input,init)
      const body=new ReadableStream({start(stream) {
        window.emitUpdate=data=>stream.enqueue(new TextEncoder().encode('data: '+data+'\n\n'))
        init.signal.addEventListener('abort',()=>stream.close(),{once:true})
      }})
      return Promise.resolve(new Response(body,{headers:{'Content-Type':'text/event-stream'}}))
    }
  })
  const errors=[],writes=[]
  const state=workspaceData(size)
  const {network,other,policy}=state
  const path='/networks/'+network.id
  const responses = {
    '/session':{authenticated:true},
    '/networks':{networks:[network,other],management_addr:null},
    [path+'/policy']:policy,
    [path+'/telemetry']:state.telemetry,
    [path+'/link-history']:{at:now,span:5,points:[]},
    [path+'/samples']:{points:[],peaks:{},nodes:[],samples:[]},
    [path+'/events']:{events:[{id:1,node_id:network.nodes[0].id,at:now-90,message:'节点已连接',kind:'online'}]},
    [path+'/history']:{versions:[{revision:10,summary:'更新设置',at:now-120},{revision:9,summary:'创建网络',at:now-600}]},
    '/gateway':state.gateway,
    '/status':{management_addr:null,et:'2.7.2',version:'0.1.0',online:size-1,revisions:2,sqlite:true,runtime:null},
    '/status/events':{events:[]},'/status/history':{points:[]},
    '/maintenance':{sqlite:true,bytes:123456,directory:'test',files:[],admin:{sessions:1,remaining:3600,events:[]},
      schedule:{readable:true,policy:{revision:1,enabled:false,interval_hours:24,keep_count:7},last_at:null,next_at:null,retry_at:null}},
  }
  const handlers=new Map()
  page.on('pageerror',e=>errors.push(e.message))
  await context.route('**/*',async route=>{
    const req=route.request()
    const target=new URL(req.url())
    if (target.origin!==origin) return route.abort()
    if (!target.pathname.startsWith('/api/')) return route.continue()
    const key=target.pathname.slice('/api/v1'.length)
    if (key==='/stream') return route.fulfill({status:503})
    const method=req.method()
    const respond=(json,status=200)=>route.fulfill({json,status,headers:{'x-layernet-time':String(now*1000)}})
    if (method!=='GET') writes.push({method,key,data:req.postDataJSON()})
    const handle=handlers.get(method+' '+key)
    if (handle) return handle(respond,req)
    if (method==='GET' && Object.hasOwn(responses,key)) return respond(responses[key])
    errors.push(method+' '+key)
    return route.abort()
  })
  const go=async (target,reload=false)=>{
    const hash='/#/?network='+network.id+'&view='+target
    if (reload) await page.goto(origin+'/')
    await page.goto(origin+hash)
    await page.locator('main').waitFor()
  }
  const button=(name,root=page)=>root.getByRole('button',{name,exact:true})
  const dialog=page.locator('[data-slot=dialog-content],[data-slot=alert-dialog-content],[data-slot=sheet-content]')
  const cleanup=async()=>{await context.close();assert.deepEqual(errors,[])}
  return {context,page,go,button,dialog,cleanup,expect,errors,writes,state,handlers,responses,path,origin}
}
