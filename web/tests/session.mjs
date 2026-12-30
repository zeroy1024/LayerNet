import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate} from 'node:timers/promises'
import {subscribeToUpdates} from '../src/app/event-stream.ts'
import {request} from '../src/api/client.ts'

function browser(t, fetch) {
  t.mock.timers.enable({apis:['setTimeout']})
  t.mock.method(globalThis, 'fetch', fetch)
  const win = Object.assign(new EventTarget(), {setTimeout})
  globalThis.window = win
  t.after(()=>{delete globalThis.window})
  return win
}

test('分片 SSE 合并同批事件，重连后刷新全局，退出时取消定时器', async t=>{
  const calls=[]
  const signals=[]
  browser(t, (url, {headers,signal})=>{
    assert.equal(url, '/api/v1/stream')
    assert.equal(headers['X-LayerNet'], '1')
    signals.push(signal)
    const chunks = [': keepalive\n\nda','ta: stats:a\r\n\r','\ndata: stats:a\n\ndata: stats:b\n\n']
    return new Response(new ReadableStream({start(controller) {
      for(const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk))
      controller.close()
    }}))
  })
  const stop=subscribeToUpdates({invalidateQueries:({queryKey}, opts)=>calls.push([queryKey,opts])})
  await setImmediate()
  t.mock.timers.tick(499)
  assert.deepEqual(calls,[])
  t.mock.timers.tick(1)
  assert.deepEqual(calls,[
    [['stats','a'],{cancelRefetch:false}],
    [['stats','b'],{cancelRefetch:false}],
  ])
  calls.length=0
  t.mock.timers.tick(4500)
  await setImmediate()
  assert.equal(signals.length,2)
  t.mock.timers.tick(500)
  assert.deepEqual(calls.map(([key])=>key),[['networks'],['events'],['history'],['stats'],['status'],['gateway']])
  t.mock.timers.tick(4500)
  await setImmediate()
  calls.length=0
  stop()
  t.mock.timers.tick(10000)
  assert.equal(signals.length,3)
  assert.ok(signals.every(s=>s.aborted))
  assert.deepEqual(calls,[])
})

test('登录失败留在表单，其他请求和 SSE 遇到 401 时通知会话过期，SSE 不再重连', async t=>{
  const win=browser(t, ()=>Response.json({error:'expired'},{status:401}))
  let expired=0
  win.addEventListener('layernet-login',()=>{expired++})
  await assert.rejects(request('/login','POST',{}),/expired/)
  assert.equal(expired,0)
  await assert.rejects(request('/networks'),/expired/)
  assert.equal(expired,1)
  const stop=subscribeToUpdates({invalidateQueries:assert.fail})
  await setImmediate()
  assert.equal(expired,2)
  t.mock.timers.tick(10000)
  await setImmediate()
  assert.equal(fetch.mock.callCount(),3)
  stop()
})

test('上一次登录周期中迟到的 401 不应结束新会话', async t=>{
  const pending=Promise.withResolvers()
  const win=browser(t, url=>url.endsWith('/login')?Response.json({authenticated:true}):pending.promise.then(()=>Response.json({error:'expired'},{status:401})))
  let expired=0
  win.addEventListener('layernet-login',()=>{expired++})
  const previous=request('/networks')
  await request('/login','POST',{})
  pending.resolve()
  await assert.rejects(previous,/expired/)
  assert.equal(expired,0)
  await assert.rejects(request('/networks'),/expired/)
  assert.equal(expired,1)
})
