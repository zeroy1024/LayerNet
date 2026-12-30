import assert from 'node:assert/strict'
import {choose,chooseNetwork} from './choices.mjs'
import {withBrowser,workspace} from './workspace-fixture.mjs'

await withBrowser(async browser=>{
  async function scenario(run,options={}) {
    const ui=await workspace(browser,{stream:true,...options})
    const {page,state:{network,other,policy}}=ui
    const status=page.getByRole('region',{name:'最近发布'})
    const update=()=>page.evaluate(id=>window.emitUpdate('node:'+id),network.id)
    try{await run({...ui,network,other,policy,status,update})}finally{await ui.cleanup()}
  }

  for(const width of [1440,320])await scenario(async({go,button,dialog,page,network,policy,other,path,handlers,writes,expect,status,update})=>{
    const targets=network.nodes.slice(0,7)
    const [failed,pending,waiting,offline,watch,revoked,done]=targets
    const result={affected:targets.map(n=>n.id),impacts:Object.fromEntries(targets.map(n=>[n.id,'patch'])),warnings:[]}
    const preview=path+'/preview',commit=path+'/policy'
    const draft=structuredClone(policy)
    draft.firewall.rules[0].enabled=false
    const data={revision:network.revision,policy:draft}
    handlers.set('POST '+preview,reply=>reply(result))
    handlers.set('PUT '+commit,reply=>{
      Object.assign(policy,draft)
      // Return success before the inventory refresh reaches this client.
      return reply(policy)
    })
    await go('firewall')
    await page.getByRole('switch',{name:'工作站访问'}).click()
    await button('预览并发布').click()
    await expect(button('确认发布',dialog)).toBeEnabled()
    await expect(status).toHaveCount(0)
    await button('确认发布',dialog).click()
    await dialog.waitFor({state:'hidden'})
    await expect(status).toContainText('正在核对目标版本')
    await expect(status).not.toContainText('已同步')
    network.revision++
    for(const n of targets)n.revision++
    Object.assign(failed,{state:'error',error:'模拟节点拒绝配置'})
    Object.assign(pending,{state:'pending'})
    Object.assign(offline,{state:'offline',online:false})
    Object.assign(watch,{observing:true})
    Object.assign(revoked,{revoked:true,online:false,state:'offline'})
    done.applied_revision=done.revision
    await update()
    await expect(status).toContainText('已同步 1 / 7 台')
    await expect(status).toContainText('同步失败 1 台')
    await expect(status).toContainText('等待上线 1 台')
    await expect(status).toContainText('待接入 1 台')
    await expect(status).toContainText('待接管 1 台')
    await expect(status).toContainText('已撤销授权 1 台')
    await expect(status).toContainText('同步中 1 台')
    await button('查看进度').click()
    await expect(dialog.locator('.deployment-member')).toHaveCount(7)
    await expect(dialog.locator('.deployment-member').first()).toContainText('模拟节点拒绝配置')
    await expect(dialog).not.toContainText(network.nodes.at(-1).name)
    await expect(dialog).toContainText(waiting.name)
    await button('查看节点 '+failed.name,dialog).click()
    await expect(page.locator('.node-inspector h2')).toHaveText(failed.name)
    await chooseNetwork(page,other.name)
    await expect(status).toHaveCount(0)
    await chooseNetwork(page,network.name)
    await expect(status).toContainText('已同步 1 / 7 台')
    network.revision++
    Object.assign(pending,{applied_revision:pending.revision,state:'applied'})
    Object.assign(done,{revision:done.revision+1,applied_revision:done.revision+1})
    await update()
    await expect(status).toContainText('已被新版本替代 1 台')
    await expect(status).toContainText('已同步 1 / 7 台')
    await button('收起发布进度').click()
    await expect(status).toHaveCount(0)
    await go('activity&section=versions')
    await button('查看进度').click()
    await expect(dialog).toContainText('网络已更新至 v12')
    await button('关闭详情',dialog).click()
    await dialog.waitFor({state:'hidden'})
    await page.reload()
    await page.getByRole('table',{name:'配置版本'}).waitFor()
    await expect(status).toHaveCount(0)
    assert.deepEqual(writes,[{method:'POST',key:preview,data},{method:'PUT',key:commit,data}])
    console.log('✓ '+width+'px 回读只计入发布目标，待接管、离线、已替代及失败状态可定位，网络与会话隔离')
  },{width,height:width===320?640:900,theme:width===320?'dark':'light'})

  await scenario(async({network,policy,page,go,button,dialog,handlers,path,writes,expect,status,responses})=>{
    const node=network.nodes[0]
    const versions=responses[path+'/history'].versions
    versions.unshift({...versions[0],revision:11,summary:'修改 MTU'})
    const changes={affected:[node.id],impacts:{[node.id]:'patch'},warnings:[]}
    handlers.set('POST '+path+'/preview',reply=>reply(changes))
    handlers.set('PATCH '+path,reply=>{
      network.revision++
      node.revision++
      node.applied_revision=node.revision
      return reply(network)
    })
    handlers.set('POST '+path+'/history/9/restore',reply=>{
      network.revision++
      node.revision++
      node.state='pending'
      return reply(changes)
    })
    handlers.set('GET '+path+'/history/9',reply=>{
      const current={...network,policy}
      return reply({revision:network.revision,current,snapshot:{...current,mtu:1300},preview:changes,blocked:null})
    })
    await go('network&section=general')
    await page.locator('input[name=mtu]').fill('1400')
    await page.getByRole('button',{name:/预览变更/}).click()
    await button('确认发布',dialog).click()
    await dialog.waitFor({state:'hidden'})
    await expect(status).toContainText('已同步 1 / 1 台')
    await button('查看进度').click()
    await button('查看配置版本',dialog).click()
    await dialog.waitFor({state:'hidden'})
    await expect(page.locator('main [data-result=true]')).toContainText('修改 MTU')
    await expect(page.locator('.related-scope')).toContainText('已标出 v11')
    await page.getByRole('row').filter({hasText:'v9'}).getByRole('button',{name:'比较与恢复'}).click()
    await button('确认恢复',dialog).click()
    await dialog.waitFor({state:'hidden'})
    await expect(status).toContainText('发布 v12')
    await expect(status).toContainText('同步中 1 台')
    await button('查看进度').click()
    await choose(dialog,'下发版本','v11')
    await expect(dialog).toContainText('已被新版本替代')
    assert.deepEqual(writes.map(w=>[w.method,w.key]),[
      ['POST',path+'/preview'],['PATCH',path],['POST',path+'/history/9/restore'],
    ])
    console.log('✓ 联合配置和历史恢复分别按目标版本追踪，重新查看旧版本不触发额外写入')
  })

  await scenario(async({network,policy,page,go,button,dialog,handlers,path,writes,expect,status,update})=>{
    const member=network.nodes[0]
    handlers.set('POST '+path+'/preview',reply=>reply({affected:[member.id],impacts:{[member.id]:'rebuild'},warnings:[]}))
    handlers.set('PATCH '+path+'/nodes/'+member.id,reply=>reply({error:'原发布未完成'},409))
    await go('nodes&detail='+member.id)
    await button('节点配置').click()
    await button('单独设置',dialog).click()
    await dialog.locator('input[name=mtu]').fill('1320')
    await button('预览变更',dialog).click()
    await button('确认发布',dialog).click()
    await dialog.getByText('原发布未完成',{exact:true}).waitFor()
    await expect.poll(()=>writes.length).toBe(3)
    network.revision++
    member.revision++
    member.mtu_override=1340
    member.effective_mtu=1340
    policy.overrides[member.id]={latency_first:true}
    await update()
    await expect(dialog.getByRole('heading',{name:'配置版本冲突'})).toBeVisible()
    await expect(dialog.getByRole('alert')).toHaveCount(1)
    await expect(dialog).toContainText('上次提交 · 原发布未完成')
    await expect(dialog).toContainText('网络版本 v10 → v11')
    await expect(dialog).toContainText('节点版本 v3 → v4')
    await expect(dialog).toContainText('独立 1320')
    await expect(button('确认发布',dialog)).toHaveCount(0)
    await expect(status).toHaveCount(0)
    await button('查看最新配置',dialog).click()
    await expect(dialog.getByText('独立 1340 B',{exact:true})).toBeVisible()
    await button('基于最新配置编辑',dialog).click()
    const prompt=page.getByRole('alertdialog')
    await button('取消',prompt).click()
    await prompt.waitFor({state:'hidden'})
    await expect(dialog).toContainText('独立 1320')
    await button('基于最新配置编辑',dialog).click()
    await button('放弃修改',prompt).click()
    await expect(dialog.locator('input[name=mtu]')).toHaveValue('1340')
    await expect(button('预览变更',dialog)).toBeDisabled()
    await dialog.getByRole('tab',{name:'组网与中继'}).click()
    await expect(dialog.getByRole('combobox',{name:'延迟优先',exact:true})).toContainText('开启')
    assert.deepEqual(writes.map(w=>w.method),['POST','PATCH','POST'])
    console.log('✓ 冲突时单一提示、只读核对、取消放弃和重新编辑均保留版本保护，不重发')
  },{width:320,height:640})
})
