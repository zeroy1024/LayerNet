export const stamp=(at:number)=>new Date(at*1000).toLocaleString('zh-CN',{hour12:false})

export function duration(n:number){
  const t=Math.max(0,Math.floor(n))
  if(t<60)return t+' 秒'
  if(t<3600)return Math.floor(t/60)+' 分钟'
  if(t<86400)return Math.floor(t/3600)+' 小时 '+Math.floor(t%3600/60)+' 分钟'
  return Math.floor(t/86400)+' 天 '+Math.floor(t%86400/3600)+' 小时'
}
