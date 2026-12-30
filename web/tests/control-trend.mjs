import assert from 'node:assert/strict'
import test from 'node:test'
import {trendSamples,trendTicks} from '../src/features/system/trend-data.ts'

const point=(at,value)=>({at,cpu:value,rss:value,p95:value})

test('小时和全天按自然时间分桶，末值、均值和峰值保持各自语义',()=>{
  for(const [day,size,step,buckets] of [[false,720,5,120],[true,1440,60,288]]){
    const points=Array.from({length:size},(_,i)=>point(i*step,i===1?120:0))
    for(const [metric,expected] of [['cpu',day?24:20],['rss',0],['p95',120]]){
      const data=trendSamples(points,metric,day)
      assert.equal(data.length,buckets)
      assert.deepEqual(data[0],{at:day?240:25,value:expected,peak:120,peakAt:step})
      assert.equal(data.at(-1).value,0)
      assert.deepEqual(trendSamples(points.slice(1),metric,day).slice(1),data.slice(1))
    }
    assert.equal(points[1].cpu,120)
  }
})

test('同一桶内显式缺测和丢失采样分段，缺测不影响其他指标',()=>{
  const points=[point(0,0),{...point(5,5),cpu:null},point(10,10),point(20,20),point(25,0),point(30,1)]
  assert.deepEqual(trendSamples(points,'cpu',false).map(s=>s.value),[0,null,10,null,10,1])
  assert.deepEqual(trendSamples(points,'rss',false).map(s=>s.value),[10,null,0,1])
  assert.deepEqual(trendSamples([point(0,2),point(120,8),point(180,0)],'p95',true).map(s=>s.value),[2,null,8])
  assert.deepEqual(trendSamples([point(0,null),point(5,0),point(10,null)],'cpu',false).map(s=>s.value),[null,0,null])
  assert.deepEqual(trendSamples([],'cpu',false),[])
})

test('刻度匹配实际时间跨度，窄屏收敛，短历史精确到秒',()=>{
  const start=new Date(2026,1,1,15,21).getTime()/1000
  assert.deepEqual(trendTicks(start,start+3600,302,false).map(t=>t.time),['15:21','15:36','15:51','16:06','16:21'])
  assert.equal(trendTicks(0,3600,196,false).length,4)
  assert.deepEqual(trendTicks(start+5,start+3600,302,false).slice(1,4).map(t=>t.time),['15:36','15:51','16:06'])
  assert.equal(trendTicks(0,86400,480,true).length,3)
  assert.equal(trendTicks(0,3600,170,true).length,3)
  assert.equal(trendTicks(0,0,302,false).length,1)
  for(const span of [5,75,300,360,3660,86340]){
    const ticks=trendTicks(start,start+span,302,false)
    assert.equal(new Set(ticks.map(t=>t.time)).size,ticks.length)
    assert.ok(ticks.every((t,i)=>!i || t.ratio-ticks[i-1].ratio>=.18))
  }
  assert.deepEqual(trendTicks(start,start+10,220,true).map(t=>t.time),['15:21:00','15:21:05','15:21:10'])
})
