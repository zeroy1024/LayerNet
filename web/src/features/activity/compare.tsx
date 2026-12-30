import {CircleAlert} from 'lucide-react'
import type {Network} from '@/api'
import type {Diff} from '@/api/history'
import {snapshotLines as lines} from '@/lib/policy/snapshot'
import {Alert, AlertDescription, ScrollArea} from '@/components/ui'
import {AffectedNodes, ReviewWarnings} from '@/components/review'
import {SnapshotRows} from '@/components/snapshot-rows'

export function Compare({data,rev,network}:{data:Diff;rev:number;network:Network}){
  const from=lines(data.current),to=lines(data.snapshot)
  const changes=[...new Set([...from.keys(),...to.keys()])].filter(k=>from.get(k)?.detail!==to.get(k)?.detail)
  const affected=data.preview?.affected ?? []
  if(rev===data.revision) return <>
    <div className="split-line"><strong className="wrap-anywhere">{data.snapshot.name}</strong><span className="sub">当前版本 · {data.snapshot.nodes.length} 个节点</span></div>
    <SnapshotRows rows={to}/>
    <section><h3>配置 JSON</h3><ScrollArea className="snapshot-source"><pre className="command">{JSON.stringify(data.snapshot,null,2)}</pre></ScrollArea></section>
  </>
  return <>
    <div className="split-line"><h3>当前 v{data.revision} → 目标 v{rev}</h3><span className="muted">{changes.length} 项差异</span></div>
    {data.blocked&&<Alert variant="destructive"><CircleAlert/><AlertDescription>{data.blocked}</AlertDescription></Alert>}
    {data.preview && <ReviewWarnings warnings={data.preview.warnings}/>}
    {data.preview&&changes.length>0&&<div className="notice-row">
      <p><strong>{affected.length?'将同步 '+affected.length+' 个节点':'无需同步节点'}</strong>　恢复会创建新版本，节点接入凭据保持不变。</p>
    </div>}
    {changes.length===0?<div className="notice-row">配置与当前版本一致。</div>:changes.map(k=>
      <div className="ln-diff" key={k}>
        <strong>{(to.get(k)||from.get(k))?.label}</strong>
        <div className="sub">当前　{from.get(k)?.detail??'无'}</div>
        <div className="blue">目标　{to.get(k)?.detail??'移除'}</div>
      </div>)}
    {data.preview && changes.length>0 && <AffectedNodes network={network} ids={affected} impacts={data.preview.impacts}/>}
    <section><h3>目标配置 JSON</h3><ScrollArea className="snapshot-source"><pre className="command">{JSON.stringify(data.snapshot,null,2)}</pre></ScrollArea></section>
  </>
}
