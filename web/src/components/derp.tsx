import {useId, useState} from 'react'
import {ChevronRight, CloudUpload, Network, Pencil, Plus, Search, Trash2, X} from 'lucide-react'
import {
  Button, Collapsible, CollapsibleContent, CollapsibleTrigger, Empty, EmptyDescription,
  EmptyHeader, EmptyMedia, EmptyTitle, Field, FieldError, FieldLabel, HelpLabel, HelpTip, Input,
  InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput, Label, Switch,
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
  ScrollArea,
} from '@/components/ui'
import {derpDraft, derpLimit, derpReports, matchEndpoint, normalizeDerpUrl, regionError} from '@/lib/derp'
import type {DerpEndpoint} from '@/lib/network-options'
import {Header, Publish, type Scope} from './publish'
import {State} from './status'
import {DerpImport, type ImportDraft} from './derp-import'
import './derp.css'

type Edit = {kind:'master'|'add'|'import'} | {kind:'update'|'remove'|'toggle';entry:DerpEndpoint}
const empty={enabled:false,endpoints:[]}

export function DerpPage({scope,openSecurity,embedded=false}:{scope:Scope;openSecurity?:()=>void;embedded?:boolean}) {
  const {network,policy,stats}=scope
  const [edit,setEdit]=useState<Edit>()
  const [query,setQuery]=useState('')
  const options=policy.network_options
  const {enabled,endpoints}=options?.derp??empty
  const selected=endpoints.filter(entry=>entry.enabled).length
  const full=endpoints.length>=derpLimit
  const locked=!!scope.unavailable
  const rows=endpoints.filter(entry=>matchEndpoint(entry,query))
  const reports=derpReports(network.nodes,policy,stats)
  const included=reports.filter(row=>row.included)
  const synced=included.filter(row=>row.synced).length
  const routes=included.reduce((sum,row)=>sum+row.routes,0)
  const credentials=reports.filter(row=>row.credential).length
  const help='为正式节点提供备用中继，可与 Gateway 和手动对端并用。路由按下一跳统计，仅包含在线且已同步的正式节点。'
  const controls=<>
    <Button variant="secondary" disabled={locked || full} onClick={()=>setEdit({kind:'import'})}>
      <CloudUpload/>导入 DERP Map
    </Button>
    <Button disabled={locked || full} onClick={()=>setEdit({kind:'add'})}><Plus/>添加中继地址</Button>
  </>
  return <div className={'derp'+(embedded?' network-defaults':'')}>
    {embedded ? <div className="heading wrap">
      <div className="help-caption"><h3>DERP 中继</h3><HelpTip label="DERP 中继">{help}</HelpTip></div>
      <div className="feature-actions">{controls}</div>
    </div> : <Header title="DERP 中继" help={help}>{controls}</Header>}
    <section className="derp-summary">
      <div className="split-line">
        <Label className="status">
          <Switch aria-label="DERP 中继总开关" checked={enabled} disabled={locked || (!enabled && !selected)}
            onCheckedChange={()=>setEdit({kind:'master'})}/>
          <strong>{enabled?'中继已开启':'中继已关闭'}</strong>
        </Label>
        {credentials>0 && openSecurity && <Button variant="link" onClick={openSecurity}>接入安全</Button>}
      </div>
      <p className="hint">{enabled
        ? '已向 '+included.length+' 个正式节点下发 '+selected+' 个中继地址。'
        : selected?'当前仅保存地址，开启总开关后下发。':'请先添加并启用至少一个地址。'}
        {credentials>0 && ' '+credentials+' 个凭证节点不接收 DERP 地址。'}</p>
      {enabled && reports.length>0 && <Collapsible>
        <CollapsibleTrigger className="derp-report" aria-label="查看下发范围与路由">
          <ChevronRight/><span>下发范围与路由</span>
          <span className="sub">已同步 {synced} / {included.length} · {scope.statsPending?'正在读取路由…':routes?'经 DERP 路由 '+routes+' 条':'未上报 DERP 路由'}</span>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="table-wrap">
            <Table aria-label="DERP 下发范围"><TableHeader><TableRow>
              <TableHead>节点</TableHead><TableHead>配置同步</TableHead><TableHead>本地适配器</TableHead><TableHead>经 DERP 的路由</TableHead>
            </TableRow></TableHeader><TableBody>{reports.map(({node,included,credential,synced,overlay,routes})=>
              <TableRow key={node.id}>
                <TableCell data-label="节点" data-kind="title"><strong>{node.name}</strong></TableCell>
                <TableCell data-label="配置同步">{node.revoked?'已撤销授权 · 不下发':credential?'凭证节点 · 不下发':!included?'待接管 · 不下发':
                  !synced && node.state==='applied'?'同步中':<State node={node}/>}</TableCell>
                <TableCell data-label="本地适配器">{!included?'—':overlay?'已上报':'未上报'}</TableCell>
                <TableCell data-label="经 DERP 的路由">{!included?'—':routes?routes+' 条':'未上报'}</TableCell>
              </TableRow>
            )}</TableBody></Table>
          </div>
        </CollapsibleContent>
      </Collapsible>}
    </section>
    {!endpoints.length?<Empty>
      <EmptyHeader><EmptyMedia variant="icon"><Network/></EmptyMedia>
        <EmptyTitle>还没有中继地址</EmptyTitle>
        <EmptyDescription>可以手动添加 derp:// 地址，或从 DERP Map 中选择所需的地区和地址。</EmptyDescription>
      </EmptyHeader>
    </Empty>:<>
      <div className="heading wrap">
        <h3>中继地址 <small>{query.trim()?rows.length+' / '+endpoints.length+' 个':selected+' 个启用 · 共 '+endpoints.length+' 个'}</small></h3>
        <InputGroup className="resource-search">
          <InputGroupAddon align="inline-start"><Search aria-hidden/></InputGroupAddon>
          <InputGroupInput aria-label="搜索中继地址" placeholder="搜索地址或地区" value={query} onChange={event=>setQuery(event.target.value)}/>
          {query && <InputGroupAddon align="inline-end"><InputGroupButton size="icon-sm" aria-label="清除搜索" onClick={()=>setQuery('')}><X/></InputGroupButton></InputGroupAddon>}
        </InputGroup>
      </div>
      {full && <p className="notice">已达到 {derpLimit} 个地址上限。移除已有地址后可继续添加。</p>}
      {rows.length?<div className="table-wrap">
        <Table aria-label="DERP 中继地址">
          <TableHeader><TableRow>
            <TableHead>中继地址</TableHead><TableHead>地区</TableHead><TableHead>地址开关</TableHead><TableHead>操作</TableHead>
          </TableRow></TableHeader>
          <TableBody>{rows.map(entry=><TableRow key={entry.url}>
            <TableCell data-label="中继地址" data-kind="title" className="ln-wrap"><strong className="mono">{entry.url}</strong></TableCell>
            <TableCell data-label="地区" className="ln-wrap">{entry.region??'—'}</TableCell>
            <TableCell data-label="地址开关"><Label className="status">
              <Switch checked={entry.enabled} disabled={locked} aria-label={'地址开关 '+entry.url}
                onCheckedChange={()=>setEdit({kind:'toggle',entry})}/>{entry.enabled?'启用':'停用'}
            </Label></TableCell>
            <TableCell data-label="操作" data-kind="actions"><div className="entity-actions">
              <Button variant="ghost" size="icon" disabled={locked} aria-label={'编辑 '+entry.url} onClick={()=>setEdit({kind:'update',entry})}><Pencil/></Button>
              <Button variant="ghost" size="icon" disabled={locked} className="remove" aria-label={'删除 '+entry.url} onClick={()=>setEdit({kind:'remove',entry})}><Trash2/></Button>
            </div></TableCell>
          </TableRow>)}</TableBody>
        </Table>
      </div>:<p className="hint" role="status">没有匹配的中继地址。</p>}
    </>}
    {edit && <DerpEditor edit={edit} scope={scope} close={()=>setEdit(undefined)} published={()=>setQuery('')}/>}
  </div>
}

function DerpEditor({scope,edit,close,published}:{scope:Scope;edit:Edit;close:()=>void;published:()=>void}) {
  const id=useId()
  const [base]=useState(scope.policy)
  const options=base.network_options
  const current=options?.derp??empty
  const {endpoints}=current
  const original='entry' in edit?edit.entry:undefined
  const [entry,setEntry]=useState<DerpEndpoint>(original??{url:'',enabled:true})
  const [map,setMap]=useState<ImportDraft>({source:'',selected:new Set()})
  const imported=map.result?.candidates.filter(item=>map.selected.has(item.url))??[]
  const [activate,setActivate]=useState(false)
  const manual=edit.kind==='add' || edit.kind==='update'
  const url=normalizeDerpUrl(entry.url.trim())
  const region=entry.region?.trim()
  const urlError=!url?'请填写 derp://主机[:端口] 格式的地址，IPv6 主机需用方括号包裹。':
    endpoints.some(item=>item.url!==original?.url && normalizeDerpUrl(item.url)===url)?'此地址已存在，请检查主机名与端口。':''
  const badRegion=region?regionError(region):''
  const updated={url:url??'',region:region||undefined,enabled:entry.enabled}
  const unchanged=original && normalizeDerpUrl(original.url)===url && original.region===updated.region && original.enabled===updated.enabled
  const invalid=manual ? !!(urlError || badRegion || unchanged) : edit.kind==='import' && !imported.length
  const next=edit.kind==='import' ? [...endpoints,...imported] :
    edit.kind==='add' ? [...endpoints,updated] :
    edit.kind==='remove' ? endpoints.filter(item=>item.url!==original?.url) :
    endpoints.map(item=>item.url!==original?.url ? item : edit.kind==='toggle'?{...item,enabled:!item.enabled}:updated)
  const count=next.filter(item=>item.enabled).length
  const enabled=edit.kind==='master' ? !current.enabled : count>0 && (current.enabled || activate)
  const stopping=current.enabled && !enabled
  const title=edit.kind==='master'?(enabled?'开启':'关闭')+' DERP 中继':
    edit.kind==='import'?'导入 DERP Map':edit.kind==='add'?'添加中继地址':
    edit.kind==='update'?'编辑中继地址':edit.kind==='remove'?'删除中继地址':original?.enabled?'停用中继地址':'启用中继地址'
  const detail=manual ? (original && original.url!==updated.url?original.url+' → ':'')+
    updated.url+' · '+(region??'未指定地区')+' · '+(updated.enabled?'启用':'停用')+'。' :
    edit.kind==='import'?'新增 '+imported.slice(0,3).map(entry=>entry.url).join('、')+
      (imported.length>3?' 等 ':' 共 ')+imported.length+' 个地址，保留原有 '+endpoints.length+' 个地址。':
    original?original.url+'。':''
  const reviewItems=edit.kind==='import' ? imported : edit.kind==='master' && enabled ? next.filter(item=>item.enabled) : []
  const description=detail+(enabled?
    '将向正式节点下发 '+count+' 个地址，凭证节点不接收 DERP 配置。':
    stopping?(edit.kind==='master'?'':'已无启用地址，将同时关闭 DERP。')+'停止下发中继地址，保留网络安全模式。':
    'DERP 总开关已关闭，本次只保存地址。')
  return <Publish scope={scope} title={title} description={description}
    reviewDetails={reviewItems.length>0 && <Collapsible>
      <CollapsibleTrigger><ChevronRight/>核对{edit.kind==='import'?'新增':'启用'}地址（{reviewItems.length}）</CollapsibleTrigger>
      <CollapsibleContent>
        <ScrollArea className="derp-candidates"><ul>{reviewItems.map(item=>
          <li key={item.url} className="ln-wrap py-2">{item.region && <span>{item.region} · </span>}<span className="mono">{item.url}</span></li>
        )}</ul></ScrollArea>
      </CollapsibleContent>
    </Collapsible>}
    draft={derpDraft(base,{enabled,endpoints:next})} onClose={close} onPublished={published}
    danger={edit.kind==='remove'||stopping} disabled={invalid || next.length>derpLimit || (enabled && !count)}>
    {(manual || edit.kind==='import') && <>
      {manual && <>
        <Field data-invalid={!!entry.url && !!urlError}>
          <HelpLabel htmlFor={id+'-url'} label="中继地址" descriptionId={id+'-url-help'}
            help="默认端口 443。中继服务器需提供与主机名或 IP 匹配、受客户端信任的 TLS 证书。"/>
          <Input id={id+'-url'} value={entry.url} placeholder="derp://relay.example.com:443" autoCapitalize="none" spellCheck={false}
            onChange={e=>setEntry({...entry,url:e.target.value})} aria-invalid={!!entry.url && !!urlError}
            aria-describedby={id+'-url-help'+(entry.url&&urlError?' '+id+'-url-error':'')}/>
          <FieldError id={id+'-url-error'}>{entry.url && urlError}</FieldError>
        </Field>
        <Field data-invalid={!!badRegion}>
          <FieldLabel htmlFor={id+'-region'}>地区（可选）</FieldLabel>
          <Input id={id+'-region'} placeholder="例如 香港" value={entry.region??''} onChange={e=>setEntry({...entry,region:e.target.value})}
            aria-invalid={!!badRegion} aria-describedby={badRegion?id+'-region-error':undefined}/>
          <FieldError id={id+'-region-error'}>{badRegion}</FieldError>
        </Field>
        <Label className="split-line">启用此地址<Switch checked={entry.enabled} onCheckedChange={enabled=>setEntry({...entry,enabled})}/></Label>
      </>}
      {edit.kind==='import' && <DerpImport network={scope.network} saved={endpoints} draft={map} change={setMap}/>}
      {!current.enabled && edit.kind!=='master' && count>0 &&
        <Label className="split-line">同时开启 DERP 中继<Switch checked={activate} onCheckedChange={setActivate}/></Label>}
      {stopping && <p className="notice">这是最后一个启用的地址。停用后将同时关闭 DERP 中继。</p>}
    </>}
  </Publish>
}
