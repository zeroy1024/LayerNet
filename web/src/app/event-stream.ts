import type {QueryClient} from '@tanstack/react-query'
import {invalidations} from '../lib/runtime.ts'
import {expireSession, sessionGeneration} from '../api/client.ts'

export function subscribeToUpdates(client:QueryClient) {
  const owner=sessionGeneration()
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
      if(controller.signal.aborted || owner!==sessionGeneration())return
      if(res.status===401){expireSession(owner);return}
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
}
