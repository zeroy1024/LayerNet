import {ReviewChanges} from '@/components/review'
import {EnableSwitch} from '@/components/confirm-action'
import {useState} from 'react'
import {Pencil, Plus, Trash2} from 'lucide-react'
import {dnsKinds, type Zone, type DnsRecord} from '@/api/network-options'
import {
  Button, HelpLabel, Field, FieldLabel, Input, Select, SelectTrigger, SelectValue, SelectContent,
  SelectItem, Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui'
import type {Scope} from '@/components/policy-scope'
import {Header} from '@/components/feature-header'
import {Publish} from '@/components/publish'
import {SettingsGroup} from '@/components/settings-controls'
import {dnsChange, type DnsEdit} from './dns-draft'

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
  const {zone,next,title,description,draft,publishDisabled}=dnsChange(policy,edit)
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
