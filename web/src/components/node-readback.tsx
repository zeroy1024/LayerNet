import type {NetworkNode} from '../api'
import {HelpTip} from '@/components/ui'
import {Revision} from './status'

export function Readback({node}: {node: NetworkNode}) {
  const waiting = node.state==='waiting' && node.applied_revision===null
  const pendingLease = node.reserved_ip!==undefined && (!node.online || node.state!=='applied' || node.applied_revision!==node.revision)
  return (
    <section>
      <div className="split-line">
        <div className="help-caption"><h3>配置核验</h3>
          <HelpTip label="配置核验">控制面对比 EasyTier 当前配置和下发目标。启用加密或 UDP FEC 时，Linux TUN 的实际 MTU 还会扣除相应开销。</HelpTip>
        </div>
        <span className="subtle">{node.applied_revision===node.revision ? '配置版本' : '已核验 → 目标'} <Revision node={node} /></span>
      </div>
      <dl>
        {!waiting && <>
          <div><dt>管理连接</dt><dd>{node.revoked ? '已撤销授权' : node.online ? '在线' : '未连接'}</dd></div>
          <div><dt>EasyTier 版本</dt><dd>{node.version || '—'}</dd></div>
          <div><dt>主机名</dt><dd>{node.observed_name || '—'}</dd></div>
          <div><dt>虚拟 IPv4</dt><dd>{pendingLease ? '待分配' : node.observed_ip || '—'}</dd></div>
          {pendingLease && node.observed_ip && <div><dt>上次回读 IPv4</dt><dd>{node.observed_ip}</dd></div>}
        </>}
        <div><dt>目标 MTU</dt><dd>{node.effective_mtu} B</dd></div>
        {!waiting && <div><dt>ET 配置回读 MTU</dt><dd>{node.observed_mtu == null ? '—' : node.observed_mtu + ' B'}</dd></div>}
      </dl>
      {waiting ? <p className="hint">等待客户端首次接入</p> :
        !node.online && !node.revoked && <p className="notice">节点已离线，显示上次回读结果。</p>}
    </section>
  )
}
