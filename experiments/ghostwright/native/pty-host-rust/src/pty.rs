//! The same PTY pair backs a launched process and an in-process application.
use nix::pty::{openpty, OpenptyResult, Winsize};
use nix::sys::termios::{tcgetattr, tcsetattr, InputFlags, SetArg};
use std::io;
use std::os::fd::RawFd;

#[derive(Clone, Copy, Debug, Default)]
pub struct Viewport {
    pub columns: u16,
    pub rows: u16,
    pub width_pixels: u16,
    pub height_pixels: u16,
}

impl From<Viewport> for Winsize {
    fn from(v: Viewport) -> Self {
        Self {
            ws_col: v.columns,
            ws_row: v.rows,
            ws_xpixel: v.width_pixels,
            ws_ypixel: v.height_pixels,
        }
    }
}

pub fn open(viewport: Viewport) -> nix::Result<OpenptyResult> {
    let pair = openpty(Some(&Winsize::from(viewport)), None)?;
    let mut attrs = tcgetattr(&pair.slave)?;
    attrs.input_flags.insert(InputFlags::IUTF8);
    tcsetattr(&pair.slave, SetArg::TCSANOW, &attrs)?;
    Ok(pair)
}

pub fn resize(master: RawFd, viewport: Viewport) -> io::Result<()> {
    let size = Winsize::from(viewport);
    if unsafe { nix::libc::ioctl(master, nix::libc::TIOCSWINSZ, &size) } < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}
