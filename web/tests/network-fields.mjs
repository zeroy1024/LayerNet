import {strict as assert} from 'node:assert'
import test from 'node:test'
import {addressCapacity, addressUsage, networkPool, occupiedAddresses, addressError, addressNumber, cidrError, privateOrSharedAddress, routeCidrError, routeMappingError} from '../src/lib/network-fields.ts'

test('待接入和离线节点占用已分配地址，上次回读的旧 IP 不占用地址池',()=>{
  const network={cidr:'10.42.0.0/24',nodes:[
    {id:'a',state:'waiting',ip:'10.42.0.1'},
    {id:'b',state:'offline',ip:'10.42.0.2',observed_ip:'10.42.0.10'},
  ]}
  const occupied=occupiedAddresses(network)
  assert.deepEqual([...occupied],['10.42.0.1','10.42.0.2'])
  assert.equal(addressUsage(networkPool(network),occupied).next,'10.42.0.3')
  assert.ok(addressError('10.42.0.1',network))
  assert.equal(addressError('10.42.0.10',network),'')
  assert.equal(addressError('10.42.0.1',network,'a'),'')
})

test('共享地址范围包含两端，主网仍要求对齐的 /16 至 /30 子网',()=>{
  for (const ip of ['100.64.0.0','100.127.255.255','10.1.2.3','172.31.255.255','192.168.0.1'])
    assert.ok(privateOrSharedAddress(addressNumber(ip)),ip)
  for (const ip of ['100.63.255.255','100.128.0.0','172.32.0.0','192.169.0.0'])
    assert.equal(privateOrSharedAddress(addressNumber(ip)),false,ip)
  assert.equal(cidrError('100.64.0.0/16'),'')
  assert.equal(cidrError('100.127.255.252/30'),'')
  for (const cidr of ['100.64.0.0/10','100.64.0.0/15','100.64.0.0/31','100.64.0.1/24','100.63.0.0/16','100.128.0.0/16'])
    assert.ok(cidrError(cidr),cidr)
})

test('手动路由支持规范 IPv4，发布网段和等长映射仅限私有或共享地址',()=>{
  for (const cidr of ['0.0.0.0/0','203.0.113.0/24','203.0.113.15/32']) {
    assert.equal(routeCidrError(cidr),'')
    assert.ok(routeCidrError(cidr,true))
  }
  for (const cidr of ['10.3.0.1/24','10.0.0.0/33','10.0.0.0/24/20','10.0.0/24','10.2.0.0']) {
    assert.ok(routeCidrError(cidr))
  }
  const real='192.168.12.0/24'
  assert.equal(routeMappingError(real),'')
  assert.equal(routeMappingError(real,'10.8.12.0/24'),'')
  assert.equal(routeCidrError('100.64.0.0/10',true),'')
  assert.equal(routeCidrError('100.127.255.255/32',true),'')
  assert.ok(routeCidrError('100.0.0.0/9',true))
  assert.equal(routeMappingError(real,'100.64.12.0/24'),'')
  for (const mapped of [real,'10.8.12.1/24','10.8.12.0/25','100.64.12.0/25','100.128.0.0/24','203.0.113.0/24']) {
    assert.ok(routeMappingError(real,mapped))
  }
})

test('网段容量和可用端点排除网络地址及广播地址',()=>{
  for (const [prefix,size,last] of [[30,2,'10.42.0.2'],[24,254,'10.42.0.254'],[16,65534,'10.42.255.254']]) {
    const cidr='10.42.0.0/'+prefix
    assert.equal(addressCapacity(cidr),size)
    assert.deepEqual(networkPool({cidr}),{automatic:true,start:'10.42.0.1',end:last})
  }
})

test('池外地址不消耗池内名额，按顺序预估空闲地址',()=>{
  const network={cidr:'10.42.0.0/24',nodes:[{id:'a',ip:'10.42.0.3'},{id:'b',ip:'10.42.0.31'},{id:'c',ip:'10.42.0.4',online:false}]}
  const occupied=occupiedAddresses(network)
  const pool={start:'10.42.0.3',end:'10.42.0.6',automatic:true}
  assert.equal(occupied.size,3)
  assert.deepEqual(addressUsage(pool,occupied),{total:4,used:2,remaining:2,next:'10.42.0.5'})
  assert.ok(addressError('10.42.0.4',network))
  assert.equal(addressError('10.42.0.32',network),'')
  assert.deepEqual(addressUsage({...pool,end:'10.42.0.4'},occupied),{total:2,used:2,remaining:0,next:undefined})
})
