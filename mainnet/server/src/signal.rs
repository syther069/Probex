//! The wish of the computer or the host that this program ends: SIGTERM and Ctrl+C, on Windows Ctrl+C and Ctrl+Break.

use std::io;

/// Listens from now on. The future ends with the first wish. Without this, a container ignores SIGTERM until it is killed.
#[cfg(unix)]
pub fn stop_signal() -> io::Result<impl Future<Output = ()> + Send> {
    use tokio::signal::unix::{SignalKind, signal};
    let (mut end, mut key) = (signal(SignalKind::terminate())?, signal(SignalKind::interrupt())?);
    Ok(async move {
        tokio::select! { _ = end.recv() => {}, _ = key.recv() => {} }
    })
}

#[cfg(windows)]
pub fn stop_signal() -> io::Result<impl Future<Output = ()> + Send> {
    use tokio::signal::windows::{ctrl_break, ctrl_c};
    let (mut end, mut key) = (ctrl_break()?, ctrl_c()?);
    Ok(async move {
        tokio::select! { _ = end.recv() => {}, _ = key.recv() => {} }
    })
}
