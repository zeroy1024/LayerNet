import {useSubmission} from '@/hooks/use-submission'
import {maintenanceApi, type BackupPolicy as Policy, type Schedule} from '@/api/maintenance'
import {useState} from 'react'
import {message} from '@/api'
import {SettingsGroup, SettingsSaveBar, SettingsSwitch} from '@/components/settings-controls'
import {Field, FieldLabel, Select, SelectTrigger, SelectContent, SelectValue, SelectItem} from '@/components/ui'
import {stamp} from '@/lib/time'

const intervals=[6,12,24,168].map(value=>({value,label:value===168?'每 7 天':`每 ${value} 小时`}))
const counts=[7,14,30,60].map(value=>({value,label:`${value} 份`}))

export function BackupSettings({schedule,refresh}:{schedule:Schedule;refresh:()=>Promise<unknown>}){
  const [draft,setDraft]=useState<Policy>()
  const {pending:saving,error,setError,begin,release}=useSubmission<'save'>()
  const [saved,setSaved]=useState(false)
  const current=schedule.policy
  const value=draft??current
  const stale=value.revision!==current.revision
  const dirty=value.enabled!==current.enabled||value.interval_hours!==current.interval_hours||value.keep_count!==current.keep_count
  function edit(next?:Policy){
    setDraft(next)
    setError('')
    setSaved(false)
  }
  async function save(){
    if(!dirty||saving||stale)return
    if(!begin('save'))return
    try {
      await maintenanceApi.save(value)
      setDraft(undefined)
      setSaved(true)
    }catch(e){setError(message(e))}
    finally{try{await refresh()}finally{release()}}
  }
  return <>
    <SettingsGroup title="自动备份" help="所有网络共用一份计划。间隔从最近一次手动或自动备份算起，首次从初始化策略时算起。到期未运行会在启动后补做一次。"
      actions={saved&&!saving&&<span className="status green" role="status">策略已保存</span>}>
      <SettingsSwitch id="backup-enabled" label="启用自动备份" checked={value.enabled} disabled={saving}
        onChange={enabled=>edit({...value,enabled})}/>
      {([['interval_hours','备份间隔',intervals],['keep_count','保留数量',counts]] as const).map(([key,label,items])=>
        <Field className="settings-row settings-compact" key={key}>
          <FieldLabel htmlFor={key}>{label}</FieldLabel>
          <Select<number> items={items} value={value[key]} disabled={saving||!value.enabled}
            onValueChange={n=>{if(n!==null)edit({...value,[key]:n})}}>
            <SelectTrigger id={key} aria-label={label}><SelectValue/></SelectTrigger>
            <SelectContent>{items.map(({value,label})=><SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
          </Select>
          {key==='keep_count' && dirty && value.enabled && value.keep_count<current.keep_count &&
            <p className="notice">下次自动备份成功后，仅保留最近 {value.keep_count} 份自动备份。</p>}
        </Field>)}
      <div className="settings-row settings-compact">
        <span>下次自动备份{dirty && '（当前策略）'}</span>
        <span>{!current.enabled?'已关闭':schedule.next_at?stamp(schedule.next_at):'待检查'}</span>
        {schedule.retry_at && <p className="notice" role="alert">自动备份失败，计划在 {stamp(schedule.retry_at)} 重试。</p>}
      </div>
      {error&&!stale && <p className="notice mt-3" role="alert">{error}</p>}
    </SettingsGroup>
    {(dirty||stale||saving) && <SettingsSaveBar summary="自动备份策略未保存" action="保存策略"
      saving={saving} reload={stale?'载入最新策略':undefined} reset={()=>edit()} save={save}/>}
  </>
}
