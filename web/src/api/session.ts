import {read,request} from './client.ts'

type Session = {authenticated:boolean}
export const sessionApi = {
  async read(signal?:AbortSignal) {
    const session=await read<Session>('/session',signal)
    if(typeof session.authenticated!=='boolean') throw Error('会话信息不完整。')
    return session
  },
  login: (data:{token:string})=>request('/login','POST',data),
  logout: ()=>request('/logout','POST'),
  stream: (signal:AbortSignal)=>fetch('/api/v1/stream',{headers:{'X-LayerNet':'1'},signal}),
}
