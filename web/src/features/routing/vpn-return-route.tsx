import {useState} from 'react'
import {ArrowUpRight, ChevronRight, Circle} from 'lucide-react'
import type {NetworkNode} from '@/api'
import type {Portal, VpnNetwork} from '@/policy'
import {useOverlay} from '@/hooks/use-overlay'
import {TableAction} from '@/components/table-action'
import {
  Button, HelpTip, ScrollPanel, Sheet, SheetContent, SheetDescription, SheetFooter,
  SheetHeader, SheetTitle, TableCell, TableRow,
} from '@/components/ui'

type Props = {
  pool:VpnNetwork
  gateways:{portal:Portal;node?:NetworkNode}[]
  openVpnNetwork:(id:string)=>void
}

export function VpnReturnRow(props:Props) {
  const {pool,gateways}=props
  const [details,setDetails]=useState(false)
  const show=()=>setDetails(true)
  return <>
    <TableRow>
      <TableCell data-label="路由名称" data-kind="title">
        <div className="vpn-route-name">
          <Button variant="ghost" className="row-label" onClick={show} aria-label={pool.name+' 的 VPN 回程路由'}>
            <strong className="resource-name">{pool.name}</strong>
          </Button>
          <HelpTip variant="tag" label="系统生成">由 VPN 网络自动生成的回程路由，随网络启停，无需手动配置。</HelpTip>
        </div>
      </TableCell>
      <TableCell data-label="路由网段" className="mono">{pool.cidr}</TableCell>
      <TableCell data-label="网关节点">
        {gateways.length ? <Button variant="link" onClick={show} aria-label={pool.name+' 的接入网关'}>
          {gateways.length} 个接入网关<ChevronRight/>
        </Button> : <span className="muted">未关联</span>}
      </TableCell>
      <TableCell data-label="预计接收" className="sub">系统维护</TableCell>
      <TableCell data-label="网关同步" className="muted">—</TableCell>
      <TableCell data-label="状态" data-kind="toggle">
        <span className="status"><Circle className="dot green" aria-hidden/>已启用</span>
      </TableCell>
      <TableCell data-label="操作" data-kind="actions">
        <div className="entity-actions">
          <TableAction action="details" target={pool.name+' VPN 回程路由'} onClick={show}/>
        </div>
      </TableCell>
    </TableRow>
    {details && <VpnReturnDetail {...props} dismiss={()=>setDetails(false)}/>}
  </>
}

function VpnReturnDetail({pool,gateways,openVpnNetwork,dismiss}:Props & {dismiss:()=>void}) {
  const {rootProps,close}=useOverlay(dismiss)
  return <Sheet {...rootProps}>
    <SheetContent>
      <SheetHeader>
        <SheetTitle className="wrap-anywhere">{pool.name} · VPN 回程路由</SheetTitle>
        <SheetDescription className="sr-only">系统生成的只读路由</SheetDescription>
      </SheetHeader>
      <ScrollPanel className="body-fields route-detail">
        <section>
          <div className="split-line"><h3>路由信息</h3><span className="tag">系统生成</span></div>
          <dl>
            <div><dt>路由网段</dt><dd className="mono">{pool.cidr}</dd></div>
            <div><dt>已配置设备</dt><dd>{pool.clients.length} 台</dd></div>
          </dl>
          <p className="hint">控制面为节点配置返回此 VPN 地址池的路由。该路由随 VPN 网络启停，不受子网路由接收策略影响。</p>
        </section>
        <section>
          <h3>关联接入网关 <small>{gateways.length} 个</small></h3>
          {!gateways.length && <p className="hint">此 VPN 网络尚未关联接入网关。</p>}
          {gateways.map(({portal,node})=><div className="route-recipient" key={portal.id}>
            <div className="wrap-anywhere">
              <strong>{portal.name}</strong>
              <small className="micro">{node ? (node.name===portal.name?'':node.name+' · ')+node.ip : '节点已移除'}</small>
            </div>
            <span className="status"><Circle aria-hidden className={'dot '+(portal.enabled?'green':'muted')}/>
              {portal.enabled?'已启用':'已停用'}</span>
          </div>)}
        </section>
      </ScrollPanel>
      <SheetFooter>
        <Button variant="secondary" onClick={close}>关闭详情</Button>
        <Button onClick={()=>openVpnNetwork(pool.id)}>查看 VPN 网络<ArrowUpRight/></Button>
      </SheetFooter>
    </SheetContent>
  </Sheet>
}
