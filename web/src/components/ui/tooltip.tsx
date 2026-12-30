// shadcn/ui · base-mira · https://ui.shadcn.com/r/styles/base-mira/tooltip.json
"use client"

import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip"
import { Info, type LucideIcon } from "lucide-react"
import { useId, useState, type ReactNode } from "react"
import { cn } from "@/lib/utils"

function TooltipProvider({
  delay = 0,
  ...props
}: TooltipPrimitive.Provider.Props) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delay={delay}
      {...props}
    />
  )
}

function Tooltip({ ...props }: TooltipPrimitive.Root.Props) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...props} />
}

function TooltipTrigger({ ...props }: TooltipPrimitive.Trigger.Props) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />
}

// Read-only hints can live inside clickable rows. They never activate the row.
function HintTrigger(props: Omit<TooltipPrimitive.Trigger.Props, "onClick" | "closeOnClick">) {
  return (
    <TooltipTrigger
      render={<span />}
      tabIndex={0}
      {...props}
      closeOnClick={false}
      onClick={event => event.stopPropagation()}
    />
  )
}

function TooltipContent({
  className,
  side = "top",
  sideOffset = 8,
  align = "center",
  alignOffset = 0,
  children,
  ...props
}: TooltipPrimitive.Popup.Props &
  Pick<
    TooltipPrimitive.Positioner.Props,
    "align" | "alignOffset" | "side" | "sideOffset"
  >) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        className="isolate z-50"
      >
        <TooltipPrimitive.Popup
          data-slot="tooltip-content"
          className={cn(
            "z-50 inline-flex w-fit max-w-xs origin-(--transform-origin) items-center gap-2 rounded-md border border-border bg-popover px-3 py-2 text-xs text-popover-foreground has-data-[slot=kbd]:pr-2 **:data-[slot=kbd]:relative **:data-[slot=kbd]:isolate **:data-[slot=kbd]:z-50 **:data-[slot=kbd]:rounded-sm",
            className
          )}
          {...props}
        >
          {children}
          <TooltipPrimitive.Arrow data-slot="tooltip-arrow" className="size-2.5 rounded-[2px] border-r border-b border-border bg-popover" />
        </TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  )
}

// Pointer hover and keyboard focus are managed by Base UI. A completed touch
// also opens the same popup, without turning a scroll gesture into a click.
function HelpTip({ label, children, descriptionId, icon: Icon = Info, variant = "icon" }: {
  label: string
  children: ReactNode
  descriptionId?: string
  icon?: LucideIcon
  variant?: "icon" | "tag"
}) {
  const id = useId()
  const [source, setSource] = useState<"touch" | "auto" | null>(null)
  return <>
    {descriptionId && <span id={descriptionId} hidden>{children}</span>}
    <Tooltip open={source !== null} triggerId={id} onOpenChange={(open, details) => {
      // A tap can emit a synthetic mouseleave immediately after the click.
      if (source === "touch" && details.reason === "trigger-hover") {
        details.cancel()
        return
      }
      setSource(open ? "auto" : null)
    }}>
      <HintTrigger id={id} className={variant === "tag" ? "tag" : "help-tip"} role="img" aria-label={label + "说明"}
        onPointerEnter={event => { if (event.pointerType === "mouse" && source === "touch") setSource("auto") }}
        onPointerUp={event => { if (event.pointerType === "touch") setSource("touch") }}>
        {variant === "tag" ? label : <Icon aria-hidden="true" />}
      </HintTrigger>
      <TooltipContent>{children}</TooltipContent>
    </Tooltip>
  </>
}

export { Tooltip, TooltipTrigger, HintTrigger, HelpTip, TooltipContent, TooltipProvider }
