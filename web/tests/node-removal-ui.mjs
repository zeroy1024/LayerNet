import assert from 'node:assert/strict'
import sample from '../src/example.json' with {type:'json'}

// Intercept every backend call, including the final DELETE.
export async function nodeRemoval(context,origin) {
  const {expect}=await import('playwright/test')
  const page=await context.newPage()
  page.setDefaultTimeout(6000)
  const nodes=sample.nodes.slice(0,2).map(n=>({...n,online:false,observing:false,revoked:false,
    state:'offline',revision:1,applied_revision:1,effective_mtu:1380}))
  const target=nodes[1]
  const net={id:'removal',name:'Test',cidr:sample.cidr,mtu:1380,revision:1,nodes}
  const base='/api/v1/networks/'+net.id
  const peer='tcp://relay.invalid:11010'
  const policy={...sample.policy,overrides:{},routes:[sample.policy.routes[0]],
    peers:[peer],peer_owners:{[peer]:target.id},network_options:{secure_mode:true}}
  const writes=[],errors=[]
  let hold,fail=false
  page.on('pageerror',e=>errors.push(e.message))
  await page.route(origin+'/api/v1/**',async route=>{
    const req=route.request(),path=new URL(req.url()).pathname
    if (req.method()==='GET') {
      if (path==='/api/v1/session' || path==='/api/v1/stream') return route.fallback()
      if (path==='/api/v1/networks') return route.fulfill({json:{mode:'managed',networks:[net]}})
      if (path===base+'/telemetry') return route.fulfill({json:{nodes:[]}})
      if (path===base+'/policy') {
        if (hold) await hold.promise
        if (fail) return route.fulfill({status:503,json:{error:'模拟读取失败'}})
        return route.fulfill({json:policy})
      }
    }
    writes.push([req.method(),path,req.postDataJSON()])
    if (req.method()==='DELETE' && path===base+'/nodes/'+target.id) {
      net.nodes=nodes.slice(0,1)
      net.revision++
      return route.fulfill({status:204})
    }
    return route.abort()
  })
  const row=page.locator('.node-row').filter({hasText:target.name})
  const dialog=page.getByRole('alertdialog')
  const confirm=dialog.getByRole('button',{name:'删除节点'})
  const open=async ()=>{
    await row.getByRole('button',{name:'节点操作 '+target.name}).click()
    await page.getByRole('menuitem',{name:'删除节点 '+target.name}).click()
    await dialog.waitFor()
  }
  try {
    await page.goto(origin+'/#/?network='+net.id+'&view=nodes')
    await row.locator('.node-origin').waitFor()
    const more=row.getByRole('button',{name:'节点操作 '+target.name})
    await expect(more).toHaveAttribute('aria-haspopup','menu')
    await more.hover()
    await expect(page.locator('[data-slot=tooltip-content][data-open]')).toHaveText('更多操作')
    hold=Promise.withResolvers()
    await open()
    await expect(dialog).toContainText('正在检查关联资源')
    await expect(confirm).toBeDisabled()
    fail=true
    hold.resolve()
    await expect(dialog).toContainText('模拟读取失败')
    await expect(confirm).toBeDisabled()
    fail=false
    await dialog.getByRole('button',{name:'重试'}).click()
    await expect(dialog.getByRole('listitem')).toHaveCount(2)
    await expect(confirm).toBeDisabled()
    await dialog.getByRole('button',{name:/relay.invalid/}).click()
    await expect(page.locator('.ln-peer-row[data-result=true] input').first()).toHaveValue(peer)
    await page.goBack()
    await open()
    await dialog.getByRole('button',{name:/展厅网络.*已停用/}).click()
    await expect(page.locator('tr[data-result=true]')).toContainText('展厅网络')
    await page.goBack()
    await open()
    await expect(dialog.getByRole('listitem')).toHaveCount(2)
    assert.deepEqual(writes,[])
    policy.routes=[]
    policy.peers=[]
    policy.peer_owners={}
    net.revision++
    await dialog.getByText(/网络配置已更新/).waitFor()
    await expect(confirm).toBeDisabled()
    await dialog.getByRole('button',{name:'重新检查'}).click()
    await expect(confirm).toBeEnabled()
    // A new reference added while confirmation is open must block the stale action.
    policy.routes=[sample.policy.routes[0]]
    net.revision++
    const recheck=dialog.getByRole('button',{name:'重新检查'})
    await recheck.waitFor()
    await expect(confirm).toBeDisabled()
    await recheck.click()
    await expect(dialog.getByRole('listitem')).toHaveCount(1)
    await expect(confirm).toBeDisabled()
    policy.routes=[]
    net.revision++
    await recheck.click()
    await expect(confirm).toBeEnabled()
    await confirm.click()
    await dialog.waitFor({state:'hidden'})
    await expect(row).toHaveCount(0)
    await page.locator('.node-row .node-origin').waitFor()
    assert.deepEqual(writes,[['DELETE',base+'/nodes/'+target.id,{revision:4}]])
    assert.deepEqual(errors,[])
    console.log('✓ 删除节点依赖预检、读取失败重试、禁用与定位、版本变化后重新检查、无依赖时仅提交一次')
  } finally {
    hold?.resolve()
    await page.close()
  }
}
