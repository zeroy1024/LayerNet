import {useState, useEffect, useRef} from 'react'
import {message} from '@/api'
import {importApi} from '@/api/history'
import {maxImportSize, maxImportFileSize, validName, parseDraft} from './import-schema'
import {peerPlan} from '@/lib/policy/peers'
import type {ImportSession} from './use-import-session'

// Local file reads and preview requests stop affecting the page on unmount.
// Only the checked payload and the workspace draft survive navigation.
export function useImportDraft({draft,replace,peers,review,setReview}:ImportSession){
  const plan=draft && peerPlan(draft.policy,peers,draft.nodes)
  const [error,setError]=useState('')
  const [task,setTask]=useState('')
  const [choosing,setChoosing]=useState(false)
  const selecting=!draft || choosing
  const sequence=useRef(0)
  const busy=!!task
  const invalid=!!plan?.error
  const invalidName=!!draft && !validName(draft.name.trim())
  useEffect(()=>()=>{sequence.current++},[])

  async function load(file?:File){
    if(busy||review)return
    const job=++sequence.current
    setTask('正在读取草稿…')
    setError('')
    try{
      if(file&&file.size>maxImportFileSize)throw Error('文件超过 2 MiB。')
      const raw=file?JSON.parse(await file.text()):(await import('@/example.json')).default
      const parsed=await parseDraft(raw)
      if(job===sequence.current){replace(parsed);setChoosing(false)}
    }catch(e){
      if(job===sequence.current){
        const reason=e instanceof SyntaxError?'JSON 格式错误，请核对文件。':message(e)
        setError(reason+(draft?' 仍保留上次载入的草稿。':''))
      }
    }finally{if(job===sequence.current)setTask('')}
  }
  async function validate(){
    if(busy||review||!draft||!plan||invalid||invalidName)return
    const payload={...draft,name:draft.name.trim(),policy:plan.policy}
    if(new Blob([JSON.stringify(payload)]).size>maxImportSize){setError('紧凑 JSON 草稿超过 1 MiB。');return}
    const job=++sequence.current
    setTask('正在校验导入…')
    setError('')
    try{
      const preview=await importApi.preview(payload)
      if(job===sequence.current)setReview({preview,payload})
    }catch(e){if(job===sequence.current)setError(message(e))}
    finally{if(job===sequence.current)setTask('')}
  }
  return {plan,error,setError,task,choosing,setChoosing,selecting,busy,invalid,invalidName,load,validate}
}
