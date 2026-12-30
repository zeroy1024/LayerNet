import {createContext,useEffect,useState,type ComponentType,type ReactNode} from 'react'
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

const Loading=createContext<ReactNode>(null)

export function LoadingBoundary({fallback,children}:{fallback:ReactNode;children:ReactNode}) {
  return <Loading value={fallback}>{children}</Loading>
}

// Limit the recovery UI to a failed import. Render and request failures keep
// their own error handling. A new document can resolve stale, hashed assets.
// Only the user may initiate a reload, as another editor may have a draft.
export function deferred<Props extends object>(
  load:()=>Promise<ComponentType<Props>>,
  dismiss?:(props:Props)=>void,
) {
  type View=ComponentType<Props>
  let loaded:View|undefined
  let pending:Promise<View>|undefined
  function Failure(props:Props) {
    return dismiss ? <PanelFailure dismiss={()=>dismiss(props)}/> : <PageFailure/>
  }

  // Wait for the module without an extra Suspense reveal delay on the first
  // navigation. Cache code only. Props and drafts belong to mounted views.
  return function Deferred(props:Props) {
    const [Component,setComponent]=useState(()=>loaded)
    useEffect(()=>{
      if (Component) return
      let active=true
      pending ??= load().catch(()=>Failure)
      void pending.then(view=>{
        loaded=view
        if(active)setComponent(()=>view)
      })
      return ()=>{active=false}
    },[Component])
    if(Component)return <Component {...props}/>
    return <Loading.Consumer>{fallback=>fallback}</Loading.Consumer>
  }
}
