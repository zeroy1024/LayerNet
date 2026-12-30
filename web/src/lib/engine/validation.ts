import type {Settings} from '../../api/policy.ts'
import type {Key} from './fields.ts'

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
