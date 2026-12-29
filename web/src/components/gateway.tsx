import {useState} from 'react'
import {useQuery, useQueryClient} from '@tanstack/react-query'
import {CircleAlert} from 'lucide-react'
import {message, request} from '@/api'
import {Alert, AlertDescription, Button, Field, HelpLabel, Input, Switch} from '@/components/ui'
import {Header} from './publish'
import './settings.css'

type Settings = {revision:number; address:string; enabled:boolean; relay_data:boolean}
type Gateway = {listen:string; effective_address:string|null; settings:Settings}

export function GatewaySettings(){
  const cache=useQueryClient()
  const query=useQuery({queryKey:['gateway'],queryFn:()=>request<Gateway>('/gateway'),retry:false})
  const [draft,setDraft]=useState<Settings>()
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
      for(const key of ['networks','status'])void cache.invalidateQueries({queryKey:[key]})
    } catch(e){
      setError(message(e))
      void query.refetch()
    } finally {setSaving(false)}
  }
  return <section className="block-section">
    <Header title="Gateway" help="管理连接和 Gateway 共用一个 TCP 端口。设置对所有托管网络生效，监听地址由服务启动参数决定。"/>
    <form className="grid max-w-xl gap-5" onSubmit={e=>{e.preventDefault();void save()}}>
      <div className="split-line"><span className="subtle">ET 本机监听</span><span className="tabular-nums">{data.listen}</span></div>
      <Field>
        <HelpLabel htmlFor="et-address" label="接入地址" descriptionId="et-address-help"
          help="填写客户端可达的域名或 IPv4 和端口。端口映射时填写外部端口。仅本机监听且关闭 Gateway 时，留空使用本机地址。"/>
        <Input id="et-address" aria-describedby="et-address-help" placeholder="et.example.com:22020"
          autoComplete="off" spellCheck={false} disabled={saving} value={value.address}
          onChange={e=>edit({...value,address:e.target.value})}/>
        {missing && <p className="notice" role="status">{value.enabled?'启用 Gateway 需要接入地址。':'未配置接入地址，无法签发或轮换节点凭据。'}</p>}
        {changed && data.effective_address && <p className="notice">已下发的管理地址不会自动变更。旧地址停用前，请更新现有客户端的接入地址。</p>}
      </Field>
      <div className="gateway-options grid gap-4">
        <div className="split-line">
          <HelpLabel htmlFor="et-gateway" label="启用 Gateway" descriptionId="et-gateway-help"
            help="正式节点通过 Gateway 发现对端、交换打洞信令。关闭后保留节点管理连接。"/>
          <Switch id="et-gateway" aria-describedby="et-gateway-help" disabled={saving} checked={value.enabled}
            onCheckedChange={enabled=>edit({...value,enabled,relay_data:enabled&&value.relay_data})}/>
        </div>
        {address && !value.enabled && !current.enabled && <p className="hint" role="status">
          仅填写地址可接入管理服务。需要节点通过 Gateway 组网时，请开启此项。
        </p>}
        <div className="split-line">
          <HelpLabel htmlFor="et-relay" label="业务中继" descriptionId="et-relay-help"
            help="允许同一网络内的节点经 Gateway 转发业务流量。关闭时 Gateway 仅转发信令。"/>
          <Switch id="et-relay" aria-describedby="et-relay-help" disabled={saving||!value.enabled}
            checked={value.relay_data} onCheckedChange={relay_data=>edit({...value,relay_data})}/>
        </div>
        {value.relay_data&&!current.relay_data && <p className="notice">中继流量会占用控制面的上下行带宽。</p>}
        {current.enabled&&dirty && <p className="notice">{value.enabled?'保存后将重连 Gateway。':'保存后将断开 Gateway。'}{current.relay_data?'依赖中继的连接可能中断。':''}</p>}
      </div>
      {(stale||error) && <Alert variant="destructive"><CircleAlert/><AlertDescription>
        {stale?'设置已更新，请重新载入后再修改。':error}
      </AlertDescription></Alert>}
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={!dirty||saving||stale||(value.enabled&&!address)}>{saving?'正在保存…':'保存设置'}</Button>
        {(dirty||stale) && <Button type="button" variant="secondary" disabled={saving} onClick={()=>edit()}>{stale?'重新载入':'取消'}</Button>}
        {saved && <span role="status" className="subtle">设置已保存</span>}
      </div>
    </form>
  </section>
}
