// shadcn/ui · base-mira · https://ui.shadcn.com/r/styles/base-mira/scroll-area.json
"use client"

import * as React from "react"
import { ScrollArea as Primitive } from "@base-ui/react/scroll-area"

type ScrollAreaProps = {
  className?: string
  viewport?: React.ReactElement
  children?: React.ReactNode
}

// Keep scroll events, focus and refs on the native scrolling element.
// A textarea renders the viewport itself and cannot contain a content wrapper.
function ScrollArea({ className, viewport, children }: ScrollAreaProps) {
  return (
    <Primitive.Root data-slot="scroll-area" className={className}>
      <Primitive.Viewport data-scroll-viewport="" render={viewport} style={{overflow: "auto"}}>
        {children === undefined ? undefined : (
          <Primitive.Content data-scroll-content="" style={{minWidth: 0}}>
            {children}
          </Primitive.Content>
        )}
      </Primitive.Viewport>
      <Primitive.Scrollbar data-slot="scroll-bar" orientation="vertical">
        <Primitive.Thumb data-slot="scroll-thumb" />
      </Primitive.Scrollbar>
      <Primitive.Scrollbar data-slot="scroll-bar" orientation="horizontal">
        <Primitive.Thumb data-slot="scroll-thumb" />
      </Primitive.Scrollbar>
      <Primitive.Corner />
    </Primitive.Root>
  )
}

// Only the body flexes and scrolls between a panel's header and footer.
function ScrollPanel(props: React.ComponentProps<"div">) {
  return <ScrollArea className="panel-scroll"><div {...props} /></ScrollArea>
}

export { ScrollArea, ScrollPanel }
