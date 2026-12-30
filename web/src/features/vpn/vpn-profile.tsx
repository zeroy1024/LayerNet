import {useEffect, useRef, useState} from 'react'
import {useOverlay} from '@/hooks/use-overlay'
import {Check, CircleAlert, Copy, Download, Eye, EyeOff, KeyRound} from 'lucide-react'
import {message} from '@/api'
import {policyApi, type Portal, type VpnClient, type VpnNetwork} from '@/policy'
import {vpnBindings} from '@/lib/vpn'
import {portalLabel} from './vpn-networks'
import type {Scope} from '@/components/policy-scope'
import {
  Alert, AlertDescription, Button, Dialog, DialogContent, DialogDescription,
  DialogFooter, DialogHeader, DialogTitle,
  ScrollPanel,
} from '@/components/ui'

export const vpnStateName = {online:'在线', offline:'离线', connecting:'连接中', error:'异常', unknown:'未知'}

export function profileUnavailable(scope:Scope, portal:Portal|undefined, client:VpnClient, group:VpnNetwork) {
  if (!group.enabled) return 'VPN 网络已停用'
  if (!portal) return '请先关联接入网关'
  const node = scope.network.nodes.find(n=>n.id===portal.node_id)
  if (!portal.enabled) return '网关已停用'
  if (!client.enabled) return '设备已停用'
  if (!portal.endpoint) return '请先配置外部接入地址'
  if (node?.revoked) return '网关已撤销授权'
  if (node?.observing) return '网关待接管'
  if (!node?.online) return '网关未连接'
  if (node.state!=='applied' || node.applied_revision!==node.revision) return '等待网关同步当前版本'
  return ''
}

// Never put the client's private key into query caches, URLs or local storage.
export function Profile({scope, client, close:onClosed}: {scope:Scope; client:VpnClient; close:()=>void}) {
  const [revision] = useState(scope.network.revision)
  const [config, setConfig] = useState('')
  const [busy, setBusy] = useState(false)
  const [visible, setVisible] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const active = useRef(true)
  const liveRevision = useRef(scope.network.revision)
  liveRevision.current = scope.network.revision
  const downloadUrl = useRef<string|null>(null)
  useEffect(()=>{
    active.current = true
    return ()=>{
      active.current = false
      if (downloadUrl.current) {
        URL.revokeObjectURL(downloadUrl.current)
        downloadUrl.current = null
      }
    }
  },[])
  const {rootProps,close} = useOverlay(()=>{
    setConfig('')
    setVisible(false)
    onClosed()
  },busy)
  const binding = vpnBindings(scope.policy).find(b=>b.client.id===client.id)
  const portal = binding?.portal
  const stale = revision!==scope.network.revision || !binding || binding.client.portal_id!==client.portal_id
  const blocked = stale ? '配置已更新，请关闭后重新选择设备。' :
    scope.unavailable || profileUnavailable(scope,portal,client,binding.network)
  async function fetchConfig() {
    if (busy || blocked || !rootProps.open) return
    setBusy(true)
    setError('')
    try {
      const response = await policyApi.profile(scope.network, client.id)
      if (!active.current || liveRevision.current !== revision) return
      if (!response.config) throw new Error('当前未获取到 WireGuard 配置。')
      setConfig(response.config)
    } catch (e) {
      if (active.current) setError(message(e))
    } finally {
      if (active.current) setBusy(false)
    }
  }
  async function copy() {
    if (busy || blocked || !config || !rootProps.open) return
    setBusy(true)
    setCopied(false)
    try { await navigator.clipboard.writeText(config); setCopied(true); setError('') }
    catch { setError('浏览器不支持复制，请手动选择或下载文件。') }
    finally {setBusy(false)}
  }
  function download() {
    if (busy || blocked || !config || !rootProps.open) return
    if (downloadUrl.current) URL.revokeObjectURL(downloadUrl.current)
    const url = URL.createObjectURL(new Blob([config], {type:'application/octet-stream'}))
    downloadUrl.current = url
    const link = document.createElement('a')
    link.href = url
    link.download = client.name.replace(/[^\p{L}\p{N}_-]/gu,'-') + '.conf'
    link.click()
    setVisible(false)
    window.setTimeout(() => {
      if (downloadUrl.current === url) {
        URL.revokeObjectURL(url)
        downloadUrl.current = null
      }
    }, 1000)
  }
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
