import {Button,TableCell} from '@/components/ui'

export function ResourceCount({name,label,title=label,count,visit}:{
  name:string; label:string; title?:string; count?:number; visit:()=>void
}) {
  return <TableCell data-label={label} data-kind="resource">
    {count ? <Button variant="link" aria-label={name+' '+label+' '+count} data-title={title}
      onClick={visit}>{count}</Button> : <span className="muted" data-title={title}>{count ?? '—'}</span>}
  </TableCell>
}
