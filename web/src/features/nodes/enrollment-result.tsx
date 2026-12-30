import {useRef, useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {CircleAlert, Check, Copy, Eye, EyeOff, Network as NetworkIcon, Terminal} from 'lucide-react'
import {clientCommand, type Enrollment, type Network} from '@/api'
import {statusOptions} from '@/queries/system'
import {
  Alert, AlertDescription, Button, Checkbox, Dialog, DialogContent, DialogHeader, DialogTitle,
  DialogDescription, DialogFooter, Input, Label, ScrollPanel,
} from '@/components/ui'
import {useCredentialWarning, useOverlay} from '@/hooks/use-overlay'
import {preventRepeat} from '@/hooks/use-review-step'
import {State} from '@/components/status'

export function EnrollmentResult({network, enrollment, onClose}: {
  network: Network; enrollment: Enrollment; onClose: () => void
}) {
  const {rootProps, close} = useOverlay(onClose, true)
  const [visible, setVisible] = useState(false)
  const [copied, setCopied] = useState<'address'|'command'>()
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const title = useRef<HTMLHeadingElement>(null)
  useCredentialWarning(!saved)
  const status = useQuery({...statusOptions,staleTime:Infinity})
  const etVersion = status.data?.et ? 'EasyTier '+status.data.et : 'EasyTier'
  const node = network.nodes.find(n => n.id === enrollment.node.id) ?? enrollment.node
  const address = enrollment.management_url
  async function copy(kind:'address'|'command') {
    try {
      await navigator.clipboard.writeText(kind==='command'?clientCommand(address):address)
      setCopied(kind)
      setError('')
    } catch {
      setCopied(undefined)
      setError('无法写入剪贴板，请展开并手动复制管理地址。')
    }
  }
  return (
    <Dialog {...rootProps}>
      <DialogContent showCloseButton={false} initialFocus={title} onKeyDownCapture={preventRepeat}>
        <DialogHeader>
          <DialogTitle ref={title} tabIndex={-1}>启动官方客户端</DialogTitle>
          <DialogDescription className="sr-only">请保存本次生成的管理凭据。</DialogDescription>
        </DialogHeader>
        <ScrollPanel className="body-fields">
          <div className="summary">
            <NetworkIcon className="blue" size="var(--icon-md)" />
            <div className="min-w-0 flex-1"><strong>{node.name}</strong><div className="muted">
              {network.name} · {node.ip}
            </div></div>
            <State node={node} />
          </div>
          <div>
            <p>将地址填入 {etVersion} 的配置服务器并开启安全模式，或在 Linux / macOS 终端运行启动命令。</p>
            {visible ? <Input aria-label="节点管理地址" className="my-3" value={address} readOnly autoComplete="off"
              spellCheck={false} onFocus={event=>event.currentTarget.select()}/> :
              <pre className="command">••••••••••••••••</pre>}
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="ghost" aria-pressed={visible} onClick={() => setVisible(v => !v)}>
                {visible ? <EyeOff /> : <Eye />}{visible ? '隐藏' : '显示地址'}
              </Button>
              <Button type="button" variant="secondary" onClick={()=>void copy('address')}>
                {copied==='address' ? <Check /> : <Copy />}{copied==='address' ? '已复制地址' : '复制管理地址'}
              </Button>
              <Button type="button" variant="secondary" onClick={()=>void copy('command')}>
                {copied==='command'?<Check/>:<Terminal/>}{copied==='command'?'已复制命令':'复制启动命令'}
              </Button>
            </div>
          </div>
          <p className="notice">原生通道加密，但客户端不验证服务端身份。地址和命令包含长期凭据，关闭后无法再次查看。请妥善保存，避免留在终端历史中。</p>
          {error && <Alert variant="destructive"><CircleAlert/><AlertDescription>{error}</AlertDescription></Alert>}
          <Label className="flex items-center gap-2">
            <Checkbox checked={saved} onCheckedChange={setSaved}/>
            我已保存管理地址
          </Label>
        </ScrollPanel>
        <DialogFooter><Button type="button" disabled={!saved} onClick={close}>完成</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
