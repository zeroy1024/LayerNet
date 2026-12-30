import type {Gateway} from '@/api'
import type {Scope} from '@/components/policy-scope'
import {NetworkDns} from './dns'
import {NetworkSecurity} from './security'
import {NetworkGeneral} from './general'
import {NetworkMesh} from './mesh'
import {NetworkEngine} from './engine'

export function SettingsPage({scope, gateway, configure, showDetail, section, openSection}: {
  showDetail:(id:string)=>void
  scope:Scope
  gateway?:Gateway
  configure:(id?:string)=>void
  section:string
  openSection?:(section:string)=>void
}) {
  if (section==='mesh')
    return <NetworkMesh scope={scope} gateway={gateway} configure={configure} openSection={openSection}/>
  if (section==='dns') return <NetworkDns scope={scope} configure={configure}/>
  if (section==='security')
    return <NetworkSecurity scope={scope} showDetail={showDetail} openMesh={openSection ? ()=>openSection('mesh') : undefined}/>
  if (section==='engine') return <NetworkEngine scope={scope} configure={configure}/>
  return <NetworkGeneral scope={scope} configure={configure}/>
}
