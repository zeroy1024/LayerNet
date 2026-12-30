import {useId, useState} from 'react'
import {useForm} from 'react-hook-form'
import {CircleAlert} from 'lucide-react'
import {api, message, type Network} from '@/api'
import {addressCapacity, nameError, cidrError, mtuLimits, mtuError, networkHints, networkPool} from '@/lib/network-fields'
import {
  Alert, AlertDescription, Button, Dialog, DialogContent, DialogHeader, DialogTitle,
  DialogDescription, DialogFooter, Field, FieldLabel, HelpLabel, FieldDescription, FieldError,
  Input, ScrollPanel,
} from '@/components/ui'
import {useDraftOverlay} from '@/components/draft-guard'
import {preventRepeat} from '@/hooks/use-review-step'

interface CreationProps {
  onClose: () => void
  onSuccess: (network: Network) => void
}

type NetworkFields = Pick<Network, 'name' | 'cidr' | 'mtu'>

export function CreateNetwork({onClose, onSuccess}: CreationProps) {
  const id = useId()
  const {register, handleSubmit, watch, formState:{errors, isSubmitting, isDirty}} = useForm<NetworkFields>({
    defaultValues:{name:'', cidr:'10.42.0.0/24', mtu:1380},
  })
  const [error, setError] = useState('')
  const cidr = watch('cidr').trim()
  const pool = cidrError(cidr) ? null : networkPool({cidr})
  const {rootProps, close, guard} = useDraftOverlay(onClose, isSubmitting, isDirty)
  const submit = handleSubmit(async fields => {
    if (!rootProps.open || isSubmitting) return
    setError('')
    try {
      const network = await api.createNetwork({name:fields.name.trim(), cidr:fields.cidr.trim(), mtu:fields.mtu})
      onSuccess(network)
      close()
    } catch (e) { setError(message(e)) }
  })
  return (
    <Dialog {...rootProps}>
      <DialogContent showCloseButton={!isSubmitting}>
        <DialogHeader>
          <DialogTitle>新建网络</DialogTitle>
          <DialogDescription className="sr-only">设置网络名称、IPv4 地址范围和节点默认 MTU。</DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={submit} onKeyDownCapture={preventRepeat} onChange={()=>setError('')} autoComplete="off"
          aria-describedby={error ? id+'-error' : undefined}>
          <ScrollPanel className="body-fields">
            <Field data-invalid={!!errors.name}><FieldLabel><span>网络名称</span>
              <Input required maxLength={48} placeholder={networkHints.name} disabled={isSubmitting}
                aria-invalid={!!errors.name} aria-describedby={errors.name ? id+'-name' : undefined}
                {...register('name',{validate:value=>nameError(value)||true})}/>
            </FieldLabel><FieldError id={id+'-name'}>{errors.name?.message}</FieldError></Field>
            <Field data-invalid={!!errors.cidr}>
              <HelpLabel htmlFor={id+'-cidr-input'} label="IPv4 地址范围" descriptionId={id+'-range'}
                help={networkHints.subnet+'VPN 设备使用独立的地址池。'}/>
              <Input id={id+'-cidr-input'} placeholder={networkHints.cidr} required spellCheck={false} disabled={isSubmitting} aria-invalid={!!errors.cidr}
                aria-describedby={id+'-range'+(pool?' '+id+'-capacity':'')+(errors.cidr ? ' '+id+'-cidr' : '')}
                {...register('cidr',{validate:value=>cidrError(value)||true})}/>
              {pool && <FieldDescription id={id+'-capacity'} role="status">
                {pool.start} – {pool.end} · {addressCapacity(cidr)} 个地址
              </FieldDescription>}
              <FieldError id={id+'-cidr'}>{errors.cidr?.message}</FieldError>
            </Field>
            <Field data-invalid={!!errors.mtu}>
              <HelpLabel htmlFor={id+'-mtu-input'} label="默认 MTU（字节）" help={'范围 '+mtuLimits.min+' 至 '+mtuLimits.max+' 字节。新节点默认继承，可在节点配置中单独覆盖。'} descriptionId={id+'-default'}/>
              <Input id={id+'-mtu-input'} {...mtuLimits} disabled={isSubmitting} aria-invalid={!!errors.mtu}
                aria-describedby={id+'-default'+(errors.mtu ? ' '+id+'-mtu' : '')}
                {...register('mtu',{valueAsNumber:true, validate:n=>
                  (Number.isInteger(n) && n>=mtuLimits.min && n<=mtuLimits.max) || mtuError})}/>
              <FieldError id={id+'-mtu'}>{errors.mtu?.message}</FieldError>
            </Field>
            {error && <Alert id={id+'-error'} variant="destructive"><CircleAlert/><AlertDescription>{error}</AlertDescription></Alert>}
          </ScrollPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={isSubmitting} onClick={close}>取消</Button>
            <Button type="submit" disabled={isSubmitting || !rootProps.open}>{isSubmitting ? '创建中…' : '创建网络'}</Button>
          </DialogFooter>
        </form>
        {guard}
      </DialogContent>
    </Dialog>
  )
}
