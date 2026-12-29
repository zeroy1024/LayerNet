import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { CircleAlert, KeyRound, Layers, LogIn, Moon, Sun } from 'lucide-react'
import { invalidations } from './lib/runtime'
import { App } from './App'
import { request, message } from './api'
import {
  Alert, AlertDescription, Button, Field, FieldError, FieldLabel, InputGroup, InputGroupAddon, InputGroupInput,
  ScrollArea, Toaster, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger,
} from '@/components/ui'
import { useTheme } from './lib/theme'
import './style.css'

const client = new QueryClient({defaultOptions: {queries: {retry: false}}})
type Login = {token:string}

function Gate(){
  const {dark, toggle, label} = useTheme()
  const [ready,setReady] = useState<boolean>()
  const [connectionError,setConnectionError] = useState('')
  const [attempt,setAttempt] = useState(0)
  const {register,handleSubmit,reset,setError,formState:{isSubmitting,errors}} = useForm<Login>()
  useEffect(()=>{
    let active = true
    const expired = ()=>{ client.clear(); setReady(false); reset() }
    window.addEventListener('layernet-login', expired)
    request<{authenticated:boolean}>('/session').then(r=>{
      if (!active) return
      setReady(r.authenticated)
    })
      .catch(e=>{if(active)setConnectionError(message(e))})
    return ()=>{active=false;window.removeEventListener('layernet-login',expired)}
  },[reset,attempt])
  useEffect(()=>{
    if (!ready) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    // Coalesce the reports from one collection cycle. A slow fetch must
    // finish instead of being cancelled by each node in a larger network.
    let batch:number|undefined
    const pending=new Set<string>()
    function queue(data:string) {
      pending.add(data)
      if (batch!==undefined) return
      batch=window.setTimeout(()=>{
        batch=undefined
        for (const queryKey of invalidations(pending)) {
          void client.invalidateQueries({queryKey},{cancelRefetch:false})
        }
        pending.clear()
      },500)
    }
    let reconnecting=false
    const listen=async()=>{
      try{
        const res=await fetch('/api/v1/stream',{headers:{'X-LayerNet':'1'},signal:controller.signal})
        if(res.status===401){window.dispatchEvent(new Event('layernet-login'));return}
        if(!res.ok || !res.body) throw Error()
        if (reconnecting) queue('refresh')
        reconnecting=true
        const reader=res.body.getReader()
        const decoder=new TextDecoder()
        let buffer=''
        const flush=(chunk:string)=>{
          buffer+=chunk
          const frames=buffer.split(/\r?\n\r?\n/)
          buffer=frames.pop()??''
          for(const frame of frames) for (const line of frame.split(/\r?\n/)){
            if (line.startsWith('data:')) queue(line.slice(5).trim())
          }
        }
        while(!controller.signal.aborted){
          const part=await reader.read()
          if(part.done){
            const tail=decoder.decode()
            if(tail)flush(tail+'\n\n')
            break
          }
          flush(decoder.decode(part.value,{stream:true}))
        }
      }catch{ /* Existing list queries also poll when the stream is disconnected. */ }
      if(!controller.signal.aborted)timer=setTimeout(listen,5000)
    }
    void listen()
    return ()=>{controller.abort();clearTimeout(timer);clearTimeout(batch)}
  },[ready])
  if (connectionError) return <div className="ln-login">
    <div className="ln-form">
      <Alert variant="destructive"><CircleAlert/><AlertDescription>{connectionError}</AlertDescription></Alert>
      <Button onClick={()=>{setConnectionError('');setAttempt(n=>n+1)}}>重新连接</Button>
    </div>
  </div>
  if(ready===undefined)return <div className="ln-login muted" role="status">正在连接控制面…</div>
  if(ready)return <Toaster limit={1} timeout={4800}><App/></Toaster>
  return <div className="ln-login">
    <Tooltip>
      <TooltipTrigger render={<Button className="login-theme" variant="ghost" size="icon"/>}
        aria-label={label} onClick={toggle}>
        {dark?<Sun/>:<Moon/>}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
    <form className="ln-form" noValidate aria-busy={isSubmitting} onSubmit={handleSubmit(async data=>{
      try {
        await request('/login','POST',data)
        reset()
        setReady(true)
      } catch (e) {
        setError('token',{type:'server',message:message(e)},{shouldFocus:true})
      }
    })}>
      <h1 className="brand"><Layers className="brand-mark"/>LayerNet</h1>
      <div><h2>登录控制面</h2><p className="hint" id="login-hint">使用管理员凭据登录 {window.location.host}</p></div>
      <Field data-invalid={!!errors.token}>
        <FieldLabel htmlFor="admin-token">管理员凭据</FieldLabel>
        <InputGroup className="login-token">
          <InputGroupAddon align="inline-start" aria-hidden><KeyRound/></InputGroupAddon>
          <InputGroupInput id="admin-token" type="password" autoComplete="current-password" spellCheck={false} autoCapitalize="none" autoFocus required
            readOnly={isSubmitting} aria-invalid={!!errors.token}
            aria-describedby={errors.token ? 'login-hint login-error' : 'login-hint'}
            {...register('token',{required:'请输入管理员凭据'})}/>
        </InputGroup>
        <FieldError id="login-error" errors={[errors.token]}/>
      </Field>
      <Button type="submit" disabled={isSubmitting}><LogIn/>{isSubmitting?'正在验证…':'登录'}</Button>
    </form>
  </div>
}

createRoot(document.getElementById('root')!).render(
  <StrictMode><QueryClientProvider client={client}><TooltipProvider delay={450}>
    <ScrollArea className="page-scroll" viewport={<div id="page-viewport" role="region" aria-label="页面内容"/>}>
      <Gate/>
    </ScrollArea>
  </TooltipProvider></QueryClientProvider></StrictMode>
)
