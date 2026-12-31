//! A connection that goes dead without a sign, as after a pause: nobody says that it is closed, and nothing arrives any more.
#![allow(dead_code)]

use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};
use tokio::net::{TcpListener, TcpStream};

pub struct Wire {
    pub port: u16,
    made: Arc<AtomicU64>,
    dead: Arc<AtomicU64>,
}

impl Wire {
    /// Everything goes on to this port of this computer.
    pub async fn new(to: u16) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("a free port");
        let port = listener.local_addr().expect("has one").port();
        let (made, dead) = (Arc::new(AtomicU64::new(0)), Arc::new(AtomicU64::new(0)));
        let (count, below) = (Arc::clone(&made), Arc::clone(&dead));
        tokio::spawn(async move {
            while let Ok((near, _)) = listener.accept().await {
                let number = count.fetch_add(1, Ordering::SeqCst);
                let far = TcpStream::connect(("127.0.0.1", to)).await.expect("answers");
                let ((near_in, near_out), (far_in, far_out)) = (near.into_split(), far.into_split());
                tokio::spawn(carry(near_in, far_out, number, Arc::clone(&below)));
                tokio::spawn(carry(far_in, near_out, number, Arc::clone(&below)));
            }
        });
        Self { port, made, dead }
    }

    /// How many connections there were.
    pub fn made(&self) -> u64 {
        self.made.load(Ordering::SeqCst)
    }

    /// Every connection that exists goes dead. New ones work.
    pub fn cut(&self) {
        self.dead.store(self.made(), Ordering::SeqCst);
    }
}

async fn carry(mut from: OwnedReadHalf, mut to: OwnedWriteHalf, number: u64, dead: Arc<AtomicU64>) {
    let mut buf = vec![0; 65_536];
    while let Ok(n) = from.read(&mut buf).await {
        if number < dead.load(Ordering::SeqCst) {
            tokio::time::sleep(Duration::from_secs(600)).await;
        }
        if n == 0 || to.write_all(&buf[..n]).await.is_err() {
            return;
        }
    }
}
