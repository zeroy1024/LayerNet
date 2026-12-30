import {useSubmission} from '@/hooks/use-submission'
import {useState, useEffect, useRef} from 'react'
import {preventRepeat, useReviewStep} from '@/hooks/use-review-step'
import {useCredentialWarning, useOverlay} from '@/hooks/use-overlay'
import {useQueryClient} from '@tanstack/react-query'
import {CircleAlert} from 'lucide-react'
import {message} from '@/api'
import {importApi, type Imported} from '@/api/history'
import {inventoryChanged} from '@/queries/invalidation'
import {snapshotLines as lines} from '@/lib/policy/snapshot'
import {vpnBindings} from '@/lib/vpn'
import {
  Alert, Button, Checkbox, Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
  DialogFooter, Label, AlertDescription, ScrollPanel,
} from '@/components/ui'
import {ReviewWarnings} from '@/components/review'
import {SnapshotRows} from '@/components/snapshot-rows'
import type {CheckedImport, ImportSession} from './use-import-session'
import {EnrollmentList} from './enrollment-list'

export function ImportDialog({review,importSession}:{review:CheckedImport;importSession:ImportSession}){
  const {payload,preview}=review
  const {replace,setReview,chooseFile,reviewButton}=importSession
  const cache=useQueryClient()
  const [result,setResult]=useState<Imported>()
  const {pending:saving,error,setError,begin,release}=useSubmission<'import'>()
  const [saved,setSaved]=useState(false)
  // A failed import may already have created the network. This confirmation
  // remains single-use even after the submission lock is released.
  const posted=useRef(false)
  const {canConfirm,titleRef}=useReviewStep(true)
  const {rootProps,close}=useOverlay(()=>{
    if(result){
      replace()
      requestAnimationFrame(()=>chooseFile.current?.focus())
    }
    setReview(undefined)
  },saving||!!result)

  useEffect(()=>{
    if(result)titleRef.current?.focus()
  },[result,titleRef])
  useCredentialWarning(saving || (!!result?.enrollments.length && !saved))

  async function create(){
    if(!rootProps.open||posted.current||!canConfirm||result||saving||error||!begin('import'))return
    posted.current=true
    try{
      const imported=await importApi.create(payload)
      setResult(imported)
      inventoryChanged(cache)
    }catch(e){
      setError(message(e))
    }finally{release()}
  }

  // A fast validation can open this dialog under the second pointer press.
  // Require an explicit choice rather than dismissing on the backdrop.
  return <Dialog {...rootProps} disablePointerDismissal>
    <DialogContent showCloseButton={!saving&&!result} initialFocus={titleRef}
      finalFocus={result?chooseFile:reviewButton} onKeyDownCapture={preventRepeat}>
      <DialogHeader>
        <DialogTitle ref={titleRef} tabIndex={-1}>{result?'网络已创建':'确认导入网络'}</DialogTitle>
        <DialogDescription className="sr-only">{result?'分别保存接入地址':'核对名称、地址和导入警告。'}</DialogDescription>
      </DialogHeader>
      {result?<ScrollPanel className="body-fields">
        <div className="notice-row" role="status">{result.network.name} · {result.enrollments.length} 个新节点
          {result.enrollments.length>0&&'，管理地址包含长期凭据。请逐一复制并妥善保存。'}
        </div>
        {result.enrollments.length>0&&<p className="notice">原生通道加密，但客户端不验证服务端身份。启动命令含长期凭据，避免留在终端历史中。</p>}
        <EnrollmentList entries={result.enrollments}/>
        {result.enrollments.length>0&&<Label>
          <Checkbox checked={saved} onCheckedChange={setSaved}/>我已保存管理地址或稍后轮换凭据
        </Label>}
      </ScrollPanel>:<ScrollPanel className="body-fields">
        <div className="summary"><strong>{payload.name}</strong><span>{payload.cidr}</span></div>
        <dl>
          <div><dt>网络节点</dt><dd>{payload.nodes.length} 个 · 默认 MTU {payload.mtu} B</dd></div>
          {([
            ['路由',payload.policy.routes],['服务',payload.policy.services],['防火墙规则',payload.policy.firewall.rules],
            ['VPN 网络',payload.policy.vpn_networks??[]],['VPN 入口',payload.policy.vpn],['VPN 设备',vpnBindings(payload.policy).map(b=>b.client)],
          ] as const).map(([label,items])=><div key={label}>
            <dt>{label}</dt><dd>{items.length?items.filter(r=>r.enabled).length+' / '+items.length+' 启用':'无'}</dd>
          </div>)}
          <div><dt>防火墙默认策略</dt><dd>{payload.policy.firewall.default_action==='allow'?'允许':'拒绝'}</dd></div>
        </dl>
        {payload.nodes.length>0&&<p className="notice">接入地址只显示一次，创建后请逐一保存。</p>}
        <ReviewWarnings warnings={preview.warnings}/>
        {error&&<Alert variant="destructive"><CircleAlert/><AlertDescription>
          {error} 请核对网络列表后重新校验。
        </AlertDescription></Alert>}
        <section><h3>导入配置明细</h3><SnapshotRows rows={lines(payload)}/></section>
      </ScrollPanel>}
      <DialogFooter>
        {result?<Button disabled={!saved&&result.enrollments.length>0} onClick={close}>完成</Button>:<>
          <Button variant="ghost" disabled={saving} onClick={close}>返回修改</Button>
          <Button disabled={!rootProps.open||!canConfirm||saving||!!error} onClick={create}>
            {saving?'正在创建…':'确认创建独立网络'}
          </Button>
        </>}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
