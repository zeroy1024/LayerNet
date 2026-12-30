import {useState} from 'react'
import {Settings2} from 'lucide-react'
import {Button} from '@/components/ui'
import {ForwardingOptions} from './forwarding-options'
import type {Scope} from '@/components/policy-scope'
import {ReceiveEditor} from './route-receive'
import {ExitNodes} from './exit-nodes'
import {ExitPolicyEditor} from './exit-policy'
import '@/components/resources.css'
import {ForwardingList, type ListProps} from './forwarding-list'

export function Forwarding({section,openSection,...list}:ListProps & {
  section:string; openSection:(section:string)=>void
}) {
  const {scope,kind}=list
  if (kind==='services') return section==='socks5'
    ? <ForwardingOptions scope={scope} section={section}/>
    : <ForwardingList {...list}/>

  const exit=section==='exit' || section==='consumers'
  const linked=section==='receive' || section==='consumers'
  const settings=<PolicyActions scope={scope} exit={exit} linked={linked}
    closeLink={()=>openSection(exit?'exit':'')}/>
  return exit ? <ExitNodes scope={linked?{...scope,focus:undefined}:scope} settings={settings}/> :
    <ForwardingList {...list} settings={settings}/>
}

function PolicyActions({scope,exit,linked,closeLink}:{
  scope:Scope;exit:boolean;linked:boolean;closeLink:()=>void
}) {
  const [target,setTarget]=useState(linked ? scope.focus ?? 'defaults' : undefined)
  const node=scope.network.nodes.find(n=>n.id===target)
  const Editor=exit ? ExitPolicyEditor : ReceiveEditor
  const close=()=>{setTarget(undefined);if (linked) closeLink()}
  return <>
    <Button variant="secondary" onClick={()=>setTarget('defaults')}><Settings2/>策略设置</Button>
    {target && (target==='defaults' || node ?
      <Editor scope={scope} node={node} onTarget={setTarget} onClose={close}/> :
      <p role="alert" className="notice">找不到指定节点。<Button variant="link" onClick={close}>返回</Button></p>)}
  </>
}
