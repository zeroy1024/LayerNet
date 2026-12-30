import type {Policy} from '../api/policy.ts'
import type {NetworkOptions} from '../api/network-options.ts'

export const formatGrantDate = (epoch:number)=>new Date(epoch*1000).toLocaleString('zh-CN',{hour12:false})

export function withOptions(policy:Policy,options:NetworkOptions) {
  return {...policy,network_options:Object.values(options).some(Boolean)?options:undefined}
}
