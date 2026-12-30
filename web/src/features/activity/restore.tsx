import {VersionConflict} from '@/components/version-conflict'
import {deployment,type Deployment} from '@/lib/policy/deployment'
import {useSubmission} from '@/hooks/use-submission'
import {useState, useRef} from 'react'
import {useOverlay} from '@/hooks/use-overlay'
import {useQuery} from '@tanstack/react-query'
import {CircleAlert, RotateCcw} from 'lucide-react'
import {message, type Network} from '@/api'
import {historyApi} from '@/api/history'
import {diffOptions} from '@/queries/networks'
import {
  Alert, Button, Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription, SheetFooter,
  AlertDescription, ScrollPanel,
} from '@/components/ui'
import {Compare} from './compare'

export function Restore({network,rev,onClosed}:{network:Network;rev:number;onClosed:(restored:boolean,delivery?:Deployment)=>void}){
  const {pending:saving,error,setError,begin,fail}=useSubmission<'restore'>()
  const [base]=useState(network.revision)
  const restored=useRef<{delivery?:Deployment}|null>(null)
  const {rootProps,close}=useOverlay(()=>onClosed(!!restored.current,restored.current?.delivery),saving)
  const comparison=useQuery(diffOptions(network,rev,base))
  const {data,error:loadError}=comparison
  const stale=network.revision!==base || (!!data && data.revision!==base)
  // React Query can return cached data and a refetch error at the same time.
  const allowed=rootProps.open && comparison.isSuccess && comparison.fetchStatus==='idle'
    && !saving && !stale && !error && rev<base && data?.blocked===null && !!data.preview
    && JSON.stringify(data.snapshot)!==JSON.stringify(data.current)
  async function restore(){
    if(!allowed||!data||!begin('restore'))return
    try{
      const saved=await historyApi.restore(network,rev,data.revision)
      restored.current={delivery:deployment(network,saved?.affected??data.preview?.affected)}
      close()
    }catch(e){
      fail(e)
    }
  }
  return <Sheet {...rootProps}>
    <SheetContent showCloseButton={!saving}>
      <SheetHeader>
        <SheetTitle>{'配置版本 v'+rev}</SheetTitle>
        <SheetDescription className="sr-only">预览目标配置和受影响节点</SheetDescription>
      </SheetHeader>
      <ScrollPanel className="body-fields">
        {comparison.isFetching && <p role="status">正在读取版本…</p>}
        {!saving && stale && <VersionConflict base={base} current={network.revision!==base?network.revision:data?.revision??base}
          error={error || (loadError?message(loadError):undefined)} action="请关闭后重新比较。"/>}
        {data&&!loadError&&<Compare data={data} rev={rev} network={network}/>}
        {!stale&&(error||loadError)&&<Alert variant="destructive"><CircleAlert/><AlertDescription>
          {error||message(loadError)}
          {!stale&&<Button variant="link" disabled={comparison.isFetching} onClick={()=>{
            setError('')
            void comparison.refetch()
          }}>重新比较</Button>}
        </AlertDescription></Alert>}
      </ScrollPanel>
      <SheetFooter>
        <Button variant="ghost" onClick={close} disabled={saving}>取消</Button>
        {rev<base&&<Button variant="destructive" disabled={!allowed} onClick={restore}>
          <RotateCcw/>{saving?'正在恢复…':'确认恢复'}
        </Button>}
      </SheetFooter>
    </SheetContent>
  </Sheet>
}
