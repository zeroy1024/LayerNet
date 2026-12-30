import test from 'node:test'
import assert from 'node:assert/strict'
import {globSync,readFileSync} from 'node:fs'
import {dirname,join,normalize} from 'node:path/posix'
import {fileURLToPath} from 'node:url'
import {API} from 'typescript/sync'
import * as ts from 'typescript/ast'

const root=fileURLToPath(new URL('../src/',import.meta.url))

function resolve(files,from,specifier) {
  if(!specifier.startsWith('.')&&!specifier.startsWith('@/'))return
  const base=normalize(specifier.startsWith('@/') ? specifier.slice(2) : join(dirname(from),specifier))
  if(/\.(css|json)$/.test(base))return
  const file=[base,base+'.ts',base+'.tsx',base+'/index.ts',base+'/index.tsx'].find(path=>files.has(path))
  assert.ok(file,from+' 无法解析 '+specifier)
  return file
}

function dependencies(source,file,files) {
  const edges=[]
  const ui=file==='components/ui.tsx'||file.startsWith('components/ui/')
  const domain=file.startsWith('lib/')
  const api=file.startsWith('api/')||file==='api.ts'
  const queries=file.startsWith('queries/')
  function check(specifier,erased=false){
    assert.equal(typeof specifier,'string',file+' 使用了无法静态解析的模块名')
    const target=resolve(files,file,specifier)
    const edge=file+' → '+specifier
    // The token generator is the only external reader of Radix color scales.
    const palette=file==='palette.mjs'&&specifier==='@radix-ui/colors'
    if(!ui&&!palette){
      assert.doesNotMatch(specifier,/^@(base-ui|radix-ui)\//,edge+' 应从共享 UI 入口导入控件')
      if(target)assert.ok(!target.startsWith('components/ui/'),edge+' 绕过了共享 UI 入口')
    }
    if(domain||api)assert.doesNotMatch(specifier,/^(react(?:-dom)?|@tanstack\/react-[^/]+|@xyflow\/react|lucide-react)(\/|$)/,edge)
    if(!target)return
    if(domain)assert.ok(target.startsWith('lib/')||erased&&/^(api[/.]|policy\.ts$)/.test(target),
      edge+' 纯计算只能依赖其他纯模块和数据类型')
    if(api)assert.ok(target.startsWith('api/'),edge+' API 不能依赖上层')
    if(queries)assert.match(target,/^(api[/.]|queries\/|lib\/)/,edge)
    if(target.startsWith('features/')){
      const feature=target.split('/')[1]
      assert.ok(file.startsWith('app/')||file.startsWith('features/'+feature+'/'),edge+' 业务页面由工作区组合')
    }
    if(target.startsWith('app/')||target==='App.tsx')
      assert.match(file,/^(app\/|App\.tsx$|main\.tsx$)/,edge+' 不能反向引用工作区')
    if(!erased)edges.push(target)
  }
  function visit(node){
    if(ts.isImportDeclaration(node)){
      const clause=node.importClause
      const names=clause?.namedBindings?.elements
      const erased=clause?.isTypeOnly||(!clause?.name&&names?.length>0&&names.every(n=>n.isTypeOnly))
      check(node.moduleSpecifier.text,erased)
      if(!api&&!erased&&resolve(files,file,node.moduleSpecifier.text)==='api/client.ts'){
        assert.ok(names&&!names.some(n=>['read','request'].includes((n.propertyName??n.name).text)),
          file+' 业务请求应调用对应的 API 方法')
      }
    }else if(ts.isExportDeclaration(node)&&node.moduleSpecifier){
      const names=node.exportClause?.elements
      check(node.moduleSpecifier.text,node.isTypeOnly||names?.length>0&&names.every(n=>n.isTypeOnly))
    }else if(ts.isImportTypeNode(node)){
      check(node.argument.literal?.text,true)
    }else if(ts.isCallExpression(node)){
      const callee=node.expression
      if(callee.kind===ts.SyntaxKind.ImportKeyword||callee.text==='require'){
        assert.ok(ts.isStringLiteralLikeNode(node.arguments[0]),file+' 动态模块名须能静态解析')
        check(node.arguments[0].text)
      }
      if((callee.name?.text??callee.text)==='fetch')assert.ok(api,file+' 原始 HTTP 请求须放在 api/')
      if(['invalidateQueries','removeQueries','cancelQueries'].includes(callee.name?.text))
        assert.ok(queries,file+' 缓存失效按 queries/ 的范围处理')
      if(['setQueryData','getQueryData'].includes(callee.name?.text))
        assert.ok(!ts.isArrayLiteralExpression(node.arguments[0]),file+' 不应拼接临时查询键')
    }else if(ts.isPropertyAssignment(node)||node.kind===ts.SyntaxKind.ShorthandPropertyAssignment){
      const key=node.name.text
      if(key==='queryKey'||key==='queryFn')assert.ok(queries,file+' 查询配置须来自 queries/')
      if(key==='queryKey'&&!node.initializer)
        assert.equal(file,'queries/invalidation.ts',file+' 仅缓存失效函数可以遍历已有查询键')
      if(key==='queryKey'&&node.initializer){
        const ref=ts.isCallExpression(node.initializer)?node.initializer.expression:node.initializer
        assert.equal(ref.expression?.text,'keys',file+' 查询键须来自 queries/keys.ts')
      }
    }
    node.forEachChild(visit)
  }
  visit(source)
  return edges
}

function checkGraph(api,files){
  const graph=new Map()
  for(const [name,text] of files){
    using lease=api.createSourceFile(name,text)
    graph.set(name,dependencies(lease.sourceFile,name,files))
  }
  const active=new Set(),done=new Set()
  function visit(name){
    if(done.has(name))return
    if(active.has(name)){
      const path=[...active]
      assert.fail('运行时循环依赖 '+path.slice(path.indexOf(name)).concat(name).join(' → '))
    }
    active.add(name)
    for(const child of graph.get(name))visit(child)
    active.delete(name)
    done.add(name)
  }
  for(const name of graph.keys())visit(name)
  return graph
}

test('前端按模块方向依赖，静态导入、转导出和动态加载均不形成运行时环',t=>{
  const api=new API()
  try{
    const paths=globSync('**/*.{ts,tsx,mjs}',{cwd:root})
    const files=new Map(paths.map(p=>[p,readFileSync(join(root,p),'utf8')]))
    const graph=checkGraph(api,files)
    assert.ok(graph.get('main.tsx')?.includes('app/session.tsx'))
    t.diagnostic(graph.size+' 个源文件，'+[...graph.values()].flat().length+' 条项目内运行时依赖')
  }finally{api.close()}
})

test('架构检查识别别名、跨模块引用和运行时环，允许纯类型回引',()=>{
  const api=new API()
  try{
    const check=entries=>checkGraph(api,new Map(Object.entries(entries)))
    const base={'lib/a.ts':"export * from './b'",'lib/b.ts':"import type {A} from './a.ts'"}
    assert.doesNotThrow(()=>check(base))
    assert.throws(()=>check({...base,'lib/b.ts':"const load=()=>import('@/lib/a')"}),/循环依赖/)
    assert.throws(()=>check({'features/a/x.ts':"export * from '../b/y'",'features/b/y.ts':''}),/工作区组合/)
    assert.throws(()=>check({'api/a.ts':"import '@/features/b/y'",'features/b/y.ts':''}),/API/)
    assert.throws(()=>check({'lib/a.ts':"import {useState} from 'react'"}),/react/)
    assert.throws(()=>check({'queries/a.ts':"const a={queryKey:['x']}"}),/查询键/)
    assert.throws(()=>check({'features/a/x.ts':"fetch('/example')"}),/HTTP/)
    assert.throws(()=>check({'hooks/use-x.ts':"import {request as load} from '@/api/client'",'api/client.ts':''}),/API 方法/)
    assert.throws(()=>check({'components/x.tsx':"import '@/components/ui/button'",'components/ui/button.tsx':''}),/共享 UI/)
    assert.throws(()=>check({'app/a.ts':"import(page)"}),/动态模块名/)
  }finally{api.close()}
})
