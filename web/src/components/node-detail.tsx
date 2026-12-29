import { useEffect, useId, useState, type ReactNode } from 'react'
import {
  ArrowDown, ArrowUp, ChevronDown, ChevronUp, Circle, CircleAlert,
  Hexagon, KeyRound, RefreshCw, Route, Settings2, ShieldCheck, Waypoints, X,
} from 'lucide-react'
import { message, pathOf, request, serverNowMs, type NetworkNode } from '../api'
import type { Policy, Telemetry } from '../policy'
import type { NodeInfo } from '@/lib/node-info'
import { bytes } from '@/lib/traffic'
import { NodeResources } from './node-resources'
import { gatewayLabel, punchDisabled } from '@/lib/gateway'
import {
  Alert, AlertDescription, Button, Dialog, DialogContent, DialogDescription,
  DialogFooter, DialogHeader, DialogTitle, Field, FieldLabel, Input,
  Tooltip, TooltipTrigger, TooltipContent, HelpTip,
  ScrollPanel,
} from '@/components/ui'
import { useOverlay } from '@/lib/use-overlay'
import { Readback } from './node-readback'
import { State } from './status'
import { formatGrantDate, NodeIdentityEditor } from './network-options'
import type { Scope } from './publish'
import type { NodesProps } from './lists'

const roleIcons = {
  '普通节点': Hexagon,
  '子网网关': Route,
  'VPN 网关': ShieldCheck,
  '子网及 VPN 网关': Waypoints,
}

type DetailProps = Pick<NodesProps,'coordinator'|'network'|'showDetail'|'open'|'openResource'|'openPortal'|'openVpnNetwork'|'vpnFocus'|'rotate'|'onSuccess'> & {
  node?:NetworkNode
  info?:NodeInfo
  policy?:Policy
  policyScope?:Omit<Scope,'policy'>
  readings?:Telemetry
  direct?:number
  prevNode?:NetworkNode
  nextNode?:NetworkNode
  menu:ReactNode
  feedback:ReactNode
}

function ActivateDialog({network, node, onClose, onSuccess}:{
  network:DetailProps['network']
  node:NetworkNode
  onClose:()=>void
  onSuccess:(text:string)=>void
}) {
  const [base] = useState({network, node})
  const [confirmation, setConfirmation] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const id = useId()
  const {rootProps, close} = useOverlay(onClose, pending)
  const stale = network.revision !== base.network.revision || node.instance_id !== base.node.instance_id

  async function submit() {
    if (pending || stale || confirmation !== base.node.name) return
    setPending(true)
    setError('')
    try {
      await request(pathOf(base.network, base.node)+'/activate', 'POST', {
        revision: base.network.revision,
        confirm_name: confirmation,
        instance_id: base.node.instance_id,
      })
      onSuccess('已允许该节点接收网络配置，正在同步。')
      close()
    } catch (e) {
      setError(message(e))
      setPending(false)
    }
  }

  return <Dialog {...rootProps}>
    <DialogContent showCloseButton={!pending}>
      <DialogHeader>
        <DialogTitle>确认接管并开启同步</DialogTitle>
        <DialogDescription>原实例 {base.node.instance_id}</DialogDescription>
      </DialogHeader>
      <ScrollPanel className="body-fields">
        <p className="notice" id={id+'-note'}>
          开启同步会按当前网络设置发布配置，可能创建或重建实例并改变路由。请确认已有原配置备份，且旧控制面已停止下发。
        </p>
        <Field>
          <FieldLabel><span>输入节点名 {base.node.name} 确认接管</span>
            <Input value={confirmation} disabled={pending || stale} autoComplete="off" aria-describedby={id+'-note'}
              onChange={e=>setConfirmation(e.target.value)}/>
          </FieldLabel>
        </Field>
        {stale && <Alert variant="destructive"><CircleAlert/><AlertDescription>节点或网络版本已变更，请关闭后重试。</AlertDescription></Alert>}
        {error && <Alert variant="destructive"><CircleAlert/><AlertDescription>{error}</AlertDescription></Alert>}
      </ScrollPanel>
      <DialogFooter>
        <Button type="button" variant="ghost" disabled={pending} onClick={close}>取消</Button>
        <Button type="button" variant="destructive" disabled={pending || stale || confirmation !== base.node.name}
          onClick={()=>void submit()}>
          {pending ? '开启同步中…' : '确认并开启同步'}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

export function NodeDetail({coordinator,network,node,showDetail,open,openResource,rotate,onSuccess,
  info,policy,policyScope,readings,direct,prevNode,nextNode,menu,openPortal,openVpnNetwork,vpnFocus,feedback}:DetailProps) {
  const [retrying, setRetrying] = useState(false)
  const [actionError, setActionError] = useState('')
  const [activating, setActivating] = useState(false)
  const [identityDraft, setIdentityDraft] = useState<{id:string;policy:Policy}>()

  useEffect(()=>{
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (document.querySelector('[data-slot=dialog-content],[data-slot=sheet-content],[data-slot=alert-dialog-content],[data-slot=dropdown-menu-content],[data-slot=select-content],[data-slot=combobox-content]')) return
      showDetail()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [showDetail])

  const closeButton = <Tooltip>
    <TooltipTrigger render={<Button variant="ghost" size="icon" aria-label="关闭节点详情" onClick={()=>showDetail()}/>}>
      <X/>
    </TooltipTrigger>
    <TooltipContent>关闭详情（Esc）</TooltipContent>
  </Tooltip>

  if (!node) return <section className="node-detail node-inspector" aria-label="节点详情">
    <div className="node-inspector-head">
      <div className="node-inspector-top">
        <h2>节点不可用</h2>
        <div className="node-inspector-nav">{closeButton}</div>
      </div>
    </div>
    <ScrollPanel className="node-inspector-body">
      <Alert variant="destructive"><CircleAlert/>
        <AlertDescription>当前网络中找不到这个节点，请从左侧列表重新选择。</AlertDescription>
      </Alert>
    </ScrollPanel>
  </section>
  const report = node.online && readings?.nodes.find(n=>n.id===node.id && n.online)
  const stats = report && report.stats
  const waiting = node.state==='waiting'
  const showGateway = node.online && !waiting && !node.observing && !!coordinator
  const limited = !!policy?.network_options?.credentials?.[node.id]
  const canRetry = !node.observing && node.online && node.state==='error'
  const canActivate = node.observing && node.online && (node.state==='applied' || !!node.error?.startsWith('仅观察'))

  async function retryNode() {
    if (!node || retrying || !canRetry) return
    setRetrying(true)
    setActionError('')
    try {
      await request(pathOf(network, node)+'/retry', 'POST', {revision: network.revision})
      onSuccess('已为 '+node.name+' 重新发起同步。')
    } catch (e) {
      setActionError(message(e))
    } finally {
      setRetrying(false)
    }
  }

  const grant = policy?.network_options?.credentials?.[node.id]
  const grantExpired = !!grant && grant.expiry_unix * 1000 <= serverNowMs()
  const RoleIcon = info ? roleIcons[info.role] : Hexagon

  return <section className="node-detail node-inspector" aria-label="节点详情">
    <div className="node-inspector-head">
      <div className="node-inspector-top">
        <div className="node-inspector-title">
          <span className="avatar" data-role={info?.role}><RoleIcon/></span>
          <div className="min-w-0">
            <h2 className="wrap-anywhere">{node.name}</h2>
            <div className="node-summary">
              <span className="mono">{network.client_dhcp?'DHCP · ':waiting?'预留地址 ':''}{node.ip}</span>
              {info && <span>{info.role}</span>}
            </div>
          </div>
        </div>
        <div className="node-inspector-nav">
          {(prevNode || nextNode) && <>
            <Tooltip>
              <TooltipTrigger render={<Button variant="ghost" size="icon" aria-label="上一个节点" disabled={!prevNode}
                onClick={()=>prevNode && showDetail(prevNode.id)}/>}>
                <ChevronUp/>
              </TooltipTrigger>
              <TooltipContent>{prevNode ? '上一个：'+prevNode.name : '已是第一个节点'}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger render={<Button variant="ghost" size="icon" aria-label="下一个节点" disabled={!nextNode}
                onClick={()=>nextNode && showDetail(nextNode.id)}/>}>
                <ChevronDown/>
              </TooltipTrigger>
              <TooltipContent>{nextNode ? '下一个：'+nextNode.name : '已是最后一个节点'}</TooltipContent>
            </Tooltip>
          </>}
          {closeButton}
        </div>
      </div>
      <div className="node-summary">
        {policy && <span className={'pill '+(grant?'orange':'blue')}>
          {grant ? (grantExpired ? '凭证节点 · 已过期' : '凭证节点') : '正式节点'}
        </span>}
        {!node.revoked && (node.online || node.observing) && <span className={'status '+(node.online?'green':'muted')}>
          <Circle className="dot"/>{node.online ? '在线' : '未连接'}
        </span>}
        <State node={node}/>
        {grant && <span className={grantExpired?'notice':undefined}>有效期至 {formatGrantDate(grant.expiry_unix)}</span>}
      </div>
      {info && <div className="node-summary">
        <span>{info.custom.length ? '独立配置 · '+info.custom.join('、') : '节点配置继承网络默认值'}</span>
        {!!info.forwardingCustom.length && <span className="blue">其他独立策略 · {info.forwardingCustom.join('、')}</span>}
      </div>}
      <div className="node-inspector-actions">
        <Button onClick={()=>open(node)}><Settings2/>节点配置</Button>
        {policyScope && policy && <Button variant="secondary" disabled={!!policyScope.unavailable}
          onClick={()=>setIdentityDraft({id:node.id,policy})}><KeyRound/>节点身份</Button>}
        <div className="entity-actions ml-auto">{menu}</div>
      </div>
    </div>
    <ScrollPanel className="node-inspector-body">
    {node.revoked ? <div className="notice-row node-alert-row">
      <span className="min-w-0">管理和 Gateway 连接已停用。既有直连或 DERP 通道仍可能可用。</span>
      <Button variant="secondary" onClick={()=>rotate(node)}><KeyRound/>重新授权</Button>
    </div> : node.observing && <div className="notice-row node-alert-row">
      <span className="min-w-0">
        此节点处于迁移保护中（原实例 {node.instance_id}）。控制面仅读取运行状态，暂不下发配置。
      </span>
      <div className="flex flex-wrap items-center gap-2 shrink-0">
        {canActivate && <Button variant="destructive" onClick={()=>setActivating(true)}>确认接管并开启同步</Button>}
        {!node.online && <Button variant="destructive" onClick={()=>rotate(node)}><KeyRound/>轮换凭据</Button>}
      </div>
    </div>}
    {node.error && <Alert variant="destructive"><CircleAlert/><AlertDescription className="node-alert-row">
      <span className="min-w-0">{node.error}</span>
      {canRetry && <Button variant="secondary" className="shrink-0" disabled={retrying} onClick={()=>void retryNode()}>
        <RefreshCw/>{retrying ? '重新下发中…' : '重新下发已保存配置'}
      </Button>}
    </AlertDescription></Alert>}
    {actionError && <Alert variant="destructive"><CircleAlert/><AlertDescription>{actionError}</AlertDescription></Alert>}
    {feedback}
    <div className="node-reports">
      <Readback node={node}/>
      <section>
        <div className="split-line">
          <div className="help-caption"><h3>连接与流量</h3>
            {showGateway && !limited && <HelpTip label="连接与流量">Gateway 用于交换打洞信令。实际直连和中继状态以拓扑为准。</HelpTip>}
          </div>
          {!waiting && <div className="flex flex-wrap gap-2">
            <Button variant="link" onClick={()=>openResource('connections',network.id,node.id)}>查看拓扑</Button>
            <Button variant="link" onClick={()=>openResource('connections',network.id,node.id,'traffic')}>查看流量</Button>
          </div>}
        </div>
        {stats && report ? <dl>
          {showGateway && <div><dt>Gateway</dt>
            <dd className={stats.gateway==='error'?'red':undefined}>{limited?'凭证节点不可用':gatewayLabel(stats.gateway)}</dd>
          </div>}
          <div><dt>直连节点</dt><dd>{direct==null ? '—' : direct+' 个'}</dd></div>
          <div><dt>直连通道</dt><dd>{stats.peers.length} 条</dd></div>
          <div><dt>UDP NAT</dt><dd>{stats.udp_nat_type || '未知'}</dd></div>
          <div><dt>TCP NAT</dt><dd>{stats.tcp_nat_type || '未知'}</dd></div>
          <div><dt>累计发送</dt><dd className="status blue"><ArrowUp/>{bytes(stats.tx_bytes)}</dd></div>
          <div><dt>累计接收</dt><dd className="status green"><ArrowDown/>{bytes(stats.rx_bytes)}</dd></div>
        </dl> : <p className="hint mt-3">{node.revoked ? '重新授权并接入后可查看实时流量。' : waiting ? '等待客户端接入。管理地址遗失时可轮换凭据。'
          : !node.online ? '节点已离线，可在节点流量中查看历史采样。'
          : '暂未获取到节点的连接和流量数据。'}</p>}
        {showGateway && policy && !limited && punchDisabled(policy,node.id) &&
          <p className="hint">此节点的 UDP 和 TCP 打洞均已关闭。</p>}
        {stats && report && !!report.updated_at && <p className="hint">
          最近上报 {new Date(report.updated_at*1000).toLocaleString()}
        </p>}
      </section>
    </div>
    {info && policy && <NodeResources key={node.id} node={node} network={network} policy={policy}
      info={info} openResource={openResource} openPortal={openPortal} openVpnNetwork={openVpnNetwork} vpnFocus={vpnFocus}/>}
    </ScrollPanel>
    {activating && <ActivateDialog network={network} node={node} onClose={()=>setActivating(false)} onSuccess={onSuccess}/>}
    {identityDraft?.id===node.id && policyScope && <NodeIdentityEditor
      scope={{...policyScope,policy:identityDraft.policy}} node={node} onClose={()=>setIdentityDraft(undefined)}/>}
  </section>
}
