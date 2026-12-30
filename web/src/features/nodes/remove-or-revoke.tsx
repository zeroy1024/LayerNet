import {ReviewFields} from '@/components/review'
import {useRef, useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {
  ArrowRightLeft, ChevronRight, CircleAlert, Globe, KeyRound, Network as NetworkIcon, Route,
  ShieldCheck,
} from 'lucide-react'
import {api, message, type Network, type NetworkNode} from '@/api'
import {nodeApi} from '@/api/nodes'
import {removalOptions} from '@/queries/policy'
import type {NodeDependency, RemovalTarget} from '@/lib/node-removal'
import {
  Alert, AlertDescription, AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, Button, Field,
  FieldLabel, Input, ScrollPanel, ScrollArea,
} from '@/components/ui'
import {useOverlay} from '@/hooks/use-overlay'
import {preventRepeat} from '@/hooks/use-review-step'
import {OverviewNotice, type OverviewStatus} from '@/components/status'
import {GrantImpact} from './grant-impact'

function dependencyIcon(target:RemovalTarget) {
  switch (target.view) {
    case 'routes': return 'section' in target ? Globe : Route
    case 'services': return ArrowRightLeft
    case 'vpn': return KeyRound
    case 'network': return target.section==='mesh' ? NetworkIcon : ShieldCheck
    case 'nodes': return ShieldCheck
  }
}

function DependencyList({items,visit}:{items:NodeDependency[];visit:(target:RemovalTarget)=>void}) {
  const hasSwitchableResources = items.some(({target})=>target.view==='services' || target.view==='vpn' ||
    (target.view==='routes' && !('section' in target)))
  return <>
    <ScrollArea className="node-dependencies"><ul aria-label="阻止删除的关联资源">
      {items.map(({name,description,target})=>{
        const Icon = dependencyIcon(target)
        return <li key={target.view+('focus' in target?target.focus:'')}>
          <Button type="button" variant="ghost" onClick={()=>visit(target)}>
            <Icon/>
            <span className="min-w-0"><span>{name}</span><small>{description}</small></span>
            <ChevronRight/>
          </Button>
        </li>
      })}
    </ul></ScrollArea>
    {hasSwitchableResources && <p className="hint">仅停用资源不会解除关联。</p>}
  </>
}

export function RemoveOrRevoke({network, node, revoke, onClose, onSuccess, onVisit, unavailable, retryOverview}: OverviewStatus & {
  network: Network; onClose:()=>void; onSuccess:(text:string)=>void
} & ({revoke:true;node:NetworkNode;onVisit?:never}|{revoke?:false;node?:NetworkNode;onVisit:(target:RemovalTarget)=>void})) {
  const [base,setBase] = useState({network,node})
  const destination = useRef<RemovalTarget | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const {rootProps,close} = useOverlay(()=>{
    onClose()
    if (destination.current) onVisit?.(destination.current)
  },pending)
  const removal = revoke ? undefined : base.node
  const sameTarget = base.network.id===network.id && base.node?.id===node?.id
  const stale = !sameTarget || base.network.revision!==network.revision || base.node?.revision!==node?.revision
  const recheck = !!removal && sameTarget && stale && !unavailable && !node?.online
  const reason = removal && node?.online ? '请先断开此节点的管理连接。'
    : recheck ? '网络配置已更新，请重新检查关联资源。'
    : stale ? '网络版本已更新，请重新打开并核对。'
    : revoke ? node.revoked ? '该节点已撤销授权。' : unavailable
    : !base.node && network.nodes.length ? '请先移除网络下的所有节点。' : unavailable
  const kind = base.node ? '节点' : '网络'
  const name = base.node?.name || base.network.name
  // Check a fresh snapshot without replacing the node list's policy cache.
  // DELETE guards the live session and validates the revision and remaining policy before commit.
  const check = useQuery({
    ...removalOptions(base.network,removal),
    enabled:!!removal && !reason && !pending,
  })
  const checking = check.isPending || check.fetchStatus!=='idle'
  const dependencies = removal && !reason && !checking && check.isSuccess ? check.data : []
  const [confirmation,setConfirmation]=useState('')
  const deletingNetwork = !revoke && !base.node
  const blocked = pending || !rootProps.open || !!reason || (deletingNetwork && confirmation!==name) ||
    (!!removal && (checking || !check.isSuccess || dependencies.length>0))

  function nodeNotice() {
    if (reason) return null
    if (checking) return <p className="hint" role="status">
      {check.isPaused?'等待网络连接，暂时无法检查关联资源。':'正在检查关联资源…'}
    </p>
    if (check.isError) return <OverviewNotice unavailable={'无法检查关联资源。'+message(check.error)}
      retryOverview={()=>void check.refetch()}/>
    if (dependencies.length) return <DependencyList items={dependencies} visit={target=>{
      destination.current=target
      close()
    }}/>
    return <p className="hint">删除管理记录不会清理客户端已有的本地配置。</p>
  }

  async function confirm() {
    if (blocked) return
    setPending(true)
    setError('')
    try {
      if (revoke) {
        await nodeApi.revoke(base.network, node)
        onSuccess('已撤销 ' + name + ' 的授权')
      } else {
        await api.remove(base.network, base.node)
        onSuccess('已删除' + kind + ' ' + name)
      }
      close()
    } catch (e) {
      setPending(false)
      setError(message(e))
    }
  }
  return <AlertDialog {...rootProps}>
    <AlertDialogContent className="wrap-anywhere" onKeyDownCapture={preventRepeat}>
      <ScrollPanel className="alert-dialog-body">
        <AlertDialogHeader>
          <AlertDialogTitle>{revoke?'撤销节点授权':'删除'+kind}</AlertDialogTitle>
          <AlertDialogDescription>{revoke ? '旧凭据将失效，管理连接和 Gateway 连接会立即断开。' :
            dependencies.length ? '暂时无法删除，请先处理以下 '+dependencies.length+' 项配置。' :
            removal && (checking || reason || check.isError) ? '请核对节点和关联配置。' :
            '删除后无法撤销。'}</AlertDialogDescription>
        </AlertDialogHeader>
        <ReviewFields facts={base.node ? [['节点名称',name],['所属网络',base.network.name],['虚拟 IP',base.node.ip]] :
          [['网络名称',name],['IPv4 范围',base.network.cidr]]}/>
        {deletingNetwork && !reason && <Field>
          <FieldLabel><span>输入网络名称「{name}」确认删除</span>
            <Input autoComplete="off" value={confirmation} disabled={pending} onChange={e=>setConfirmation(e.target.value)}/>
          </FieldLabel>
        </Field>}
        {revoke ? <p className="hint">节点配置和地址将保留。已建立的 P2P 直连或 DERP 通道可能继续传输业务。重新授权后需使用新的管理地址。</p>
          : removal && nodeNotice()}
        {revoke && <GrantImpact network={base.network} node={node}/>}
        {!pending && <OverviewNotice unavailable={reason} retryOverview={reason===unavailable ? retryOverview : undefined}/>}
        {recheck && !pending && <Button variant="secondary" onClick={()=>{setError('');setBase({network,node})}}>重新检查</Button>}
        {error && <Alert variant="destructive"><CircleAlert/><AlertDescription>{error}</AlertDescription></Alert>}
      </ScrollPanel>
      <AlertDialogFooter>
        <AlertDialogCancel disabled={pending}>取消</AlertDialogCancel>
        <AlertDialogAction type="button" variant="destructive" onClick={confirm} disabled={blocked}>
          {revoke ? pending?'撤销中…':'撤销授权' : pending?'删除中…':'删除'+kind}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}
