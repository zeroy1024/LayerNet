import {useMemo,useState} from 'react'
import {ArrowUpRight,CheckCircle2,ChevronRight,CircleAlert,CloudUpload,X} from 'lucide-react'
import type {Network} from '@/api'
import {deliveryStates,deploymentProgress,type Deployment} from '@/lib/policy/deployment'
import type {WorkspaceLinks} from '@/lib/navigation'
import {
  Button,HelpTip,ScrollPanel,Select,useToastManager,SelectContent,SelectItem,SelectTrigger,SelectValue,
  Sheet,SheetContent,SheetDescription,SheetFooter,SheetHeader,SheetTitle,Tooltip,TooltipContent,TooltipTrigger,
} from '@/components/ui'
import {useOverlay} from '@/hooks/use-overlay'

type Props={
  network:Network
  recent:Deployment[]
  unavailable:boolean
  versions:boolean
  links:WorkspaceLinks
}

function ProgressSummary({progress}:{progress:ReturnType<typeof deploymentProgress>}) {
  return <>
    <span>已同步 {progress.applied} / {progress.total} 台</span>
    {progress.rest.map(text=><span key={text}>{text}</span>)}
  </>
}

export function DeploymentStatus(props:Props) {
  const {recent,network,unavailable,versions}=props
  const [hidden,setHidden]=useState<number>()
  const [open,setOpen]=useState(false)
  const toast=useToastManager<{network?:string}>()
  function inspect(){
    for(const item of toast.toasts)if(item.type==='success' && item.data?.network===network.id)toast.close(item.id)
    setOpen(true)
  }
  const current=recent[0]
  const progress=useMemo(()=>deploymentProgress(current,network,unavailable),[current,network,unavailable])
  if(hidden===current.revision && !versions && !open)return null
  const complete=progress.applied===progress.total
  const Icon=progress.failed?CircleAlert:complete?CheckCircle2:CloudUpload
  return <section className="deployment-status" aria-label="最近发布">
    <strong className={progress.failed?'red':complete?'green':'blue'}><Icon aria-hidden/>发布 v{current.revision}</strong>
    <div role="status" className="deployment-summary">
      {progress.verified?<ProgressSummary progress={progress}/>:
        <span>{unavailable?'网络状态不可用':'正在核对目标版本'} · {progress.total} 台</span>}
    </div>
    <div className="deployment-actions flex items-center">
      <Button variant="link" size="sm" onClick={inspect}>查看进度<ChevronRight/></Button>
      {!versions && <Tooltip>
        <TooltipTrigger render={<Button variant="ghost" size="icon" aria-label="收起发布进度"
          onClick={()=>setHidden(current.revision)}/>}>
          <X/>
        </TooltipTrigger>
        <TooltipContent>收起，稍后可在配置版本中查看</TooltipContent>
      </Tooltip>}
    </div>
    {open && <DeploymentDetails {...props} dismiss={()=>setOpen(false)}/>}
  </section>
}

function DeploymentDetails({recent,network,unavailable,versions,links,dismiss}:Props & {dismiss:()=>void}) {
  const [revision,setRevision]=useState(recent[0].revision)
  const delivery=recent.find(item=>item.revision===revision)??recent[0]
  const progress=deploymentProgress(delivery,network,unavailable)
  const {rootProps,close}=useOverlay(dismiss)
  const options=recent.map(item=>({value:item.revision,label:'v'+item.revision}))
  return <Sheet {...rootProps}>
    <SheetContent>
      <SheetHeader>
        <SheetTitle>发布进度</SheetTitle>
        <SheetDescription>{network.name} · v{delivery.revision}</SheetDescription>
      </SheetHeader>
      <ScrollPanel className="body-fields">
        <section>
          <div className="split-line">
            <div className="help-caption">
              <h3>配置回读</h3>
              <HelpTip label="配置回读">仅显示本次下发涉及的节点。按目标版本核对当前回读，不代表业务可达。本次会话每个网络保留最近 5 次下发，刷新后清除。</HelpTip>
            </div>
            {recent.length>1 && <Select value={delivery.revision} items={options} onValueChange={v=>{if(v!=null)setRevision(v)}}>
              <SelectTrigger aria-label="下发版本"><SelectValue/></SelectTrigger>
              <SelectContent>{options.map(item=><SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
            </Select>}
          </div>
          <div className="deployment-summary mt-3" role="status">
            {progress.verified?<ProgressSummary progress={progress}/>:<span>{unavailable?'网络状态不可用，等待刷新。':'正在核对目标版本…'}</span>}
          </div>
          {progress.verified && network.revision>delivery.revision &&
            <p className="hint">网络已更新至 v{network.revision}，下方仍按本次节点目标版本核对。</p>}
        </section>
        <section>
          {progress.rows.map(({node,target,state})=><div key={target.id} className="deployment-member">
            <div className="min-w-0 wrap-anywhere">
              {node?<Button variant="link" className="member-link" aria-label={'查看节点 '+node.name}
                onClick={()=>{close();links.showDetail(node.id)}}>{node.name}<ArrowUpRight/></Button>:
                <strong>{state==='missing'?'节点已移除':'节点待确认'}</strong>}
              {target.revision!=null && <small className="micro">目标 v{target.revision}
                {node && progress.verified && <> · 当前 v{node.revision} · 回读 {node.applied_revision==null?'—':'v'+node.applied_revision}</>}
              </small>}
            </div>
            <span className={state==='failed'?'red':state==='applied'?'green':state==='pending'?'blue':'muted'}>
              {deliveryStates[state]}
            </span>
            {state==='failed' && node?.error && <p className="red wrap-anywhere">{node.error}</p>}
          </div>)}
        </section>
      </ScrollPanel>
      <SheetFooter>
        <Button variant="ghost" onClick={close}>关闭详情</Button>
        {!versions && <Button variant="secondary" onClick={()=>{close();links.go('activity',network.id,'versions','v'+delivery.revision)}}>查看配置版本</Button>}
      </SheetFooter>
    </SheetContent>
  </Sheet>
}
