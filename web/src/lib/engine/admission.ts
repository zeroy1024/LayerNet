import type {NetworkNode} from '../../api/networks.ts'

// The current management API describes a finished observation in its error
// text. Only the server can authorize adoption against the live instance.
export function nodeActions(node:NetworkNode) {
  const reviewed=node.state==='applied' || !!node.error?.startsWith('仅观察')
  return {
    canActivate:node.observing && node.online && reviewed,
    canRetry:!node.observing && node.online && node.state==='error',
  }
}
