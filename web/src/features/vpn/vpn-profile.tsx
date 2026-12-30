import {Check, CircleAlert, Copy, Download, Eye, EyeOff, KeyRound} from 'lucide-react'
import type {VpnClient} from '@/policy'
import type {Scope} from '@/components/policy-scope'
import {
  Alert, AlertDescription, Button, Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle, ScrollPanel,
} from '@/components/ui'
import {portalLabel} from './portal'
import {useVpnProfile} from './use-vpn-profile'

export function Profile({scope, client, close:onClosed}: {scope:Scope; client:VpnClient; close:()=>void}) {
  const {rootProps,close,binding,stale,blocked,config,visible,setVisible,busy,copied,error,copy,download,fetchConfig}=
    useVpnProfile(scope,client,onClosed)
  return <Dialog {...rootProps}>
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>WireGuard 配置</DialogTitle>
          <DialogDescription className="sr-only">配置文件包含此终端的私钥，请妥善保存。</DialogDescription>
        </DialogHeader>
    <ScrollPanel className="body-fields" aria-busy={busy}>
      <div className="summary"><KeyRound size="var(--icon-md)"/><strong>{client.name}</strong><span>{client.ip}</span></div>
      {binding?.network && !stale && <p className="hint">{binding.network.name} · 当前入口 {portalLabel(scope.network,binding.portal)}</p>}
      <p>配置文件包含设备私钥，仅用于此接入设备。请妥善保管，避免出现在录屏、日志和共享剪贴板中。</p>
      {blocked ? <Alert variant="destructive"><CircleAlert/><AlertDescription>{blocked}
        {!stale && scope.retryPolicy && <Button variant="link" disabled={busy} onClick={scope.retryPolicy}>重试</Button>}
      </AlertDescription></Alert> : config && <>
        {visible && <pre className="command">{config}</pre>}
        <div className="split-line">
          <Button variant="ghost" disabled={busy} aria-expanded={visible} onClick={()=>setVisible(!visible)}>
            {visible ? <EyeOff/> : <Eye/>}{visible ? '隐藏配置' : '查看配置'}
          </Button>
          <Button variant="secondary" disabled={busy} onClick={copy}>{copied ? <Check/> : <Copy/>}{busy?'正在复制…':copied ? '已复制' : '复制配置'}</Button>
        </div>
      </>}
      {!blocked && error && <Alert variant="destructive"><CircleAlert/><AlertDescription>{error}</AlertDescription></Alert>}
    </ScrollPanel>
    <DialogFooter>
      <Button variant="ghost" disabled={busy} onClick={close}>关闭</Button>
      {config ? <Button variant="default" disabled={busy || !!blocked} onClick={download}><Download/>下载 .conf</Button>
        : <Button variant="default" disabled={busy || !!blocked} onClick={fetchConfig}>{busy ? '正在读取…' : '获取配置'}</Button>}
    </DialogFooter>
      </DialogContent>
    </Dialog>
}
