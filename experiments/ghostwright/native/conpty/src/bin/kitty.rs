//! Send the same Kitty image without Node or libuv in the output path.
const MESSAGE: &str = "before\r\n\x1b_Ga=T,f=24,s=1,v=1,i=42,c=1,r=1,q=2;/wAA\x1b\\after\r\n";

#[cfg(unix)]
fn main() {
    print!("{MESSAGE}");
}

#[cfg(windows)]
fn main() -> std::io::Result<()> {
    use windows_sys::Win32::System::Console::{
        GetConsoleMode, GetStdHandle, SetConsoleMode, WriteConsoleW,
        ENABLE_VIRTUAL_TERMINAL_PROCESSING, STD_OUTPUT_HANDLE,
    };
    let text: Vec<u16> = MESSAGE.encode_utf16().collect();
    let mut mode = 0;
    let mut written = 0;
    // SAFETY: the process owns stdout and all buffers remain valid for the call.
    unsafe {
        let stdout = GetStdHandle(STD_OUTPUT_HANDLE);
        if GetConsoleMode(stdout, &mut mode) == 0
            || SetConsoleMode(stdout, mode | ENABLE_VIRTUAL_TERMINAL_PROCESSING) == 0
            || WriteConsoleW(
                stdout,
                text.as_ptr(),
                text.len() as u32,
                &mut written,
                std::ptr::null(),
            ) == 0
        {
            return Err(std::io::Error::last_os_error());
        }
    }
    assert_eq!(written as usize, text.len());
    Ok(())
}
