import {StrictMode} from 'react'
import {createRoot} from 'react-dom/client'
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {ScrollArea, TooltipProvider} from '@/components/ui'
import {Gate} from './app/session'
import './style.css'

const client = new QueryClient({defaultOptions: {queries: {retry: false}}})

createRoot(document.getElementById('root')!).render(
  <StrictMode><QueryClientProvider client={client}><TooltipProvider delay={450}>
    <ScrollArea className="page-scroll" viewport={<div id="page-viewport" role="region" aria-label="页面内容"/>}>
      <Gate/>
    </ScrollArea>
  </TooltipProvider></QueryClientProvider></StrictMode>
)
