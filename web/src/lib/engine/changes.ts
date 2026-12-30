import type {Settings} from '../../api/policy.ts'
import {advancedOptions} from './fields.ts'
import {implicitValue} from './defaults.ts'
import {advancedText} from './presentation.ts'

export function advancedChanges(saved:Partial<Settings>, next:Partial<Settings>, defaults:Settings,
  member:boolean, oldPort:number, port:number) {
  const changes:string[]=[]
  for (const option of advancedOptions) {
    const {id,name}=option
    if (JSON.stringify(saved.advanced?.[id])===JSON.stringify(next.advanced?.[id])) continue
    const describe=(settings:Partial<Settings>,listen:number)=>{
      const value=settings.advanced?.[id]
      if (value!==undefined) return advancedText(id,value)
      const implicit=implicitValue(option,settings.udp_punch??defaults.udp_punch,listen)
      const inherited=member ? defaults.advanced?.[id]??implicit : implicit
      return (member?'继承':'默认')+'（'+advancedText(id,inherited)+'）'
    }
    changes.push(name+' · '+describe(saved,oldPort)+' → '+describe(next,port))
  }
  return changes
}
