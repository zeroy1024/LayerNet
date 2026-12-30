import test from 'node:test'
import assert from 'node:assert/strict'
import {pages as registry,resolvePage,validateSearch,workspaceLinks} from '../src/lib/navigation.ts'
import {editorTarget} from '../src/app/editor-target.ts'
import {pages} from './workspace-pages.mjs'

const network={id:'a',nodes:[{id:'n',revision:1}]}
const other={id:'b',nodes:[]}
const resolve=(view,section,extra)=>resolvePage(validateSearch({network:'a',view,section,...extra}),[network,other])

test('页面名称、路由、标签与原有书签一致',()=>{
  assert.deepEqual(registry.map(p=>[[p.view,p.section].filter(Boolean).join('/'),p.title]).sort(),[...pages].sort())
  for(const [url,title] of pages) {
    const [view,section]=url.split('/')
    assert.equal(resolve(view,section).page.title,title)
  }
  assert.equal(resolve('firewall','check').page.title,'访问规则')
  assert.equal(resolve('firewall','check').section,'check')
  assert.equal(resolve('routes','manual').section,'')
  assert.equal(resolve('routes','receive').section,'receive')
  assert.equal(resolve('routes','consumers').page.section,'exit')
  assert.equal(resolve('routes','consumers').section,'consumers')
  assert.equal(resolve('vpn','gateways',{vpn_network:'v'}).section,'')
})
test('未指定、无效和暂未取得的网络分别处理',()=>{
  assert.deepEqual(validateSearch({view:'unknown',focus:'n'}),{view:'overview',network:''})
  assert.equal(resolve('nodes',undefined,{network:''}).network,network)
  const unknown=validateSearch({view:'nodes',network:1,detail:2})
  assert.deepEqual(unknown,{view:'nodes',network:'invalid',detail:'invalid'})
  assert.equal(resolvePage(unknown,[network]).missing,true)
  assert.equal(resolvePage(unknown).missing,false)
  assert.equal(resolvePage(unknown,[]).missing,true)
  assert.equal(resolve('system',undefined,{network:'gone'}).missing,false)
  assert.equal(validateSearch({view:'vpn',vpn_network:'v'}).vpn_network,'invalid')
  assert.equal(validateSearch({view:'nodes',detail:'n'}).detail,'invalid')
  assert.equal(validateSearch({view:'connections',section:'topology',network:'a',peer:'x'}).peer,undefined)
  assert.equal(validateSearch({view:'connections',section:'path',network:'a',peer:'x'}).peer,'x')
})
test('拓扑焦点和路由对象替换当前历史记录，路径和详情保留来源',()=>{
  const log=[]
  const links=(view,section)=>workspaceLinks(resolve(view,section),(target,replace=false)=>
    log.push([validateSearch(target),replace]))
  links('connections','topology').replaceTopologyFocus('n')
  links('routes','receive').openSection('consumers')
  links('connections','matrix').openPath('n','m')
  links('nodes','pending').showDetail('n','vpn')
  links('vpn').openVpnNetwork('v','c')
  links('vpn','gateways').switchNetwork('b')
  links('system','maintenance').switchNetwork('b')
  assert.deepEqual(log,[
    [{view:'connections',network:'a',section:'topology',focus:'n'},true],
    [{view:'routes',network:'a',section:'consumers'},true],
    [{view:'connections',network:'a',section:'path',focus:'n',peer:'m'},false],
    [{view:'nodes',network:'a',section:'vpn',detail:'n'},false],
    [{view:'vpn',network:'a',vpn_network:'v',focus:'c'},false],
    [{view:'vpn',network:'b',section:'gateways'},false],
    [{view:'overview',network:'b'},false],
  ])
})
test('延迟关闭保留编辑对象，刷新后已删除的节点无法变为网络编辑',()=>{
  const modal={kind:'edit',network,node:'n'}
  const live={...network,nodes:[{id:'n',revision:2}]}
  assert.equal(editorTarget(modal,[live]).node,live.nodes[0])
  const missing=editorTarget(modal,[{...network,nodes:[]}])
  assert.equal(missing.node,network.nodes[0])
  assert.match(missing.unavailable,/移除/)
  assert.equal(editorTarget(modal,[]).editing,network)
  assert.equal(editorTarget(modal,[live],'读取失败').unavailable,'读取失败')
})

test('节点详情保留来自概览的筛选，仅在原网络有效',()=>{
  for(const context of [{focus:'online'},{focus:'applied'},{focus:'issues'},{section:'pending'}]){
    const commands=[]
    const links=workspaceLinks(resolve('nodes',undefined,context),next=>commands.push(validateSearch(next)))
    links.showDetail('n')
    links.showDetail()
    links.switchNetwork('b')
    const list={view:'nodes',network:'a',...context}
    assert.deepEqual(commands[0],{...list,detail:'n'})
    assert.deepEqual(commands[1],list)
    assert.equal(commands[2].network,'b')
    assert.equal(commands[2].focus,undefined)
    assert.notEqual(commands[2].section,'pending')
  }
})

test('访问检查沿用规则页，关闭替换旧书签，切换网络清除服务定位',()=>{
  const calls=[]
  const links=workspaceLinks(resolve('firewall','check',{focus:'service'}),(target,replace=false)=>
    calls.push([validateSearch(target),replace]))
  links.closeCheck('hit')
  links.switchNetwork('b')
  assert.deepEqual(calls,[
    [{view:'firewall',network:'a',focus:'hit'},true],
    [{view:'firewall',network:'b'},false],
  ])
})
