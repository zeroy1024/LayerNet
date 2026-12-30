import type {Gateway} from '@/api'
import {GatewaySettings} from './gateway'
import {ControllerStatus} from './controller'
import {MaintenancePage} from './maintenance'
import {Appearance} from './appearance'
import {Account} from './account'

export function SystemPage({gateway,section,viewEvents}:{
  gateway?:Gateway; section:string; viewEvents?:()=>void
}){
  if(section==='gateway')return <GatewaySettings/>
  if(section==='account')return <Account/>
  if(section==='maintenance')return <MaintenancePage/>
  return section==='appearance'?<Appearance/>:<ControllerStatus gateway={gateway} events={viewEvents}/>
}
