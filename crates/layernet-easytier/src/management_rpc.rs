//! ET 2.7.2 allocates a slot for every declared piece. Reassemble the ordered
//! management TCP stream incrementally so ET only sees complete messages.
use crate::Desired;
use easytier_core::{
    packet::{PacketType, ZCPacket},
    tunnel::{Tunnel, TunnelError, wrapper::TunnelWrapper},
};
use easytier_proto::common::RpcPacket;
use prost::Message;
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};
use tokio::sync::watch;
use tokio_stream::StreamExt;

// A probe or initial heartbeat is small. Charge the whole admission window,
// including completed requests, until the handler has actually accepted a node.
const ADMISSION_BYTES: usize = 64 * 1024;
const ADMISSION_MESSAGES: usize = 4;
const ADMISSION_PIECES: u32 = 64;
// Leave room for reverse RPC replies containing a full policy and telemetry.
const SESSION_BYTES: usize = 8 * 1024 * 1024;
const SESSION_MESSAGES: usize = 16;
const SESSION_PIECES: u32 = 8192;
const MAX_AGE: Duration = Duration::from_secs(10);

struct PartialMessage {
    first: RpcPacket,
    next: u32,
    started: Instant,
    bytes: usize,
}

#[derive(Default)]
struct Inbox {
    pending: HashMap<(bool, u32, i64), PartialMessage>,
    admission_bytes: usize,
    admission_messages: usize,
}

fn invalid() -> TunnelError {
    TunnelError::InvalidPacket("无效或超出限制的 ET 管理消息".into())
}

impl Inbox {
    fn receive(
        &mut self,
        frame: ZCPacket,
        admitted: bool,
    ) -> Result<Option<ZCPacket>, TunnelError> {
        let kind = frame.peer_manager_header().ok_or_else(invalid)?.packet_type;
        let request = kind == PacketType::RpcReq as u8;
        if !request && (kind != PacketType::RpcResp as u8 || !admitted) {
            return Err(invalid());
        }
        let bytes = frame.payload().len();
        if !admitted {
            self.admission_bytes += bytes;
            if self.admission_bytes > ADMISSION_BYTES {
                return Err(invalid());
            }
        }
        let packet = RpcPacket::decode(frame.payload()).map_err(|_| invalid())?;
        let count = packet.total_pieces;
        let index = packet.piece_idx;
        let limit = if admitted {
            SESSION_PIECES
        } else {
            ADMISSION_PIECES
        };
        if packet.is_request != request
            || count > limit
            || index >= count.max(1)
            || (index == 0 && packet.descriptor.is_none())
        {
            return Err(invalid());
        }
        let mut used = bytes;
        for msg in self.pending.values() {
            if msg.started.elapsed() > MAX_AGE {
                return Err(invalid());
            }
            used += msg.bytes;
        }
        if used > SESSION_BYTES {
            return Err(invalid());
        }

        let key = (request, packet.from_peer, packet.transaction_id);
        if index == 0 {
            if !admitted {
                self.admission_messages += 1;
                if self.admission_messages > ADMISSION_MESSAGES {
                    return Err(invalid());
                }
            }
            if self.pending.contains_key(&key) {
                return Err(invalid());
            }
            if count <= 1 {
                return Ok(Some(frame));
            }
            if self.pending.len() >= SESSION_MESSAGES {
                return Err(invalid());
            }
            self.pending.insert(
                key,
                PartialMessage {
                    first: packet,
                    next: 1,
                    started: Instant::now(),
                    bytes,
                },
            );
            return Ok(None);
        }

        let msg = self.pending.get_mut(&key).ok_or_else(invalid)?;
        if msg.next != index
            || msg.first.total_pieces != count
            || msg.first.to_peer != packet.to_peer
        {
            return Err(invalid());
        }
        msg.first.body.extend_from_slice(&packet.body);
        msg.bytes += bytes;
        msg.next += 1;
        if msg.next != count {
            return Ok(None);
        }
        let mut whole = self.pending.remove(&key).ok_or_else(invalid)?.first;
        whole.total_pieces = 1;
        let mut merged = ZCPacket::new_with_payload(&whole.encode_to_vec());
        merged.fill_peer_manager_hdr(whole.from_peer, whole.to_peer, kind);
        Ok(Some(merged))
    }
}

pub(super) fn bounded(
    tunnel: Box<dyn Tunnel>,
    admission: watch::Receiver<Option<Desired>>,
) -> Box<dyn Tunnel> {
    let info = tunnel.info();
    let (reader, writer) = tunnel.split();
    let mut inbox = Inbox::default();
    let stream = reader.filter_map(move |item| {
        let admitted = admission.borrow().is_some();
        item.and_then(|frame| inbox.receive(frame, admitted))
            .transpose()
    });
    Box::new(TunnelWrapper::new(stream, writer, info))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(id: i64, count: u32, index: u32, body: &[u8], request: bool) -> ZCPacket {
        let packet = RpcPacket {
            transaction_id: id,
            total_pieces: count,
            piece_idx: index,
            is_request: request,
            descriptor: (index == 0).then(Default::default),
            body: body.to_vec(),
            ..Default::default()
        };
        let mut frame = ZCPacket::new_with_payload(&packet.encode_to_vec());
        let kind = if request {
            PacketType::RpcReq
        } else {
            PacketType::RpcResp
        };
        frame.fill_peer_manager_hdr(0, 0, kind as u8);
        frame
    }

    #[test]
    fn security_rpc_limits_before_admission() {
        let mut inbox = Inbox::default();
        assert!(
            inbox
                .receive(frame(0, ADMISSION_PIECES + 1, 0, &[], true), false)
                .is_err()
        );
        assert!(inbox.pending.is_empty());
        assert!(inbox.receive(frame(0, 1, 0, &[], false), false).is_err());
        for id in 0..ADMISSION_MESSAGES {
            assert!(
                inbox
                    .receive(frame(id as i64, 2, 0, b"a", true), false)
                    .unwrap()
                    .is_none()
            );
        }
        assert!(inbox.receive(frame(5, 2, 0, b"a", true), false).is_err());
        assert!(
            inbox
                .receive(frame(0, 2, 1, &vec![0; ADMISSION_BYTES], true), false)
                .is_err()
        );
    }

    #[test]
    fn security_rpc_session_limits_and_expiration() {
        let mut inbox = Inbox::default();
        for id in 0..SESSION_MESSAGES {
            inbox
                .receive(frame(id as i64, 2, 0, b"a", false), true)
                .unwrap();
        }
        assert!(inbox.receive(frame(99, 2, 0, b"a", false), true).is_err());
        let msg = inbox.pending.get_mut(&(false, 0, 0)).unwrap();
        msg.bytes = SESSION_BYTES;
        assert!(inbox.receive(frame(0, 2, 1, b"b", false), true).is_err());
        let msg = inbox.pending.get_mut(&(false, 0, 0)).unwrap();
        msg.bytes = 1;
        msg.started -= MAX_AGE + Duration::from_secs(1);
        assert!(inbox.receive(frame(0, 2, 1, b"b", false), true).is_err());
    }

    #[test]
    fn security_rpc_ordered_multipart_round_trip() {
        let mut inbox = Inbox::default();
        for request in [true, false] {
            assert!(
                inbox
                    .receive(frame(1, 2, 0, b"first", request), true)
                    .unwrap()
                    .is_none()
            );
        }
        for request in [false, true] {
            let merged = inbox
                .receive(frame(1, 2, 1, b"last", request), true)
                .unwrap()
                .unwrap();
            let packet = RpcPacket::decode(merged.payload()).unwrap();
            assert_eq!(packet.total_pieces, 1);
            assert_eq!(packet.body, b"firstlast");
            assert_eq!(packet.is_request, request);
            assert!(packet.descriptor.is_some());
        }
        assert!(inbox.pending.is_empty());
        assert!(inbox.receive(frame(2, 2, 1, b"", true), true).is_err());
        inbox.receive(frame(2, 2, 0, b"", true), true).unwrap();
        assert!(inbox.receive(frame(2, 3, 1, b"", true), true).is_err());
    }
}
