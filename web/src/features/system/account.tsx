import {expireSession} from '@/api/client'
import {maintenanceOptions, sessionOptions} from '@/queries/system'
import {useQuery} from '@tanstack/react-query'
import {CircleAlert} from 'lucide-react'
import {message} from '@/api'
import {Header} from '@/components/feature-header'
import {SettingsGroup} from '@/components/settings-controls'
import {Alert, AlertDescription, Button} from '@/components/ui'

export function Account(){
  const details=useQuery(maintenanceOptions)
  const session=useQuery(sessionOptions)
  const auth=session.isSuccess?session.data:undefined
  const admin=details.isSuccess?details.data.admin:undefined
  const login=()=>expireSession()
  return <section className="block-section">
    <Header title="账户与安全" help="管理员可以管理此控制面下的所有网络。"/>
    {(session.error||details.error)&&<Alert variant="destructive" className="mb-4"><CircleAlert/><AlertDescription>
      无法读取账户状态。{message(session.error||details.error)}
      <Button variant="link" disabled={session.isFetching||details.isFetching} onClick={()=>{void session.refetch();void details.refetch()}}>重试</Button>
    </AlertDescription></Alert>}
    <SettingsGroup title="管理员账户"
      actions={auth?.authenticated===false && <Button variant="secondary" onClick={login}>重新登录</Button>}>
      <dl className="settings-values">
        <div className="settings-row"><dt>管理员认证</dt><dd className={auth?.authenticated?'green':auth?'notice':undefined}>
          {session.isPending?'正在读取…':!auth?'未知':!auth.authenticated?'会话已失效':'已启用'}
        </dd></div>
        <div className="settings-row"><dt>凭据来源</dt><dd>{auth?<>环境变量 <span className="mono">LAYERNET_ADMIN_TOKEN</span></>:'—'}</dd></div>
      </dl>
    </SettingsGroup>
    <SettingsGroup title="登录会话" help="退出登录仅结束当前会话。">
      <dl className="settings-values">
        <div className="settings-row"><dt>有效会话</dt><dd>{admin?.sessions??'—'}</dd></div>
        <div className="settings-row"><dt>当前会话剩余时间</dt><dd>{admin?.remaining!=null?Math.ceil(admin.remaining/60)+' 分钟':'—'}</dd></div>
      </dl>
    </SettingsGroup>
  </section>
}
