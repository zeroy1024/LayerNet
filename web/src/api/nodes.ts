import {request} from './client.ts'
import {pathOf, type Enrollment, type Network, type NetworkNode} from './networks.ts'

export const nodeApi = {
  addNode: (network: Network, data: {name: string; ip?: string; mtu_override?: number | null; revision?: number}) =>
    request<Enrollment>(pathOf(network) + '/nodes', 'POST', data),
  rotate: (network: Network, node: NetworkNode) =>
    request<Enrollment>(pathOf(network, node) + '/rotate', 'POST', {revision: network.revision}),
  revoke: (network: Network, node: NetworkNode) =>
    request<void>(pathOf(network, node) + '/revoke', 'POST', {revision: network.revision}),
  activate: (network: Network, node: NetworkNode, confirmation: string) =>
    request<void>(pathOf(network,node)+'/activate', 'POST', {
      revision:network.revision, confirm_name:confirmation, instance_id:node.instance_id,
    }),
  retry: (network: Network, node: NetworkNode) =>
    request<void>(pathOf(network,node)+'/retry', 'POST', {revision:network.revision}),
}
