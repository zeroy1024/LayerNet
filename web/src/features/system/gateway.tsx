import {ReviewFields, ReviewWarnings} from '@/components/review'
import {useState} from 'react'
import {useQuery, useQueryClient} from '@tanstack/react-query'
import {CircleAlert} from 'lucide-react'
import {message, request} from '@/api'
import {Alert, AlertDescription, Button, Field, HelpLabel, Input} from '@/components/ui'
import {ConfirmAction} from '@/components/confirm-action'
import {useOverlay} from '@/lib/use-overlay'
import {Header} from '@/components/publish'
import {SettingsGroup, SettingsSaveBar, SettingsSwitch} from '@/components/settings-controls'
import {preventRepeat} from '@/lib/use-review-step'

type Settings = {revision:number; address:string; enabled:boolean; relay_data:boolean}
type Gateway = {listen:string; effective_address:string|null; settings:Settings}

export function GatewaySettings(){
  const cache=useQueryClient()
  const query=useQuery({queryKey:['gateway'],queryFn:()=>request<Gateway>('/gateway'),retry:false})
  const [draft,setDraft]=useState<Settings>()
  const [review,setReview]=useState(false)
  const [saving,setSaving]=useState(false)
  const [saved,setSaved]=useState(false)
  const [error,setError]=useState('')
  const data=query.data
  if(!data) return query.error ? <Alert variant="destructive"><CircleAlert/><AlertDescription>
    {message(query.error)} <Button variant="secondary" onClick={()=>void query.refetch()}>重试</Button>
  </AlertDescription></Alert> : <p className="loading-line" role="status">正在读取 Gateway…</p>

  const current=data.settings
  const value=draft??current
  const stale=value.revision!==current.revision
  const address=value.address.trim().replace(/^tcp:\/\//,'')
  const changed=address!==current.address
  const dirty=changed||value.enabled!==current.enabled||value.relay_data!==current.relay_data
  const missing=!address && (value.enabled||!data.listen.startsWith('127.0.0.1:'))
  function edit(next?:Settings){
    setDraft(next)
    setError('')
    setSaved(false)
  }
  async function save(){
    if(saving||!dirty||stale||value.enabled&&!address)return
    setSaving(true)
    setError('')
    try {
      const result=await request<Gateway>('/gateway','PUT',{...value,address})
      cache.setQueryData(['gateway'],result)
      setDraft(undefined)
      setSaved(true)
      setReview(false)
      for(const key of ['networks','status'])void cache.invalidateQueries({queryKey:[key]})
    } catch(e){
      setError(message(e))
      void query.refetch()
    } finally {setSaving(false)}
  }
  const needsReview = current.enabled || value.enabled
  const title = !value.enabled?'停用 Gateway':current.enabled?'更新 Gateway':'启用 Gateway'
  return <section className="block-section">
    <Header title="Gateway" help="管理连接和 Gateway 共用一个 TCP 端口。设置对所有托管网络生效，监听地址由服务启动参数决定。"/>
    <form onSubmit={e=>{e.preventDefault();if(!dirty||saving||stale||missing&&value.enabled)return
      if(needsReview) setReview(true)
      else void save()}} onKeyDownCapture={preventRepeat}>
      <SettingsGroup title="接入配置" actions={saved && <span role="status" className="status green">设置已保存</span>}>
        <div className="settings-row">
          <span>ET 本机监听</span>
          <span className="mono wrap-anywhere">{data.listen}</span>
        </div>
        <Field className="settings-row" data-invalid={missing && value.enabled}>
          <HelpLabel htmlFor="et-address" label="接入地址" descriptionId="et-address-help"
            help="填写客户端可达的域名或 IPv4 和端口。端口映射时填写外部端口。仅本机监听且关闭 Gateway 时，留空使用本机地址。"/>
          <Input id="et-address" aria-describedby={'et-address-help'+(missing?' et-address-missing':'')+(changed && data.effective_address?' et-address-change':'')}
            aria-invalid={missing && value.enabled} placeholder="et.example.com:22020" autoComplete="off"
            spellCheck={false} disabled={saving} value={value.address} onChange={e=>edit({...value,address:e.target.value})}/>
          {missing && <p id="et-address-missing" className="notice" role="status">{value.enabled?'启用 Gateway 需要接入地址。':'未配置接入地址，无法签发或轮换节点凭据。'}</p>}
          {changed && data.effective_address && <p id="et-address-change" className="notice">已下发的管理地址不会自动变更。旧地址停用前，请更新现有客户端的接入地址。</p>}
        </Field>
      </SettingsGroup>
      <SettingsGroup title="组网与中继">
        <SettingsSwitch id="et-gateway" label="启用 Gateway" disabled={saving} checked={value.enabled}
          help="正式节点通过 Gateway 发现对端、交换打洞信令。关闭后保留节点管理连接。"
          onChange={enabled=>edit({...value,enabled,relay_data:enabled&&value.relay_data})}>
          {address && !value.enabled && !current.enabled && <p className="hint" role="status">
            当前仅接入管理服务，节点无法通过 Gateway 组网。
          </p>}
        </SettingsSwitch>
        <SettingsSwitch id="et-relay" label="业务中继" disabled={saving||!value.enabled} checked={value.relay_data}
          help="允许同一网络内的节点经 Gateway 转发业务流量。关闭时 Gateway 仅转发信令。"
          onChange={relay_data=>edit({...value,relay_data})}>
          {value.relay_data&&!current.relay_data && <p className="notice">中继流量会占用控制面的上下行带宽。</p>}
        </SettingsSwitch>
        {current.enabled&&dirty && <p className="notice mt-3">{value.enabled?'保存后将重连 Gateway。':'保存后将断开 Gateway。'}{current.relay_data?'依赖中继的连接可能中断。':''}</p>}
      </SettingsGroup>
      {error && !stale && !review && <Alert variant="destructive" className="mt-4"><CircleAlert/><AlertDescription>{error}</AlertDescription></Alert>}
      {(dirty||stale||saving) && <SettingsSaveBar summary={value.enabled&&!address?'请先填写接入地址':'Gateway 设置未保存'}
        action={needsReview?'预览变更':'保存设置'} saving={saving} disabled={value.enabled&&!address}
        reload={stale?'重新载入':undefined} reset={()=>edit()}/>}
    </form>
    {review && <GatewayConfirm title={title} pending={saving} disabled={!dirty || stale || (missing && value.enabled)}
      error={stale?'设置已更新，请载入最新版本。':error} cancel={()=>{setReview(false);setError('')}} confirm={save}
      current={current} next={{...value,address}}/>}
  </section>
}

function GatewayConfirm({title, current, next, pending, disabled, error, cancel, confirm}:{
  title:string;current:Settings;next:Settings;pending:boolean;disabled:boolean;error:string;cancel:()=>void;confirm:()=>void
}) {
  const overlay=useOverlay(cancel,pending)
  return <ConfirmAction overlay={overlay} title={title} stop={!next.enabled} pending={pending} disabled={disabled}
    confirm={confirm} description="本次变更将应用到所有托管网络。">
    <ReviewFields facts={[
      ['Gateway',next.enabled?'启用':'停用',current.enabled?'启用':'停用'],
      ['接入地址',next.address || '本机地址',current.address || '本机地址'],
      ['业务中继',next.relay_data?'开启':'关闭',current.relay_data?'开启':'关闭'],
    ]}/>
    {current.address!==next.address && <p className="hint">已签发的管理地址保持不变。</p>}
    {current.enabled && <ReviewWarnings warnings={[
      (next.enabled?'Gateway 将重新连接。':'节点将停止通过 Gateway 组网，保留管理连接。')+
        (current.relay_data?'依赖中继的连接可能中断。':''),
    ]}/>}
    {error && <Alert variant="destructive"><CircleAlert/><AlertDescription>{error}</AlertDescription></Alert>}
  </ConfirmAction>
}
