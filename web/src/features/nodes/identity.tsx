import {useState} from 'react'
import {serverNowMs,type NetworkNode} from '@/api'
import {formatGrantDate,withOptions} from '@/lib/network-options'
import type {NetworkOptions, Grant} from '@/api/network-options'
import {Field,FieldLabel,Input,Label,Checkbox} from '@/components/ui'
import type {Scope} from '@/components/policy-scope'
import {Publish} from '@/components/publish'

function dateField(epoch:number){
  const d=new Date(epoch*1000)
  return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,19)
}

export function NodeIdentityEditor({scope,node,onClose}:{scope:Scope;node:NetworkNode;onClose:()=>void}) {
  const {network,policy}=scope
  const options=policy.network_options??{}
  const grants=options.credentials??{}
  const existing=grants[node.id]
  const initial=existing??{allow_relay:false,reusable:false,expiry_unix:Math.floor(serverNowMs()/1000)+86400}
  const [limited,setLimited]=useState(!!existing)
  const [expiry,setExpiry]=useState(dateField(initial.expiry_unix))
  const [grant,setGrant]=useState<Grant>(initial)

  const parsedExpiry=Math.floor(Date.parse(expiry)/1000)
  const expiryUnix=Number.isSafeInteger(parsedExpiry)?parsedExpiry:NaN
  const changed={...grants}
  if (limited) changed[node.id]={...grant,expiry_unix:expiryUnix}
  else delete changed[node.id]

  const usesDerp=!!options.derp?.enabled
  const hasEnabledVpn=limited && policy.vpn.some(v=>v.enabled && v.node_id===node.id)
  const wouldExhaustAdmins=limited && Object.keys(changed).length>=network.nodes.length
  const expired=limited && (!Number.isFinite(expiryUnix) || expiryUnix<=serverNowMs()/1000 || expiryUnix>253402300799)
  const next:NetworkOptions={...options,credentials:Object.keys(changed).length?changed:undefined}
  let description=node.name+' · '+(limited
    ? '使用限时凭证，有效期至 '+formatGrantDate(expiryUnix)+(grant.allow_relay?'，允许中继':'，不允许中继')+(grant.reusable?'，可复用':'，单次使用')
    :'改为正式节点，接收网络密钥。')
  if(usesDerp) description+=limited?' 该节点将不接收 DERP 地址。':' 该节点将接收已启用的 DERP 地址。'
  const publishDisabled=!!expired || hasEnabledVpn || wouldExhaustAdmins || JSON.stringify(changed)===JSON.stringify(grants)

  return <Publish scope={scope} title="编辑节点身份" description={description} draft={withOptions(policy,next)}
    onClose={onClose} danger={!limited} disabled={publishDisabled}>
    <section className="grid gap-4">
      <h3>{node.name}</h3>
      <Label className="split-line">使用限时凭证<Checkbox checked={limited} onCheckedChange={setLimited}/></Label>
      {hasEnabledVpn&&<p role="alert" className="notice">此节点已启用 WireGuard 接入网关，不能改为凭证节点。请先停用对应网关或改用正式节点。</p>}
      {wouldExhaustAdmins&&<p role="alert" className="notice">每个网络至少需要保留一个持有网络密钥的正式节点。</p>}
      {limited?<><Field><FieldLabel><span>到期时间（本地时间）</span>
        <Input type="datetime-local" step={1} required value={expiry} aria-invalid={!!expired} onChange={e=>setExpiry(e.target.value)}/>
      </FieldLabel></Field>
      {expired&&<p role="alert" className="notice">请选择有效且不超过 9999 年的未来到期时间。</p>}
      <Label className="split-line">允许中继<Checkbox checked={grant.allow_relay} onCheckedChange={allow_relay=>setGrant({...grant,allow_relay})}/></Label>
      <Label className="split-line">允许重复使用凭证<Checkbox checked={grant.reusable} onCheckedChange={reusable=>setGrant({...grant,reusable})}/></Label>
      <p className="hint">限时凭证到期后无法新建连接。凭证节点无法使用 Gateway，请确保有可达的手动对端。切换身份不会撤销该节点已取得的网络密钥。</p></>:
        <p className="hint">正式节点会收到网络密钥，可验证凭证节点。请仅将可信节点设为正式节点。</p>}
    </section>
  </Publish>
}
