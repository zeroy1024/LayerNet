import {useId, useRef, useState} from 'react'
import {ChevronLeft, ChevronRight, CircleAlert, FileUp, Search} from 'lucide-react'
import {
  Alert, AlertDescription, Button, Checkbox, Field, FieldDescription, HelpLabel, HelpTip, Input, InputGroup,
  InputGroupAddon, InputGroupInput, Label, Spinner, Textarea,
  ScrollArea,
} from '@/components/ui'
import {message, pathOf, request, type Network} from '../api'
import {derpCandidates, derpLimit, matchEndpoint, sourceError, sourceLimit, type DerpMap} from '@/lib/derp'
import type {DerpEndpoint} from '@/lib/network-options'

// Stored by the editor so returning from Publish's preview preserves the exact
// set of selected addresses and never fetches a different map automatically.
export type ImportDraft={
  source:string
  result?:ReturnType<typeof derpCandidates>
  selected:Set<string>
}

const pageSize=24

export function DerpImport({network,saved,draft,change}:{
  network:Network;saved:DerpEndpoint[];draft:ImportDraft;change:(draft:ImportDraft)=>void
}) {
  const id=useId()
  const fileInput=useRef<HTMLInputElement>(null)
  const [query,setQuery]=useState('')
  const [page,setPage]=useState(0)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const {source,result,selected}=draft
  const capacity=derpLimit-saved.length

  async function parse(file?:File) {
    if (busy) return
    setError('')
    setBusy(true)
    try {
      if (file && file.size>sourceLimit) throw Error('DERP Map 文件不能超过 1 MiB。')
      const raw=file?await file.text():source
      const problem=sourceError(raw,!!file)
      if (problem) throw Error(problem)
      const parsed=await request<DerpMap>(pathOf(network)+'/derp-map','POST',{source:raw.trim()})
      change({source:file?'':source,result:derpCandidates(saved,parsed),selected:new Set()})
      setPage(0)
      setQuery('')
    } catch (cause) {
      setError(message(cause))
    } finally {
      setBusy(false)
    }
  }

  if (!result) return <section className="note-stack">
    <Field>
      <HelpLabel htmlFor={id} label="DERP Map 来源" help="可粘贴原文、输入公网 HTTPS 地址或选择不超过 1 MiB 的 JSON 文件。只导入本次选择的地址，不会定时同步。" descriptionId={id+'-source'}/>
      <Textarea id={id} value={source} rows={4} spellCheck={false} disabled={busy} autoCapitalize="none"
        placeholder="粘贴 JSON 或公网 HTTPS 地址" aria-describedby={id+'-source '+id+'-help'}
        onChange={event=>{setError('');change({...draft,source:event.target.value})}}/>
      <FieldDescription id={id+'-help'}>请核对来源及中继服务器的 TLS 证书。</FieldDescription>
    </Field>
    <div className="split-line">
      <Input type="file" hidden ref={fileInput} disabled={busy} aria-label="DERP Map 文件" accept="application/json,.json"
        onChange={event=>{
          const file=event.target.files?.[0]
          event.target.value=''
          if (file) void parse(file)
        }}/>
      <Button type="button" variant="secondary" disabled={busy} onClick={()=>fileInput.current?.click()}>
        <FileUp/>选择 JSON 文件
      </Button>
      <Button type="button" disabled={busy || !source.trim()} onClick={()=>void parse()}>
        {busy?<><Spinner/>解析中</>:'解析地图'}
      </Button>
    </div>
    {error && <Alert variant="destructive"><CircleAlert/><AlertDescription>{error}</AlertDescription></Alert>}
  </section>

  const {candidates,duplicates,skipped}=result
  const filtered=candidates.filter(item=>matchEndpoint(item,query))
  const visible=filtered.slice(page*pageSize,(page+1)*pageSize)
  const all=filtered.every(item=>selected.has(item.url))
  const count=filtered.filter(item=>selected.has(item.url)).length
  function select(items:DerpEndpoint[],checked:boolean) {
    const next=new Set(selected)
    for (const item of items) {
      if (!checked) next.delete(item.url)
      else if (next.size<capacity) next.add(item.url)
    }
    change({...draft,selected:next})
  }
  return <section className="derp-import">
    <div className="split-line">
      <div className="help-caption"><h3>选择中继地址</h3>
        <HelpTip label="选择中继地址">客户端会连接每个启用的地址，建议只选择需要的地区。</HelpTip>
      </div>
      <Button type="button" variant="link" onClick={()=>change({source,selected:new Set()})}>更换来源</Button>
    </div>
    <p role="status" className="hint">可添加 {candidates.length} 个 · 重复 {duplicates} 个 · 地图跳过 {skipped} 个</p>
    {!candidates.length ? <p className="notice">没有可新增的中继地址，原有地址和开关保持不变。</p> : <>
      <InputGroup>
        <InputGroupAddon align="inline-start"><Search/></InputGroupAddon>
        <InputGroupInput aria-label="筛选地图" placeholder="搜索地区或地址" value={query}
          onChange={event=>{setPage(0);setQuery(event.target.value)}}/>
      </InputGroup>
      <div className="split-line">
        <Label>
          <Checkbox aria-label="选择筛选结果" checked={!!filtered.length && all}
            indeterminate={count>0 && !all} disabled={!filtered.length || (!count && selected.size>=capacity)}
            onCheckedChange={checked=>select(filtered,checked && selected.size<capacity)}/>
          {query.trim()?'选择筛选结果':'全选'}（{filtered.length}）
        </Label>
        <Button type="button" variant="link" disabled={!selected.size} onClick={()=>change({...draft,selected:new Set()})}>清空选择</Button>
      </div>
      <p className="hint" role="status">已选 {selected.size} 个 · 还可选择 {capacity-selected.size} 个{filtered.length-count>capacity-selected.size?'，批量选择将按顺序取满剩余名额。':''}</p>
      {!visible.length?<p className="hint">没有匹配的地区或地址。</p>:<ScrollArea className="derp-candidates">
        {visible.map(item=><Label key={item.url}>
          <Checkbox checked={selected.has(item.url)} aria-label={'选择 '+item.url}
            disabled={!selected.has(item.url) && selected.size>=capacity} onCheckedChange={checked=>select([item],checked)}/>
          <span>{item.region??'未指定地区'}<span className="micro mono">{item.url}</span></span>
        </Label>)}
      </ScrollArea>}
      {filtered.length>pageSize && <div className="split-line">
        <Button type="button" variant="outline" disabled={page===0} onClick={()=>setPage(page-1)}><ChevronLeft/>上一页</Button>
        <span className="sub">{page+1} / {Math.ceil(filtered.length/pageSize)}</span>
        <Button type="button" variant="outline" disabled={(page+1)*pageSize>=filtered.length} onClick={()=>setPage(page+1)}>下一页<ChevronRight/></Button>
      </div>}
    </>}
  </section>
}
