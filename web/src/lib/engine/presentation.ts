import {advancedOptions,central,type AdvancedOption} from './fields.ts'

export const flagText = (enabled:boolean) => enabled ? '开启' : '关闭'

const byKey=new Map<string,AdvancedOption>(advancedOptions.map(item=>[item.id,item]))

export function advancedName(key:string) {
  return byKey.get(key)?.name ?? central[key as keyof typeof central] ?? key
}

// The form uses positive labels, but ET stores a number of negative flags.
// This operation is symmetric, so both rendering and editing use it.
export function togglePolarity(key:string,enabled:boolean) {
  return key.startsWith('disable_') || key==='no_tun' ? !enabled : enabled
}

export function advancedText(key:string,value:unknown) {
  if (typeof value==='boolean') return flagText(togglePolarity(key,value))
  if (Array.isArray(value)) return value.join('、') ||
    (key==='listener_urls'?'不监听':key==='relay_network_whitelist'?'不限网络':'无')
  if (key==='instance_recv_bps_limit') return value ? value+' B/s' : '不限速'
  if ((key==='ipv6_public_addr_prefix' || key==='dhcp_ipv6_cidr') && !value) return '未指定'
  if (key==='socks5_port' && !value) return '关闭'
  if (key==='socket_mark' && value==null) return '未设置'
  const option=byKey.get(key)
  if (option?.kind==='algorithm') return option.choices.find(item=>item.value===value)?.label ?? String(value)
  return value==null || value==='' ? '自动' : String(value)
}
