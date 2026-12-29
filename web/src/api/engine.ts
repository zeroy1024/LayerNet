// Engine-specific options and local startup syntax stay out of resource types.
// Only embed the native management URL issued by the server in a shell command.
export function clientCommand(address: string) {
  if (!/^tcp:\/\/[a-zA-Z0-9.-]+:[0-9]{1,5}\/[a-f0-9]{64}$/.test(address)) {
    throw new Error('管理地址格式错误')
  }
  return `ET_CONFIG_SERVER='${address}' easytier-core --secure-mode=true`
}

export type Advanced = {
  disable_ipv6?:boolean
  enable_exit_node?:boolean
  no_tun?:boolean
  use_smoltcp?:boolean
  disable_p2p?:boolean
  relay_all_peer_rpc?:boolean
  multi_thread?:boolean
  bind_device?:boolean
  enable_kcp_proxy?:boolean
  disable_kcp_input?:boolean
  proxy_forward_by_system?:boolean
  enable_private_mode?:boolean
  enable_quic_proxy?:boolean
  disable_quic_input?:boolean
  disable_sym_hole_punching?:boolean
  p2p_only?:boolean
  lazy_p2p?:boolean
  need_p2p?:boolean
  disable_upnp?:boolean
  enable_udp_broadcast_relay?:boolean
  prefer_peer_relay?:boolean
  enable_udp_fec?:boolean
  enable_udp_fec_kcp?:boolean
  enable_udp_fec_quic?:boolean
  ipv6_public_addr_auto?:boolean
  listener_urls?:string[]
  mapped_listeners?:string[]
  dev_name?:string
  instance_recv_bps_limit?:string
  relay_network_whitelist?:string[]
  enable_manual_routes?:boolean
  route_ids?:string[]
  excluded_route_ids?:string[]
  routes?:string[]
  socks5_port?:number
  exit_nodes?:string[]
  socket_mark?:number
  data_compress_algo?:'none'|'zstd'|'lzo'
  encryption_algorithm?:'aes-gcm'|'aes-256-gcm'|'chacha20'
  ipv6_public_addr_provider?:boolean
  ipv6_public_addr_prefix?:string
  dhcpv6?:boolean
  dhcp_ipv6_cidr?:string
}
