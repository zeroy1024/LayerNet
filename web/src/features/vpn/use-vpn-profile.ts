import {useEffect, useRef, useState} from 'react'
import {useOverlay} from '@/hooks/use-overlay'
import {message} from '@/api'
import {policyApi, type VpnClient} from '@/policy'
import {vpnBindings} from '@/lib/vpn'
import type {Scope} from '@/components/policy-scope'
import {profileUnavailable} from './portal'

// Never put the client's private key into query caches, URLs or local storage.
export function useVpnProfile(scope:Scope,client:VpnClient,onClosed:()=>void) {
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
  return {rootProps,close,binding,stale,blocked,config,visible,setVisible,busy,copied,error,copy,download,fetchConfig}
}
