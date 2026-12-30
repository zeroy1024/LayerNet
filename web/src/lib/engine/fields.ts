import type {SettingsSection} from '../navigation.ts'
import type {Advanced} from '../../api/engine.ts'
import type {Settings} from '../../api/policy.ts'

export const options: {id:Exclude<keyof Settings,'advanced'>; name:string; note:string}[] = [
  {id:'latency_first', name:'延迟优先', note:'优先选择延迟较低的路径。'},
  {id:'magic_dns', name:'Magic DNS', note:'通过节点名称解析虚拟地址。'},
  {id:'relay', name:'允许中继', note:'允许节点为其他成员转发流量。'},
  {id:'udp_punch', name:'UDP 打洞', note:'尝试通过 UDP 建立点对点连接。'},
  {id:'tcp_punch', name:'TCP 打洞', note:'尝试通过 TCP 建立点对点连接。'},
]
export const meshOptions = options.filter(option => option.id !== 'magic_dns')

export const central = {
  enable_exit_node:'允许作为出口节点', exit_nodes:'出口节点列表',
  enable_manual_routes:'指定路由接收范围', route_ids:'接收的子网路由', excluded_route_ids:'排除的子网路由', routes:'额外接收网段', socks5_port:'SOCKS5 端口',
} as const

export type Key = Exclude<keyof Advanced,keyof typeof central>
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
export const groups:{section:SettingsSection;name:string;flags:typeof options;items:AdvancedOption[]}[]=[
  {section:'general',name:'虚拟网卡',flags:[],items:[
    {kind:'flag',id:'no_tun',name:'TUN 虚拟网卡',note:'关闭后，主机应用通常需要经代理访问其他节点。'},
    {kind:'text',id:'dev_name',name:'TUN 接口名称',note:'同机运行多个网络时，接口名称不能重复。',placeholder:'自动命名'},
  ]},
  {section:'general',name:'IPv6 地址',flags:[],items:[
    {kind:'flag',id:'disable_ipv6',name:'启用 IPv6',note:'允许节点使用 IPv6 建立网络连接。'},
    {kind:'flag',id:'dhcpv6',name:'DHCPv6',note:'为虚拟网卡自动分配 IPv6 地址。'},
    {kind:'text',id:'dhcp_ipv6_cidr',name:'DHCPv6 网段',note:'填写用于自动分配地址的 IPv6 前缀。',placeholder:'fd00:42::/64'},
    {kind:'flag',id:'ipv6_public_addr_auto',name:'自动获取公网 IPv6',note:'从共享 IPv6 子网的节点获取公网地址。'},
    {kind:'flag',id:'ipv6_public_addr_provider',name:'共享公网 IPv6',note:'将公网 IPv6 前缀共享给其他节点。'},
    {kind:'text',id:'ipv6_public_addr_prefix',name:'公网 IPv6 前缀',note:'填写本节点用于共享的 IPv6 前缀。',placeholder:'2001:db8:42::/64'},
  ]},
  {section:'mesh',name:'监听与端口',flags:[],items:[
    {kind:'lines',id:'listener_urls',name:'监听地址',note:'自定义列表替代组网端口。每行一个地址，支持 TCP、UDP、WG、QUIC、WS、WSS 和 FakeTCP。',constraint:'清空自定义列表会停止监听。',placeholder:'不监听'},
    {kind:'lines',id:'mapped_listeners',name:'监听映射',note:'每行一个外部可达地址。端口映射需在网关上另行配置。',placeholder:'tcp://203.0.113.8:11010'},
    {kind:'flag',id:'disable_upnp',name:'自动端口映射',note:'允许通过 UPnP 或 NAT-PMP 在网关上开放端口。'},
    {kind:'flag',id:'bind_device',name:'仅使用物理网卡',note:'避免经其他虚拟网络建立连接。'},
  ]},
  {section:'mesh',name:'直连与打洞',flags:options.filter(o=>['udp_punch','tcp_punch'].includes(o.id)),items:[
    {kind:'flag',id:'disable_p2p',name:'允许 P2P',note:'自动建立点对点连接。要求主动直连的节点仍可发起连接。'},
    {kind:'flag',id:'p2p_only',name:'仅允许直连',note:'不经其他节点中转。',constraint:'开启后，直连失败时目标将不可达。'},
    {kind:'flag',id:'lazy_p2p',name:'按需直连',note:'有流量时再尝试建立 P2P 连接。'},
    {kind:'flag',id:'need_p2p',name:'要求主动直连',note:'即使对端按需直连，也要求它主动连接本节点。'},
    {kind:'flag',id:'disable_sym_hole_punching',name:'对称 NAT 打洞',note:'针对对称 NAT 尝试 UDP 打洞。默认跟随 UDP 打洞。'},
  ]},
  {section:'mesh',name:'路径选择与中继',flags:options.filter(o=>['latency_first','relay'].includes(o.id)),items:[
    {kind:'flag',id:'prefer_peer_relay',name:'优先经凭证节点转发',note:'优先使用已能转发到目标的凭证节点。'},
  ]},
  {section:'dns',name:'默认设置',flags:options.filter(o=>o.id==='magic_dns'),items:[]},
  {section:'security',name:'安全模式与加密',flags:[],items:[
    {kind:'algorithm',id:'encryption_algorithm',name:'加密算法',note:'托管网络始终加密。',constraint:'请确认对端使用兼容的算法。',choices:[
      {value:'aes-gcm',label:'AES-GCM'},{value:'aes-256-gcm',label:'AES-256-GCM'},
      {value:'chacha20',label:'ChaCha20'},
    ]},
    {kind:'flag',id:'enable_private_mode',name:'私有模式',note:'拒绝其他网络的节点通过本节点握手或中转。'},
  ]},
  {section:'security',name:'跨网络中继权限',flags:[],items:[
    {kind:'lines',id:'relay_network_whitelist',name:'中继网络白名单',note:'每行一个网络名或通配符。留空不额外限制，仍受私有模式和中继开关约束。',placeholder:'不限网络'},
    {kind:'flag',id:'relay_all_peer_rpc',name:'转发所有对端 RPC',note:'允许白名单外的对端经本节点交换建连信令。'},
  ]},
  {section:'engine',name:'传输代理',flags:[],items:[
    {kind:'flag',id:'enable_kcp_proxy',name:'KCP 代理',note:'尝试通过 KCP 传输 TCP 流量。'},
    {kind:'flag',id:'disable_kcp_input',name:'允许 KCP 入站',note:'接受其他节点的 KCP 代理连接。默认关闭，开启后来源地址可能不可信。'},
    {kind:'flag',id:'enable_quic_proxy',name:'QUIC 代理',note:'尝试通过 QUIC 传输 TCP 流量。'},
    {kind:'flag',id:'disable_quic_input',name:'允许 QUIC 入站',note:'接受其他节点的 QUIC 代理连接。默认关闭，开启后来源地址可能不可信。'},
  ]},
  {section:'engine',name:'数据转发',flags:[],items:[
    {kind:'flag',id:'use_smoltcp',name:'用户态协议栈',note:'使用 smoltcp 处理代理流量。'},
    {kind:'flag',id:'proxy_forward_by_system',name:'系统内核转发',note:'使用系统内核转发子网流量，停用内置 NAT。'},
    {kind:'flag',id:'enable_udp_broadcast_relay',name:'UDP 广播中继',note:'转发物理网卡的本机 UDP 广播。',constraint:'仅限 Windows，需管理员权限。'},
    {kind:'number',id:'socket_mark',name:'套接字标记',note:'Linux 策略路由使用的十进制标记，0 也会下发。',placeholder:'不设置'},
  ]},
  {section:'engine',name:'弱网优化',flags:[],items:[
    {kind:'flag',id:'enable_udp_fec',name:'UDP 前向纠错',note:'双方均支持 FEC 时，一端开启即可双向纠错。'},
    {kind:'flag',id:'enable_udp_fec_kcp',name:'KCP 前向纠错',note:'启用 UDP 纠错时，将 KCP 代理流量纳入纠错范围。'},
    {kind:'flag',id:'enable_udp_fec_quic',name:'QUIC 前向纠错',note:'启用 UDP 纠错时，将 QUIC 代理流量纳入纠错范围。'},
  ]},
  {section:'engine',name:'性能与资源',flags:[],items:[
    {kind:'text',id:'instance_recv_bps_limit',name:'接收限速（B/s）',note:'单个网络实例每秒接收的字节数。填写正整数，留空不限速。',placeholder:'不限速'},
    {kind:'algorithm',id:'data_compress_algo',name:'数据压缩',note:'压缩传输数据会增加处理开销。',choices:[
      {value:'none',label:'不压缩'},{value:'zstd',label:'Zstd'},{value:'lzo',label:'LZO'},
    ]},
    {kind:'flag',id:'multi_thread',name:'多线程运行',note:'使用多个线程处理网络任务。'},
  ]},
]

export const advancedOptions=groups.flatMap(group=>group.items)

export function customNames(settings:Partial<Settings>) {
  return [
    ...options.filter(({id})=>settings[id]!==undefined),
    ...advancedOptions.filter(({id})=>settings.advanced?.[id]!==undefined),
  ].map(({name})=>name)
}
