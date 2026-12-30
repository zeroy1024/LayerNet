import {settingsSections} from '@/lib/navigation'
import {Header} from '@/components/feature-header'
import {SettingsTools} from './settings-tools'
import type {Gateway} from '@/api'
import type {Scope} from '@/components/policy-scope'
import {NetworkDns} from './dns'
import {NetworkSecurity} from './security'
import {NetworkGeneral} from './general'
import {NetworkMesh} from './mesh'
import {NetworkEngine} from './engine'

export function SettingsPage({scope, gateway, configure, showDetail, section, openSection, visit}: {
  showDetail:(id:string)=>void
  scope:Scope
  gateway?:Gateway
  configure:(id?:string)=>void
  visit:(section:string,id:string)=>void
  section:string
  openSection?:(section:string)=>void
}) {
  const page=settingsSections.find(item=>item.section===section)??settingsSections[0]
  return <>
    <Header title={page.title} note={section==='general' ? scope.network.name+' · '+scope.network.nodes.length+' 个节点 · v'+scope.network.revision : undefined}
      help="网络默认值适用于新节点和继承对应设置的节点。节点独立配置优先。">
      <SettingsTools scope={scope} section={section} visit={visit} configure={configure}/>
    </Header>
    {section==='mesh' ? <NetworkMesh scope={scope} gateway={gateway} configure={configure} openSection={openSection}/> :
      section==='dns' ? <NetworkDns scope={scope} configure={configure}/> :
      section==='security' || section==='engine' ?
      <NetworkEngine scope={scope} configure={configure} section={section}>
        {section==='security' && <NetworkSecurity scope={scope} showDetail={showDetail} openMesh={openSection ? ()=>openSection('mesh') : undefined}/>}
      </NetworkEngine> : <NetworkGeneral scope={scope} configure={configure}/>}
  </>
}
