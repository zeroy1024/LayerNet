import {useEffect, useMemo, useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {useTelemetry} from '@/queries/telemetry'
import {useViewChoice} from '@/hooks/use-view-choice'
import {policyOptions} from '@/queries/policy'
import '@xyflow/react/dist/style.css'
import {CircleAlert, Network as NetworkIcon} from 'lucide-react'
import {message, type Network} from '@/api'
import {topologyResources} from '@/lib/topology-layout'
import type {OpenResource} from './topology-resources'
import {Alert, AlertDescription, Button, Empty, EmptyHeader, EmptyMedia, EmptyTitle} from '@/components/ui'
import type {OpenPath} from '@/components/topology/link-quality'
import {Graph} from './graph'
import {Matrix} from './matrix'
import {PathView} from './path-view'
import {metrics, type Metric} from './readings'
import './connections.css'

const views = ['topology','matrix','path'] as const

interface ConnectionProps {
  inspect:(id:string)=>void
  configure:(id:string)=>void
  network:Network
  section:string
  openPath:OpenPath
  openResource:OpenResource
  selectNode:(id:string)=>void
  initialPeer?:string
  initialNode?:string
}

export function Connections(props:ConnectionProps) {
  return <ConnectionView key={props.network.id} {...props}/>
}

function ConnectionView({network,section,openPath,openResource,selectNode,initialNode,initialPeer,inspect,configure}:ConnectionProps) {
  const view = views.find(id=>id===section) ?? 'topology'
  const nodes = network.nodes
  const telemetry = useTelemetry(network,nodes.length>0)
  const policy=useQuery({
    ...policyOptions(network),staleTime:Infinity,
    enabled:view==='topology' && !!nodes.length && (!network.resources || !!network.resources.routes.enabled || !!network.resources.vpn.enabled),
  })
  const resources=useMemo(()=>policy.data?topologyResources(nodes,policy.data):[],[nodes,policy.data])
  const owners=useMemo(()=>new Set(resources.flatMap(r=>r.gateways)),[resources])
  const [metric,setMetric]=useViewChoice<Metric>('matrix',metrics,'延迟')
  const [compact,setCompact] = useState(()=>window.matchMedia('(max-width: 760px)').matches)
  useEffect(()=>{
    const media = window.matchMedia('(max-width: 760px)')
    const update = ()=>setCompact(media.matches)
    media.addEventListener('change',update)
    return ()=>media.removeEventListener('change',update)
  },[])
  const selected = nodes.find(n=>n.id===initialNode)
  const source = selected??nodes.find(n=>n.online)??nodes[0]
  const target = nodes.find(n=>n.id===initialPeer && n.id!==source?.id)??nodes.find(n=>n.id!==source?.id)
  const readings = useMemo(()=>new Map((telemetry.data?.nodes??[]).filter(n=>n.online && n.stats).map(n=>[n.id,n])),[telemetry.data])
  function panel() {
    if (view==='topology' && initialNode && !selected) {
      return <Alert variant="destructive"><CircleAlert/><AlertDescription>
        拓扑链接中的节点已移除或不属于此网络。
        <Button variant="link" onClick={()=>selectNode('')}>返回网络拓扑</Button>
      </AlertDescription></Alert>
    }
    if (!source) return <Empty>
      <EmptyHeader><EmptyMedia variant="icon"><NetworkIcon/></EmptyMedia><EmptyTitle>尚无网络节点</EmptyTitle></EmptyHeader>
      <p>在节点页创建并接入客户端，查看连接和流量。</p>
    </Empty>
    if (view==='path' && ((initialNode && initialNode!==source.id) || (initialPeer && initialPeer!==target?.id))) {
      return <Alert variant="destructive"><CircleAlert/><AlertDescription>
        该路径包含已移除或不属于此网络的节点。
        <Button variant="link" onClick={()=>openPath(nodes[0].id,nodes[1]?.id??'')}>重新选择路径</Button>
      </AlertDescription></Alert>
    }
    const loading=telemetry.isPaused?'等待网络恢复…':'正在读取节点连接状态…'
    if (telemetry.isPending && view!=='topology') return <p className="muted" role="status">{loading}</p>
    return <>
      {telemetry.error && <Alert variant="destructive"><CircleAlert/><AlertDescription>
        {message(telemetry.error)}{telemetry.data && ' 当前显示上次上报的快照。'}
        <Button variant="link" disabled={telemetry.isFetching} onClick={()=>void telemetry.refetch()}>重试</Button>
      </AlertDescription></Alert>}
      {view==='topology' && <>
        <p className="subtle">{nodes.filter(n=>n.online).length} / {nodes.length} 个节点在线 · {telemetry.data ? readings.size+' 个节点已上报'
          : telemetry.error?'连接状态不可用':loading}</p>
        {policy.error && <Alert variant="destructive"><CircleAlert/><AlertDescription>
          无法读取拓扑资源。{message(policy.error)}
          <Button variant="link" disabled={policy.isFetching} onClick={()=>void policy.refetch()}>重试</Button>
        </AlertDescription></Alert>}
        <Graph key={String(compact)+nodes.map(n=>n.id+(owners.has(n.id)?'*':'')).join(',')}
          network={network} compact={compact} resources={resources} owners={owners} openResource={openResource}
          telemetry={telemetry.data} selected={selected} select={selectNode} inspect={inspect} configure={configure} openPath={openPath}/>
      </>}
      {telemetry.data && view==='matrix' && <Matrix network={network} readings={readings}
        metric={metric} setMetric={setMetric} inspect={openPath}/>}
      {telemetry.data && view==='path' && <PathView network={network} readings={readings}
        source={source} target={target} inspect={openPath}/>}
    </>
  }

  return <section className="block-section ln-connect">
    <h2 className="sr-only">网络连接</h2>
    {panel()}
  </section>
}
