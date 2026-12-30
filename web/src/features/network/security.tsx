import {ShieldCheck} from 'lucide-react'
import {serverNowMs} from '@/api'
import {formatGrantDate} from '@/lib/network-options'
import {Button, Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui'
import type {Scope} from '@/components/policy-scope'
import {Header} from '@/components/feature-header'
import {SettingsGroup} from '@/components/settings-controls'

export function NetworkSecurity({scope,showDetail,openMesh}:{scope:Scope;showDetail:(id:string)=>void;openMesh?:()=>void}) {
  const {network,policy}=scope
  const options=policy.network_options??{}
  const grants=options.credentials??{}
  const peerKeys=options.peer_keys??{}
  const limited=network.nodes.filter(node=>grants[node.id]).length
  const pins=Object.keys(peerKeys).length
  const peerUrls=[...new Set([...policy.peers,...Object.keys(peerKeys)])]

  return <>
    <Header title="接入安全"/>
    <div className="access-summary split-line">
      <span className="status"><ShieldCheck className="green"/>托管网络强制启用安全模式</span>
      <div className="flex flex-wrap gap-4">
        <span>正式节点 <strong>{network.nodes.length-limited}</strong></span>
        <span>凭证节点 <strong>{limited}</strong></span>
      </div>
    </div>
    <SettingsGroup title="节点接入身份" count={network.nodes.length}
      help="正式节点持有网络密钥，可使用 Gateway 和 DERP 中继。凭证节点仅能发布分配的子网，到期后无法新建连接。">
      {network.nodes.length>0?<div className="table-wrap">
        <Table aria-label="节点接入身份">
          <TableHeader><TableRow>
            <TableHead>节点</TableHead><TableHead>身份</TableHead><TableHead>有效期</TableHead>
            {!!limited && <TableHead>凭证权限</TableHead>}
          </TableRow></TableHeader>
          <TableBody>{network.nodes.map(node=>{
            const g=grants[node.id]
            return <TableRow key={node.id}>
              <TableCell data-kind="title" data-label="节点">
                <div className="flex flex-wrap items-center gap-x-3">
                  <Button variant="link" className="row-label" aria-label={'查看节点 '+node.name} onClick={()=>showDetail(node.id)}><strong>{node.name}</strong></Button>
                  <small className="mono">{node.ip}</small>
                </div>
              </TableCell>
              <TableCell data-label="身份"><span className={'pill '+(g?'orange':'blue')}>{g?'凭证节点':'正式节点'}</span></TableCell>
              <TableCell data-label="有效期">{node.revoked?<span className="notice">已撤销授权</span>:g?<span className={g.expiry_unix*1000<=serverNowMs()?'notice':''}>
                {formatGrantDate(g.expiry_unix)}{g.expiry_unix*1000<=serverNowMs()?' · 已过期':''}</span>:'长期'}</TableCell>
              {!!limited && <TableCell data-label="凭证权限">{g?(g.allow_relay?'允许中继':'禁止中继')+(g.reusable?' · 可复用':' · 单次使用'):'—'}</TableCell>}
            </TableRow>
          })}</TableBody>
        </Table>
      </div>:<p className="hint">接入节点后可在此查看身份和凭证。</p>}
    </SettingsGroup>

    {peerUrls.length>0 && <SettingsGroup title="手动对端（Peers）"
      actions={openMesh && <Button type="button" variant="link" onClick={openMesh}>组网与中继</Button>}>
      <div className="settings-row">
        <span>已绑定公钥</span><span>{pins} / {peerUrls.length}</span>
      </div>
    </SettingsGroup>}
  </>
}
