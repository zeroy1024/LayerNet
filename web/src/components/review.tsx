import type {ReactNode} from 'react'
import {TriangleAlert} from 'lucide-react'
import type {Network} from '../api'
import type {Preview} from '../policy'
import {HelpTip} from '@/components/ui'
import './review.css'

export type ReviewFact = [label:string, value:ReactNode, previous?:ReactNode]

export function ReviewFields({facts}:{facts?:ReviewFact[]}) {
  if (!facts?.length) return null
  return <dl className="review-fields">
    {facts.map(([label,value,previous])=>{
      if (value==null) return null
      const changed = previous!=null && previous!==value
      return <div key={label}>
        <dt>{label}</dt>
        <dd>{changed && <span className="sub">{previous} → </span>}
          {changed ? <strong>{value}</strong> : value}</dd>
      </div>
    })}
  </dl>
}

export function ReviewChanges({changes,title='本次变更'}:{changes:string[];title?:string}) {
  if (!changes.length) return null
  return <section className="review-changes">
    <div className="heading"><h3>{title}</h3><small>{changes.length} 项</small></div>
    <ul>{changes.map((text,i)=><li key={i}>{text}</li>)}</ul>
  </section>
}

export function ReviewWarnings({warnings}:{warnings:string[]}) {
  if (!warnings.length) return null
  return <div className="review-warnings">
    <TriangleAlert aria-hidden/>
    <div>{warnings.map((text,i)=><p key={i}>{text}</p>)}</div>
  </div>
}

export function AffectedNodes({network,ids,impacts}:{network:Network;ids:string[];impacts?:Preview['impacts']}) {
  const patch=ids.filter(id=>impacts?.[id]==='patch').length
  const rebuild=ids.filter(id=>impacts?.[id]==='rebuild').length
  const retained=network.nodes.filter(n=>impacts?.[n.id]==='unchanged')
  const nodes=new Map(network.nodes.map(n=>[n.id,n]))
  return <section className="review-impact">
    <div className="heading">
      <div className="help-caption"><h3>运行配置变化</h3>
        {ids.length>0 && <HelpTip label="运行配置变化">按当前与目标配置估算。下发时会再次核对客户端实际配置。</HelpTip>}
      </div>
      <small>{ids.length} / {network.nodes.length} 个节点受影响</small>
    </div>
    {patch>0 && rebuild>0 && <p className="review-counts">
      {[patch && '热更新 '+patch+' 台',rebuild && '重建实例 '+rebuild+' 台'].filter(Boolean).join(' · ')}
    </p>}
    {ids.length ? <dl className="affected-nodes">{ids.map(id=>{
      const node=nodes.get(id)
      const impact=impacts?.[id]
      const operation=impact==='rebuild'?'重建网络实例':impact==='patch'?'热更新':impact==='unchanged'?'无需更新':'同步配置'
      return <div key={id}>
        <dt>{node?.name??'已移除的节点'} <small>{node?.ip}</small></dt>
        <dd className={node?.online && !node.observing ? (impact==='rebuild'?'notice':'green'):'muted'}>
          {!node?'无法同步':node.revoked?'已撤销授权，停止下发':node.observing?'待接管，暂不下发':node.state==='waiting'?'接入后创建实例':
            <>{!node.online && <small className="block">等待上线</small>}{operation}</>}
        </dd>
      </div>
    })}</dl> : <p className="hint">运行配置保持不变。</p>}
    {!!retained.length && <div className="review-retained">
      <strong>无需更新 · {retained.length} 个节点</strong>
      <p>{retained.map(n=>n.name).join('、')}</p>
    </div>}
  </section>
}
