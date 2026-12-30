import {useMemo} from 'react'
import {ArrowUpRight,ChevronLeft,ChevronRight,Search,X} from 'lucide-react'
import type {Network} from '@/api'
import {ChooseNode} from '@/components/resource-fields'
import {
  Button,Checkbox,Label,InputGroup,InputGroupAddon,InputGroupButton,InputGroupInput,
  Select,SelectTrigger,SelectValue,SelectContent,SelectItem,
  Table,TableHeader,TableHead,TableBody,TableRow,TableCell,
} from '@/components/ui'
import {useListState} from '@/hooks/use-list-history'
import {targetRows,type TargetOrder} from '@/lib/connectivity'
import {qualityLabel} from '@/lib/link-quality'
import {millis,percent,routeLabel} from '@/lib/link-format'
import type {Reading} from './readings'

const orders:Record<TargetOrder,string>={
  nodes:'节点顺序', minLatency:'延迟从高到低', maxLoss:'丢包从高到低',
}
const pageSize=16

export function TargetList({network,readings,inspect}:{
  network:Network;readings:Reading;inspect:(from:string,to:string)=>void
}) {
  const {nodes}=network
  const [filters,set]=useListState('targets',{
    source:(nodes.find(n=>readings.has(n.id))??nodes[0]).id,query:'',order:'nodes',lossOnly:false,page:0,
  })
  const {source,query,order,lossOnly}=filters
  const update=(patch:Partial<typeof filters>)=>set(prev=>({...prev,page:0,...patch}))
  const from=nodes.find(n=>n.id===source)
  const sample=readings.get(source)
  const rows=useMemo(()=>from?targetRows(nodes,readings,source,query,order,lossOnly):[],
    [nodes,readings,from,source,query,order,lossOnly])
  const pages=Math.ceil(rows.length/pageSize)
  const page=Math.max(0,Math.min(filters.page,pages-1))
  const start=page*pageSize
  return <>
    <div className="ln-target-tools">
      <ChooseNode network={network} label="来源节点" value={source} change={source=>update({source})}
        invalidMessage="来源节点已移除，请重新选择。"/>
      <InputGroup className="resource-search">
        <InputGroupAddon align="inline-start"><Search aria-hidden/></InputGroupAddon>
        <InputGroupInput aria-label="搜索目标节点" placeholder="目标名称或虚拟 IP"
          value={query} onChange={e=>update({query:e.target.value})}/>
        {query && <InputGroupAddon align="inline-end"><InputGroupButton size="icon-sm"
          aria-label="清除搜索" onClick={()=>update({query:''})}><X/></InputGroupButton></InputGroupAddon>}
      </InputGroup>
      <Select value={order} items={orders} onValueChange={value=>{if(value)update({order:value})}}>
        <SelectTrigger aria-label="链路排序"><SelectValue/></SelectTrigger>
        <SelectContent>{Object.entries(orders).map(([id,name])=>
          <SelectItem key={id} value={id}>{name}</SelectItem>)}</SelectContent>
      </Select>
      <Label><Checkbox checked={lossOnly} onCheckedChange={value=>update({lossOnly:value})}/>仅看丢包超限</Label>
    </div>
    {from && <>
      <div className="ln-target-count split-line">
        <p className="hint" role="status">
          {from.online?sample?'上报于 '+new Date(sample.updated_at*1000).toLocaleTimeString('zh-CN',{hour12:false}):'来源节点暂无上报':'来源节点离线'}<span className="ln-target-separator"> · </span><span>{rows.length} 个目标</span>
        </p>
        {pages>1 && <div className="flex items-center gap-2 shrink-0">
          <Button variant="outline" size="icon" aria-label="上一页" disabled={page===0} onClick={()=>update({page:page-1})}><ChevronLeft/></Button>
          <span className="sub">{page+1} / {pages}</span>
          <Button variant="outline" size="icon" aria-label="下一页" disabled={page+1>=pages} onClick={()=>update({page:page+1})}><ChevronRight/></Button>
        </div>}
      </div>
      {!rows.length?<div className="notice-row" role="status">
        {nodes.length<2?'尚无其他节点。':query.trim()?'没有匹配的目标节点。':!sample?'缺少上报，无法判断丢包。':'当前来源未发现丢包超限。'}
        {(query || lossOnly) && <Button variant="link" onClick={()=>update({query:'',lossOnly:false})}>清除筛选</Button>}
      </div>:<div className="table-wrap"><Table className="ln-targets" aria-label="单节点链路">
        <TableHeader><TableRow>
          <TableHead>目标节点</TableHead><TableHead>质量</TableHead><TableHead>选路</TableHead><TableHead>直连通道</TableHead>
          <TableHead>最低延迟</TableHead><TableHead>最高丢包率</TableHead>
        </TableRow></TableHeader>
        <TableBody>{rows.slice(start,start+pageSize).map(({target,route,count,protocols,minLatency,maxLoss,degraded,quality})=>
          <TableRow key={target.id}>
            <TableCell data-label="目标节点" data-kind="title">
              <div className="ln-target-name"><Button variant="link" className="row-label" aria-label={'查看 '+from.name+' 到 '+target.name+' 的路径'}
                onClick={()=>inspect(source,target.id)}><strong>{target.name}</strong><ArrowUpRight/></Button>
              <small className="micro mono">{target.ip}</small></div>
            </TableCell>
            <TableCell data-label="质量"><span data-quality={quality?.state}>{qualityLabel(quality)}</span></TableCell>
            <TableCell data-label="选路">{routeLabel(route,count)}</TableCell>
            <TableCell data-label="直连通道" className="ln-protocols">{count?count+' 条 · '+protocols.join(' / '):'未上报'}</TableCell>
            <TableCell data-label="最低延迟">{millis(minLatency)}</TableCell>
            <TableCell data-label="最高丢包率">
              <span className={degraded?'pill orange':undefined}>{percent(maxLoss)}{degraded && ' · 超限'}</span>
            </TableCell>
          </TableRow>
        )}</TableBody>
      </Table></div>}
    </>}
  </>
}
