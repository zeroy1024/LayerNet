import type {ChangeNotice} from '@/lib/policy/deployment'
import type {Network} from '@/api/networks'
import type {Policy} from '@/api/policy'
import type {Telemetry} from '@/api/telemetry'

export interface Scope {
  focus?:string
  matches?:string[]
  network: Network
  policy: Policy
  stats?: Telemetry
  statsPending?: boolean
  unavailable?: string
  retryPolicy?: () => void
  onSuccess:ChangeNotice
  enroll: () => void
}
