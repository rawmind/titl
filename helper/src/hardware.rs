use std::process::Command;
use std::time::Duration;

const GIB: u64 = 1 << 30;
const MIB: u64 = 1 << 20;
const NVIDIA_SMI: &str = "nvidia-smi";
const NVIDIA_SMI_ARGS: &[&str] = &["--query-gpu=memory.total", "--format=csv,noheader,nounits"];
const NVIDIA_SMI_TIMEOUT: Duration = Duration::from_secs(2);
#[cfg(windows)]
const NVIDIA_SMI_SYSTEM: &str = r"C:\Windows\System32\nvidia-smi.exe";
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(target_os = "linux")]
const DRM_DIR: &str = "/sys/class/drm";
#[cfg(any(target_os = "linux", test))]
const CARD_PREFIX: &str = "card";
#[cfg(target_os = "linux")]
const VRAM_TOTAL_FILE: &str = "device/mem_info_vram_total";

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

pub fn mib_gb(mib: f64) -> Option<u64> {
    (mib.is_finite() && mib > 0.0).then_some((mib * MIB as f64) as u64).and_then(whole_gb)
}

pub fn nvidia_smi_mib(output: &str, index: usize) -> Option<u64> {
    output.lines().nth(index)?.trim().parse::<u64>().ok()
}

fn nvidia_smi_program() -> &'static str {
    #[cfg(windows)]
    {
        if std::path::Path::new(NVIDIA_SMI_SYSTEM).is_file() {
            return NVIDIA_SMI_SYSTEM;
        }
    }
    NVIDIA_SMI
}

fn nvidia_smi_output() -> Option<String> {
    let mut command = Command::new(nvidia_smi_program());
    command.args(NVIDIA_SMI_ARGS);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    crate::install::output_within(command, NVIDIA_SMI_TIMEOUT)
}

pub fn nvidia_vram_gb(index: usize) -> Option<u64> {
    nvidia_smi_mib(&nvidia_smi_output()?, index).and_then(|mib| mib.checked_mul(MIB)).and_then(whole_gb)
}

#[cfg(any(target_os = "linux", test))]
pub fn is_card(name: &str) -> bool {
    name.strip_prefix(CARD_PREFIX).is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()))
}

#[cfg(any(target_os = "linux", test))]
pub fn largest_vram<S: AsRef<str>>(totals: impl IntoIterator<Item = S>) -> Option<u64> {
    totals.into_iter().filter_map(|t| t.as_ref().trim().parse::<u64>().ok()).filter(|bytes| *bytes > 0).max()
}

#[cfg(target_os = "linux")]
pub fn drm_vram_bytes() -> Option<u64> {
    let entries = std::fs::read_dir(DRM_DIR).ok()?;
    let totals = entries
        .flatten()
        .filter(|e| e.file_name().to_str().is_some_and(is_card))
        .filter_map(|e| std::fs::read_to_string(e.path().join(VRAM_TOTAL_FILE)).ok());
    largest_vram(totals)
}

#[cfg(not(target_os = "linux"))]
pub fn drm_vram_bytes() -> Option<u64> {
    None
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
    fn mebibytes_are_rounded_to_whole_gigabytes() {
        assert_eq!(mib_gb(30150.67), Some(29));
        assert_eq!(mib_gb(12288.0), Some(12));
        assert_eq!(mib_gb(8191.5), Some(8));
        assert_eq!(mib_gb(100.0), None);
        assert_eq!(mib_gb(0.0), None);
        assert_eq!(mib_gb(-5.0), None);
        assert_eq!(mib_gb(f64::NAN), None);
    }

    #[test]
    fn nvidia_smi_output_gives_the_memory_of_the_chosen_gpu() {
        assert_eq!(nvidia_smi_mib("12288\n", 0), Some(12288));
        let two = "24564\r\n8192\r\n";
        assert_eq!(nvidia_smi_mib(two, 0), Some(24564));
        assert_eq!(nvidia_smi_mib(two, 1), Some(8192));
        assert_eq!(nvidia_smi_mib(two, 2), None);
        assert_eq!(nvidia_smi_mib("", 0), None);
        assert_eq!(nvidia_smi_mib("[N/A]\n", 0), None);
        assert_eq!(nvidia_smi_mib("NVIDIA-SMI has failed because it couldn't communicate with the NVIDIA driver.\n", 0), None);
        assert_eq!(nvidia_smi_mib("12288 MiB\n", 0), None);
    }

    #[test]
    fn the_largest_card_memory_is_chosen_from_sysfs() {
        assert_eq!(largest_vram(["17163091968\n", "536870912\n"]), Some(17_163_091_968));
        assert_eq!(largest_vram(["garbage", "0\n", "4294967296"]), Some(4_294_967_296));
        assert_eq!(largest_vram(Vec::<String>::new()), None);
        assert_eq!(largest_vram(["", "n/a"]), None);
        assert_eq!(largest_vram(["17163091968\n"]).and_then(whole_gb), Some(16));
        assert!(is_card("card0"));
        assert!(is_card("card12"));
        assert!(!is_card("card0-DP-1"));
        assert!(!is_card("card"));
        assert!(!is_card("renderD128"));
    }

    #[test]
    fn architectures_become_short_codes() {
        assert_eq!(cpu_arch("x86_64"), "x64");
        assert_eq!(cpu_arch("aarch64"), "arm64");
        assert_eq!(cpu_arch("x86"), "x86");
        assert_eq!(cpu_arch("riscv64"), "other");
    }
}
