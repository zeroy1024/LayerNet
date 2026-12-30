import type {AdvancedOption} from './fields.ts'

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
