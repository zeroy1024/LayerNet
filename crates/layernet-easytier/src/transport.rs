//! Use the ET wire codec over a Tokio socket without loading the native
//! host runtime, which would pull in OS routing and device management.
use crate::link;
use easytier_core::{
    packet::PacketType,
    socket::tcp::VirtualTcpSocket,
    tunnel::{Tunnel, tcp::TcpTunnelUpgrader, wrapper::TunnelWrapper},
};
use easytier_proto::common::{TunnelInfo, Url};
use std::time::Duration;
use tokio::net::TcpStream;
use tokio_stream::StreamExt;

pub enum Incoming {
    Management(Box<dyn Tunnel>, link::Link),
    Peer(Box<dyn Tunnel>, link::Link),
}

pub async fn accept(stream: TcpStream, remote: bool) -> anyhow::Result<Incoming> {
    let local = stream.local_addr()?;
    let peer = stream.peer_addr()?;
    anyhow::ensure!(
        remote || (local.ip().is_loopback() && peer.ip().is_loopback()),
        "本机管理入口不接受远程连接"
    );
    let (socket, handle) = link::tracked(stream)?;
    let tunnel = framed(socket)?;
    let info = tunnel.info();
    let (mut reader, writer) = tunnel.split();
    // Match ET Web's first-packet routing. Replay the original frame before
    // any buffered data. Only the selected protocol can authenticate it.
    let first = tokio::time::timeout(Duration::from_secs(3), reader.next())
        .await?
        .ok_or_else(|| anyhow::anyhow!("缺少 ET 首包"))??;
    let peer = first.peer_manager_header().is_some_and(|h| {
        h.packet_type == PacketType::NoiseHandshakeMsg1 as u8
            || h.packet_type == PacketType::HandShake as u8
    });
    let stream = tokio_stream::once(Ok(first)).chain(reader);
    let tunnel = Box::new(TunnelWrapper::new(stream, writer, info));
    Ok(if peer {
        Incoming::Peer(tunnel, handle)
    } else {
        Incoming::Management(tunnel, handle)
    })
}

#[cfg(test)]
pub(super) fn peer_tunnel(stream: TcpStream) -> anyhow::Result<Box<dyn Tunnel>> {
    framed(link::tracked(stream)?.0)
}

pub(super) fn framed(socket: impl VirtualTcpSocket) -> anyhow::Result<Box<dyn Tunnel>> {
    let local = socket.local_addr()?;
    let peer = socket.peer_addr()?;
    let url = |addr| Url {
        url: format!("tcp://{addr}"),
    };
    let info = TunnelInfo {
        tunnel_type: "tcp".into(),
        local_addr: Some(url(local)),
        remote_addr: Some(url(peer)),
        resolved_remote_addr: Some(url(peer)),
    };
    Ok(TcpTunnelUpgrader::new(info).upgrade(socket)?)
}
