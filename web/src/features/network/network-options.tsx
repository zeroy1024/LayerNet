import {ReviewChanges} from '@/components/review'
import {EnableSwitch} from '@/components/confirm-action'
import {useState} from 'react'
import {Pencil, Plus, ShieldCheck, Trash2} from 'lucide-react'
import {serverNowMs, type NetworkNode} from '@/api'
import {dnsKinds, type Dns, type Zone, type DnsRecord, type Grant, type NetworkOptions} from '@/lib/network-options'
import {Button, HelpLabel, Field, FieldLabel, Input, Label, Select, SelectTrigger, SelectValue, SelectContent, SelectItem, Checkbox,
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui'
import {Header, Publish, type Scope} from '@/components/publish'
import {SettingsGroup} from '@/components/settings-controls'

export const formatGrantDate = (epoch:number)=>new Date(epoch*1000).toLocaleString('zh-CN',{hour12:false})
function dateField(epoch:number){
  const d=new Date(epoch*1000)
  return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,19)
}

function withOptions({policy}:Scope,options:NetworkOptions) {
  return {...policy,network_options:Object.values(options).some(Boolean)?options:undefined}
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

  return <Publish scope={scope} title="编辑节点身份" description={description} draft={withOptions(scope,next)}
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

export function NetworkSecurity({scope,showDetail,openMesh}:{scope:Scope;showDetail:(id:string)=>void;openMesh?:()=>void}) {
  const {network,policy}=scope
  const options=policy.network_options??{}
  const grants=options.credentials??{}
  const peerKeys=options.peer_keys??{}
  const limited=network.nodes.filter(node=>grants[node.id]).length
  const pins=Object.keys(peerKeys).length
  const peerUrls=[...new Set([...policy.peers,...Object.keys(peerKeys)])]

  return <>
    <Header title="接入安全"/>
    <div className="access-summary split-line">
      <span className="status"><ShieldCheck className="green"/>托管网络强制启用安全模式</span>
      <div className="flex flex-wrap gap-4">
        <span>正式节点 <strong>{network.nodes.length-limited}</strong></span>
        <span>凭证节点 <strong>{limited}</strong></span>
      </div>
    </div>
    <SettingsGroup title="节点接入身份" count={network.nodes.length}
      help="正式节点持有网络密钥，可使用 Gateway 和 DERP 中继。凭证节点仅能发布分配的子网，到期后无法新建连接。">
      {network.nodes.length>0?<div className="table-wrap">
        <Table aria-label="节点接入身份">
          <TableHeader><TableRow>
            <TableHead>节点</TableHead><TableHead>身份</TableHead><TableHead>有效期</TableHead>
            {!!limited && <TableHead>凭证权限</TableHead>}
          </TableRow></TableHeader>
          <TableBody>{network.nodes.map(node=>{
            const g=grants[node.id]
            return <TableRow key={node.id}>
              <TableCell data-kind="title" data-label="节点">
                <div className="flex flex-wrap items-center gap-x-3">
                  <Button variant="link" className="row-label" aria-label={'查看节点 '+node.name} onClick={()=>showDetail(node.id)}><strong>{node.name}</strong></Button>
                  <small className="mono">{node.ip}</small>
                </div>
              </TableCell>
              <TableCell data-label="身份"><span className={'pill '+(g?'orange':'blue')}>{g?'凭证节点':'正式节点'}</span></TableCell>
              <TableCell data-label="有效期">{node.revoked?<span className="notice">已撤销授权</span>:g?<span className={g.expiry_unix*1000<=serverNowMs()?'notice':''}>
                {formatGrantDate(g.expiry_unix)}{g.expiry_unix*1000<=serverNowMs()?' · 已过期':''}</span>:'长期'}</TableCell>
              {!!limited && <TableCell data-label="凭证权限">{g?(g.allow_relay?'允许中继':'禁止中继')+(g.reusable?' · 可复用':' · 单次使用'):'—'}</TableCell>}
            </TableRow>
          })}</TableBody>
        </Table>
      </div>:<p className="hint">接入节点后可在此查看身份和凭证。</p>}
    </SettingsGroup>

    {peerUrls.length>0 && <SettingsGroup title="手动对端（Peers）"
      actions={openMesh && <Button type="button" variant="link" onClick={openMesh}>组网与中继</Button>}>
      <div className="settings-row">
        <span>已绑定公钥</span><span>{pins} / {peerUrls.length}</span>
      </div>
    </SettingsGroup>}
  </>
}

type DnsEdit =
  | {kind:'magic';enabled:boolean}
  | {kind:'domain';value:string}
  | {kind:'zone';zone:Zone;index:number;remove?:boolean}

const recordHints:Record<DnsRecord['kind'],string>={
  A:'例如 10.42.0.5',
  AAAA:'例如 2001:db8::5',
  CNAME:'例如 nas.home.test.',
  ANAME:'例如 nas.home.test.',
  NS:'例如 ns1.home.test.',
  PTR:'例如 host.home.test.',
  MX:'例如 10 mail.home.test.',
  TXT:'例如 "hello world"',
  SRV:'例如 10 5 443 api.home.test.',
  SOA:'主服务器、负责人和时间参数',
  HINFO:'例如 "x86_64" "Linux"',
  NAPTR:'顺序 优先级 标志 服务 正则 替换名',
  CERT:'类型 密钥标记 算法 证书数据',
  SSHFP:'算法 指纹类型 指纹',
  TLSA:'用途 选择器 匹配类型 关联数据',
  CSYNC:'例如 1 3 A AAAA',
  SVCB:'例如 1 api.home.test. port=443',
  HTTPS:'例如 1 api.home.test. alpn=h2',
  OPENPGPKEY:'Base64 编码的公钥',
  CAA:'例如 0 issue "example.org"',
}

const ttl=(input:string)=>input===''?undefined:Number(input)

export function NetworkDns({scope,configure}:{scope:Scope;configure?:(id?:string)=>void}) {
  const {policy,network}=scope
  const options=policy.network_options??{}
  const dns=options.dns??{}
  const zones=dns.zones??[]
  const magicDefault=policy.defaults.magic_dns
  const overridden=network.nodes.filter(n=>policy.overrides[n.id]?.magic_dns!==undefined)
  const enabled=network.nodes.filter(n=>policy.overrides[n.id]?.magic_dns??magicDefault)
  const synced=enabled.filter(n=>n.online && !n.observing && !n.revoked && n.state==='applied' && n.applied_revision===n.revision)
  const [edit,setEdit]=useState<DnsEdit>()
  const zone=edit?.kind==='zone'?edit:undefined
  const next:Dns={...dns}
  let title='编辑默认域名'
  let description=''
  let draft=policy
  let publishDisabled=false
  if (edit?.kind==='magic') {
    title=edit.enabled?'启用网络默认 Magic DNS':'停用网络默认 Magic DNS'
    description=edit.enabled
      ? '继承默认配置的节点将启用 Magic DNS，自动解析网络主机名与下方自定义 DNS 区域。'
      : '继承默认配置的节点将关闭 Magic DNS；已独立设置的节点不受影响。'
    draft={...policy,defaults:{...policy.defaults,magic_dns:edit.enabled}}
    publishDisabled=edit.enabled===magicDefault
  } else if (edit?.kind==='domain') {
    next.domain=edit.value.trim()||undefined
    description='应用于启用 Magic DNS 的节点。'
    draft=withOptions(scope,{...options,dns:next.domain||next.zones?next:undefined})
    publishDisabled=JSON.stringify(next)===JSON.stringify(dns)
  } else if (zone) {
    const updatedZones=[...zones]
    if(zone.remove) updatedZones.splice(zone.index,1)
    else updatedZones[zone.index]=zone.zone
    next.zones=updatedZones.length?updatedZones:undefined
    title=zone.remove?'删除 DNS 区域':zone.index===zones.length?'新增 DNS 区域':'编辑 DNS 区域'
    description=zone.remove?'区域内的解析记录将一并移除。':'将按以下记录更新解析配置。'
    draft=withOptions(scope,{...options,dns:next.domain||next.zones?next:undefined})
    publishDisabled=JSON.stringify(next)===JSON.stringify(dns)
  }
  function update(change:Partial<Zone>){
    if(zone)setEdit({...zone,zone:{...zone.zone,...change}})
  }
  function changeRecord(index:number,patch:Partial<DnsRecord>){
    update({records:zone!.zone.records.map((r,i)=>index===i?{...r,...patch}:r)})
  }
  return <>
    <Header title="DNS 管理"/>
    <SettingsGroup title="默认设置">
      <div className="settings-row">
        <HelpLabel htmlFor="dns-magic-switch" label="Magic DNS" descriptionId="dns-magic-help"
          help="继承默认配置的节点可以通过节点名解析虚拟地址，并使用默认域名与自定义区域。"/>
        <div>
          <div className="split-line">
            <EnableSwitch id="dns-magic-switch" describedBy="dns-magic-help" name="Magic DNS 网络默认开关"
              enabled={magicDefault} disabled={!!scope.unavailable} onChange={enabled=>setEdit({kind:'magic',enabled})}/>
            <span className="subtle">已开启 {enabled.length} / {network.nodes.length} 个节点 · {synced.length} 个在线已同步</span>
          </div>
          {!!overridden.length && configure && <p className="hint override-inline">
            独立配置：
            {overridden.map(n=><Button key={n.id} type="button" variant="link" onClick={()=>configure(n.id)}>
              {n.name}（{policy.overrides[n.id]?.magic_dns?'开':'关'}）
            </Button>)}
          </p>}
        </div>
      </div>
      <div className="settings-row">
        <span>默认域名</span>
        <div className="split-line">
          <span className={dns.domain?'mono wrap-anywhere':'sub'}>{dns.domain||'跟随 EasyTier 默认值'}</span>
          <Button variant="link" onClick={()=>setEdit({kind:'domain',value:dns.domain??''})}><Pencil/>编辑域名</Button>
        </div>
      </div>
      {!magicDefault && !enabled.length && (dns.domain || zones.length>0) && <p className="notice">
        当前网络与节点均未开启 Magic DNS，默认域名与自定义区域暂不生效。
      </p>}
    </SettingsGroup>
    <SettingsGroup title="自定义区域" count={zones.length}
      actions={<Button onClick={()=>setEdit({kind:'zone',index:zones.length,zone:{origin:'',records:[]}})}><Plus/>新增区域</Button>}>
      {!zones.length?<p className="hint">暂无自定义区域。</p>:
        zones.map((z,i)=><section className="dns-zone" key={z.origin}>
          <div className="split-line gap-2 wrap">
            <div className="min-w-0 wrap-anywhere"><h4 className="mono font-semibold">{z.origin}</h4><p className="hint">{z.records.length} 条记录 · 默认 TTL {z.ttl===undefined?'跟随客户端':z.ttl+' 秒'}</p></div>
            <div className="flex gap-1">
              <Button variant="secondary" aria-label={'编辑区域 '+z.origin} onClick={()=>setEdit({kind:'zone',index:i,zone:z})}><Pencil/>编辑</Button>
              <Button variant="destructive" size="icon" aria-label={'删除区域 '+z.origin} onClick={()=>setEdit({kind:'zone',index:i,zone:z,remove:true})}><Trash2/></Button>
            </div>
          </div>
          {z.records.length>0&&<div className="table-wrap">
            <Table aria-label={z.origin+' 解析记录'}>
              <TableHeader><TableRow><TableHead>名称</TableHead><TableHead>类型</TableHead><TableHead>记录值</TableHead><TableHead>TTL</TableHead></TableRow></TableHeader>
              <TableBody>{z.records.map((r,j)=><TableRow key={j}>
                <TableCell data-label="名称" data-kind="title" className="whitespace-normal wrap-anywhere mono">{r.name}</TableCell>
                <TableCell data-label="类型"><span className="pill blue mono">{r.kind}</span></TableCell>
                <TableCell data-label="记录值" className="whitespace-normal wrap-anywhere mono">{r.value}</TableCell>
                <TableCell data-label="TTL">{r.ttl===undefined?'继承':r.ttl+' 秒'}</TableCell>
              </TableRow>)}</TableBody>
            </Table>
          </div>}
        </section>)}
    </SettingsGroup>
    {edit&&<Publish scope={scope} title={title} description={description} danger={zone?.remove}
      facts={zone ? [['区域',zone.zone.origin,zones[zone.index]?.origin],['默认 TTL',zone.zone.ttl==null?'继承':zone.zone.ttl+' 秒']] :
        edit.kind==='domain' ? [['默认域名',next.domain || '跟随 EasyTier 默认值',dns.domain || '跟随 EasyTier 默认值']] :
        [['继承默认',network.nodes.length-overridden.length+' 台节点'],['独立设置',overridden.length+' 台节点']]}
      reviewDetails={zone && <ReviewChanges title="解析记录" changes={zone.zone.records.map(record=>
        record.name+' · '+record.kind+' · '+record.value+(record.ttl==null?'':' · TTL '+record.ttl+' 秒'))}/>}
      stop={edit.kind==='magic' && !edit.enabled} direct={!enabled.length && !zone?.remove}
      disabled={publishDisabled} draft={draft} onClose={()=>setEdit(undefined)}>
      {edit.kind==='magic'?undefined:edit.kind==='domain'?<Field><FieldLabel><span>默认域名</span>
        <Input maxLength={253} placeholder="留空使用客户端默认值" value={edit.value} onChange={e=>setEdit({...edit,value:e.target.value})}/>
      </FieldLabel></Field>:zone && !zone.remove?<section className="grid gap-4">
        <Field><FieldLabel><span>区域域名</span><Input required maxLength={253} placeholder="例如 home.test" value={zone.zone.origin} onChange={e=>update({origin:e.target.value.trim()})}/></FieldLabel></Field>
        <Field><FieldLabel><span>默认 TTL（秒）</span><Input type="number" min={0} max={4294967295} placeholder="留空跟随客户端" value={zone.zone.ttl??''} onChange={e=>update({ttl:ttl(e.target.value)})}/></FieldLabel></Field>
        <div className="split-line"><h3>解析记录</h3><Button variant="link" type="button" onClick={()=>update({records:[...zone.zone.records,{kind:'A',name:'',value:''}]})}><Plus/>添加记录</Button></div>
        {zone.zone.records.map((r,i)=><div className="grid gap-3 border-t pt-3" key={i}>
          <div className="split-line"><strong>记录 {i+1}</strong><Button type="button" variant="destructive" size="icon" aria-label={'删除记录 '+(i+1)} onClick={()=>update({records:zone.zone.records.filter((_,j)=>j!==i)})}><Trash2/></Button></div>
          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
            <Field><FieldLabel><span>名称</span><Input required placeholder={r.kind==='SOA'?'@':'例如 nas 或 @'} value={r.name} onChange={e=>changeRecord(i,{name:e.target.value.trim()})}/></FieldLabel></Field>
            <Field><FieldLabel htmlFor={'record-kind-'+i}>记录类型</FieldLabel>
              <Select items={dnsKinds.map(k=>({label:k,value:k}))} value={r.kind} onValueChange={kind=>{if(kind)changeRecord(i,{kind})}}>
                <SelectTrigger id={'record-kind-'+i} className="w-full"><SelectValue/></SelectTrigger>
                <SelectContent>{dnsKinds.map(k=><SelectItem key={k} value={k}>{k}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
          </div>
          <Field><FieldLabel><span>记录值</span><Input required maxLength={4096} placeholder={recordHints[r.kind]} value={r.value} onChange={e=>changeRecord(i,{value:e.target.value})}/></FieldLabel></Field>
          <Field><FieldLabel><span>TTL（秒）</span><Input type="number" min={0} max={4294967295} placeholder="继承区域 TTL" value={r.ttl??''} onChange={e=>changeRecord(i,{ttl:ttl(e.target.value)})}/></FieldLabel></Field>
        </div>)}
      </section>:undefined}
    </Publish>}
  </>
}
