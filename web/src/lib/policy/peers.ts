import type {Policy} from '../../api/policy.ts'

export type Members = {id:string;name:string;ip:string}[]
export type PeerRow = {url:string;owner:string;publicKey?:string}

// Keep ownership on the row while the user edits its URL. Rebuild the
// address-keyed mapping only after checking for collisions and missing owners.
export function peerRows(policy:Policy):PeerRow[] {
  const owners = new Map(Object.entries(policy.peer_owners ?? {}))
  return policy.peers.map(url=>({url,owner:owners.get(url) ?? '',publicKey:policy.network_options?.peer_keys?.[url]??''}))
}

function validAddress(url:string) {
  if (url.length>260) return false
  if (!/^(tcp|udp|quic|wss?):\/\/[^\s/?#@]+\/?$/i.test(url)) return false
  try {
    const {hostname,protocol,port} = new URL(url)
    return !!hostname && (Number(port)>0 || (!port && (protocol==='ws:' || protocol==='wss:')))
  } catch { return false }
}

export function rowProblem(rows:PeerRow[], nodes:Members) {
  const index = rows.findIndex(r=>r.owner && !nodes.some(n=>n.id===r.owner))
  if (index>=0) return {index, field:'owner', message:'关联节点不在当前网络中，请重新选择。'}
  const seen = new Set<string>()
  for (const [index,row] of rows.entries()) {
    const url = row.url.trim()
    if (!url) return {index, field:'url', message:'请填写对端地址或移除空行。'}
    if (seen.has(url)) return {index, field:'url', message:'对端地址不能重复。'}
    if (/^derp:/i.test(url)) return {index,field:'url',message:'请在「设置 → 组网与中继」的 DERP 中继中管理此地址。'}
    if (!validAddress(url)) return {index, field:'url',
      message:'请填写有效的 TCP、UDP、QUIC、WS 或 WSS 地址，仅含协议、主机和端口。'}
    if(row.publicKey?.trim() && !/^[A-Za-z0-9+/]{43}=$/.test(row.publicKey.trim()))
      return {index,field:'key',message:'请填写完整的 32 字节 Base64 公钥，或留空。'}
    seen.add(url)
  }
}

export function peerPlan(policy:Policy, rows:PeerRow[], nodes:Members) {
  const peers = rows.map(r=>r.url.trim())
  const owners = Object.entries(policy.peer_owners ?? {})
  if (owners.some(([url,id])=>!policy.peers.includes(url) || !id))
    return {policy,error:'关联记录缺少对端地址或节点 ID，请先核对原配置。'}
  if (rows.length>32) return {policy,error:'最多设置 32 个对端地址。'}
  const problem = rowProblem(rows,nodes)
  if (problem) return {policy,error:problem.message}
  const bindings:[string,string][] = []
  rows.forEach(({owner},i)=>{if(owner)bindings.push([peers[i],owner])})
  const result={...policy}
  const keys=Object.fromEntries(rows.filter(r=>r.publicKey?.trim()).map(r=>[r.url.trim(),r.publicKey!.trim()]))
  if (Object.keys(keys).length || policy.network_options?.peer_keys) {
    const options={...policy.network_options}
    if (Object.keys(keys).length) options.peer_keys=keys
    else delete options.peer_keys
    result.network_options=Object.keys(options).length ? options : undefined
  }
  return {policy:{...result,peers,peer_owners:bindings.length ? Object.fromEntries(bindings) : undefined},error:''}
}

export function ownerName(id:string|undefined,nodes:Members) {
  if (!id) return '外部节点'
  const node = nodes.find(n=>n.id===id)
  return node ? node.name+' · '+node.ip : '未知节点 · '+id
}

export function peerChanges(before:Policy,after:Policy,nodes:Members) {
  const changes:string[] = []
  for (const url of new Set([...before.peers,...after.peers])) {
    const from = before.peer_owners?.[url], to = after.peer_owners?.[url]
    if (before.network_options?.peer_keys?.[url]!==after.network_options?.peer_keys?.[url])
      changes.push(url+(after.network_options?.peer_keys?.[url]?' · 绑定对端公钥':' · 移除公钥绑定'))
    if (!after.peers.includes(url)) changes.push('移除 '+url+'（'+ownerName(from,nodes)+'）')
    else if (!before.peers.includes(url)) changes.push('添加 '+url+'（'+ownerName(to,nodes)+'）')
    else if (from!==to) changes.push(url+' · 关联节点 '+ownerName(from,nodes)+' → '+ownerName(to,nodes))
  }
  if (!changes.length && before.peers.some((url,i)=>url!==after.peers[i])) changes.push('调整对端地址顺序')
  return changes
}
