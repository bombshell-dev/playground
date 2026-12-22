//! Test portable-pty with the existing Ghostwright client, outside the release build.
#[allow(dead_code)]
#[path = "../../pty-host-rust/src/protocol.rs"]
mod protocol;
#[cfg(windows)]
mod windows;

use anyhow::{ensure, Context, Result};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use protocol::{kind, Frame, Protocol, SpawnRequest, Viewport, RAW_LIMIT};
use std::io::{self, Read, Write};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;

type Replies = Arc<Mutex<Protocol>>;

// One sequence counter and one frame writer for control, output and exit events.
fn reply(replies: &Replies, emit: impl FnOnce(&mut Protocol) -> Result<()>) -> Result<()> {
    let mut protocol = replies.lock().unwrap();
    emit(&mut protocol)?;
    #[cfg(windows)]
    {
        let mut stdout = io::stdout().lock();
        stdout.write_all(&protocol.take_output())?;
        stdout.flush()?;
    }
    #[cfg(unix)]
    protocol.flush_output()?;
    Ok(())
}

fn size(view: Viewport) -> Result<PtySize> {
    ensure!(
        view.columns <= i16::MAX as u16 && view.rows <= i16::MAX as u16,
        "ConPTY dimensions must fit a signed COORD"
    );
    Ok(PtySize {
        cols: view.columns,
        rows: view.rows,
        pixel_width: view.width_pixels,
        pixel_height: view.height_pixels,
    })
}

struct Session {
    master: Arc<Mutex<Option<Box<dyn MasterPty + Send>>>>,
    input: mpsc::SyncSender<Frame>,
    exited: mpsc::Receiver<()>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

impl Session {
    fn launch(request: SpawnRequest, seq: u32, replies: &Replies) -> Result<Self> {
        let mut cmd = CommandBuilder::new(request.command);
        cmd.args(request.args);
        cmd.env_clear();
        for (name, value) in request.environment {
            cmd.env(name, value);
        }
        if let Some(cwd) = request.cwd {
            ensure!(
                std::path::Path::new(&cwd).is_dir(),
                "invalid working directory"
            );
            cmd.cwd(cwd);
        }
        let pair = native_pty_system().openpty(size(request.viewport)?)?;
        let reader = pair.master.try_clone_reader()?;
        let writer = pair.master.take_writer()?;
        let mut child = pair.slave.spawn_command(cmd)?;
        drop(pair.slave);
        let pid = child.process_id().context("missing child PID")?;
        let killer = child.clone_killer();
        reply(replies, |p| {
            p.spawned(seq, pid, None)?;
            p.ack(seq, kind::SPAWN, None)?;
            Ok(())
        })?;

        // ConPTY uses synchronous pipes. Never hold a lock on the master while
        // waiting for either pipe, and keep reading during ClosePseudoConsole.
        let output = replies.clone();
        thread::spawn(move || {
            if let Err(error) = read_output(reader, &output) {
                eprintln!("PTY reader failed: {error}");
                std::process::exit(2);
            }
        });
        let (input, pending) = mpsc::sync_channel(16);
        let acks = replies.clone();
        thread::spawn(move || write_input(writer, pending, &acks));
        let master = Arc::new(Mutex::new(Some(pair.master)));
        let closing = master.clone();
        let events = replies.clone();
        let (finished, exited) = mpsc::channel();
        thread::spawn(move || {
            let status = child.wait();
            let _ = reply(&events, |p| {
                match status {
                    Ok(status) => p.process_exit(Some(status.exit_code() as i32), None)?,
                    Err(e) => p.error(0, "GW_LAUNCH", &e.to_string(), true)?,
                }
                Ok(())
            });
            let console = closing.lock().unwrap().take();
            drop(console);
            let _ = finished.send(());
        });
        Ok(Self {
            master,
            input,
            killer,
            exited,
        })
    }

    fn resize(&self, view: Viewport) -> Result<()> {
        let guard = self.master.lock().unwrap();
        guard.as_ref().context("PTY closed")?.resize(size(view)?)
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        if self.master.lock().unwrap().is_some() {
            let _ = self.killer.kill();
        }
        // Wait for the child to be reaped before acknowledging CLOSE.
        let _ = self.exited.recv_timeout(std::time::Duration::from_secs(2));
    }
}

fn read_output(mut reader: impl Read, replies: &Replies) -> Result<()> {
    let mut bytes = [0; RAW_LIMIT];
    loop {
        match reader.read(&mut bytes) {
            Ok(0) => break,
            Ok(n) => reply(replies, |p| Ok(p.output(&bytes[..n])?))?,
            Err(e) if e.kind() == io::ErrorKind::BrokenPipe => break,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e.into()),
        }
    }
    reply(replies, |p| Ok(p.pty_eof()?))
}

fn write_input(mut writer: impl Write, pending: mpsc::Receiver<Frame>, replies: &Replies) {
    for frame in pending {
        let mut written = 0;
        while written < frame.payload.len() {
            match writer.write(&frame.payload[written..]) {
                Ok(0) => break,
                Ok(n) => written += n,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
        if reply(replies, |p| {
            if written == frame.payload.len() {
                p.ack(frame.sequence, kind::WRITE, Some(written))?;
            } else {
                p.write_failed(frame.sequence, written)?;
            }
            Ok(())
        })
        .is_err()
        {
            break;
        }
    }
}

fn main() -> Result<()> {
    #[cfg(windows)]
    windows::initialize()?;
    let replies = Arc::new(Mutex::new(Protocol::new()));
    let mut decoder = Protocol::new();
    let mut stdin = io::stdin().lock();
    let mut bytes = [0; RAW_LIMIT];
    let mut session: Option<Session> = None;
    let mut ready = false;
    loop {
        let n = stdin.read(&mut bytes)?;
        if n == 0 {
            return Ok(());
        }
        decoder.append(&bytes[..n]);
        while let Some(frame) = decoder.next_frame()? {
            let seq = frame.sequence;
            match frame.kind {
                kind::HELLO if !ready => {
                    reply(&replies, |p| Ok(p.ready(seq)?))?;
                    ready = true;
                }
                kind::SPAWN if ready && session.is_none() => {
                    let request = protocol::decode_spawn(&frame.payload)?;
                    match Session::launch(request, seq, &replies) {
                        Ok(app) => session = Some(app),
                        Err(e) => {
                            reply(&replies, |p| {
                                Ok(p.error(seq, "GW_LAUNCH", &e.to_string(), true)?)
                            })?;
                            return Ok(());
                        }
                    }
                }
                kind::WRITE if session.is_some() => {
                    if session.as_ref().unwrap().input.try_send(frame).is_err() {
                        reply(&replies, |p| {
                            Ok(p.error(seq, "GW_BACKPRESSURE", "input queue unavailable", false)?)
                        })?;
                    }
                }
                kind::RESIZE if session.is_some() => {
                    let result = session
                        .as_ref()
                        .unwrap()
                        .resize(protocol::decode_viewport(&frame.payload)?);
                    reply(&replies, |p| {
                        match result {
                            Ok(()) => p.ack(seq, kind::RESIZE, None)?,
                            Err(e) => p.error(seq, "GW_LAUNCH", &e.to_string(), false)?,
                        }
                        Ok(())
                    })?;
                }
                kind::CLOSE if ready => {
                    drop(session);
                    reply(&replies, |p| Ok(p.ack(seq, kind::CLOSE, None)?))?;
                    return Ok(());
                }
                _ => reply(&replies, |p| {
                    Ok(p.error(
                        seq,
                        "GW_UNSUPPORTED_PLATFORM",
                        "unsupported by ConPTY probe",
                        false,
                    )?)
                })?,
            }
        }
    }
}
