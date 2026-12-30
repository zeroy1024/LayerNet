import type {Policy} from '../api/policy.ts'
import type {NetworkOptions} from '../api/network-options.ts'

export {stamp as formatGrantDate} from './time.ts'

export function withOptions(policy:Policy,options:NetworkOptions) {
  return {...policy,network_options:Object.values(options).some(Boolean)?options:undefined}
}
