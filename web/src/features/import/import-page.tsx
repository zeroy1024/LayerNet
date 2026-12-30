import {useRef} from 'react'
import {CircleAlert, ChevronRight, Upload} from 'lucide-react'
import {routeRange} from '@/lib/policy/snapshot'
import {networkHints} from '@/lib/network-fields'
import {
  Alert, Button, Collapsible, CollapsibleTrigger, CollapsibleContent, Field, FieldLabel, Input,
  Table, TableHeader, TableHead, TableBody, TableRow, TableCell, AlertDescription, HelpTip,
} from '@/components/ui'
import {Header} from '@/components/feature-header'
import {PeerSettings} from '@/components/configuration/peer-settings'
import type {ImportSession} from './use-import-session'
import {useImportDraft} from './use-import-draft'

export function ImportPage({importSession}:{importSession:ImportSession}){
  const {draft,setDraft,replace,peers,setPeers,chooseFile,reviewButton}=importSession
  const {plan,error,setError,task,choosing,setChoosing,selecting,busy,invalid,invalidName,load,validate}=useImportDraft(importSession)
  const fileInput=useRef<HTMLInputElement>(null)
  return <section className="block-section">
    <Header title="导入网络" help="从离线草稿创建独立网络，现有网络保持不变。" note={selecting?undefined:'确认创建时会生成新的接入凭据。'}>
      {draft && <Button variant="secondary" disabled={busy} onClick={()=>{setChoosing(!choosing);setError('')}}>
        {choosing?'返回当前草稿':'更换草稿'}
      </Button>}
    </Header>
    {selecting && <div className="ln-import">
      <div>
        <div className="help-caption"><h3>选择网络草稿</h3>
          <HelpTip label="选择网络草稿" descriptionId="import-format">离线转换的 JSON 文件最大 2 MiB，提交时的紧凑 JSON 最大 1 MiB。</HelpTip>
        </div>
        <p className="hint" id="import-hint">请保留原数据库、网络密钥和旧管理凭据。</p>
        <div className="feature-actions mt-4">
          <Button ref={chooseFile} disabled={busy} aria-describedby="import-format import-hint"
            onClick={()=>fileInput.current?.click()}><Upload/>选择 JSON</Button>
          <Input ref={fileInput} type="file" hidden accept="application/json,.json" disabled={busy}
            aria-label="选择网络草稿文件" onChange={e=>{
              const file=e.target.files?.[0]
              e.target.value=''
              if(file)void load(file)
            }}/>
          <Button variant="secondary" disabled={busy} onClick={()=>void load()}>加载 8 节点示例</Button>
        </div>
      </div>
      <Collapsible>
        <CollapsibleTrigger>从 EasyTier Web 导出<ChevronRight/></CollapsibleTrigger>
        <CollapsibleContent>
          <p className="hint">使用独立的 SQLite 一致性备份副本。转换工具只读检查并拒绝无法表示的设置。</p>
          <pre className="command">python3 -B scripts/import_et.py --db backup.db --out draft.json</pre>
        </CollapsibleContent>
      </Collapsible>
    </div>}
    {task&&<p role="status">{task}</p>}
    {draft && !choosing && <section>
      <div className="ln-edit">
        <Field>
          <FieldLabel><span>新网络名称</span>
            <Input value={draft.name} placeholder={networkHints.name} disabled={busy} required aria-invalid={invalidName}
              aria-describedby={invalidName?'import-name-error':undefined}
              onChange={e=>{setError('');setDraft({...draft,name:e.target.value})}}/>
          </FieldLabel>
          {invalidName&&<p className="red" id="import-name-error">请填写 1 到 48 个字符的网络名称，不允许控制字符。</p>}
        </Field>
        <div className="ln-import-summary" role="status">
          <strong>{draft.cidr} · MTU {draft.mtu} B · {draft.nodes.length} 个节点</strong>
          <p className="hint">{draft.policy.routes.length} 条路由 · {draft.policy.services.length} 个服务 · {draft.policy.firewall.rules.length} 条防火墙规则 · {draft.policy.vpn.length} 个 VPN 入口 · {draft.policy.vpn_networks?.length??0} 个 VPN 网络</p>
        </div>
      </div>
      <div className="table-wrap">
        <Table aria-label="核对导入节点">
          <TableHeader><TableRow><TableHead>节点</TableHead><TableHead>虚拟地址</TableHead><TableHead>MTU</TableHead><TableHead>代理路由</TableHead></TableRow></TableHeader>
          <TableBody>{draft.nodes.map(n=><TableRow key={n.id}>
            <TableCell data-label="节点名" data-kind="title">{n.name}</TableCell>
            <TableCell data-label="虚拟地址">{n.ip}</TableCell>
            <TableCell data-label="MTU">{n.mtu_override??draft.mtu} B <small>{n.mtu_override===null?'继承':'覆盖'}</small></TableCell>
            <TableCell data-label="代理路由" className="ln-wrap">{draft.policy.routes.filter(r=>r.node_id===n.id).map(r=>routeRange(r)+(r.enabled?'':' · 停用')).join('、')||'—'}</TableCell>
          </TableRow>)}</TableBody>
        </Table>
      </div>
      {plan && <div className="mt-5">
        <PeerSettings rows={peers} nodes={draft.nodes} error={plan.error} busy={busy}
          change={rows=>{setPeers(rows);setError('')}}/>
      </div>}
      <div className="feature-actions mt-5">
        <Button ref={reviewButton} disabled={busy||invalidName||invalid} onClick={validate}>校验导入</Button>
        <Button disabled={busy} variant="ghost" onClick={()=>{replace();setError('')}}>取消</Button>
      </div>
    </section>}
    {error&&<Alert variant="destructive"><CircleAlert/><AlertDescription>{error}</AlertDescription></Alert>}
  </section>
}
