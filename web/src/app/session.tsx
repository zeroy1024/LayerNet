import {useEffect, useState} from 'react'
import {useQueryClient} from '@tanstack/react-query'
import {subscribeToUpdates} from './event-stream'
import {sessionExpired} from '@/api/client'
import { useForm } from 'react-hook-form'
import { CircleAlert, KeyRound, Layers, LogIn, Moon, Sun } from 'lucide-react'
import {deferred,LoadingBoundary} from '@/components/deferred'
import {message} from '@/api'
import {sessionApi} from '@/api/session'
import {
  Alert, AlertDescription, Button, Field, FieldError, FieldLabel, InputGroup, InputGroupAddon, InputGroupInput,
  Toaster, Tooltip, TooltipContent, TooltipTrigger,
} from '@/components/ui'
import { useTheme } from '@/hooks/use-theme'

const App=deferred(async()=>(await import('@/App')).App)

type Login = {token:string}

export function Gate(){
  const client = useQueryClient()
  const {dark, toggle, label} = useTheme()
  const [ready,setReady] = useState<boolean>()
  const [connectionError,setConnectionError] = useState('')
  const [attempt,setAttempt] = useState(0)
  const {register,handleSubmit,reset,setError,formState:{isSubmitting,errors}} = useForm<Login>()
  useEffect(()=>{
    let active = true
    const expired = ()=>{ client.clear(); setReady(false); reset() }
    window.addEventListener(sessionExpired, expired)
    const controller = new AbortController()
    sessionApi.read(controller.signal).then(r=>{
      if (!active) return
      setReady(r.authenticated)
    })
      .catch(e=>{if(active)setConnectionError(message(e))})
    return ()=>{active=false;controller.abort();window.removeEventListener(sessionExpired,expired)}
  },[client,reset,attempt])
  useEffect(()=> ready ? subscribeToUpdates(client) : undefined, [client, ready])
  if (connectionError) return <div className="ln-login">
    <div className="ln-form">
      <Alert variant="destructive"><CircleAlert/><AlertDescription>{connectionError}</AlertDescription></Alert>
      <Button onClick={()=>{setConnectionError('');setAttempt(n=>n+1)}}>重新连接</Button>
    </div>
  </div>
  const connecting=<div className="ln-login muted" role="status">正在连接控制面…</div>
  if(ready===undefined)return connecting
  if(ready)return <Toaster limit={1} timeout={4800}><LoadingBoundary fallback={connecting}><App/></LoadingBoundary></Toaster>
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
        await sessionApi.login(data)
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
