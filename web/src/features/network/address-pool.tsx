import {addressNumber, addressUsage, networkPool, occupiedAddresses} from '@/lib/network-fields'
import {vpnUsage} from '@/lib/vpn'
import {useState} from 'react'
import {Pencil} from 'lucide-react'
import {
  Button, Checkbox, Field, HelpTip, FieldLabel, FieldDescription, FieldError, Input, Label,
  Progress, Table, TableHeader, TableHead, TableBody, TableRow, TableCell,
} from '@/components/ui'
import type {Scope} from '@/components/policy-scope'
import {Publish} from '@/components/publish'
import type {PolicySaved} from '@/components/use-publication'
import {SettingsGroup, SettingsSearch} from '@/components/settings-controls'

const ipNumber = (value:string) => addressNumber(value) ?? NaN

export function AllocationSection({scope,published}:{scope:Scope;published:PolicySaved}){
  const limits=networkPool(scope.network)
  const pool=scope.policy.ipv4_pool??limits
  const [edit,setEdit]=useState<typeof pool>()
  const [followRange,setFollowRange]=useState(false)
  const change=(next:typeof pool,follow=false)=>{setEdit(next);setFollowRange(follow)}
  const [search,setSearch]=useState('')
  const assignments=scope.network.nodes.map(n=>({name:n.name,ip:n.ip})).sort((a,b)=>ipNumber(a.ip)-ipNumber(b.ip))
  const occupied=occupiedAddresses(scope.network)
  const usage=addressUsage(pool,occupied)
  const needle=search.trim().toLowerCase()
  const filtered=needle?assignments.filter(a=>[a.name,a.ip].some(v=>v.toLowerCase().includes(needle))):assignments
  const poolError=(value:string)=>{
    const ip=ipNumber(value)
    if (!Number.isFinite(ip)) return '请输入完整的 IPv4 地址。'
    if (ip<ipNumber(limits.start)||ip>ipNumber(limits.end)) return '地址须在 '+limits.start+' 至 '+limits.end+' 之间。'
    return ''
  }
  const startError=edit && poolError(edit.start)
  const endError=edit && (poolError(edit.end) || (ipNumber(edit.end)<ipNumber(edit.start)?'结束地址不能小于起始地址。':''))
  const proposed=edit && !startError && !endError && addressUsage(edit,occupied)
  const changed=edit && (followRange ? !!scope.policy.ipv4_pool :
    edit.start!==pool.start || edit.end!==pool.end || edit.automatic!==pool.automatic)
  return <>
    <SettingsGroup anchor="pool" title="地址分配"
      help="控制面为节点分配固定 IPv4。节点离线后仍保留地址。VPN 设备使用独立地址池。"
      actions={<Button variant="secondary" onClick={()=>change(pool,!scope.policy.ipv4_pool)}><Pencil/>编辑地址池</Button>}>
      <div className="settings-row">
        <span>分配方式</span>
        <span>{pool.automatic?'自动分配固定 IPv4':'手动指定固定 IPv4'}</span>
      </div>
      <div className="settings-row">
        <span>{pool.automatic?'地址池范围':'保留的地址池'}</span>
        <span className="mono">{pool.start} – {pool.end}</span>
      </div>
      <div className="settings-row">
        <span>地址使用情况</span>
        <div className="pool-usage" data-full={!usage.remaining}>
          <div className="split-line">
            <span>池内已用 {usage.used} / {usage.total}</span>
            <span className="subtle">剩余 {usage.remaining}</span>
          </div>
          <Progress aria-label="地址池占用" value={usage.used} max={usage.total}/>
          {pool.automatic && (usage.next
            ? <span className="hint">下一可分配地址 <span className="mono">{usage.next}</span></span>
            : <span className="notice">地址池已满，请调整范围或手动指定可用地址。</span>)}
        </div>
      </div>
    </SettingsGroup>
    {!!scope.policy.vpn_networks?.length && <SettingsGroup title="独立 VPN 地址池"
      help="在 VPN 页面管理，设备地址不占用主网地址池。">
      {scope.policy.vpn_networks.map(v=>{
        const usage=vpnUsage(v)
        return <div className="settings-row" key={v.id}>
          <span className="wrap-anywhere">{v.name}</span>
          <div className="split-line"><span className="mono">{v.cidr}</span><span className="subtle">已用 {usage.used} / {usage.total}</span></div>
        </div>
      })}
    </SettingsGroup>}
    <SettingsGroup anchor="usage" title="地址占用"
      count={<>{needle?filtered.length+' / '+assignments.length:assignments.length} 个{occupied.size>usage.used && !needle?' · 池外 '+(occupied.size-usage.used)+' 个':''}</>}
      actions={!!assignments.length && <SettingsSearch label="搜索地址占用" placeholder="名称或虚拟 IP" value={search} onChange={setSearch}/>}>
      {filtered.length ? <div className="table-wrap">
        <Table aria-label="地址占用">
          <TableHeader><TableRow><TableHead>虚拟 IP</TableHead><TableHead>节点</TableHead><TableHead>地址位置</TableHead></TableRow></TableHeader>
          <TableBody>{filtered.map(a=>{
            const inPool = ipNumber(a.ip)>=ipNumber(pool.start)&&ipNumber(a.ip)<=ipNumber(pool.end)
            return <TableRow key={a.ip}>
              <TableCell data-kind="title" data-label="虚拟 IP"><strong className="mono">{a.ip}</strong></TableCell>
              <TableCell data-label="节点">{a.name}</TableCell>
              <TableCell data-label="地址位置"><span className={'pill '+(inPool?'green':'orange')}>{inPool?'池内':'池外'}</span></TableCell>
            </TableRow>
          })}</TableBody>
        </Table>
      </div> : <p className="hint" role="status">{search.trim()?'没有匹配的地址记录。':'还没有已分配的地址。'}</p>}
    </SettingsGroup>
    {edit&&<Publish scope={scope} title="编辑地址池" direct
      description={(followRange?'跟随网络地址范围自动分配':edit.automatic?'自动分配':'仅手动分配，保留地址池')+' · '+edit.start+' 至 '+edit.end+'。现有节点地址不变。'}
      draft={{...scope.policy,ipv4_pool:followRange?undefined:edit}} onClose={()=>setEdit(undefined)} onPublished={published}
      disabled={!!startError||!!endError||!changed}>
      <div className="split-line">
        <div className="help-caption"><h3>节点地址分配</h3>
          <HelpTip label="节点地址分配" descriptionId="pool-policy">手动指定的地址可以在池外。调整地址池时保留现有地址。</HelpTip>
        </div>
        <Button type="button" variant="link" disabled={followRange} onClick={()=>change(limits,true)}>恢复全网段自动分配</Button>
      </div>
      <Label className="flex items-center gap-2"><Checkbox checked={edit.automatic} onCheckedChange={automatic=>change({...edit,automatic})}/>自动分配新节点地址</Label>
      <Field data-invalid={!!startError}><FieldLabel><span>起始地址</span>
        <Input required value={edit.start} placeholder={'最小 '+limits.start}
          aria-invalid={!!startError} aria-describedby={startError?'pool-start-error':'pool-policy pool-help'}
          onChange={e=>change({...edit,start:e.target.value.trim()})}/></FieldLabel>
        {startError && <FieldError id="pool-start-error">{startError}</FieldError>}</Field>
      <Field data-invalid={!!endError}><FieldLabel><span>结束地址</span>
        <Input required value={edit.end} placeholder={'最大 '+limits.end}
          aria-invalid={!!endError} aria-describedby={endError?'pool-end-error':'pool-policy pool-help'}
          onChange={e=>change({...edit,end:e.target.value.trim()})}/></FieldLabel>
        {endError && <FieldError id="pool-end-error">{endError}</FieldError>}
        <FieldDescription id="pool-help">可用范围 {limits.start} – {limits.end}</FieldDescription></Field>
      {proposed && edit.automatic && <p role="status" className={proposed.next?'notice-row':'notice'}>
        {proposed.next?'调整后剩余 '+proposed.remaining+' 个地址，下一可分配地址为 '+proposed.next+'。':'所选范围已满，新节点无法自动分配地址。'}
      </p>}
    </Publish>}
  </>
}
