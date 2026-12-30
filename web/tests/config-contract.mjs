import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {API} from 'typescript/sync'
import * as ts from 'typescript/ast'
import {dnsKinds} from '../src/api/network-options.ts'
import {options,advancedOptions,meshOptions} from '../src/lib/engine/fields.ts'
import {parseDraft} from '../src/features/import/import-schema.ts'
import sample from '../src/example.json' with {type:'json'}

const {schemas}=JSON.parse(readFileSync(new URL('../../docs/openapi.json',import.meta.url),'utf8')).components
const contracts={
  engine:['Advanced'],
  networks:['Overview','Network',['NetworkNode','Node'],'ResourceCount',['Resources','ResourceSummary']],
  'network-options':['NetworkOptions','Dns','Zone',['DnsRecord','Record'],'Grant','Derp','DerpEndpoint',['DerpMap','DerpMapResult']],
  policy:['Settings','Policy','Route','Service','Portal','VpnClient','VpnNetwork','AddressObject','Rule','Preview','Decision'],
  history:[['Snapshot','Blueprint'],'Imported'],
  maintenance:['BackupPolicy'],
  system:['GatewaySettings',['Incident','ControlIncident'],['Measurement','ControlPoint']],
}

function fields(node,decls){
  assert.ok(node,'缺少前端声明')
  if(ts.isTypeAliasDeclaration(node))return fields(node.type,decls)
  if(ts.isIntersectionTypeNode(node))return node.types.flatMap(type=>fields(type,decls))
  if(ts.isTypeReferenceNode(node))return fields(decls.get(node.typeName.text),decls)
  assert.ok(ts.isTypeLiteralNode(node)||ts.isInterfaceDeclaration(node),'配置应为对象类型')
  return [...node.members]
}

function checkShape(name,members){
  const schema=schemas[name]
  assert.ok(schema,name+' 缺少 OpenAPI 定义')
  assert.deepEqual(members.map(m=>m.name.text).sort(),Object.keys(schema.properties).sort(),name+' 字段')
  assert.deepEqual(members.filter(m=>m.postfixToken?.kind!==ts.SyntaxKind.QuestionToken).map(m=>m.name.text).sort(),[...(schema.required??[])].sort(),name+' 必填项')
}

// The importer normalizes null to an omitted override. Compare the stored
// non-null value and its enum choices, including centrally owned fields.
function checkAdvanced(members){
  const primitives=new Map([
    [ts.SyntaxKind.BooleanKeyword,'boolean'],[ts.SyntaxKind.NumberKeyword,'integer'],[ts.SyntaxKind.StringKeyword,'string'],
  ])
  for(const field of members){
    const key=field.name.text
    const {type}=field
    const spec=schemas.Advanced.properties[key]
    const kind=spec.type.filter(t=>t!=='null')
    if(ts.isUnionTypeNode(type)){
      const choices=spec.enum.filter(v=>v!==null).sort()
      assert.deepEqual(type.types.map(item=>item.literal.text).sort(),choices,key)
      const editor=advancedOptions.find(option=>option.id===key)
      assert.deepEqual(editor.choices.map(choice=>choice.value).sort(),choices,key)
    }else if(ts.isArrayTypeNode(type)){
      assert.deepEqual(kind,['array'],key)
      assert.equal(primitives.get(type.elementType.kind),spec.items.type,key)
    }else{
      assert.deepEqual(kind,[primitives.get(type.kind)],key)
    }
  }
}

test('核对前端配置字段、必填项、高级参数类型和选项与 OpenAPI 一致',t=>{
  const api=new API()
  let count=0
  try{
    for(const [file,names] of Object.entries(contracts)){
      const path='../src/api/'+file+'.ts'
      using lease=api.createSourceFile(file+'.ts',readFileSync(new URL(path,import.meta.url),'utf8'))
      const declarations=new Map(lease.sourceFile.statements
        .filter(n=>ts.isTypeAliasDeclaration(n)||ts.isInterfaceDeclaration(n)).map(n=>[n.name.text,n]))
      for(const pair of names){
        const [decl,schema]=Array.isArray(pair)?pair:[pair,pair]
        const members=fields(declarations.get(decl),declarations)
        checkShape(schema,members)
        count++
        if(decl==='Advanced')checkAdvanced(members)
        if(decl==='Policy'){
          for(const [field,name] of [['firewall','Firewall'],['ipv4_pool','Ipv4Pool']]){
            checkShape(name,fields(members.find(m=>m.name.text===field).type,declarations))
            count++
          }
        }
      }
    }
  }finally{api.close()}
  assert.deepEqual([...dnsKinds].sort(),[...schemas.Record.properties.kind.enum].sort())
  assert.deepEqual(options.map(o=>o.id).sort(),[...schemas.Settings.required].sort())
  assert.ok(!meshOptions.some(o=>o.id==='magic_dns'))
  t.diagnostic(count+' 个 OpenAPI 对象')
})

test('所有引擎配置都能以显式值导入，空列表、空串、关闭和零值均不丢失',async()=>{
  const input=structuredClone(sample)
  const advanced={}
  for(const [key,schema] of Object.entries(schemas.Advanced.properties)){
    const [type]=schema.type.filter(t=>t!=='null')
    const value=schema.enum?.find(item=>item!==null)??{boolean:false,integer:0,array:[],string:''}[type]
    assert.notEqual(value,undefined,key)
    advanced[key]=value
  }
  input.policy.defaults.advanced=advanced
  input.policy.overrides[input.nodes[0].id]={advanced}
  const {policy}=await parseDraft(input)
  assert.deepEqual(policy.defaults.advanced,advanced)
  assert.deepEqual(policy.overrides[input.nodes[0].id].advanced,advanced)
})
