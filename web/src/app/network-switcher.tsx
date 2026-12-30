import {FileInput, Layers, Plus} from 'lucide-react'
import type {Network} from '../api'
import {
  Button, Combobox, ComboboxTrigger, ComboboxValue, ComboboxInput, ComboboxContent,
  ComboboxList, ComboboxEmpty, ComboboxItem,
} from '@/components/ui'

const actions = [
  {id:'create',name:'创建网络',icon:Plus},
  {id:'import',name:'导入网络',icon:FileInput},
  {id:'networks',name:'管理全部网络',icon:Layers},
] as const
type Item = Network | typeof actions[number]

export function NetworkSwitcher({networks,selected,choose,act}:{
  networks:Network[]; selected?:Network
  choose:(id:string)=>void; act:(action:typeof actions[number]['id'])=>void
}) {
  return <div className="selector">
    <Combobox<Item> items={[...networks,...actions]} value={selected ?? null}
      itemToStringLabel={item=>item.name} itemToStringValue={item=>item.id}
      isItemEqualToValue={(a,b)=>a.id===b.id}
      filter={(item,query)=>(item.name+('cidr' in item?' '+item.cidr:'')).toLowerCase().includes(query.trim().toLowerCase())}
      onValueChange={item=>{
        if (!item) return
        if ('cidr' in item) choose(item.id)
        else act(item.id)
      }}>
      <ComboboxTrigger render={<Button variant="ghost"/>} aria-label="切换网络"
        aria-description={selected && selected.name+' · '+selected.cidr}>
        <span className="truncate"><ComboboxValue placeholder="选择网络"/></span>
      </ComboboxTrigger>
      <ComboboxContent className="network-switcher">
        <ComboboxInput aria-label="搜索网络" placeholder="搜索网络名称或网段" showTrigger={false}/>
        <ComboboxEmpty>未找到匹配的网络</ComboboxEmpty>
        <ComboboxList>
          {(item:Item)=><ComboboxItem key={item.id} value={item} className={'icon' in item?'network-action':undefined}>
            {'icon' in item ? <><item.icon/>{item.name}</> :
              <span className="min-w-0"><span className="block">{item.name}</span>
                <small>{item.cidr} · {item.nodes.filter(n=>n.online).length}/{item.nodes.length} 在线</small></span>}
          </ComboboxItem>}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  </div>
}
