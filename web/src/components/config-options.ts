import type {Advanced,Settings} from '../policy'

export const options: {id:Exclude<keyof Settings,'advanced'>; name:string; note:string}[] = [
  {id:'latency_first', name:'延迟优先', note:'优先选择延迟较低的路径。'},
  {id:'magic_dns', name:'Magic DNS', note:'通过节点名称解析虚拟地址。'},
  {id:'relay', name:'允许中继', note:'允许节点为其他成员转发流量。'},
  {id:'udp_punch', name:'UDP 打洞', note:'尝试通过 UDP 建立点对点连接。'},
  {id:'tcp_punch', name:'TCP 打洞', note:'尝试通过 TCP 建立点对点连接。'},
]
export const meshOptions = options.filter(option => option.id !== 'magic_dns')

export const flagText = (enabled:boolean) => enabled ? '开启' : '关闭'

const central = {
  enable_exit_node:'允许作为出口节点', exit_nodes:'出口节点列表',
  enable_manual_routes:'指定路由接收范围', route_ids:'接收的子网路由', excluded_route_ids:'排除的子网路由', routes:'额外接收网段', socks5_port:'SOCKS5 端口',
} as const

type Key = Exclude<keyof Advanced,keyof typeof central>
type KeyOf<V> = {[K in Key]: Required<Advanced>[K] extends V ? K : never}[Key]
type Algorithm = 'encryption_algorithm'|'data_compress_algo'
export type AdvancedOption = {name:string; note:string; constraint?:string} & (
  {id:KeyOf<boolean>; kind:'flag'} |
  {id:Algorithm; kind:'algorithm'; choices:{value:string; label:string}[]} |
  {id:KeyOf<string[]>; kind:'lines'; placeholder:string} |
  {id:Exclude<KeyOf<string>,Algorithm>; kind:'text'; placeholder:string} |
  {id:KeyOf<number>; kind:'number'; placeholder:string}
)

// These are the fields owned by the defaults / node editor. Route and service
// keys share the policy's storage but must never be reset by this editor.
export const groups:{name:string;items:AdvancedOption[]}[]=[
  {name:'监听与网卡',items:[
    {kind:'lines',id:'listener_urls',name:'监听地址',note:'自定义列表替代组网端口。每行一个地址，支持 TCP、UDP、WG、QUIC、WS、WSS 和 FakeTCP。',constraint:'清空自定义列表会停止监听。',placeholder:'不监听'},
    {kind:'lines',id:'mapped_listeners',name:'监听映射',note:'每行一个外部可达地址。端口映射需在网关上另行配置。',placeholder:'tcp://203.0.113.8:11010'},
    {kind:'flag',id:'disable_upnp',name:'自动端口映射',note:'允许通过 UPnP 或 NAT-PMP 在网关上开放端口。'},
    {kind:'flag',id:'bind_device',name:'仅使用物理网卡',note:'避免经其他虚拟网络建立连接。'},
    {kind:'flag',id:'no_tun',name:'TUN 虚拟网卡',note:'关闭后，主机应用通常需要经代理访问其他节点。'},
    {kind:'text',id:'dev_name',name:'TUN 接口名称',note:'同机运行多个网络时，接口名称不能重复。',placeholder:'自动命名'},
    {kind:'number',id:'socket_mark',name:'套接字标记',note:'Linux 策略路由使用的十进制标记，0 也会下发。',placeholder:'不设置'},
  ]},
  {name:'直连与打洞',items:[
    {kind:'flag',id:'disable_p2p',name:'允许 P2P',note:'自动建立点对点连接。要求主动直连的节点仍可发起连接。'},
    {kind:'flag',id:'p2p_only',name:'仅允许直连',note:'不经其他节点中转。',constraint:'开启后，直连失败时目标将不可达。'},
    {kind:'flag',id:'lazy_p2p',name:'按需直连',note:'有流量时再尝试建立 P2P 连接。'},
    {kind:'flag',id:'need_p2p',name:'要求主动直连',note:'即使对端按需直连，也要求它主动连接本节点。'},
    {kind:'flag',id:'disable_sym_hole_punching',name:'对称 NAT 打洞',note:'针对对称 NAT 尝试 UDP 打洞。默认跟随 UDP 打洞。'},
  ]},
  {name:'访问与中继',items:[
    {kind:'flag',id:'enable_private_mode',name:'私有模式',note:'拒绝其他网络的节点通过本节点握手或中转。'},
    {kind:'algorithm',id:'encryption_algorithm',name:'加密算法',note:'托管网络始终加密。',constraint:'请确认对端使用兼容的算法。',choices:[
      {value:'aes-gcm',label:'AES-GCM'},{value:'aes-256-gcm',label:'AES-256-GCM'},
      {value:'chacha20',label:'ChaCha20'},
    ]},
    {kind:'lines',id:'relay_network_whitelist',name:'中继网络白名单',note:'每行一个网络名或通配符。留空不额外限制，仍受私有模式和中继开关约束。',placeholder:'不限网络'},
    {kind:'flag',id:'relay_all_peer_rpc',name:'转发所有对端 RPC',note:'允许白名单外的对端经本节点交换建连信令。'},
    {kind:'flag',id:'prefer_peer_relay',name:'优先经凭证节点转发',note:'优先使用已能转发到目标的凭证节点。'},
    {kind:'flag',id:'enable_udp_broadcast_relay',name:'UDP 广播中继',note:'转发物理网卡的本机 UDP 广播。',constraint:'仅限 Windows，需管理员权限。'},
  ]},
  {name:'代理与转发',items:[
    {kind:'flag',id:'enable_kcp_proxy',name:'KCP 代理',note:'尝试通过 KCP 传输 TCP 流量。'},
    {kind:'flag',id:'disable_kcp_input',name:'允许 KCP 入站',note:'接受其他节点的 KCP 代理连接。默认关闭，开启后来源地址可能不可信。'},
    {kind:'flag',id:'enable_quic_proxy',name:'QUIC 代理',note:'尝试通过 QUIC 传输 TCP 流量。'},
    {kind:'flag',id:'disable_quic_input',name:'允许 QUIC 入站',note:'接受其他节点的 QUIC 代理连接。默认关闭，开启后来源地址可能不可信。'},
    {kind:'flag',id:'use_smoltcp',name:'用户态协议栈',note:'使用 smoltcp 处理代理流量。'},
    {kind:'flag',id:'proxy_forward_by_system',name:'系统内核转发',note:'使用系统内核转发子网流量，停用内置 NAT。'},
  ]},
  {name:'传输与性能',items:[
    {kind:'text',id:'instance_recv_bps_limit',name:'接收限速（B/s）',note:'单个网络实例每秒接收的字节数。填写正整数，留空不限速。',placeholder:'不限速'},
    {kind:'algorithm',id:'data_compress_algo',name:'数据压缩',note:'压缩传输数据会增加处理开销。',choices:[
      {value:'none',label:'不压缩'},{value:'zstd',label:'Zstd'},{value:'lzo',label:'LZO'},
    ]},
    {kind:'flag',id:'multi_thread',name:'多线程运行',note:'使用多个线程处理网络任务。'},
    {kind:'flag',id:'enable_udp_fec',name:'UDP 前向纠错',note:'双方均支持 FEC 时，一端开启即可双向纠错。'},
    {kind:'flag',id:'enable_udp_fec_kcp',name:'KCP 前向纠错',note:'启用 UDP 纠错时，将 KCP 代理流量纳入纠错范围。'},
    {kind:'flag',id:'enable_udp_fec_quic',name:'QUIC 前向纠错',note:'启用 UDP 纠错时，将 QUIC 代理流量纳入纠错范围。'},
  ]},
  {name:'IPv6 地址',items:[
    {kind:'flag',id:'disable_ipv6',name:'启用 IPv6',note:'允许节点使用 IPv6 建立网络连接。'},
    {kind:'flag',id:'dhcpv6',name:'DHCPv6',note:'为虚拟网卡自动分配 IPv6 地址。'},
    {kind:'text',id:'dhcp_ipv6_cidr',name:'DHCPv6 网段',note:'填写用于自动分配地址的 IPv6 前缀。',placeholder:'fd00:42::/64'},
    {kind:'flag',id:'ipv6_public_addr_auto',name:'自动获取公网 IPv6',note:'从共享 IPv6 子网的节点获取公网地址。'},
    {kind:'flag',id:'ipv6_public_addr_provider',name:'共享公网 IPv6',note:'将公网 IPv6 前缀共享给其他节点。'},
    {kind:'text',id:'ipv6_public_addr_prefix',name:'公网 IPv6 前缀',note:'填写本节点用于共享的 IPv6 前缀。',placeholder:'2001:db8:42::/64'},
  ]},
]

export const advancedOptions=groups.flatMap(group=>group.items)
const byKey=new Map<string,AdvancedOption>(advancedOptions.map(item=>[item.id,item]))

export function advancedName(key:string) {
  if (key==='disable_encryption') return '传输加密'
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

// The managed compiler's implicit values when neither policy level specifies a key.
export function implicitValue(option:AdvancedOption,udpPunch:boolean,port:number) {
  switch(option.kind) {
    case 'algorithm': return option.choices[0].value
    case 'flag': return option.id==='disable_sym_hole_punching' ? !udpPunch :
      ['disable_ipv6','disable_upnp','disable_kcp_input','disable_quic_input','enable_private_mode','multi_thread'].includes(option.id)
    case 'lines': return option.id==='listener_urls' ? ['tcp://0.0.0.0:'+port,'udp://0.0.0.0:'+port] : []
    case 'text': return ''
    case 'number': return undefined
  }
}

export function customNames(settings:Partial<Settings>) {
  return [
    ...options.filter(({id})=>settings[id]!==undefined),
    ...advancedOptions.filter(({id})=>settings.advanced?.[id]!==undefined),
  ].map(({name})=>name)
}

export function restoreInherited(settings:Partial<Settings>) {
  const advanced={...settings.advanced}
  for (const {id} of advancedOptions) delete advanced[id]
  return Object.keys(advanced).length ? {advanced} : {}
}

// Preserve blank lines while typing. Preview and publish both use the same
// cleaned arrays, including an explicit [] when the list is cleared.
export function normalizeSettings(values:Partial<Settings>) {
  if (!values.advanced) return values
  const advanced={...values.advanced}
  for (const option of advancedOptions) {
    if (option.kind==='lines' && advanced[option.id]) {
      advanced[option.id]=advanced[option.id]!.map(item=>item.trim()).filter(Boolean)
    }
  }
  return {...values,advanced}
}

function parseIpv6Cidr(value:string):{groups:number[];prefix:number}|null {
  const slash=value.indexOf('/')
  if (slash<0 || value.indexOf('/',slash+1)>=0) return null
  const addr=value.slice(0,slash)
  const prefixStr=value.slice(slash+1)
  if (!/^\d{1,3}$/.test(prefixStr)) return null
  const prefix=Number(prefixStr)
  if (prefix<0 || prefix>128) return null
  const parts=addr.split('::')
  if (parts.length>2) return null
  const left=parts[0]?parts[0].split(':'):[]
  const right=parts[1]?parts[1].split(':'):[]
  if (parts.length===1 && left.length!==8) return null
  if (parts.length===2 && left.length+right.length>=8) return null
  const parsePart=(p:string)=>/^[0-9a-f]{1,4}$/i.test(p)?parseInt(p,16):-1
  const l=left.map(parsePart), r=right.map(parsePart)
  if (l.some(v=>v<0) || r.some(v=>v<0)) return null
  const missing=8-l.length-r.length
  const groups=[...l,...Array<number>(missing).fill(0),...r]
  return {groups,prefix}
}

function ipv6PrefixError(value:string,dhcp:boolean) {
  const parsed=parseIpv6Cidr(value)
  if (!parsed) return dhcp?'请输入有效的 IPv6 网段，例如 fd00:42::/64。':'请输入有效的公网 IPv6 前缀，例如 2001:db8:42::/64。'
  const {groups,prefix}=parsed
  // Check host bits are zero for network address.
  for (let i=0;i<8;i++) {
    const bitStart=i*16
    if (bitStart>=prefix && groups[i]!==0) return 'IPv6 前缀须填写网络地址，主机位不能非零。'
    if (bitStart<prefix && bitStart+16>prefix) {
      const keep=prefix-bitStart
      const mask=(0xffff<<(16-keep))&0xffff
      if ((groups[i]&~mask)!==0) return 'IPv6 前缀须填写网络地址，主机位不能非零。'
    }
  }
  const first=groups[0]
  const ula=(first&0xfe00)===0xfc00
  const global=(first&0xe000)===0x2000
  if (dhcp) {
    if ((!ula && !global) || prefix>126 || prefix<1)
      return 'DHCPv6 需使用 fc00::/7 或 2000::/3 内的子网，前缀最长 /126。'
  } else {
    if (!global || prefix<1)
      return 'IPv6 公网前缀不能使用本地、组播或未指定地址。'
  }
  return ''
}

export function advancedErrors(values:Partial<Settings>) {
  const data=values.advanced??{}
  const errors:Partial<Record<Key,string>>={}
  const bps=data.instance_recv_bps_limit
  if (bps && (!/^\d{1,20}$/.test(bps) || BigInt(bps)===0n || BigInt(bps)>18446744073709551615n))
    errors.instance_recv_bps_limit='请输入 1 到 18446744073709551615 之间的整数，留空表示不限速。'
  const mark=data.socket_mark
  if (mark!==undefined && (!Number.isInteger(mark) || mark<0 || mark>4294967295))
    errors.socket_mark='请输入 0 到 4294967295 之间的整数，或恢复继承。'
  if (data.dhcp_ipv6_cidr) {
    const err=ipv6PrefixError(data.dhcp_ipv6_cidr,true)
    if (err) errors.dhcp_ipv6_cidr=err
  }
  if (data.ipv6_public_addr_prefix) {
    const err=ipv6PrefixError(data.ipv6_public_addr_prefix,false)
    if (err) errors.ipv6_public_addr_prefix=err
  }
  const name=data.dev_name
  const bytes=(value:string)=>new TextEncoder().encode(value).length
  if (name && (name!==name.trim() || /[\\/\p{Cc}]/u.test(name) || name==='.' || name==='..'))
    errors.dev_name='接口名称不能包含路径、控制字符或首尾空格。'
  else if (name && bytes(name)>64) errors.dev_name='接口名称最多 64 字节。'
  for (const key of ['listener_urls','mapped_listeners','relay_network_whitelist'] as const) {
    const rows=data[key]??[]
    if (rows.length>128) errors[key]='每个列表最多 128 项。'
    else if (new Set(rows).size!==rows.length) errors[key]='请移除重复的条目。'
    else if (key==='relay_network_whitelist') {
      if (rows.some(row=>/[\s,\p{Cc}]/u.test(row))) errors[key]='每行一个名称或通配符，不要包含空格和逗号。'
      else if (rows.some(row=>bytes(row)>128)) errors[key]='每个网络名或模式最多 128 字节。'
      else if (rows.length>1 && rows.includes('*')) errors[key]='通配符 * 不能与其他中继白名单条目同时填写。'
    } else if (rows.some(row=>bytes(row)>260)) errors[key]='每条地址最多 260 字节。'
    else if (rows.some(row=>{
      if (!/^(tcp|udp|quic|wg|wss?|faketcp):\/\/[^\s?#@/\p{Cc}]+\/?$/iu.test(row)) return true
      try {
        const {hostname,port}=new URL(row)
        return !hostname || port==='0'
      } catch {return true}
    })) errors[key]='每行填写一个组网地址，仅包含协议、主机和端口，例如 tcp://0.0.0.0:11010。'
  }
  return errors
}

export function advancedChanges(saved:Partial<Settings>, next:Partial<Settings>, defaults:Settings,
  member:boolean, oldPort:number, port:number) {
  const changes:string[]=[]
  for (const option of advancedOptions) {
    const {id,name}=option
    if (JSON.stringify(saved.advanced?.[id])===JSON.stringify(next.advanced?.[id])) continue
    const describe=(settings:Partial<Settings>,listen:number)=>{
      const value=settings.advanced?.[id]
      if (value!==undefined) return advancedText(id,value)
      const implicit=implicitValue(option,settings.udp_punch??defaults.udp_punch,listen)
      const inherited=member ? defaults.advanced?.[id]??implicit : implicit
      return (member?'继承':'默认')+'（'+advancedText(id,inherited)+'）'
    }
    changes.push(name+' · '+describe(saved,oldPort)+' → '+describe(next,port))
  }
  return changes
}
