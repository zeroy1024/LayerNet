import {StrictMode} from 'react'
import {createRoot} from 'react-dom/client'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {ScrollArea, TooltipProvider} from '@/components/ui'
import {Gate} from './app/session'
// These styles were part of the initial workspace cascade. Keep their
// order independent of which page or dialog is loaded first.
import './components/review.css'
import './components/settings.css'
import './features/system/controller.css'
import './features/nodes/nodes.css'
import './style.css'
import './app/workspace.css'

const client = new QueryClient({defaultOptions: {queries: {retry: false}}})

createRoot(document.getElementById('root')!).render(
  <StrictMode><QueryClientProvider client={client}><TooltipProvider delay={450}>
    <ScrollArea className="page-scroll" viewport={<div id="page-viewport" role="region" aria-label="页面内容"/>}>
      <Gate/>
    </ScrollArea>
  </TooltipProvider></QueryClientProvider></StrictMode>
)
