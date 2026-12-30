import {useState} from 'react'
import {ArrowRight} from 'lucide-react'
import {
  Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  ScrollPanel,
} from '@/components/ui'
import {useOverlay} from '@/hooks/use-overlay'
import {qualityLabel,elevated,role,fecLabel} from '@/lib/link-quality'
import {linkReading, type Link} from '@/lib/connectivity'
import type {LinkRates} from '@/lib/link-traffic'
import type {NetworkNode} from '@/api'
import {channelLabel, flowRate, millis, percent, routeLabel} from '@/lib/link-format'

export type OpenPath = (from:string,to:string)=>void

export function LinkQuality({link,traffic,nodes,focus,onClose,openPath}:{
  link?:Link; traffic?:LinkRates; nodes:Map<string,NetworkNode>; focus?:string; onClose:()=>void; openPath:OpenPath
}) {
  const [path,setPath]=useState<{from:string;to:string}>()
  const {rootProps,close}=useOverlay(()=>{
    onClose()
    if (path) openPath(path.from,path.to)
  })
  const primary=link && linkReading(link,focus).from
  const name=(id:string)=>nodes.get(id)?.name
  const reports=link?.reports.slice().sort((a,b)=>Number(b.from===primary)-Number(a.from===primary))
  return <Dialog {...rootProps}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>链路质量</DialogTitle>
        <DialogDescription>{!link?'该链路已不在最新上报中。':
          link.direct?'按上报方向列出直连通道。延迟优先显示默认通道，缺失时依次选取活跃通道或最快通道。':'中继路径延迟由节点上报，未提供端到端丢包率。'}</DialogDescription>
      </DialogHeader>
      {link && <ScrollPanel className="body-fields link-readings">
        {traffic && primary && <section className="link-rates">
          <h3>直连速率</h3>
          {[primary,primary===link.source?link.target:link.source].map(from=><div key={from}>
            <span>{name(from)} → {name(from===link.source?link.target:link.source)}</span>
            <strong>{flowRate(link,traffic,from)}</strong>
          </div>)}
        </section>}
        {reports?.map(({from,to,channels,route,quality})=><section key={from}>
          <h3><span>{name(from)}</span><ArrowRight aria-label="至"/><span>{name(to)}</span><small data-quality={quality?.state}>{qualityLabel(quality)}</small></h3>
          {channels.map((p,i)=><div key={i}>
            <span>{[channelLabel(p),role(p),p.fec && `FEC ${fecLabel(p)}`].filter(Boolean).join(" · ")}</span>
            <strong>{millis(p.latency_ms)}</strong>
            <span data-degraded={elevated(p)}>丢包 {percent(p.loss_rate)}</span>
          </div>)}
          {route ? <div><span>选路 · {routeLabel(route,channels.length)} · 路径延迟</span><strong>{millis(route.latency_ms)}</strong></div>
            : <p className="hint">未上报选路</p>}
          {!channels.length && route && route.next_hop===route.peer_id && <p className="hint">未上报直连通道</p>}
        </section>)}
        {reports?.length===1 && <p className="hint">仅收到单侧上报</p>}
      </ScrollPanel>}
      {reports?.length ? <DialogFooter>
        <Button onClick={()=>{setPath(reports[0]);close()}}>分析路径<ArrowRight/></Button>
      </DialogFooter> : null}
    </DialogContent>
  </Dialog>
}
