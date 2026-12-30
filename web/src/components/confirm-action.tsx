import type {ReactNode} from 'react'
import {
  AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
  Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Label, ScrollPanel, Switch,
} from '@/components/ui'
import type {useOverlay} from '@/hooks/use-overlay'
import {preventRepeat, useReviewStep} from '@/hooks/use-review-step'

// The published value stays visible while the user reviews the proposed change.
export function EnableSwitch({enabled, name, disabled, onChange, id, describedBy, hint, children}:{
  enabled:boolean; name:string; disabled?:boolean; onChange:(next:boolean)=>void
  id?:string; describedBy?:string; hint?:string; children?:ReactNode
}) {
  return <Label className="status">
    <Switch id={id} aria-label={name} aria-describedby={describedBy} aria-description={hint}
      aria-haspopup="dialog" checked={enabled} disabled={disabled} onCheckedChange={onChange}/>
    {children ?? (enabled?'已启用':'已停用')}
  </Label>
}

export function ConfirmAction({overlay, title, subject, description, action=title, danger, stop, pending, disabled,
  confirm, children}:{
  overlay:ReturnType<typeof useOverlay>
  title:string; subject?:string; description:ReactNode; action?:string; danger?:boolean; stop?:boolean
  pending:boolean; disabled?:boolean; confirm:()=>void; children?:ReactNode
}) {
  const {canConfirm,titleRef}=useReviewStep(true)
  const buttons=<>
    <Button type="button" variant="ghost" disabled={pending} onClick={overlay.close}>取消</Button>
    <Button type="button" variant={danger||stop?'destructive':'default'}
      disabled={!overlay.rootProps.open||!canConfirm||pending||disabled} onClick={confirm}>
      {pending?'提交中…':action}
    </Button>
  </>
  const summary = subject ? <>
    <strong className="confirm-subject">{subject}</strong>
    {description && <span>{description}</span>}
  </> : description || title
  if (danger) return <AlertDialog {...overlay.rootProps}>
    <AlertDialogContent onKeyDownCapture={preventRepeat}>
      <ScrollPanel className="alert-dialog-body">
        <AlertDialogHeader>
          <AlertDialogTitle ref={titleRef} tabIndex={-1}>{title}</AlertDialogTitle>
          <AlertDialogDescription>{summary}</AlertDialogDescription>
        </AlertDialogHeader>
        {children}
      </ScrollPanel>
      <AlertDialogFooter>{buttons}</AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
  return <Dialog {...overlay.rootProps}>
    <DialogContent className="confirm-action" showCloseButton={!pending} onKeyDownCapture={preventRepeat}>
      <DialogHeader>
        <DialogTitle ref={titleRef} tabIndex={-1}>{title}</DialogTitle>
      </DialogHeader>
      <ScrollPanel className="body-fields">
        <DialogDescription className="wrap-anywhere">{summary}</DialogDescription>
        {children}
      </ScrollPanel>
      <DialogFooter>{buttons}</DialogFooter>
    </DialogContent>
  </Dialog>
}
