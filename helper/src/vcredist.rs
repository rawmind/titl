use crate::model;
use crate::paths;
use crate::registry;
use std::fs;
use std::process::Command;

const RUNTIME_KEYS: &[&str] = &[
    r"SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes",
    r"SOFTWARE\WOW6432Node\Microsoft\VisualStudio\14.0\VC\Runtimes",
];
const INSTALLED_VALUE: &str = "Installed";
const SUCCESS_CODES: &[i32] = &[0, 1638, 3010];
const SIGNATURE_CHECK: &str = "$s = Get-AuthenticodeSignature -LiteralPath $env:TITL_REDIST; \
    if ($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notlike '*O=Microsoft Corporation*') { exit 1 }";

#[derive(Debug, PartialEq)]
pub struct Redist {
    pub arch: &'static str,
    pub winget_id: &'static str,
    pub url: &'static str,
}

pub fn for_arch(arch: &str) -> Option<Redist> {
    match arch {
        "x86_64" => Some(Redist {
            arch: "x64",
            winget_id: "Microsoft.VCRedist.2015+.x64",
            url: "https://aka.ms/vs/17/release/vc_redist.x64.exe",
        }),
        "aarch64" => Some(Redist {
            arch: "arm64",
            winget_id: "Microsoft.VCRedist.2015+.arm64",
            url: "https://aka.ms/vs/17/release/vc_redist.arm64.exe",
        }),
        _ => None,
    }
}

pub fn runtime_keys(redist: &Redist) -> Vec<String> {
    RUNTIME_KEYS.iter().map(|k| format!(r"{k}\{}", redist.arch)).collect()
}

fn installed(redist: &Redist) -> bool {
    runtime_keys(redist).iter().any(|k| registry::machine_dword(k, INSTALLED_VALUE) == Some(1))
}

fn via_winget(redist: &Redist) -> bool {
    Command::new("winget")
        .args(["install", "--id", redist.winget_id, "--exact", "--silent"])
        .args(["--accept-package-agreements", "--accept-source-agreements"])
        .status()
        .is_ok_and(|s| s.code().is_some_and(|c| SUCCESS_CODES.contains(&c)))
}

fn signed_by_microsoft(file: &std::path::Path) -> bool {
    Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", SIGNATURE_CHECK])
        .env("TITL_REDIST", file)
        .status()
        .is_ok_and(|s| s.success())
}

fn via_download(redist: &Redist) -> bool {
    let file = paths::data_dir().join(format!("vc_redist.{}.exe", redist.arch));
    if let Err(e) = model::fetch(redist.url, &file, None) {
        println!("  {e}");
        return false;
    }
    let ok = signed_by_microsoft(&file)
        && Command::new(&file)
            .args(["/install", "/passive", "/norestart"])
            .status()
            .is_ok_and(|s| s.code().is_some_and(|c| SUCCESS_CODES.contains(&c)));
    let _ = fs::remove_file(&file);
    ok
}

pub fn ensure(arch: &str) -> Result<(), String> {
    let Some(redist) = for_arch(arch) else { return Ok(()) };
    if installed(&redist) {
        return Ok(());
    }
    println!(
        "whisper.cpp needs the Microsoft Visual C++ Redistributable ({}); installing it (Windows may ask for permission).",
        redist.arch
    );
    if (via_winget(&redist) || via_download(&redist)) && installed(&redist) {
        println!("  Visual C++ Redistributable installed");
        return Ok(());
    }
    Err(format!(
        "the Microsoft Visual C++ Redistributable is missing; install it from {} and run `titl install` again",
        redist.url
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_windows_arch_gets_its_own_redistributable() {
        let x64 = for_arch("x86_64").unwrap();
        assert_eq!(x64.winget_id, "Microsoft.VCRedist.2015+.x64");
        assert!(x64.url.ends_with("vc_redist.x64.exe"));
        let arm64 = for_arch("aarch64").unwrap();
        assert_eq!(arm64.winget_id, "Microsoft.VCRedist.2015+.arm64");
        assert!(arm64.url.ends_with("vc_redist.arm64.exe"));
        assert_eq!(for_arch("x86"), None);
    }

    #[test]
    fn both_registry_views_are_checked() {
        let keys = runtime_keys(&for_arch("x86_64").unwrap());
        assert_eq!(
            keys,
            [
                r"SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64",
                r"SOFTWARE\WOW6432Node\Microsoft\VisualStudio\14.0\VC\Runtimes\x64",
            ]
        );
    }
}
