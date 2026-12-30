import type {NetworkNode} from '@/api'
import {useOverlay} from '@/hooks/use-overlay'
import {Button,Dialog,DialogContent,DialogDescription,DialogFooter,DialogHeader,DialogTitle,ScrollPanel} from '@/components/ui'

export function SelectedNodes({nodes,visible,close:done,restrict}:{
  nodes:NetworkNode[]
  visible:NetworkNode[]
  close:()=>void
  restrict:(ids:string[])=>void
}) {
  const {rootProps,close}=useOverlay(done)
  const ids=new Set(visible.map(n=>n.id))
  const matching=nodes.filter(n=>ids.has(n.id))
  const hidden=nodes.filter(n=>!ids.has(n.id))
  return <Dialog {...rootProps}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>已选节点（{nodes.length} 台）</DialogTitle>
        <DialogDescription>当前可见 {matching.length} 台 · 筛选范围外 {hidden.length} 台</DialogDescription>
      </DialogHeader>
      <ScrollPanel className="body-fields">
        {nodes.map(n=><div key={n.id} className="split-line wrap">
          <span className="wrap-anywhere">{n.name} <small className="mono muted">{n.ip}</small></span>
          {!ids.has(n.id) && <span className="notice">筛选范围外</span>}
        </div>)}
      </ScrollPanel>
      <DialogFooter>
        <Button variant="ghost" onClick={close}>返回</Button>
        {!!matching.length && !!hidden.length && <Button onClick={()=>{
          restrict(matching.map(n=>n.id))
          close()
        }}>仅保留当前结果</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
