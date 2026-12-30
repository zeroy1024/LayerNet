import {useTheme, setTheme, type Theme} from '@/hooks/use-theme'
import {Sun, Moon, Monitor} from 'lucide-react'
import type {Gateway} from '@/api'
import {ToggleGroup, ToggleGroupItem} from '@/components/ui'
import {Header} from '@/components/feature-header'
import {GatewaySettings} from './gateway'
import {ControllerStatus} from './controller'
import {Account, MaintenancePage} from './maintenance'

const appearances = [
  {value:'system',label:'跟随系统',icon:Monitor},
  {value:'light',label:'浅色',icon:Sun},
  {value:'dark',label:'深色',icon:Moon},
] as const

function Appearance(){
  const {theme,dark}=useTheme()
  return <section className="block-section">
    <Header title="界面外观" help="偏好保存在当前浏览器中，同步到其他已打开的 LayerNet 页面。"/>
    <div className="settings-group">
      <div className="settings-row">
        <span id="appearance">颜色主题</span>
        <div className="split-line">
          <ToggleGroup className="select-group appearance-modes" aria-labelledby="appearance" value={[theme]} spacing={1}
            onValueChange={([next])=>{if(next)setTheme(next as Theme)}}>
            {appearances.map(({value,label,icon:Icon})=><ToggleGroupItem key={value} value={value}>
              <Icon aria-hidden/>{label}
            </ToggleGroupItem>)}
          </ToggleGroup>
          {theme==='system' && <span role="status" className="subtle">当前为{dark?'深色':'浅色'}</span>}
        </div>
      </div>
    </div>
  </section>
}

export function SystemPage({gateway,section,viewEvents}:{
  gateway?:Gateway; section:string; viewEvents?:()=>void
}){
  if(section==='gateway')return <GatewaySettings/>
  if(section==='account')return <Account/>
  if(section==='maintenance')return <MaintenancePage/>
  return section==='appearance'?<Appearance/>:<ControllerStatus gateway={gateway} events={viewEvents}/>
}
