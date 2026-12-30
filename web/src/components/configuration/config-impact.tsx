import {CircleAlert} from 'lucide-react'
import {message,type Network} from '@/api'
import type {useConfigPreview} from '@/hooks/use-config-preview'
import {AffectedNodes,ReviewWarnings} from '@/components/review'
import {Alert,AlertDescription,Button} from '@/components/ui'

export function ConfigImpact({network,preview,blocked,mtuChanged}:{
  network:Network
  preview:ReturnType<typeof useConfigPreview>
  blocked:boolean
  mtuChanged:boolean
}) {
  const {query:review,checking}=preview
  if (checking) return <p role="status" className="muted">{review.isPaused ? '网络连接中断，正在等待恢复…' : '正在检查配置和受影响的节点…'}</p>
  if (review.error) return <Alert variant="destructive"><CircleAlert/><AlertDescription>
    {message(review.error)} <Button type="button" variant="link" disabled={blocked} onClick={()=>void review.refetch()}>重新检查</Button>
  </AlertDescription></Alert>
  return review.data && <section className="config-section">
    <ReviewWarnings warnings={review.data.warnings}/>
    <AffectedNodes network={network} ids={review.data.affected} impacts={review.data.impacts}/>
    {mtuChanged && <p className="hint">{network.nodes.filter(n=>n.mtu_override!==null).length} 个节点保留独立 MTU。新节点将继承更新后的默认值。</p>}
  </section>
}
