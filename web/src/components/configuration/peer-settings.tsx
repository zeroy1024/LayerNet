import {useId, useState} from 'react'
import {ChevronRight, CircleAlert, Plus, Trash2} from 'lucide-react'
import {rowProblem,type Members,type PeerRow} from '@/lib/policy/peers'
import {
  Alert, Button, FieldSet, Input, AlertDescription, Collapsible, CollapsibleContent, CollapsibleTrigger,
  Combobox, ComboboxTrigger, ComboboxValue, ComboboxContent, ComboboxInput, ComboboxEmpty, ComboboxList, ComboboxItem,
  Tooltip, TooltipTrigger, TooltipContent, HelpTip,
} from '@/components/ui'
import {nodeChoices, nodeLabel} from '@/components/resource-fields'

type PeerProps = {
  focus?:string
  nodes:Members; rows:PeerRow[]; change:(rows:PeerRow[])=>void; error:string; busy?:boolean
}

// The draft stays in the enclosing form when the optional fields are collapsed.
// A bad imported row must remain discoverable even if the operator closes them.
export function PeerSettings(props:PeerProps) {
  const {rows,busy,error} = props
  const issue = error
  const [open,setOpen] = useState(!!issue || !!props.focus?.startsWith('peer-'))
  return <div className="ln-peer-settings">
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger type="button" disabled={busy} aria-label="高级设置">
        高级设置<ChevronRight size="var(--icon-sm)"/>
        {!open && <small className={issue?'notice':'subtle'}>手动对端（Peers）{rows.length>0 && ' · '+rows.length}</small>}
      </CollapsibleTrigger>
      <CollapsibleContent><PeerEditor {...props}/></CollapsibleContent>
    </Collapsible>
    {!open && issue && <p role="alert" className="notice">{issue}</p>}
  </div>
}

export function PeerEditor({nodes,rows,change,error,busy=false,focus}:PeerProps) {
  const id = useId()
  const problem = error ? rowProblem(rows,nodes) : undefined
  const invalid = problem?.message===error ? problem : undefined
  const description = (bad:boolean)=>id+'-help'+(bad ? ' '+id+'-error' : '')
  const update=(i:number,row:PeerRow)=>change(rows.map((r,index)=>index===i?row:r))
  const owners = [{id:'',name:'外部节点',ip:''},...nodes]
  return <FieldSet className="ln-peer-editor" disabled={busy} aria-labelledby={id+'-title'} aria-describedby={description(!!error)}>
    <div className="split-line">
      <div className="help-caption"><h3 id={id+'-title'}>手动对端（Peers） <small>{rows.length} / 32</small></h3>
        <HelpTip label="手动对端（Peers）" descriptionId={id+'-help'}>指定节点主动连接的 EasyTier 对端。使用 Gateway 时通常可留空。关联节点不会收到自己的地址，外部节点地址会下发给全部节点。</HelpTip>
      </div>
      <Button type="button" variant="link" disabled={busy || rows.length>=32} onClick={()=>change([...rows,{url:'',owner:'',publicKey:''}])}>
        <Plus/>添加对端
      </Button>
    </div>
    {rows.map((row,i)=>{
      const unknown = row.owner && !nodes.some(n=>n.id===row.owner)
      const options = unknown ? [...owners,{id:row.owner,name:'原关联节点不存在',ip:''}] : owners
      const badUrl = invalid?.index===i && invalid.field==='url'
      const badOwner = invalid?.index===i && invalid.field==='owner'
      return <div className="ln-peer-row" key={i} data-result={focus==='peer-'+i || undefined}>
        <div className="ln-peer-inputs">
          <Input required type="url" maxLength={260} spellCheck={false} autoComplete="off" aria-label={'对端地址 '+(i+1)}
            aria-invalid={badUrl} aria-describedby={description(badUrl)}
            value={row.url} placeholder="tcp://host:11010" onChange={e=>update(i,{...row,url:e.target.value})}/>
          <Combobox {...nodeChoices(options,row.owner)} disabled={busy} onValueChange={item=>{
            if (!busy && item && item.id!==row.owner && owners.some(n=>n.id===item.id)) update(i,{...row,owner:item.id})
          }}>
            <ComboboxTrigger render={<Button variant="outline"/>} aria-label={'关联节点 '+(i+1)}
              aria-invalid={badOwner} aria-describedby={description(badOwner)}>
              <span className="min-w-0 truncate"><ComboboxValue/></span>
            </ComboboxTrigger>
            <ComboboxContent>
              <ComboboxInput showTrigger={false} aria-label={'搜索关联节点 '+(i+1)} placeholder="搜索名称或虚拟 IP"/>
              <ComboboxEmpty>没有匹配的节点</ComboboxEmpty>
              <ComboboxList>{(n:Members[number])=>
                <ComboboxItem value={n} key={n.id} disabled={!!unknown && n.id===row.owner}>
                  <span className="min-w-0 wrap-anywhere">{nodeLabel(n)}</span>
                </ComboboxItem>}
              </ComboboxList>
            </ComboboxContent>
          </Combobox>
          <Input className="col-span-full" maxLength={44} autoComplete="off"
            aria-label={'对端公钥 '+(i+1)} placeholder="对端公钥（可选，仅填写公钥）" spellCheck={false}
            aria-invalid={invalid?.index===i && invalid.field==='key'} value={row.publicKey??''}
            onChange={e=>update(i,{...row,publicKey:e.target.value})}/>
        </div>
        <Tooltip disabled={busy}>
          <TooltipTrigger render={<Button type="button" variant="destructive" size="icon" disabled={busy}
            aria-label={'移除对端 '+(i+1)} onClick={()=>change(rows.filter((_,index)=>i!==index))}/>}>
            <Trash2/>
          </TooltipTrigger>
          <TooltipContent>移除对端</TooltipContent>
        </Tooltip>
      </div>
    })}
    {error && <Alert id={id+'-error'} variant="destructive"><CircleAlert/><AlertDescription>
      {invalid && '第 '+(invalid.index+1)+' 行 · '}{error}
    </AlertDescription></Alert>}
  </FieldSet>
}
