import type {Advanced} from '../policy'

const fields = {
  manual: ['enable_manual_routes','routes'],
  exit: ['enable_exit_node','exit_nodes'],
  socks5: ['socks5_port'],
} as const
export type Section = keyof typeof fields

export function forwardingSource(section:Section, own:Advanced = {}) {
  const keys = fields[section]
  const count = keys.filter(key=>own[key]!==undefined || (key==='routes' && (own.route_ids!==undefined || own.excluded_route_ids!==undefined))).length
  return !count ? '继承' : count===keys.length ? '单独设置' : '部分覆盖'
}

// Only touch fields belonging to this page. An empty list / port 0 is a
// deliberate override; undefined removes that override.
export function forwardingPatch(section:Section, enabled:boolean|undefined, addresses:string[]|undefined, port:number, routeIds?:string[]):Advanced {
  switch (section) {
    case 'manual': return {enable_manual_routes:enabled,routes:addresses,route_ids:routeIds}
    case 'exit': return {enable_exit_node:enabled,exit_nodes:addresses}
    case 'socks5': return {socks5_port:enabled===undefined ? undefined : enabled ? port : 0}
  }
}

export function forwardingValues(section:Section, settings:Advanced = {}, ownIp?:string) {
  switch (section) {
    case 'manual': return {enabled:settings.enable_manual_routes,addresses:settings.routes,routeIds:settings.route_ids}
    case 'exit': return {enabled:settings.enable_exit_node,addresses:settings.exit_nodes?.filter(ip=>ip!==ownIp)}
    case 'socks5': return {enabled:settings.socks5_port===undefined ? undefined : settings.socks5_port>0, port:settings.socks5_port}
  }
}
