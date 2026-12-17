const GIB: u64 = 1 << 30;

pub fn cpu_arch(arch: &str) -> &'static str {
    match arch {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        "x86" => "x86",
        "arm" => "arm",
        _ => "other",
    }
}

pub fn cpus() -> Option<usize> {
    std::thread::available_parallelism().ok().map(|n| n.get())
}

pub fn whole_gb(bytes: u64) -> Option<u64> {
    let gb = (bytes + GIB / 2) / GIB;
    (gb > 0).then_some(gb)
}

pub fn ram_gb() -> Option<u64> {
    total_ram_bytes().and_then(whole_gb)
}

#[cfg(any(target_os = "linux", test))]
pub fn meminfo_total(meminfo: &str) -> Option<u64> {
    let rest = meminfo.lines().find_map(|l| l.strip_prefix("MemTotal:"))?;
    let kb = rest.trim().strip_suffix("kB")?.trim().parse::<u64>().ok()?;
    kb.checked_mul(1024)
}

#[cfg(target_os = "linux")]
fn total_ram_bytes() -> Option<u64> {
    meminfo_total(&std::fs::read_to_string("/proc/meminfo").ok()?)
}

#[cfg(target_os = "macos")]
fn total_ram_bytes() -> Option<u64> {
    use std::ffi::{c_char, c_int, c_void};
    extern "C" {
        fn sysctlbyname(name: *const c_char, oldp: *mut c_void, oldlenp: *mut usize, newp: *mut c_void, newlen: usize) -> c_int;
    }
    let mut bytes: u64 = 0;
    let mut len = std::mem::size_of::<u64>();
    let ok = unsafe { sysctlbyname(c"hw.memsize".as_ptr(), (&mut bytes as *mut u64).cast(), &mut len, std::ptr::null_mut(), 0) } == 0;
    (ok && len == std::mem::size_of::<u64>()).then_some(bytes)
}

#[cfg(windows)]
fn total_ram_bytes() -> Option<u64> {
    #[repr(C)]
    #[allow(dead_code)]
    struct MemoryStatusEx {
        length: u32,
        memory_load: u32,
        total_phys: u64,
        avail_phys: u64,
        total_page_file: u64,
        avail_page_file: u64,
        total_virtual: u64,
        avail_virtual: u64,
        avail_extended_virtual: u64,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalMemoryStatusEx(buffer: *mut MemoryStatusEx) -> i32;
    }
    let mut status = MemoryStatusEx {
        length: std::mem::size_of::<MemoryStatusEx>() as u32,
        memory_load: 0,
        total_phys: 0,
        avail_phys: 0,
        total_page_file: 0,
        avail_page_file: 0,
        total_virtual: 0,
        avail_virtual: 0,
        avail_extended_virtual: 0,
    };
    let ok = unsafe { GlobalMemoryStatusEx(&mut status) } != 0;
    ok.then_some(status.total_phys)
}

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
fn total_ram_bytes() -> Option<u64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn total_memory_is_read_from_meminfo() {
        let meminfo = "MemTotal:       16303348 kB\nMemFree:         1186640 kB\n";
        assert_eq!(meminfo_total(meminfo), Some(16_303_348 * 1024));
        assert_eq!(meminfo_total("MemFree: 1 kB\n"), None);
        assert_eq!(meminfo_total("MemTotal: lots kB\n"), None);
    }

    #[test]
    fn memory_is_rounded_to_whole_gigabytes() {
        assert_eq!(whole_gb(16_303_348 * 1024), Some(16));
        assert_eq!(whole_gb(8 * GIB - GIB / 4), Some(8));
        assert_eq!(whole_gb(GIB / 4), None);
    }

    #[test]
    fn this_computer_reports_its_memory_and_threads() {
        assert!(ram_gb().is_some_and(|gb| gb > 0));
        assert!(cpus().is_some_and(|n| n > 0));
    }

    #[test]
    fn architectures_become_short_codes() {
        assert_eq!(cpu_arch("x86_64"), "x64");
        assert_eq!(cpu_arch("aarch64"), "arm64");
        assert_eq!(cpu_arch("x86"), "x86");
        assert_eq!(cpu_arch("riscv64"), "other");
    }
}
