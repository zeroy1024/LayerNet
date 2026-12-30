import type {Network,NetworkEvent} from '../../api/networks.ts'
import type {Revision} from '../../api/history.ts'
import {stamp as time} from '../../lib/time.ts'

export type EventFilter = 'events'|'alerts'|'audit'
export const labels:Record<string,string>={online:'上线',offline:'断开',loss:'链路异常',link_ended:'观测结束',recovered:'链路恢复',change:'变更',applied:'同步',error:'失败',audit:'操作'}

export function eventRows(network:Network,allEvents:NetworkEvent[],tab:EventFilter,needle:string){
  const alerts=tab==='alerts'
  const byId=new Map(network.nodes.map(n=>[n.id,n]))
  const isAlert=(e:{kind:string})=>['error','offline','loss','recovered','link_ended'].includes(e.kind)
  const alertCount=allEvents.filter(isAlert).length
  const records=allEvents.filter(e=>tab==='audit'?['change','audit'].includes(e.kind):alerts?isAlert(e):true)
  const rows=needle?records.filter(e=>{
    const n=e.node_id?byId.get(e.node_id):undefined
    return [labels[e.kind]||e.kind,e.message,n?.ip,n?.name??(e.node_id?'已移除':network.name),time(e.at)]
      .some(value=>value?.toLowerCase().includes(needle))
  }):records
  return {byId,rows,alertCount}
}

export function versionRows(versions:Revision[],needle:string){
  return versions.filter(v=>!needle||('v'+v.revision+' '+v.summary+' '+time(v.at)).toLowerCase().includes(needle))
}
