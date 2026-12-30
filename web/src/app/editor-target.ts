import type {Network} from '@/api'

export type Modal =
  | {kind: 'create'}
  | {kind: 'edit'|'enroll'|'remove'; network: Network; node?: string}
  | {kind: 'revoke'; network: Network; node: string}

export function editorTarget(modal:Modal|undefined,networks:Network[],overviewError?:string) {
  // Retain the original reference through the exit animation, but never let
  // a missing target silently turn a node edit into a network edit.
  const editor = modal && modal.kind !== 'create' ? modal : undefined
  const liveNetwork = editor && networks.find(n => n.id === editor.network.id)
  const liveNode = editor?.node ? liveNetwork?.nodes.find(n => n.id === editor.node) : undefined
  const editing = liveNetwork ?? editor?.network
  const node = liveNode ?? editor?.network.nodes.find(n => n.id === editor.node)
  const unavailable = overviewError ?? (editor && (!liveNetwork || (editor.node && !liveNode))
    ? '该网络或节点已移除，请关闭后重新选择。' : undefined)
  return {editor,editing,node,unavailable}
}
