import {lazy,type ComponentType} from 'react'
import {CircleAlert} from 'lucide-react'
import {useOverlay} from '@/hooks/use-overlay'
import {
  Alert,AlertDescription,Button,Dialog,DialogContent,DialogDescription,DialogFooter,DialogHeader,DialogTitle,
} from '@/components/ui'

function PanelFailure({dismiss}:{dismiss:()=>void}) {
  const overlay=useOverlay(dismiss)
  return <Dialog {...overlay.rootProps}>
    <DialogContent showCloseButton={false}>
      <DialogHeader>
        <DialogTitle>无法加载操作面板。</DialogTitle>
        <DialogDescription>请检查网络连接，重新加载页面后再试。</DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={overlay.close}>关闭</Button>
        <Reload/>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

function Reload(){
  return <Button type="button" variant="link" onClick={()=>window.location.reload()}>重新加载页面</Button>
}

function PageFailure() {
  return <Alert variant="destructive"><CircleAlert/><AlertDescription>
    <span>无法加载页面资源。</span><Reload/>
  </AlertDescription></Alert>
}

// Limit the recovery UI to a failed import. Render and request failures keep
// their own error handling. A new document can resolve stale, hashed assets.
// Only the user may initiate a reload, as another editor may have a draft.
export function deferred<Props extends object>(
  load:()=>Promise<ComponentType<Props>>,
  dismiss?:(props:Props)=>void,
) {
  return lazy<ComponentType<Props>>(async()=>{
    try {
      return {default:await load()}
    } catch {
      return {default:(props:Props)=>dismiss ? <PanelFailure dismiss={()=>dismiss(props)}/> : <PageFailure/>}
    }
  })
}
