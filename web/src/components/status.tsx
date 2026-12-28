import { Alert, AlertDescription, Button, Spinner, Tooltip, TooltipContent, HintTrigger } from '@/components/ui'
import { Ban, Circle, CircleAlert, CircleCheck, CircleDashed, CircleOff } from 'lucide-react'
import type { Network, NetworkNode } from '../api'

const states = {
  waiting: {label: '待接入', icon: CircleDashed, tone: 'muted'},
  pending: {label: '同步中', icon: Spinner, tone: 'blue'},
  applied: {label: '已同步', icon: CircleCheck, tone: 'green'},
  offline: {label: '离线', icon: CircleOff, tone: 'muted'},
  error: {label: '同步失败', icon: CircleAlert, tone: 'red'},
}

export function State({node}: {node: NetworkNode}) {
  const conflict = node.state==='pending' && node.error?.startsWith('DHCP 地址冲突')
  const {label, icon: Icon, tone} = node.revoked
    ? {label:'已撤销授权', icon:Ban, tone:'notice'}
    : node.observing
    ? {label:'待接管', icon:CircleDashed, tone:'blue'}
    : conflict
    ? {label:'地址冲突', icon:CircleAlert, tone:'notice'}
    : states[node.state]
  const details = node.revoked ? '已断开管理和 Gateway 连接。可在节点操作中重新授权。' : node.error || (node.observing ? '迁移保护中，仅读取状态，确认接管后开始同步配置' : '')
  const state = <span className={'status '+tone}><Icon aria-hidden className="size-4"/>{label}</span>
  return details ? <Tooltip>
    <HintTrigger render={state}/>
    <TooltipContent>{details}</TooltipContent>
  </Tooltip> : state
}

export function NetworkStats({network}: {network: Network}) {
  const online = network.nodes.filter(node => node.online).length
  return (
    <span className="status">
      <Circle className={online ? 'dot green' : 'dot muted'} />
      {online} / {network.nodes.length}
    </span>
  )
}

export function Revision({node}: {node: NetworkNode}) {
  return <span className="tabular-nums">
    {node.applied_revision !== node.revision && <span className="sub">
      {node.applied_revision == null ? '—' : 'v' + node.applied_revision} → </span>}
    v{node.revision}
  </span>
}

export interface OverviewStatus {
  unavailable?: string
  retryOverview?: () => void
}

export function OverviewNotice({unavailable, retryOverview}: OverviewStatus) {
  if (!unavailable) return null
  return <Alert variant="destructive"><CircleAlert/><AlertDescription>
    {unavailable}{retryOverview && <Button type="button" variant="link" onClick={retryOverview}>重试</Button>}
  </AlertDescription></Alert>
}
