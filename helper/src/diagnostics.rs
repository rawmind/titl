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

pub fn server_run() -> Option<ServerRun> {
    last_run(&read_back(&paths::log_path(), LOG_CHUNK, |t| t.contains(START_MARKER))?)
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
    let run = server_run();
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
    });
    match Config::load() {
        Ok(c) => {
            reply["model"] = json!(c.model.display().to_string());
            reply["args"] = json!(server_flags(&c));
            reply["server"] = json!(describe_server(&c));
            let gpu = crate::host::on_gpu(&c);
            reply["gpu"] = json!(gpu);
            let failed = crate::host::saved_serbian_failure(&c);
            reply["serbian_language_model"] = json!(crate::host::model_for(&c, model::SERBIAN, failed.as_ref()).display().to_string());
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
