import type {snapshotLines as lines} from '@/lib/policy/snapshot'

export function SnapshotRows({rows}:{rows:ReturnType<typeof lines>}) {
  return <dl className="ln-snapshot wrap-anywhere">
    {[...rows].map(([key,item])=><div key={key}><dt>{item.label}</dt><dd>{item.detail}</dd></div>)}
  </dl>
}
