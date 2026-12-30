import {useEffect,useMemo,useState} from 'react'
import {List,Search} from 'lucide-react'
import {groups} from '@/lib/engine/fields'
import {settingsSections, type SettingsSection} from '@/lib/navigation'
import {nodeCustomNames} from '@/lib/node-info'
import {TableAction} from '@/components/table-action'
import type {Scope} from '@/components/policy-scope'
import {
  Button, Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList, ComboboxTrigger,
  Sheet, SheetHeader, SheetTitle, SheetDescription, SheetContent, ScrollPanel,
  Table, TableHeader, TableHead, TableBody, TableRow, TableCell,
} from '@/components/ui'

type Target={section:SettingsSection;id:string;name:string;group:string}
const targets:Target[]=[
  {section:'general',id:'name',name:'网络名称',group:'基础信息'},
  {section:'general',id:'cidr',name:'IPv4 地址范围',group:'IPv4 地址'},
  {section:'general',id:'pool',name:'地址分配与地址池',group:'IPv4 地址'},
  {section:'general',id:'usage',name:'地址占用',group:'IPv4 地址'},
  {section:'general',id:'mtu',name:'默认 MTU',group:'虚拟网卡'},
  {section:'mesh',id:'peers',name:'Gateway、手动对端与公钥',group:'组网入口'},
  {section:'mesh',id:'listen_port',name:'组网监听端口',group:'监听与端口'},
  {section:'mesh',id:'derp',name:'DERP 中继地址与下发范围',group:'中继'},
  {section:'dns',id:'domain',name:'默认域名',group:'默认设置'},
  {section:'dns',id:'zones',name:'自定义区域与解析记录',group:'DNS'},
  {section:'security',id:'identity',name:'节点接入身份与凭证',group:'安全模式'},
  ...groups.flatMap(({section,name:group,flags,items})=>[...flags,...items].map(({id,name})=>({section,group,id,name}))),
]
const entries=settingsSections.flatMap(({section,title})=>targets.filter(t=>t.section===section)
  .map(t=>({...t,hint:title+' · '+t.group})))

function locate(id:string) {
  const field=document.querySelector<HTMLElement>('main [data-setting="'+CSS.escape(id)+'"]')
  if (!field) return
  field.tabIndex=-1
  field.focus({preventScroll:true})
  field.scrollIntoView({block:'center'})
}

export function SettingsTools({scope,section,visit,configure}:{
  scope:Scope;section:string;visit:(section:string,id:string)=>void;configure:(id:string)=>void
}) {
  const {focus,network,policy}=scope
  const [open,setOpen]=useState(false)
  const [summary,setSummary]=useState(false)
  useEffect(()=>{
    if (!focus?.startsWith('setting-')) return
    const frame=requestAnimationFrame(()=>locate(focus.slice(8)))
    return ()=>cancelAnimationFrame(frame)
  },[focus])
  const customNodes=useMemo(()=>network.nodes.map(node=>({node,custom:nodeCustomNames(node,policy)}))
    .filter(item=>item.custom.length),[network.nodes,policy])
  return <>
    <Combobox<typeof entries[number]> items={entries} value={null} open={open} onOpenChange={setOpen}
      autoHighlight itemToStringValue={item=>item.id} itemToStringLabel={item=>item.name+' '+item.hint+' '+item.id}
      filter={(item,query)=>[item.id,item.name,item.hint].some(t=>t.toLowerCase().includes(query.trim().toLowerCase().replaceAll('-','_')))}
      onValueChange={item=>{
        if (!item) return
        setOpen(false)
        if (item.section===section) requestAnimationFrame(()=>locate(item.id))
        else visit(item.section,'setting-'+item.id)
      }}>
      <ComboboxTrigger className="settings-search" render={<Button variant="secondary"/>}><Search/>搜索设置</ComboboxTrigger>
      <ComboboxContent align="end" className="workspace-search">
        <ComboboxInput aria-label="搜索设置项" placeholder="参数名称、分组或字段名" showTrigger={false}/>
        <ComboboxEmpty>没有匹配的设置。</ComboboxEmpty>
        <ComboboxList>{(item:typeof entries[number])=><ComboboxItem key={item.id} value={item}>
          <span>{item.name}<small className="block">{item.hint}</small></span>
        </ComboboxItem>}</ComboboxList>
      </ComboboxContent>
    </Combobox>
    <Button variant="secondary" onClick={()=>setSummary(true)}><List/>节点独立配置 · {customNodes.length}</Button>
    <Sheet open={summary} onOpenChange={setSummary}>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>节点独立配置 · {customNodes.length}</SheetTitle>
          <SheetDescription>{network.nodes.length-customNodes.length} 台全部继承网络默认值</SheetDescription>
        </SheetHeader>
        <ScrollPanel className="body-fields">
          {customNodes.length ? <div className="table-wrap">
            <Table aria-label="节点独立配置">
              <TableHeader><TableRow>
                <TableHead>节点</TableHead><TableHead>节点配置覆盖</TableHead>
                <TableHead>操作</TableHead>
              </TableRow></TableHeader>
              <TableBody>{customNodes.map(({node,custom})=>
                <TableRow key={node.id}>
                  <TableCell data-label="节点" data-kind="title"><strong>{node.name}</strong><small className="micro mono">{node.ip}</small></TableCell>
                  <TableCell data-label="节点配置覆盖" className="ln-wrap">{custom.join('、')}</TableCell>
                  <TableCell data-label="操作" data-kind="actions">
                    <TableAction action="settings" label="节点配置" onClick={()=>{setSummary(false);configure(node.id)}}/>
                  </TableCell>
                </TableRow>
              )}</TableBody>
            </Table>
          </div> : <p className="hint">{network.nodes.length ? '当前所有节点均完全继承网络默认配置。' : '接入节点后，可在此集中查看各节点的覆盖项。'}</p>}
        </ScrollPanel>
      </SheetContent>
    </Sheet>
  </>
}
