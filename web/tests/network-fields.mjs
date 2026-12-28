import {strict as assert} from 'node:assert'
import test from 'node:test'
import {addressCapacity, addressUsage, networkPool, occupiedAddresses, addressError, routeCidrError, routeMappingError} from '../src/lib/network-fields.ts'

test('客户端 DHCP 时按预留地址校验，不把动态地址或待分配算作已预约',()=>{
  const network={cidr:'10.42.0.0/24',client_dhcp:true,nodes:[
    {id:'a',ip:'待分配',reserved_ip:'10.42.0.1'},
    {id:'b',ip:'10.42.0.10',reserved_ip:'10.42.0.2'},
  ]}
  const policy={vpn:[]}
  const occupied=occupiedAddresses(network,policy)
  assert.deepEqual([...occupied],['10.42.0.1','10.42.0.2'])
  assert.equal(addressUsage(networkPool(network),occupied).next,'10.42.0.3')
  assert.ok(addressError('10.42.0.1',network,policy))
  assert.equal(addressError('10.42.0.10',network,policy),'')
  assert.equal(addressError('10.42.0.1',network,policy,'a'),'')
})

test('手动路由支持规范 IPv4，发布网段和等长映射仅限私网',()=>{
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
  for (const mapped of [real,'10.8.12.1/24','10.8.12.0/25','203.0.113.0/24']) {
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

test('节点和 VPN 共用地址，池外地址不消耗池内名额，按顺序预估空闲地址',()=>{
  const network={cidr:'10.42.0.0/24',nodes:[{ip:'10.42.0.3'},{ip:'10.42.0.31'}]}
  const policy={vpn:[{clients:[{ip:'10.42.0.4',enabled:false}]}]}
  const occupied=occupiedAddresses(network,policy)
  const pool={start:'10.42.0.3',end:'10.42.0.6',automatic:true}
  assert.equal(occupied.size,3)
  assert.deepEqual(addressUsage(pool,occupied),{total:4,used:2,remaining:2,next:'10.42.0.5'})
  assert.ok(addressError('10.42.0.4',network,policy))
  assert.equal(addressError('10.42.0.32',network,policy),'')
  assert.deepEqual(addressUsage({...pool,end:'10.42.0.4'},occupied),{total:2,used:2,remaining:0,next:undefined})
})
