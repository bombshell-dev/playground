use std::io;
use std::mem::size_of_val;
use std::ptr::null;
use windows_sys::Win32::System::{
    JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    },
    LibraryLoader::{SetDefaultDllDirectories, LOAD_LIBRARY_SEARCH_SYSTEM32},
    Threading::GetCurrentProcess,
};

pub fn initialize() -> io::Result<()> {
    // portable-pty looks up conpty.dll by basename. Ignore the working directory.
    // The parent job covers every descendant, even if the host is force-killed.
    // SAFETY: all pointers refer to live structures of the documented size. The
    // non-inheritable job handle lives until Windows tears down this process.
    unsafe {
        if SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32) == 0 {
            return Err(io::Error::last_os_error());
        }
        if std::env::var_os("GW_PROBE_PINNED").is_some() {
            load_pinned()?;
        }
        let job = CreateJobObjectW(null(), null());
        if job.is_null() {
            return Err(io::Error::last_os_error());
        }
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            size_of_val(&limits) as u32,
        ) == 0
            || AssignProcessToJobObject(job, GetCurrentProcess()) == 0
        {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(())
}

// Only this CI experiment opts in. CI verifies the NuGet package and extracts
// both Microsoft binaries beside the probe, outside the Ghostwright archive.
fn load_pinned() -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::System::LibraryLoader::{
        GetModuleHandleW, LoadLibraryExW, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR,
    };
    let dir = std::env::current_exe()?.parent().unwrap().to_owned();
    std::fs::metadata(dir.join("OpenConsole.exe"))?;
    let path: Vec<u16> = dir
        .join("conpty.dll")
        .as_os_str()
        .encode_wide()
        .chain([0])
        .collect();
    // SAFETY: the absolute, null-terminated path stays live for the call. Keep
    // the module loaded so portable-pty's lookup resolves to this same DLL.
    unsafe {
        let module = LoadLibraryExW(
            path.as_ptr(),
            std::ptr::null_mut(),
            LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32,
        );
        if module.is_null() {
            return Err(io::Error::last_os_error());
        }
        if GetModuleHandleW(windows_sys::core::w!("conpty.dll")) != module {
            return Err(io::Error::other("ConPTY module mismatch"));
        }
    }
    Ok(())
}
