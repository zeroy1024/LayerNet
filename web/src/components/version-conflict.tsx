import {CircleAlert} from 'lucide-react'
import type {NetworkNode} from '@/api'
import {Alert,AlertDescription} from '@/components/ui'

export function VersionConflict({base,current,original,node,error,id,action}:{
  base:number;current:number;original?:NetworkNode;node?:NetworkNode
  error?:string;id?:string;action:string
}) {
  const replaced=original && original.instance_id!==node?.instance_id
  return <Alert variant="destructive" id={id}>
    <CircleAlert/>
    <AlertDescription className="grid min-w-0 gap-1">
      <strong>{original?'此配置已被更新':'网络版本已更新'}</strong>
      {base!==current && <span>网络版本 v{base} → v{current}</span>}
      {original && node && original.revision!==node.revision &&
        <span>节点版本 v{original.revision} → v{node.revision}</span>}
      {replaced && <span>节点实例已变更。</span>}
      {error && <span className="wrap-anywhere">上次提交 · {error}</span>}
      <span>{action}</span>
    </AlertDescription>
  </Alert>
}
