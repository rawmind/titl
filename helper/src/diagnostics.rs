use crate::config::Config;
use crate::model;
use crate::paths;
use crate::whisper_cpp;
use serde_json::{json, Value};
use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::Path;

const START_MARKER: &str = "=== starting ";
const BACKEND_PREFIX: &str = "whisper_backend_init_gpu: ";
const THREADS_PREFIX: &str = "system_info: n_threads = ";
const MODEL_PREFIX: &str = "=== model ";
const INSTALL_MARKER: &str = "=== installed ";
const LOG_CHUNK: u64 = 64 << 10;
const DEVICE_PREFIX: &str = "whisper_backend_init_gpu: device ";
const CPU_DEVICE_TYPE: &str = "(type: 0)";
const VULKAN_PREFIX: &str = "ggml_vulkan: ";
const CUDA_DEVICE_PREFIX: &str = "Device ";
const METAL_PREFIXES: &[&str] = &["ggml_metal_init: found device:", "ggml_metal_device_init: GPU name:", "ggml_metal_init: GPU name:"];
const CPU_BACKEND: &str = "CPU";
const NONE: &str = "none";
const OTHER: &str = "other";
const BACKEND_KINDS: &[(&str, &str)] = &[("MTL", "metal"), ("Metal", "metal"), ("CUDA", "cuda"), ("Vulkan", "vulkan")];
const VENDOR_WORDS: &[(&str, &str)] = &[
    ("nvidia", "nvidia"),
    ("geforce", "nvidia"),
    ("quadro", "nvidia"),
    ("tesla", "nvidia"),
    ("radeon", "amd"),
    ("amd", "amd"),
    ("radv", "amd"),
    ("intel", "intel"),
    ("iris", "intel"),
    ("apple", "apple"),
];
const BACKEND_VENDORS: &[(&str, &str)] = &[("metal", "apple"), ("cuda", "nvidia")];

#[derive(Debug, PartialEq)]
pub struct ServerRun {
    pub backend: Option<String>,
    pub threads: Option<String>,
    pub model: Option<String>,
}

fn backend_of(run: &str) -> Option<String> {
    run.lines().filter_map(|l| l.strip_prefix(BACKEND_PREFIX)).find_map(|rest| {
        let rest = rest.trim();
        if rest == "no GPU found" {
            Some("CPU".to_string())
        } else {
            rest.strip_prefix("using ").and_then(|r| r.strip_suffix(" backend")).map(|name| format!("GPU ({name})"))
        }
    })
}

fn gpu_name(backend: &str) -> Option<&str> {
    backend.strip_prefix("GPU (").and_then(|r| r.strip_suffix(')'))
}

pub fn gpu_backend(backend: Option<&str>) -> Option<&'static str> {
    let backend = backend?;
    if backend == CPU_BACKEND {
        return Some(NONE);
    }
    let name = gpu_name(backend)?;
    Some(BACKEND_KINDS.iter().find(|(prefix, _)| name.starts_with(prefix)).map_or(OTHER, |(_, kind)| *kind))
}

pub fn vendor_of(device: &str) -> &'static str {
    let lower = device.to_lowercase();
    VENDOR_WORDS.iter().find(|(word, _)| lower.contains(word)).map_or(OTHER, |(_, vendor)| *vendor)
}

fn device_index(backend: &str) -> Option<&str> {
    let name = gpu_name(backend)?;
    let digits = name.trim_start_matches(|c: char| !c.is_ascii_digit());
    (!digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit())).then_some(digits)
}

fn vulkan_device<'a>(run: &'a str, index: &str) -> Option<&'a str> {
    run.lines().filter_map(|l| l.strip_prefix(VULKAN_PREFIX)).find_map(|rest| {
        let (number, name) = rest.split_once(" = ")?;
        (number.trim() == index).then(|| name.split(['|', '(']).next().unwrap_or(name).trim())
    })
}

fn gpu_devices(run: &str) -> impl Iterator<Item = &str> {
    run.lines().filter_map(|line| {
        let line = line.trim();
        if let Some(rest) = line.strip_prefix(DEVICE_PREFIX) {
            let (_, device) = rest.split_once(": ")?;
            return (!device.ends_with(CPU_DEVICE_TYPE)).then(|| device.rsplit_once(" (type:").map_or(device, |(name, _)| name));
        }
        if let Some(rest) = line.strip_prefix(CUDA_DEVICE_PREFIX) {
            let (_, device) = rest.split_once(": ")?;
            return device.split(',').next();
        }
        METAL_PREFIXES.iter().find_map(|prefix| line.strip_prefix(prefix)).map(str::trim)
    })
}

pub fn gpu_vendor(run: &str) -> Option<&'static str> {
    let backend = backend_of(run);
    let kind = gpu_backend(backend.as_deref())?;
    if kind == NONE {
        return Some(NONE);
    }
    if let Some(vendor) = BACKEND_VENDORS.iter().find(|(k, _)| *k == kind).map(|(_, v)| *v) {
        return Some(vendor);
    }
    let index = backend.as_deref().and_then(device_index);
    let device = index.and_then(|i| vulkan_device(run, i)).or_else(|| gpu_devices(run).next());
    Some(device.map_or(OTHER, vendor_of))
}

pub fn last_backend(log: &str) -> Option<String> {
    let since_install = log.rsplit_once(INSTALL_MARKER).map_or(log, |(_, after)| after);
    since_install.rsplit(START_MARKER).find_map(backend_of)
}

pub fn mark_install(server: &Path) {
    let path = paths::log_path();
    if let Ok(mut log) = fs::OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(log, "\n{INSTALL_MARKER}{}", server.display());
    }
}

fn read_back(path: &Path, chunk: u64, enough: impl Fn(&str) -> bool) -> Option<String> {
    let mut file = fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let mut size = chunk.min(len);
    loop {
        file.seek(SeekFrom::Start(len - size)).ok()?;
        let mut bytes = Vec::new();
        Read::by_ref(&mut file).take(size).read_to_end(&mut bytes).ok()?;
        let text = String::from_utf8_lossy(&bytes).into_owned();
        if size == len || enough(&text) {
            return Some(text);
        }
        size = (size * 2).min(len);
    }
}

pub fn logged_gpu() -> Option<bool> {
    let log = read_back(&paths::log_path(), LOG_CHUNK, |t| last_backend(t).is_some() || t.contains(INSTALL_MARKER))?;
    last_backend(&log).map(|b| b.starts_with("GPU"))
}

pub fn last_run(log: &str) -> Option<ServerRun> {
    let start = log.rfind(START_MARKER)?;
    let run = &log[start..];
    let backend = backend_of(run);
    let threads = run
        .lines()
        .find_map(|l| l.strip_prefix(THREADS_PREFIX))
        .and_then(|rest| rest.split('|').next())
        .map(|t| t.trim().to_string());
    let model = run.lines().find_map(|l| l.strip_prefix(MODEL_PREFIX)).map(|m| m.trim().to_string());
    Some(ServerRun { backend, threads, model })
}

fn server_log() -> Option<String> {
    read_back(&paths::log_path(), LOG_CHUNK, |t| t.contains(START_MARKER))
}

pub fn server_run() -> Option<ServerRun> {
    last_run(&server_log()?)
}

fn run_text(log: &str) -> Option<&str> {
    log.rfind(START_MARKER).map(|start| &log[start..])
}

fn speech_detection(config: &Config) -> &'static str {
    let dir = paths::models_dir();
    match model::vad_args(&config.args, config.vad_on(), &dir).is_empty() {
        false => "speech detection on",
        true if config.vad == Some(false) => "speech detection off",
        true if !config.vad_on() => "speech detection off, needs whisper.cpp 1.9.6",
        true if model::vad_in(&dir).is_none() => "speech detection not installed, run titl install",
        true => "speech detection set in extra flags",
    }
}

fn describe_server(config: &Config) -> String {
    let version = whisper_cpp::version(&config.server).unwrap_or_else(|| "unknown version".into());
    format!("{} (whisper.cpp {version}, {})", config.server.display(), speech_detection(config))
}

pub fn server_flags(config: &Config) -> Vec<String> {
    let mut flags = config.args.clone();
    flags.extend(model::vad_args(&config.args, config.vad_on(), &paths::models_dir()));
    flags
}

pub fn info_reply() -> Value {
    let log = server_log();
    let text = log.as_deref().and_then(run_text);
    let run = log.as_deref().and_then(last_run);
    let mut reply = json!({
        "status": "info",
        "version": env!("CARGO_PKG_VERSION"),
        "os": std::env::consts::OS,
        "arch": crate::whisper_cpp::native_arch(),
        "helper_arch": std::env::consts::ARCH,
        "log": paths::log_path().display().to_string(),
        "backend": run.as_ref().and_then(|r| r.backend.clone()),
        "threads": run.as_ref().and_then(|r| r.threads.clone()),
        "server_model": run.as_ref().and_then(|r| r.model.clone()),
        "ram_gb": crate::hardware::ram_gb(),
        "cpu_arch": crate::hardware::cpu_arch(crate::whisper_cpp::native_arch()),
        "cpus": crate::hardware::cpus(),
        "gpu_backend": gpu_backend(run.as_ref().and_then(|r| r.backend.as_deref())),
        "gpu_vendor": text.and_then(gpu_vendor),
    });
    match Config::load() {
        Ok(c) => {
            reply["model"] = json!(c.model.display().to_string());
            reply["args"] = json!(server_flags(&c));
            reply["server"] = json!(describe_server(&c));
            let gpu = crate::host::on_gpu(&c);
            reply["gpu"] = json!(gpu);
            reply["serbian_language_model"] = json!(crate::host::model_for(&c, model::SERBIAN, None).display().to_string());
            if crate::model::is_small(&c.model) && !gpu {
                let serbian = crate::model::serbian_in(&crate::paths::models_dir());
                reply["serbian_model"] = json!(serbian.map(|p| p.display().to_string()));
            }
        }
        Err(e) => reply["config_error"] = json!(e),
    }
    reply
}

#[cfg(test)]
mod tests {
    use super::*;

    const CPU_RUN: &str = "=== starting C:\\whisper\\whisper-server.exe on port 13756\n\
        whisper_backend_init_gpu: device 0: CPU (type: 0)\n\
        whisper_backend_init_gpu: no GPU found\n\
        system_info: n_threads = 4 / 4 | WHISPER : COREML = 0 | CPU : AVX2 = 1 |\n";

    #[test]
    fn reads_cpu_and_threads_from_the_latest_run() {
        let log = format!("=== starting old on port 1\nwhisper_backend_init_gpu: using CUDA0 backend\n{CPU_RUN}");
        assert_eq!(
            last_run(&log),
            Some(ServerRun { backend: Some("CPU".into()), threads: Some("4 / 4".into()), model: None })
        );
    }

    #[test]
    fn reads_the_gpu_name() {
        let log = "=== starting /opt/whisper-server on port 2\nwhisper_backend_init_gpu: using MTL0 backend\nsystem_info: n_threads = 4 / 14 | x\n";
        assert_eq!(
            last_run(log),
            Some(ServerRun { backend: Some("GPU (MTL0)".into()), threads: Some("4 / 14".into()), model: None })
        );
    }

    #[test]
    fn the_model_of_the_last_run_is_reported() {
        let log = "=== starting x on port 3\n=== model /m/ggml-small.bin\n\n=== starting x on port 4\n=== model /m/ggml-small-sr-distill-v3-q8_0.bin\n";
        assert_eq!(last_run(log).unwrap().model.as_deref(), Some("/m/ggml-small-sr-distill-v3-q8_0.bin"));
    }

    #[test]
    fn a_run_without_details_yet_reports_nothing() {
        assert_eq!(last_run("=== starting x on port 3\n"), Some(ServerRun { backend: None, threads: None, model: None }));
        assert_eq!(last_run(""), None);
    }

    #[test]
    fn the_backend_comes_from_the_latest_run_that_got_far_enough() {
        let log = "=== starting a on port 1\nwhisper_backend_init_gpu: using CUDA0 backend\n=== starting a on port 2\nerror: unknown argument: --vad\n";
        assert_eq!(last_backend(log).as_deref(), Some("GPU (CUDA0)"));
        assert_eq!(last_run(log).unwrap().backend, None);
        let cpu = format!("{log}=== starting a on port 3\nwhisper_backend_init_gpu: no GPU found\n");
        assert_eq!(last_backend(&cpu).as_deref(), Some("CPU"));
        assert_eq!(last_backend("=== starting a on port 4\n"), None);
    }

    #[test]
    fn a_backend_logged_before_the_last_install_is_ignored() {
        let log = "=== starting a on port 1\nwhisper_backend_init_gpu: using CUDA0 backend\n\n=== installed a\n";
        assert_eq!(last_backend(log), None);
        let after = format!("{log}=== starting a on port 2\nwhisper_backend_init_gpu: no GPU found\n");
        assert_eq!(last_backend(&after).as_deref(), Some("CPU"));
    }

    #[test]
    fn the_backend_kind_is_a_fixed_code() {
        assert_eq!(gpu_backend(Some("CPU")), Some("none"));
        assert_eq!(gpu_backend(Some("GPU (MTL0)")), Some("metal"));
        assert_eq!(gpu_backend(Some("GPU (CUDA0)")), Some("cuda"));
        assert_eq!(gpu_backend(Some("GPU (Vulkan1)")), Some("vulkan"));
        assert_eq!(gpu_backend(Some("GPU (ROCm0)")), Some("other"));
        assert_eq!(gpu_backend(None), None);
        assert_eq!(gpu_backend(Some("something else")), None);
    }

    #[test]
    fn device_names_map_to_vendors_only() {
        assert_eq!(vendor_of("NVIDIA GeForce RTX 3060"), "nvidia");
        assert_eq!(vendor_of("AMD Radeon RX 6800 (RADV NAVI21)"), "amd");
        assert_eq!(vendor_of("Intel(R) UHD Graphics 620"), "intel");
        assert_eq!(vendor_of("Apple M2 Pro"), "apple");
        assert_eq!(vendor_of("llvmpipe (LLVM 15.0.7, 256 bits)"), "other");
    }

    #[test]
    fn the_vendor_comes_from_the_device_the_run_used() {
        assert_eq!(gpu_vendor(CPU_RUN), Some("none"));
        let metal = "=== starting x on port 1
whisper_backend_init_gpu: using MTL0 backend
";
        assert_eq!(gpu_vendor(metal), Some("apple"));
        let cuda = "=== starting x on port 1
ggml_cuda_init: found 1 CUDA devices:
  Device 0: NVIDIA GeForce RTX 4070, compute capability 8.9, VMM: yes
whisper_backend_init_gpu: using CUDA0 backend
";
        assert_eq!(gpu_vendor(cuda), Some("nvidia"));
        let vulkan = "=== starting x on port 1
ggml_vulkan: Found 2 Vulkan devices:
ggml_vulkan: 0 = Intel(R) UHD Graphics 770 (Intel Corporation) | uma: 1 | fp16: 1
ggml_vulkan: 1 = AMD Radeon RX 7900 XTX (AMD proprietary driver) | uma: 0 | fp16: 1
whisper_backend_init_gpu: using Vulkan1 backend
";
        assert_eq!(gpu_vendor(vulkan), Some("amd"));
        let listed = "=== starting x on port 1
whisper_backend_init_gpu: device 0: CPU (type: 0)
whisper_backend_init_gpu: device 1: Intel(R) Arc(TM) A770 Graphics (type: 1)
whisper_backend_init_gpu: using SYCL0 backend
";
        assert_eq!(gpu_vendor(listed), Some("intel"));
        let unnamed = "=== starting x on port 1
whisper_backend_init_gpu: using ROCm0 backend
";
        assert_eq!(gpu_vendor(unnamed), Some("other"));
        assert_eq!(gpu_vendor("=== starting x on port 1
"), None);
    }

    #[test]
    fn the_info_reply_has_hardware_codes_and_no_device_names() {
        let reply = info_reply();
        let codes = ["x64", "arm64", "x86", "arm", "other"];
        assert!(codes.contains(&reply["cpu_arch"].as_str().unwrap()));
        assert!(reply["cpus"].as_u64().is_some_and(|n| n > 0));
        assert!(reply["ram_gb"].as_u64().is_some_and(|n| n > 0));
        assert!(reply.get("gpu_backend").is_some());
        assert!(reply.get("gpu_vendor").is_some());
    }

    #[test]
    fn the_log_is_read_back_until_the_last_run_starts() {
        let path = std::env::temp_dir().join(format!("titl-tail-{}", std::process::id()));
        let content = format!("=== starting x on port 1\n=== model /m/ggml-small.bin\n{}", "request\n".repeat(100));
        fs::write(&path, &content).unwrap();
        let log = read_back(&path, 16, |t| t.contains(START_MARKER)).unwrap();
        assert_eq!(last_run(&log).unwrap().model.as_deref(), Some("/m/ggml-small.bin"));
        assert_eq!(read_back(&path, 16, |_| true).unwrap().len(), 16);
        assert_eq!(read_back(&path, 16, |_| false).unwrap(), content);
        let _ = fs::remove_file(&path);
    }
}
