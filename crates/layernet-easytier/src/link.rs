//! ET owns both halves after admission. Keep a weak shutdown handle so removing
//! a permission drops the real socket even while ET is blocked on a handshake.
use std::{
    io,
    net::SocketAddr,
    pin::Pin,
    sync::{Arc, Mutex, Weak},
    task::{Context, Poll, Waker},
};

use easytier_core::socket::tcp::VirtualTcpSocket;
use tokio::{
    io::{AsyncRead, AsyncWrite, ReadBuf},
    net::TcpStream,
};

struct State {
    socket: Option<TcpStream>,
    read: Option<Waker>,
    write: Option<Waker>,
}

struct Socket(Arc<Mutex<State>>);

#[derive(Clone)]
pub struct Link(Weak<Mutex<State>>);

pub(super) fn tracked(stream: TcpStream) -> io::Result<(impl VirtualTcpSocket, Link)> {
    stream.set_nodelay(true)?;
    let socket = Socket(Arc::new(Mutex::new(State {
        socket: Some(stream),
        read: None,
        write: None,
    })));
    let link = Link(Arc::downgrade(&socket.0));
    Ok((socket, link))
}

impl Link {
    pub(super) fn open(&self) -> bool {
        self.0
            .upgrade()
            .is_some_and(|s| s.lock().unwrap().socket.is_some())
    }

    pub fn close(&self) {
        if let Some(s) = self.0.upgrade() {
            let (read, write) = {
                let mut state = s.lock().unwrap();
                state.socket.take();
                (state.read.take(), state.write.take())
            };
            for waker in [read, write].into_iter().flatten() {
                waker.wake();
            }
        }
    }
}

impl State {
    fn stream(&mut self) -> io::Result<&mut TcpStream> {
        self.socket
            .as_mut()
            .ok_or_else(|| io::ErrorKind::ConnectionAborted.into())
    }
}

impl VirtualTcpSocket for Socket {
    fn local_addr(&self) -> io::Result<SocketAddr> {
        self.0.lock().unwrap().stream()?.local_addr()
    }

    fn peer_addr(&self) -> io::Result<SocketAddr> {
        self.0.lock().unwrap().stream()?.peer_addr()
    }
}

impl AsyncRead for Socket {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let mut state = self.0.lock().unwrap();
        let result = Pin::new(state.stream()?).poll_read(cx, buf);
        state.read = result.is_pending().then(|| cx.waker().clone());
        result
    }
}

impl AsyncWrite for Socket {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bytes: &[u8],
    ) -> Poll<io::Result<usize>> {
        let mut state = self.0.lock().unwrap();
        let result = Pin::new(state.stream()?).poll_write(cx, bytes);
        state.write = result.is_pending().then(|| cx.waker().clone());
        result
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(self.0.lock().unwrap().stream()?).poll_flush(cx)
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(self.0.lock().unwrap().stream()?).poll_shutdown(cx)
    }
}
