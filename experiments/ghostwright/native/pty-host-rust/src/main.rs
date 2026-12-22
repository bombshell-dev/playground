#[cfg(test)]
mod contract_tests;
mod local;
mod protocol;
mod pty;
mod session;

use protocol::{decode_signal, decode_spawn, decode_viewport, kind, Protocol, RAW_LIMIT};
use session::Session;
use std::io;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum HostState {
    Initial,
    Ready,
    Running,
    Draining,
    Closed,
}

struct Host {
    protocol: Protocol,
    session: Session,
    local: Option<local::Local>,
    state: HostState,
    flushes: Vec<u32>,
}

impl Host {
    fn new() -> Self {
        Self {
            protocol: Protocol::new(),
            session: Session::new(),
            local: None,
            state: HostState::Initial,
            flushes: Vec::new(),
        }
    }

    fn command(&mut self, frame: protocol::Frame) -> Result<bool, Box<dyn std::error::Error>> {
        match frame.kind {
            kind::HELLO if self.state == HostState::Initial => {
                self.protocol.ready(frame.sequence)?;
                self.state = HostState::Ready;
            }
            kind::OPEN if self.state == HostState::Ready => {
                let pair = pty::open(decode_viewport(&frame.payload)?)?;
                self.local = Some(local::Local::new(pair.slave)?);
                self.session.adopt(pair.master)?;
                self.protocol.ack(frame.sequence, kind::OPEN, None)?;
                self.state = HostState::Running;
            }
            kind::APP_READ | kind::APP_WRITE | kind::SET_RAW if self.local.is_some() => {
                self.local
                    .as_mut()
                    .unwrap()
                    .command(frame, &mut self.protocol)?;
            }
            kind::FLUSH if self.local.is_some() => {
                if self.flushes.len() >= 1024 {
                    self.protocol.error(
                        frame.sequence,
                        "GW_BACKPRESSURE",
                        "PTY flush queue limit exceeded",
                        false,
                    )?;
                } else {
                    self.flushes.push(frame.sequence);
                    self.drain_output()?;
                }
            }
            kind::SPAWN if self.state == HostState::Ready => {
                let request = match decode_spawn(&frame.payload) {
                    Ok(request) => request,
                    Err(error) => {
                        self.protocol.error(
                            frame.sequence,
                            "GW_LAUNCH",
                            &format!("malformed SPAWN payload: {error}"),
                            true,
                        )?;
                        return Ok(true);
                    }
                };
                if self
                    .session
                    .spawn(&mut self.protocol, frame.sequence, &request)
                    .is_err()
                {
                    return Ok(true);
                }
                self.state = HostState::Running;
            }
            kind::WRITE if self.state == HostState::Running => {
                match self.session.queue_write(frame.sequence, frame.payload) {
                    Ok(()) => {}
                    Err(error) => {
                        self.protocol.error(
                            frame.sequence,
                            "GW_LAUNCH",
                            &error.to_string(),
                            false,
                        )?;
                    }
                }
            }
            kind::RESIZE if self.state == HostState::Running => {
                match decode_viewport(&frame.payload)
                    .map_err(|error| error.to_string())
                    .and_then(|viewport| {
                        self.session
                            .resize(viewport)
                            .map_err(|error| error.to_string())
                    }) {
                    Ok(()) => self.protocol.ack(frame.sequence, kind::RESIZE, None)?,
                    Err(error) => {
                        self.protocol
                            .error(frame.sequence, "GW_LAUNCH", &error, false)?;
                    }
                }
            }
            kind::SIGNAL if self.state == HostState::Running && self.local.is_none() => {
                match decode_signal(&frame.payload)
                    .map_err(|error| error.to_string())
                    .and_then(|request| {
                        self.session
                            .signal(&request)
                            .map_err(|error| error.to_string())
                    }) {
                    Ok(()) => self.protocol.ack(frame.sequence, kind::SIGNAL, None)?,
                    Err(error) => {
                        self.protocol
                            .error(frame.sequence, "GW_LAUNCH", &error, false)?;
                    }
                }
            }
            kind::CANCEL_WRITE if self.state != HostState::Initial => {
                let sequence = protocol::decode_cancel(&frame.payload)?;
                self.session.cancel_write(sequence, &mut self.protocol)?;
                self.protocol
                    .ack(frame.sequence, kind::CANCEL_WRITE, None)?;
            }
            kind::CLOSE if self.state != HostState::Initial => {
                self.session.cleanup(&mut self.protocol)?;
                self.state = HostState::Closed;
                self.protocol.ack(frame.sequence, kind::CLOSE, None)?;
                return Ok(true);
            }
            _ => {
                self.protocol.error(
                    frame.sequence,
                    "GW_PROTOCOL",
                    "command invalid in current state",
                    false,
                )?;
            }
        }
        Ok(false)
    }

    fn drain_output(&mut self) -> Result<(), Box<dyn std::error::Error>> {
        if self.protocol.can_read_pty() {
            self.session.read_pty(&mut self.protocol)?;
            // At the high-water mark read_pty stopped before reaching EAGAIN.
            if self.protocol.can_read_pty() {
                for sequence in self.flushes.drain(..) {
                    self.protocol.ack(sequence, kind::FLUSH, None)?;
                }
            }
        }
        Ok(())
    }

    fn read_control(&mut self) -> Result<bool, Box<dyn std::error::Error>> {
        let mut bytes = [0_u8; RAW_LIMIT];
        let length = unsafe {
            nix::libc::read(
                nix::libc::STDIN_FILENO,
                bytes.as_mut_ptr().cast(),
                bytes.len(),
            )
        };
        if length <= 0 {
            if length < 0 && io::Error::last_os_error().raw_os_error() == Some(nix::libc::EINTR) {
                return Ok(false);
            }
            self.session.cleanup(&mut self.protocol)?;
            return Ok(true);
        }
        self.protocol.append(&bytes[..length as usize]);
        loop {
            let frame = match self.protocol.next_frame() {
                Ok(Some(frame)) => frame,
                Ok(None) => return Ok(false),
                Err(error) => {
                    self.protocol
                        .error(0, "GW_PROTOCOL", &error.to_string(), true)?;
                    self.session.cleanup(&mut self.protocol)?;
                    return Ok(true);
                }
            };
            if self.command(frame)? {
                return Ok(true);
            }
        }
    }

    fn run(&mut self) -> Result<(), Box<dyn std::error::Error>> {
        session::set_nonblocking(nix::libc::STDOUT_FILENO)?;
        let outcome = self.event_loop();
        let cleanup = self.session.cleanup(&mut self.protocol);
        // Flush final acknowledgements, but never retain the owned process group
        // indefinitely because a client stopped reading its control channel.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(1);
        while self.protocol.has_output() && std::time::Instant::now() < deadline {
            if self.protocol.flush_output().is_err() {
                break;
            }
            if self.protocol.has_output() {
                let mut fd = nix::libc::pollfd {
                    fd: 1,
                    events: nix::libc::POLLOUT,
                    revents: 0,
                };
                unsafe {
                    nix::libc::poll(&mut fd, 1, 25);
                }
            }
        }
        outcome?;
        cleanup?;
        Ok(())
    }

    fn event_loop(&mut self) -> Result<(), Box<dyn std::error::Error>> {
        unsafe {
            nix::libc::signal(nix::libc::SIGPIPE, nix::libc::SIG_IGN);
        }
        loop {
            let mut descriptors = [
                nix::libc::pollfd {
                    fd: nix::libc::STDIN_FILENO,
                    events: nix::libc::POLLIN,
                    revents: 0,
                },
                nix::libc::pollfd {
                    fd: self.session.poll_fd().unwrap_or(-1),
                    events: (if self.protocol.can_read_pty() {
                        nix::libc::POLLIN
                    } else {
                        0
                    }) | (if self.session.wants_write() {
                        nix::libc::POLLOUT
                    } else {
                        0
                    }),
                    revents: 0,
                },
                nix::libc::pollfd {
                    fd: nix::libc::STDOUT_FILENO,
                    events: if self.protocol.has_output() {
                        nix::libc::POLLOUT
                    } else {
                        0
                    },
                    revents: 0,
                },
                self.local
                    .as_ref()
                    .map(|local| local.poll_fd(&self.protocol))
                    .unwrap_or(nix::libc::pollfd {
                        fd: -1,
                        events: 0,
                        revents: 0,
                    }),
            ];
            let result =
                unsafe { nix::libc::poll(descriptors.as_mut_ptr(), descriptors.len() as _, 25) };
            if result < 0 {
                let error = io::Error::last_os_error();
                if error.raw_os_error() != Some(nix::libc::EINTR) {
                    return Err(error.into());
                }
            }

            if descriptors[0].revents & (nix::libc::POLLIN | nix::libc::POLLHUP) != 0
                && self.read_control()?
            {
                return Ok(());
            }
            if !self.flushes.is_empty()
                || descriptors[1].revents & (nix::libc::POLLIN | nix::libc::POLLHUP) != 0
            {
                self.drain_output()?;
            }
            if let Some(local) = &mut self.local {
                local.pump(descriptors[3].revents, &mut self.protocol)?;
            }
            self.session.flush_writes(&mut self.protocol)?;
            self.session.tick(&mut self.protocol)?;
            self.protocol.flush_output()?;
            if self.session.child_exited() && self.state == HostState::Running {
                self.state = HostState::Draining;
            }
            if self.session.child_exited() && self.session.pty_eof() {
                self.state = HostState::Closed;
            }
        }
    }
}

fn main() {
    if let Err(error) = Host::new().run() {
        eprintln!("ghostwright rust pty-host: {error}");
        std::process::exit(2);
    }
}
