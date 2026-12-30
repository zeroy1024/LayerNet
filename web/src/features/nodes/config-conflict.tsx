import {useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {message,type Network,type NetworkNode} from '@/api'
import {ReviewChanges} from '@/components/review'
import {VersionConflict} from '@/components/version-conflict'
import {DiscardPrompt} from '@/components/draft-guard'
import {Button,ScrollPanel,SheetDescription,SheetFooter,SheetHeader,SheetTitle} from '@/components/ui'
import {policyOptions} from '@/queries/policy'
import {advancedOptions,advancedText,flagText,options} from '@/lib/engine/index'

type Subject={network:Network;node?:NetworkNode}

// Look up only the current policy, with no write path and no copy into the
// previous draft. The user must explicitly discard before editing a fresh base.
export function ConfigConflict({base,network,node,changes,error,close,restart,unavailable,retry}:Subject & {
  base:Subject;changes:string[];error:string;close:()=>void;restart:()=>void
  unavailable?:string;retry?:()=>void
}) {
  const [latest,setLatest]=useState(false)
  const [intent,setIntent]=useState<'close'|'restart'>()
  const query=useQuery({...policyOptions(network),enabled:latest&&!unavailable,refetchOnWindowFocus:false})
  const current=latest && !unavailable && query.isSuccess && !query.isFetching ? query.data:undefined
  const values=node?current?.overrides[node.id]:current?.defaults
  function request(action:'close'|'restart') {
    if(changes.length)setIntent(action)
    else if(action==='close')close()
    else restart()
  }
  return <>
    <SheetHeader>
      <SheetTitle>配置版本冲突</SheetTitle>
      <SheetDescription>{base.node?.name??base.network.name}</SheetDescription>
    </SheetHeader>
    <ScrollPanel className="body-fields">
      <VersionConflict base={base.network.revision} current={network.revision} original={base.node} node={node}
        error={error} action={changes.length?'旧草稿已保留，无法提交到新版本。':'请重新载入后编辑。'}/>
      <ReviewChanges changes={changes} title="我的修改"/>
      {unavailable?<p role="status" className="notice">{unavailable}
        {retry && <Button variant="link" onClick={retry}>重试</Button>}
      </p>:latest && <section>
        <h3>最新配置 · v{network.revision}</h3>
        {query.error?<p role="alert" className="notice">{message(query.error)}
          <Button variant="link" disabled={query.isFetching} onClick={()=>void query.refetch()}>重试</Button>
        </p>:current?<dl className="review-fields">
          <div><dt>{node?'节点名称':'网络名称'}</dt><dd>{node?.name??network.name}</dd></div>
          <div><dt>{node?'虚拟 IPv4':'地址范围'}</dt><dd>{node?.ip??network.cidr}</dd></div>
          <div><dt>MTU</dt><dd>{node && (node.mtu_override===null?'继承 ':'独立 ')}{node?.effective_mtu??network.mtu} B</dd></div>
          {options.map(({id,name})=><div key={id}><dt>{name}</dt>
            <dd>{values?.[id]===undefined?'继承 ':''}{flagText(values?.[id]??current.defaults[id])}</dd>
          </div>)}
          {advancedOptions.map(({id,name})=>{
            const value=values?.advanced?.[id]??current.defaults.advanced?.[id]
            return value!==undefined && <div key={id}><dt>{name}</dt>
              <dd>{values?.advanced?.[id]===undefined?'继承 ':''}{advancedText(id,value)}</dd>
            </div>
          })}
        </dl>:<p role="status" className="hint">{query.isPaused?'等待网络恢复…':'正在读取最新配置…'}</p>}
      </section>}
    </ScrollPanel>
    <SheetFooter>
      <Button variant="ghost" onClick={()=>request('close')}>关闭</Button>
      {latest?<Button disabled={!current} onClick={()=>request('restart')}>基于最新配置编辑</Button>:
        <Button disabled={!!unavailable} onClick={()=>setLatest(true)}>查看最新配置</Button>}
    </SheetFooter>
    {intent && <DiscardPrompt cancel={()=>setIntent(undefined)} discard={()=>{
      if(intent==='close')close()
      else if(current)restart()
      else setIntent(undefined)
    }} description={intent==='restart'?'载入最新版本后，原草稿将被丢弃。':undefined}/>}
  </>
}
