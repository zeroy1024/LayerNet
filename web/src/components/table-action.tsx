import type {ComponentProps,ReactNode,SyntheticEvent} from 'react'
import {
  ChevronDown, ChevronUp, CirclePause, Download, Ellipsis, Eye, FileKey, FunnelX, GitCompare,
  GripVertical, History, KeyRound, Pencil, RotateCcw, SearchX, Settings2, Trash2,
} from 'lucide-react'
import {Button, DropdownMenuTrigger, Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui'

const actions = {
  disable: [CirclePause, '停用', 'danger'],
  edit: [Pencil, '编辑', 'primary'],
  settings: [Settings2, '设置', 'primary'],
  details: [Eye, '详情', 'primary'],
  profile: [FileKey, '配置文件', 'primary'],
  download: [Download, '下载', 'primary'],
  recover: [History, '生成恢复副本', 'primary'],
  compare: [GitCompare, '比较与恢复', 'primary'],
  inherit: [RotateCcw, '恢复继承', 'primary'],
  rotate: [KeyRound, '轮换凭据', 'danger'],
  delete: [Trash2, '删除', 'danger'],
  drag: [GripVertical, '拖动调整顺序', 'neutral'],
  up: [ChevronUp, '上移', 'neutral'],
  down: [ChevronDown, '下移', 'neutral'],
  clearSearch: [SearchX, '清空搜索', 'neutral'],
  clearFilter: [FunnelX, '清除筛选', 'neutral'],
  resources: [ChevronDown, '关联资源', 'neutral'],
  more: [Ellipsis, '更多操作', 'neutral'],
} as const

type TableActionProps = Omit<ComponentProps<typeof Button>, 'children' | 'render' | 'variant' | 'size' | 'type'> & {
  action: keyof typeof actions
  target?: string
  label?: string
  hint?: string
}

export function TableAction({action, target, label, hint, ...props}:TableActionProps) {
  const [Icon, title, tone] = actions[action]
  const text = label ?? title
  const name=target ? text+' '+target : text
  if (action==='resources') return <Button type="button" size="sm" variant="ghost" data-action={action}
    data-tone={tone} aria-label={name} {...props}>{text}<Icon aria-hidden/></Button>
  const button = <Button type="button" size="icon" focusableWhenDisabled
    variant={tone==='danger'?'destructive':'ghost'} data-action={action} data-tone={tone}
    aria-label={name}
    aria-haspopup={action==='more' ? 'menu' : action==='disable' ? 'dialog' : undefined}
    {...props}/>
  return <Tooltip>
    <TooltipTrigger render={action==='more' ? <DropdownMenuTrigger render={button}/> : button}>
      <Icon aria-hidden/>
    </TooltipTrigger>
    <TooltipContent>{text}{hint && ' · '+hint}</TooltipContent>
  </Tooltip>
}

export function Actions({name, edit, remove, disabled, disableRemove, children}:{
  name:string; edit:()=>void; remove:()=>void; disabled?:boolean; disableRemove?:boolean; children?:ReactNode
}) {
  return <div className="entity-actions">
    {children}
    <TableAction action="edit" target={name} disabled={disabled} onClick={edit}/>
    <TableAction action="delete" target={name} disabled={disabled || disableRemove} onClick={remove}/>
  </div>
}

// A new sticky action bar can cover the control which just opened it.
// Move only the page, and only far enough to reveal the current cell.
export function revealTableControl(event:SyntheticEvent<HTMLElement>) {
  const {currentTarget:table,target}=event
  if(!(target instanceof Element))return
  const cell=target.closest('[data-slot=switch],[data-slot=checkbox],[data-action=up],[data-action=down],[data-action=resources]')?.closest('th,td')
  if(!cell)return
  requestAnimationFrame(()=>{
    if(!cell.isConnected)return
    const bar=table.parentElement?.querySelector(':scope > .floating-bar')
    if(!bar)return
    const overlap=cell.getBoundingClientRect().bottom-bar.getBoundingClientRect().top
    if(overlap>0)document.getElementById('page-viewport')?.scrollBy({top:Math.ceil(overlap)+12})
  })
}
