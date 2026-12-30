import type {ReactNode} from 'react'
import {HelpTip} from '@/components/ui'

export function Header({title, count, note, help, helpId, children}:{
  title:string; count?:number; note?:string; help?:string; helpId?:string; children?:ReactNode
}) {
  return (
    <div className="feature-head">
      <div>
        <div className="help-caption">
          <h2>{title}{count !== undefined && <small> {count}</small>}</h2>
          {help && <HelpTip label={title} descriptionId={helpId}>{help}</HelpTip>}
        </div>
        {note && <p>{note}</p>}
      </div>
      {children && <div className="feature-actions">{children}</div>}
    </div>
  )
}
