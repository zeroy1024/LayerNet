import {useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {eventsOptions} from '@/queries/networks'
import {ArrowUpRight,Pencil} from 'lucide-react'
import {serverNowSec} from '@/api'
import type {Service} from '@/policy'
import {State} from '@/components/status'
import {
  Button, HelpTip, ScrollPanel, Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle,
} from '@/components/ui'
import {useOverlay} from '@/hooks/use-overlay'
import {useTelemetry} from '@/queries/telemetry'
import {advertisement,routeReports,recipients} from '@/lib/route-plan'
import {vpnStates} from '@/lib/vpn'
import {entryDraft} from './entry-draft'
import {wildcard,type ForwardingIndex} from './forwarding-index'
import type {ListProps} from './forwarding-list'

export function ServiceDetail({scope,service,index,links,dismiss,edit}:Pick<ListProps,'scope'|'links'> & {
  service:Service;index:ForwardingIndex;dismiss:()=>void;edit:()=>void
}) {
  const [editing,setEditing]=useState(false)
  const {rootProps,close}=useOverlay(editing?edit:dismiss)
  const {network,policy}=scope
  const {go,showDetail,openPath,openVpnNetwork}=links
  const {gateway:owner,entrance,bindStatus,conflict}=entryDraft(index,service)
  const events=useQuery({...eventsOptions(network),enabled:!!owner && !scope.unavailable})
  const {node,route,vpn}=index.serviceTarget(service.target_ip)
  const gateway=route?index.owners.get(route.node_id):vpn?index.owners.get(vpn.portal.node_id):undefined
  const peer=node??gateway
  const same=owner && owner.id===peer?.id
  const receive=!!(owner && route && !same && recipients(network.nodes,policy,route).some(n=>n.id===owner.id))
  const telemetry=useTelemetry(network,!scope.unavailable && (!!vpn || receive))
  const stats=telemetry.error?undefined:telemetry.data
  const observation=route && owner && receive && advertisement(routeReports(stats,serverNowSec()),gateway,route)(owner)
  const state=vpn && vpnStates({network,policy,stats})(vpn.network,vpn.client)
  const endpoint=service.bind_ip+':'+service.bind_port
  return <Sheet {...rootProps}>
    <SheetContent>
      <SheetHeader>
        <SheetTitle className="wrap-anywhere">{service.name}</SheetTitle>
        <SheetDescription>端口转发 · {network.name} · v{network.revision}</SheetDescription>
      </SheetHeader>
      <ScrollPanel className="body-fields route-detail">
        {scope.unavailable && <p role="status" className="notice">{scope.unavailable}</p>}
        <section>
          <div className="split-line">
            <h3>监听入口</h3>
            <span className={service.enabled?'green':'muted'}>{service.enabled?'已启用':'已停用'}</span>
          </div>
          <dl>
            <div><dt>{service.protocol.toUpperCase()}</dt><dd className="mono wrap-anywhere">{endpoint}</dd></div>
            <div><dt>监听范围</dt><dd>{bindStatus}</dd></div>
            <div><dt>监听节点</dt><dd>{owner?<Button variant="link" className="resource-link"
              onClick={()=>showDetail(owner.id)}>{owner.name}<ArrowUpRight/></Button>:'节点已移除'}</dd></div>
            {owner && <div><dt>配置回读</dt><dd><State node={owner}/></dd></div>}
          </dl>
          {owner && events.isSuccess && events.data.events.some(e=>e.node_id===owner.id) &&
            <Button variant="link" size="sm" onClick={()=>go('activity',network.id,'events',owner.id)}>
              查看监听节点事件<ArrowUpRight/>
            </Button>}
          {conflict && <p className="notice">{conflict}</p>}
          {service.bind_ip===wildcard && <p className="notice">监听所有 IPv4 接口，可能包含公网接口。</p>}
          {(!entrance || service.bind_ip===wildcard) && <p className="hint">宿主机直连流量不经过 ET 防火墙。请在宿主机限制入口来源。</p>}
        </section>
        <section>
          <div className="split-line">
            <div className="help-caption"><h3>转发目标</h3>
              <HelpTip label="转发目标">按已保存的目标地址关联资源。节点回读、路由通告和设备状态均不能证明目标端口可达。</HelpTip>
            </div>
            {owner && peer && !same && <Button variant="link" size="sm" onClick={()=>openPath(owner.id,peer.id)}>
              {node?'查看路径':'查看到网关的路径'}<ArrowUpRight/>
            </Button>}
          </div>
          <dl>
            <div><dt>目标地址</dt><dd className="mono wrap-anywhere">{service.target_ip}:{service.target_port}</dd></div>
            {node && <div><dt>节点</dt><dd><Button variant="link" className="resource-link" onClick={()=>showDetail(node.id)}>
              {node.name}<ArrowUpRight/></Button></dd></div>}
            {route && <div><dt>子网路由</dt><dd><Button variant="link" className="resource-link"
              onClick={()=>go('routes',network.id,undefined,route.id)}>{route.name}<ArrowUpRight/></Button></dd></div>}
            {vpn && <div><dt>VPN 设备</dt><dd><Button variant="link" className="resource-link"
              onClick={()=>openVpnNetwork(vpn.network.id,vpn.client.id)}>{vpn.client.name}<ArrowUpRight/></Button></dd></div>}
            {gateway && <div><dt>网关</dt><dd><Button variant="link" className="resource-link" onClick={()=>showDetail(gateway.id)}>
              {gateway.name}<ArrowUpRight/></Button></dd></div>}
            {peer && <div><dt>{node?'目标节点':'网关'}同步</dt><dd><State node={peer}/></dd></div>}
            {route && owner && gateway && !same && <div><dt>监听节点侧通告</dt>
              <dd>{!receive?'未配置接收':telemetry.isPending?'正在读取…':observation}</dd></div>}
            {vpn && <div><dt>设备连接</dt><dd>{!state?'暂无上报':{
              online:'在线',offline:'离线',connecting:'连接中',error:'连接异常',unknown:'未知',
            }[state]}</dd></div>}
          </dl>
          {telemetry.error && (receive || vpn) && <p className="notice">暂时无法读取运行统计。
            <Button variant="link" disabled={telemetry.isFetching} onClick={()=>void telemetry.refetch()}>重试</Button>
          </p>}
          {!node && !route && !vpn && <p className="hint">未匹配节点、已启用的子网路由或 VPN 设备。</p>}
        </section>
        {entrance && owner && <section>
          <div className="help-caption"><h3>虚拟网入口规则 · {entrance.length} 条</h3>
            <HelpTip label="虚拟网入口规则">按入口地址、协议和目标端口筛选已启用的候选规则。实际匹配还取决于来源和规则顺序。</HelpTip>
          </div>
          <p className="hint">{owner.ip}:{service.bind_port} · 默认{policy.firewall.default_action==='allow'?'允许':'拒绝'}</p>
          {service.enabled && <Button variant="link" size="sm" disabled={!!scope.unavailable}
            onClick={()=>go('firewall',network.id,'check',service.id)}>检查入口规则<ArrowUpRight/></Button>}
          {entrance.map(rule=><div className="setting-line" key={rule.id}>
            <Button variant="link" className="resource-link" onClick={()=>go('firewall',network.id,undefined,rule.id)}>
              {rule.name}<ArrowUpRight/>
            </Button>
            <span className={rule.action==='allow'?'green':'red'}>{rule.action==='allow'?'允许':'拒绝'}</span>
          </div>)}
        </section>}
      </ScrollPanel>
      <SheetFooter>
        <Button variant="ghost" onClick={close}>关闭详情</Button>
        <Button disabled={!!scope.unavailable} onClick={()=>{setEditing(true);close()}}><Pencil/>编辑服务</Button>
      </SheetFooter>
    </SheetContent>
  </Sheet>
}
