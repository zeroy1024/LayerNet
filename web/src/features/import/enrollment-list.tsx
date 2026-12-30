import {useState} from 'react'
import {CircleAlert, Check, Copy, Eye, EyeOff, Terminal} from 'lucide-react'
import {clientCommand, type Enrollment} from '@/api'
import {Alert, Button, AlertDescription, Textarea, Tooltip, TooltipTrigger, TooltipContent} from '@/components/ui'

export function EnrollmentList({entries}:{entries:Enrollment[]}){
  const [copied,setCopied]=useState('')
  const [copying,setCopying]=useState('')
  const [failed,setFailed]=useState('')
  const [shown,setShown]=useState('')
  async function copy({node,management_url}:Enrollment,command=false){
    if(copying)return
    setCopying(node.id)
    setCopied('')
    setFailed('')
    try{
      await navigator.clipboard.writeText(command?clientCommand(management_url):management_url)
      setCopied(command?'command-'+node.id:node.id)
    }catch{setFailed(node.id)}
    finally{setCopying('')}
  }
  return entries.map(entry=>{
    const {id,name,ip}=entry.node
    const visible=shown===id
    return <section key={id} className="ln-enrollment">
      <div className="split-line">
        <strong>{name}</strong><span className="sub">{ip}</span>
        <div className="feature-actions">
          <Tooltip>
            <TooltipTrigger render={<Button variant="ghost" size="icon"/>}
              aria-label={(visible?'隐藏':'显示')+' '+name+' 的管理地址'}
              aria-expanded={visible} onClick={()=>setShown(visible?'':id)}>
              {visible?<EyeOff/>:<Eye/>}
            </TooltipTrigger>
            <TooltipContent>{visible?'隐藏地址':'显示地址'}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger render={<Button variant="ghost" size="icon" disabled={!!copying}/>}
              aria-label={'复制启动命令 '+name} onClick={()=>void copy(entry,true)}>
              {copied==='command-'+id?<Check/>:<Terminal/>}
            </TooltipTrigger>
            <TooltipContent>{copied==='command-'+id?'已复制命令':'复制启动命令（Linux / macOS）'}</TooltipContent>
          </Tooltip>
          <Button variant="secondary" disabled={!!copying} onClick={()=>void copy(entry)}
            aria-label={(copied===id?'已复制':'复制地址')+' '+name}>
            {copied===id?<Check/>:<Copy/>}{copied===id?'已复制':copying===id?'复制中…':'复制地址'}
          </Button>
        </div>
      </div>
      {failed===id&&<Alert variant="destructive"><CircleAlert/><AlertDescription>
        无法写入剪贴板，请点击显示按钮并手动复制该节点的地址。
      </AlertDescription></Alert>}
      {visible&&<Textarea readOnly spellCheck={false} aria-label={name+' 的管理地址'}
        value={entry.management_url} onFocus={event=>event.currentTarget.select()}/>}
    </section>
  })
}
