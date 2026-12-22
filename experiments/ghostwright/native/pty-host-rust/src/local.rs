//! The application end of an in-process PTY. The master is still owned by Session.
use crate::protocol::{kind, Frame, Protocol, RAW_LIMIT};
use crate::session::{set_nonblocking, PendingWrite, SessionError};
use nix::libc::{pollfd, POLLIN, POLLOUT};
use nix::sys::termios::{cfmakeraw, tcgetattr, tcsetattr, SetArg, Termios};
use std::os::fd::{AsRawFd, OwnedFd};

pub struct Local {
    slave: OwnedFd,
    original: Termios,
    reading: bool,
    write: Option<PendingWrite>,
}

impl Local {
    pub fn new(slave: OwnedFd) -> Result<Self, SessionError> {
        set_nonblocking(slave.as_raw_fd())?;
        Ok(Self {
            original: tcgetattr(&slave)?,
            slave,
            reading: false,
            write: None,
        })
    }

    pub fn command(&mut self, frame: Frame, protocol: &mut Protocol) -> Result<(), SessionError> {
        match frame.kind {
            kind::SET_RAW if frame.payload.len() == 1 => {
                let mut settings = self.original.clone();
                let Ok(raw) = minicbor::decode::<bool>(&frame.payload) else {
                    protocol.error(
                        frame.sequence,
                        "GW_PROTOCOL",
                        "SET_RAW expects a boolean",
                        false,
                    )?;
                    return Ok(());
                };
                if raw {
                    cfmakeraw(&mut settings);
                    // Node's setRawMode changes input while preserving newline processing.
                    settings.output_flags = self.original.output_flags;
                }
                tcsetattr(&self.slave, SetArg::TCSANOW, &settings)?;
            }
            // One Readable._read request permits one chunk, even if input keeps arriving.
            kind::APP_READ if frame.payload.is_empty() => self.reading = true,
            // The application Writable serializes writes until each acknowledgement.
            kind::APP_WRITE if self.write.is_none() => {
                self.write = Some(PendingWrite::new(frame.sequence, frame.payload));
                return Ok(());
            }
            _ => {
                protocol.error(
                    frame.sequence,
                    "GW_PROTOCOL",
                    "invalid application request",
                    false,
                )?;
                return Ok(());
            }
        }
        protocol.ack(frame.sequence, frame.kind, None)?;
        Ok(())
    }

    pub fn poll_fd(&self, protocol: &Protocol) -> pollfd {
        let mut events = 0;
        if self.reading && protocol.can_read_pty() {
            events |= POLLIN;
        }
        if self.write.is_some() {
            events |= POLLOUT;
        }
        pollfd {
            fd: self.slave.as_raw_fd(),
            events,
            revents: 0,
        }
    }

    pub fn pump(&mut self, events: i16, protocol: &mut Protocol) -> Result<(), SessionError> {
        if self.reading && events & POLLIN != 0 && protocol.can_read_pty() {
            let mut buffer = [0; RAW_LIMIT];
            match nix::unistd::read(&self.slave, &mut buffer) {
                Ok(n) => {
                    self.reading = false;
                    protocol.app_input(&buffer[..n])?;
                }
                Err(nix::errno::Errno::EAGAIN | nix::errno::Errno::EINTR) => {}
                Err(error) => return Err(error.into()),
            }
        }
        if let Some(write) = &mut self.write {
            if write.advance(&self.slave)? {
                protocol.ack(write.correlation, kind::APP_WRITE, Some(write.offset))?;
                self.write = None;
            }
        }
        Ok(())
    }
}
