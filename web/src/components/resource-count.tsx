import {Button,TableCell} from '@/components/ui'

type Props={
  name:string; label:string; title?:string; count?:number; visit:()=>void
}
export function ResourceCount(props:Props) {
  return <TableCell data-label={props.label} data-kind="resource"><ResourceValue {...props}/></TableCell>
}

export function ResourceValue({name,label,title=label,count,visit}:Props) {
  return count ? <Button variant="link" aria-label={name+' '+label+' '+count} data-title={title}
    onClick={visit}>{count}</Button> : <span className="muted" data-title={title}>{count ?? '—'}</span>
}
