import type {Snapshot} from '../../api/history.ts'
import type {Advanced} from '../../api/engine.ts'
import type {Settings} from '../../api/policy.ts'
import {advancedErrors} from '../../lib/engine/validation.ts'
import {addressListError,allowsPorts,entryError,portsError,protocolsError,resolveObjects,sortProtocols} from '../../lib/firewall.ts'
import {dnsKinds} from '../../api/network-options.ts'
import {vpnDeviceLimit,vpnNetworkLimit} from '../../lib/vpn.ts'
import {derpLimit,normalizeDerpUrl,regionError} from '../../lib/derp.ts'

export const maxImportSize=1024*1024
export const maxImportFileSize=2*1024*1024
export const validName=(name:string)=>name===name.trim() && name.length>0 && [...name].length<=48 && !/\p{Cc}/u.test(name)

// Only convert a strict draft. Credential policy is allowed, but never private
// keys, issued credentials or ET configuration. Cross-resource checks run in preview.
export async function parseDraft(raw:unknown):Promise<Snapshot>{
  const {z}=await import('zod')
  const opt=<T extends import('zod').ZodType>(schema:T)=>schema.nullable().optional().transform(v=>v===null?undefined:v)
  const id=z.guid().refine(value=>value===value.toLowerCase() && value!=='00000000-0000-0000-0000-000000000000')
  const name=z.string().refine(validName)
  const mtu=z.int().min(576).max(9000)
  const port=z.int().min(1).max(65535)
  const enabled=z.boolean()
  const prefix=z.union([z.literal(''),z.cidrv6()])
  const listeners=z.array(z.string().min(1).max(260)).max(128)
  const advanced=z.strictObject({
    disable_ipv6:opt(enabled),enable_exit_node:opt(enabled),no_tun:opt(enabled),
    use_smoltcp:opt(enabled),disable_p2p:opt(enabled),relay_all_peer_rpc:opt(enabled),multi_thread:opt(enabled),
    bind_device:opt(enabled),enable_kcp_proxy:opt(enabled),disable_kcp_input:opt(enabled),proxy_forward_by_system:opt(enabled),
    enable_private_mode:opt(enabled),enable_quic_proxy:opt(enabled),disable_quic_input:opt(enabled),disable_sym_hole_punching:opt(enabled),
    p2p_only:opt(enabled),lazy_p2p:opt(enabled),need_p2p:opt(enabled),disable_upnp:opt(enabled),enable_udp_broadcast_relay:opt(enabled),
    prefer_peer_relay:opt(enabled),enable_udp_fec:opt(enabled),enable_udp_fec_kcp:opt(enabled),enable_udp_fec_quic:opt(enabled),
    ipv6_public_addr_auto:opt(enabled),ipv6_public_addr_provider:opt(enabled),ipv6_public_addr_prefix:opt(prefix),
    dhcpv6:opt(enabled),dhcp_ipv6_cidr:opt(prefix),dev_name:opt(z.string().max(64)),socket_mark:opt(z.uint32()),
    listener_urls:opt(listeners),mapped_listeners:opt(listeners),relay_network_whitelist:opt(z.array(z.string().min(1).max(128)).max(128)),
    data_compress_algo:opt(z.enum(['none','zstd','lzo'])),encryption_algorithm:opt(z.enum(['aes-gcm','aes-256-gcm','chacha20'])),
    instance_recv_bps_limit:opt(z.string().max(20)),socks5_port:opt(z.int().min(0).max(65535)),
    enable_manual_routes:opt(enabled),route_ids:opt(z.array(id).max(128)),excluded_route_ids:opt(z.array(id).max(128)),routes:opt(z.array(z.cidrv4()).max(128)),exit_nodes:opt(z.array(z.ipv4()).max(128)),
  } satisfies Record<keyof Advanced,unknown>)
    .transform(obj=>Object.fromEntries(Object.entries(obj).filter(([,v])=>v!==undefined)) as Advanced)
    .refine(value=>!Object.keys(advancedErrors({advanced:value})).length)
  const flags=z.strictObject({
    latency_first:z.boolean(),magic_dns:z.boolean(),relay:z.boolean(),udp_punch:z.boolean(),tcp_punch:z.boolean(),
    advanced:opt(advanced),
  })
  const overrideFlags=z.strictObject({
    latency_first:opt(z.boolean()),magic_dns:opt(z.boolean()),relay:opt(z.boolean()),udp_punch:opt(z.boolean()),tcp_punch:opt(z.boolean()),
    advanced:opt(advanced),
  }).transform(obj=>Object.fromEntries(Object.entries(obj).filter(([,v])=>v!==undefined)) as Partial<Settings>)
  const dnsName=z.string().min(1).max(255).refine(value=>value.trim()===value && !/\p{Cc}/u.test(value))
  const ttl=opt(z.uint32())
  const record=z.strictObject({
    name:dnsName,kind:z.enum(dnsKinds),ttl,
    value:z.string().min(1).refine(value=>new TextEncoder().encode(value).length<=4096),
  })
  const zone=z.strictObject({origin:dnsName,ttl,records:z.array(record).max(1024)})
  const dns=z.strictObject({domain:opt(dnsName),zones:opt(z.array(zone).max(64))})
    .refine(value=>!!value.domain || !!value.zones?.length)
    .refine(value=>(value.zones??[]).reduce((sum,zone)=>sum+zone.records.length,0)<=1024)
  const grant=z.strictObject({expiry_unix:z.int().min(1).max(253402300799),allow_relay:enabled,reusable:enabled})
  const peer=z.string().max(260).regex(/^(tcp|udp|quic|wss?):\/\/[^\s/?#@]+\/?$/i)
  const publicKey=z.base64().regex(/^[A-Za-z0-9+/]{43}=$/)
  const endpoint=z.strictObject({
    url:z.string().refine(value=>!!normalizeDerpUrl(value)),region:opt(z.string().refine(value=>!regionError(value))),enabled,
  })
  const networkOptions=z.strictObject({
    derp:opt(z.strictObject({enabled,endpoints:z.array(endpoint).max(derpLimit)})),
    dns:opt(dns),
    peer_keys:opt(z.record(peer,publicKey)),credentials:opt(z.record(id,grant)),
  })
  const gateway={id,name,node_id:id,enabled}
  const action=z.enum(['allow','deny'])
  const proto=z.enum(['any','tcp','udp','icmp'])
  const entry=z.string().min(1).refine(value=>!entryError(value))
  const addressObject=z.strictObject({
    id,name,
    entries:opt(z.array(entry).max(128)),
    children:opt(z.array(id).max(64)),
  })
  const rawAddresses=z.array(z.string().min(1)).max(128)
  const ports=z.string().max(512).refine(value=>!portsError(value))
  const allowed_ips=opt(z.array(z.cidrv4()).max(128))
  const device=z.strictObject({id,name,ip:z.ipv4(),allowed_ips,enabled,portal_id:id})
  const input=z.strictObject({
    name,cidr:z.cidrv4(),mtu,
    nodes:z.array(z.strictObject({
      id,name:z.string().max(32).regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/),
      ip:z.ipv4(),mtu_override:mtu.nullable().optional().transform(v=>v??null),
    })).max(512),
    policy:z.strictObject({
      defaults:flags,overrides:z.record(id,overrideFlags),
      network_options:opt(networkOptions),
      peers:z.array(z.string().max(260)).max(32),peer_owners:opt(z.record(z.string().max(260),id)),
      listen_port:opt(port),ipv4_pool:opt(z.strictObject({automatic:z.boolean(),start:z.ipv4(),end:z.ipv4()})),
      routes:z.array(z.strictObject({...gateway,cidr:z.cidrv4(),mapped_cidr:opt(z.cidrv4())})).max(512),
      services:z.array(z.strictObject({
        ...gateway,protocol:z.enum(['udp','tcp']),bind_ip:z.ipv4(),bind_port:port,target_ip:z.ipv4(),target_port:port,
      })).max(512),
      firewall:z.strictObject({
        default_action:action,
        objects:opt(z.array(addressObject).max(256)),
        rules:z.array(z.strictObject({
          id,name,enabled,sources:rawAddresses,destinations:rawAddresses,
          protocols:z.array(proto).min(1).max(4).refine(values=>!protocolsError(values)).transform(sortProtocols),
          source_ports:ports.optional(),ports,action,
        }).refine(r=>allowsPorts(r.protocols)||(!r.ports&&!r.source_ports))).max(512),
      }).refine(fw=>{
        const objs = fw.objects ?? []
        const resolved=resolveObjects(objs)
        if (resolved.error) return false
        return fw.rules.every(r=>!addressListError(r.sources,resolved.map) && !addressListError(r.destinations,resolved.map))
      }),
      vpn:z.array(z.strictObject({
        ...gateway,listen_port:port,endpoint:opt(z.string().max(260)),
      })).max(128),
      vpn_networks:opt(z.array(z.strictObject({
        id,name,cidr:z.cidrv4(),enabled,portal_ids:z.array(id).max(128),allowed_ips,
        clients:z.array(device).max(vpnDeviceLimit),
      })).max(vpnNetworkLimit)),
    }),
  })
  const result=input.safeParse(raw)
  if(!result.success)throw Error('草稿格式或字段无效。请使用离线转换工具生成 JSON，不要选择 ET 原始配置。')
  const draft:Snapshot=result.data
  const nodes=draft.nodes
  const prefixes=new Map(draft.policy.routes.map(route=>[route.id,route]))
  for (const [owner, settings] of [['',draft.policy.defaults] as const,...Object.entries(draft.policy.overrides)]) {
    const {route_ids:ids=[],excluded_route_ids:excluded=[],routes=[]}=settings.advanced??{}
    if (ids.length+routes.length>128 || new Set(ids).size!==ids.length || new Set(excluded).size!==excluded.length)
      throw Error('路由接收最多 128 项，不能重复选择。')
    if ([...ids,...excluded].some(id=>!prefixes.has(id) || prefixes.get(id)?.node_id===owner))
      throw Error('路由接收中存在未知路由或节点自身发布的路由。')
  }
  const intent=draft.policy.network_options
  if(intent?.derp){
    const {enabled,endpoints}=intent.derp
    if(enabled && !endpoints.some(e=>e.enabled)) throw Error('开启 DERP 至少需要一个启用的中继地址。')
    if(new Set(endpoints.map(e=>normalizeDerpUrl(e.url))).size!==endpoints.length) throw Error('DERP 中继地址重复。')
  }
  const grants=Object.keys(intent?.credentials??{})
  const keys=Object.keys(intent?.peer_keys??{})
  if(keys.some(url=>!draft.policy.peers.includes(url)))
    throw Error('对端公钥必须对应草稿中已有的对端地址。')
  if(grants.length && (grants.length>=nodes.length || grants.some(id=>!nodes.some(n=>n.id===id))))
    throw Error('凭证需绑定已有节点，并至少保留一个使用网络身份的正式节点。')
  if(new Set(nodes.map(n=>n.id)).size!==nodes.length || new Set(nodes.map(n=>n.ip)).size!==nodes.length ||
    new Set(nodes.map(n=>n.name.toLowerCase())).size!==nodes.length)
    throw Error('节点 ID、节点名或虚拟 IP 重复，请核对草稿。')
  return draft
}
