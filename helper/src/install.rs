use crate::config::{self, Config};
use crate::extension;
use crate::model;
use crate::paths::{self, Target};
use crate::registry;
use crate::update;
use crate::whisper_cpp::{self, Build};
use serde_json::{json, Value};
use std::env;
use std::ffi::OsStr;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

const VERSION_TIMEOUT: Duration = Duration::from_secs(3);
const VERSION_POLL: Duration = Duration::from_millis(10);
const MAX_VERSION_OUTPUT: u64 = 1024;

#[derive(Default)]
pub struct Options {
    pub server: Option<PathBuf>,
    pub model: Option<PathBuf>,
    pub download_model: Option<String>,
    pub extension_ids: Vec<String>,
    pub update_server: bool,
    pub cpu_only: bool,
    pub serbian: bool,
    pub vad: Option<bool>,
}

pub fn parse(args: &[String]) -> Result<Options, String> {
    let mut opts = Options::default();
    let mut it = args.iter();
    while let Some(arg) = it.next() {
        let mut value = || it.next().cloned().ok_or_else(|| format!("{arg} needs a value"));
        match arg.as_str() {
            "--server" => opts.server = Some(PathBuf::from(value()?)),
            "--model" => opts.model = Some(PathBuf::from(value()?)),
            "--download-model" => opts.download_model = Some(value()?),
            "--update-server" => opts.update_server = true,
            "--cpu" => opts.cpu_only = true,
            "--serbian" => opts.serbian = true,
            "--vad" => opts.vad = Some(true),
            "--no-vad" => opts.vad = Some(false),
            "--extension-id" => {
                let id = value()?;
                if !config::valid_extension_id(&id) {
                    return Err(format!("not a Chrome extension ID: {id}"));
                }
                opts.extension_ids.push(id);
            }
            other => return Err(format!("unknown option: {other}")),
        }
    }
    Ok(opts)
}

fn absolute(path: &Path) -> Result<PathBuf, String> {
    fs::canonicalize(path).map_err(|e| format!("{}: {e}", path.display()))
}

fn stable(path: &Path) -> Result<PathBuf, String> {
    std::path::absolute(path).map_err(|e| format!("{}: {e}", path.display()))
}

fn whisper_roots() -> Vec<PathBuf> {
    let home = paths::home();
    vec![home.join("projects/whisper.cpp"), home.join("whisper.cpp"), home.join("src/whisper.cpp")]
}

pub fn find_server(explicit: Option<&Path>) -> Result<PathBuf, String> {
    if let Some(path) = explicit {
        return if path.is_file() { stable(path) } else { Err(format!("not a file: {}", path.display())) };
    }
    let name = paths::exe_name("whisper-server");
    let mut candidates: Vec<PathBuf> = env::var_os("PATH")
        .map(|p| env::split_paths(&p).map(|dir| dir.join(&name)).collect())
        .unwrap_or_default();
    for root in whisper_roots() {
        candidates.push(root.join("build/bin").join(&name));
        candidates.push(root.join("build/bin/Release").join(&name));
    }
    for dir in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"] {
        candidates.push(Path::new(dir).join(&name));
    }
    candidates.extend(whisper_cpp::downloaded_server());
    candidates
        .into_iter()
        .find(|p| p.is_file())
        .map(|p| stable(&p))
        .unwrap_or_else(|| {
            Err("whisper-server not found. Install whisper.cpp (`brew install whisper.cpp`, or build \
                 https://github.com/ggml-org/whisper.cpp) or pass --server PATH"
                .into())
        })
}

pub fn find_model(server: &Path) -> Option<PathBuf> {
    let mut dirs = vec![paths::models_dir()];
    if let Some(root) = server.parent().and_then(Path::parent).and_then(Path::parent) {
        dirs.push(root.join("models"));
    }
    dirs.extend(whisper_roots().into_iter().map(|r| r.join("models")));
    model::PREFERRED_MODELS
        .iter()
        .flat_map(|name| dirs.iter().map(move |d| d.join(model::file_name(name))))
        .find(|p| p.is_file())
}

pub fn homebrew_opt_path(exe: &Path) -> Option<PathBuf> {
    let text = exe.to_str()?;
    let name = exe.file_name()?.to_str()?;
    paths::FORMULA_NAMES.iter().find_map(|formula| {
        let at = text.find(&format!("/Cellar/{formula}/"))?;
        Some(PathBuf::from(format!("{}/opt/{formula}/bin/{name}", &text[..at])))
    })
}

fn homebrew_exe(current: &Path) -> Option<PathBuf> {
    absolute(current).ok().and_then(|p| homebrew_opt_path(&p)).filter(|opt| opt.is_file())
}

fn reregister_after_move(current: &Path) {
    let exe = install_self(current)
        .ok()
        .or_else(|| homebrew_exe(current))
        .or_else(|| Some(paths::installed_exe()).filter(|p| p.is_file()));
    let Some(exe) = exe else { return };
    let extra = Config::load().map(|c| c.extension_ids).unwrap_or_default();
    if let Err(e) = register(&exe, &config::extension_ids(&extra)) {
        println!("Could not register the helper from its new folder yet: {e}");
    }
}

fn install_self(current: &Path) -> Result<PathBuf, String> {
    if let Some(opt) = homebrew_exe(current) {
        return Ok(opt);
    }
    let target = paths::installed_exe();
    if absolute(current).ok() == absolute(&target).ok() {
        return Ok(target);
    }
    let tmp = target.with_extension("new");
    fs::copy(current, &tmp).map_err(|e| format!("cannot copy helper to {}: {e}", tmp.display()))?;
    fs::rename(&tmp, &target).map_err(|e| {
        format!("cannot replace {}: {e} (quit Chrome and try again)", target.display())
    })?;
    let _ = fs::remove_file(paths::legacy_installed_exe());
    Ok(target)
}

pub fn manifest(exe: &Path, ids: &[String]) -> serde_json::Value {
    json!({
        "name": paths::HOST_NAME,
        "description": "Starts whisper-server for Titl",
        "path": exe,
        "type": "stdio",
        "allowed_origins": ids.iter().map(|id| format!("chrome-extension://{id}/")).collect::<Vec<_>>(),
    })
}

fn register(exe: &Path, ids: &[String]) -> Result<Vec<&'static str>, String> {
    let text = serde_json::to_string_pretty(&manifest(exe, ids)).map_err(|e| e.to_string())? + "\n";
    let mut registered = Vec::new();
    for browser in paths::browsers() {
        match browser.target {
            Target::Dir(dir) => {
                if !dir.is_dir() {
                    continue;
                }
                let hosts = dir.join("NativeMessagingHosts");
                fs::create_dir_all(&hosts).map_err(|e| format!("{}: {e}", hosts.display()))?;
                let file = hosts.join(paths::manifest_file_name());
                fs::write(&file, &text).map_err(|e| format!("{}: {e}", file.display()))?;
            }
            Target::Registry(key) => {
                let file = paths::data_dir().join(paths::manifest_file_name());
                fs::write(&file, &text).map_err(|e| format!("{}: {e}", file.display()))?;
                registry::set_default(&key, &file.to_string_lossy())?;
            }
        }
        registered.push(browser.name);
    }
    Ok(registered)
}

fn resolve_server(opts: &Options) -> Result<(PathBuf, Option<Build>), String> {
    let download = || whisper_cpp::download(opts.cpu_only).map(|i| (i.server, Some(i.build)));
    if opts.update_server {
        return download();
    }
    match find_server(opts.server.as_deref()) {
        Ok(server)
            if opts.server.is_none()
                && whisper_cpp::wrong_arch_build(env::consts::OS, whisper_cpp::native_arch(), &server) =>
        {
            println!("This is ARM64 Windows, but whisper.cpp is the x64 build; switching to the faster native ARM64 build.");
            download()
        }
        Ok(server) => Ok((server, None)),
        Err(_) if opts.server.is_none() && whisper_cpp::supported() => {
            println!("whisper-server not found; downloading a prebuilt whisper.cpp.");
            download()
        }
        Err(e) => Err(e),
    }
}

pub fn has_gpu(macos: bool, build: Option<Build>, nvidia: bool) -> bool {
    macos || build == Some(Build::Cuda) || (build.is_none() && nvidia)
}

pub fn default_model(macos: bool, build: Option<Build>, nvidia: bool) -> &'static str {
    if has_gpu(macos, build, nvidia) { model::DEFAULT_MODEL } else { model::CPU_MODEL }
}

pub fn install(mut opts: Options) -> Result<(), String> {
    let mut current = env::current_exe().map_err(|e| e.to_string())?;
    let mut leftover = None;
    match crate::migrate::legacy_data_dir() {
        crate::migrate::Outcome::Moved { from, to } => {
            println!("Moved {} to {}.", from.display(), to.display());
            current = crate::migrate::remap(&current, &from, &to);
            opts.server = opts.server.map(|p| crate::migrate::remap(&p, &from, &to));
            opts.model = opts.model.map(|p| crate::migrate::remap(&p, &from, &to));
            reregister_after_move(&current);
        }
        crate::migrate::Outcome::Kept { dir, reason } => {
            println!("Keeping {} (could not move it to the new titl folder: {reason}).", dir.display())
        }
        crate::migrate::Outcome::BothExist { old, .. } => leftover = Some(old),
        crate::migrate::Outcome::NothingToDo => {}
    }
    let (server, build) = resolve_server(&opts)?;
    let macos = cfg!(target_os = "macos");
    let nvidia = build.is_none() && !macos && whisper_cpp::nvidia_present();
    let gpu = has_gpu(macos, build, nvidia);
    let model = match (opts.model, opts.download_model) {
        (Some(path), _) => stable(&path)?,
        (None, Some(name)) => model::download(&name)?,
        (None, None) => match find_model(&server) {
            Some(path) => path,
            None => {
                let name = default_model(macos, build, nvidia);
                println!("No Whisper model found; downloading {name}.");
                model::download(name)?
            }
        },
    };
    if opts.serbian {
        match model::download_serbian() {
            Ok(path) => println!("Serbian model: {}", path.display()),
            Err(e) => println!("Continuing with {} only: {e}", model::CPU_MODEL),
        }
        if !model::is_small(&model) {
            println!("Note: the Serbian model is only used together with {}.", model::CPU_MODEL);
        }
    }

    let data = paths::data_dir();
    fs::create_dir_all(&data).map_err(|e| format!("cannot create {}: {e}", data.display()))?;
    let previous = Config::load().ok();
    let vad = opts.vad.or(previous.as_ref().and_then(|c| c.vad));
    if vad.unwrap_or_else(|| whisper_cpp::handles_vad(whisper_cpp::version(&server).as_deref())) {
        if let Err(e) = model::download_vad() {
            println!("Continuing without speech detection: {e}");
        }
    }
    let args = previous.as_ref().map(|c| c.args.clone()).unwrap_or_default();
    let mut extra_ids = previous.map(|c| c.extension_ids).unwrap_or_default();
    for id in opts.extension_ids {
        if !extra_ids.contains(&id) {
            extra_ids.push(id);
        }
    }
    let ids = config::extension_ids(&extra_ids);
    let extension_dir = absolute(&current).ok().and_then(|e| extension::find_dir(&e));
    Config {
        server: server.clone(),
        model: model.clone(),
        args,
        vad,
        gpu: Some(gpu),
        extension: extension_dir.clone(),
        extension_ids: extra_ids,
    }
    .save()?;
    crate::diagnostics::mark_install(&server);
    let exe = install_self(&current)?;
    let registered = register(&exe, &ids)?;

    println!("whisper-server: {}", server.display());
    println!("model:          {}", model.display());
    println!("helper:         {}", exe.display());
    if registered.is_empty() {
        println!("No Chromium-based browser profile found; start Chrome once, then run install again.");
    } else {
        println!("Registered with {}.", registered.join(", "));
    }
    println!("Extra server flags go in \"args\" in {}", paths::config_path().display());
    if let Some(old) = leftover.filter(|_| !registered.is_empty()) {
        println!("{} is left over from an older helper and can be deleted.", old.display());
    }
    println!();
    print_extension_steps(extension_dir.as_deref(), &ids);
    Ok(())
}

fn print_extension_steps(dir: Option<&Path>, ids: &[String]) {
    let loaded = extension::loaded(ids);
    if let Some(first) = loaded.iter().find(|l| !l.disabled) {
        println!("The extension is already loaded in {} ({}). You're all set.", first.browser, first.profile);
        return;
    }
    if let Some(l) = loaded.first() {
        println!("The extension is installed in {} ({}) but disabled: turn it on in chrome://extensions.", l.browser, l.profile);
        return;
    }
    let Some(dir) = dir else {
        println!("Last step: add Titl to Chrome, Edge or Brave from the Chrome Web Store:");
        println!("  https://chromewebstore.google.com/detail/titl/{}", paths::STORE_EXTENSION_IDS[0]);
        return;
    };
    println!("Last step: add the extension to Chrome (one time):");
    println!("  1. Open chrome://extensions and turn on Developer mode (top right).");
    println!("  2. Click \"Load unpacked\" and choose this folder:");
    println!("       {}", dir.display());
    let copied = extension::copy_to_clipboard(&dir.to_string_lossy());
    if cfg!(target_os = "macos") {
        println!(
            "     In the file dialog, press Cmd+Shift+G and paste the path{}.",
            if copied { " (it is on your clipboard)" } else { "" }
        );
    } else if copied {
        println!("     The path is on your clipboard.");
    }
    if std::io::IsTerminal::is_terminal(&std::io::stdout()) {
        extension::reveal(dir);
    }
    println!("Then run `titl status` to check.");
}

pub fn uninstall(purge: bool) -> Result<(), String> {
    for browser in paths::browsers() {
        match browser.target {
            Target::Dir(dir) => {
                let _ = fs::remove_file(dir.join("NativeMessagingHosts").join(paths::manifest_file_name()));
            }
            Target::Registry(key) => registry::delete(&key),
        }
    }
    let data = paths::data_dir();
    if purge {
        let _ = fs::remove_dir_all(&data);
        println!("Removed {} including downloaded models.", data.display());
        let legacy = paths::legacy_data_dir();
        if legacy != data && legacy.is_dir() {
            let _ = fs::remove_dir_all(&legacy);
            println!("Removed {}.", legacy.display());
        }
    } else {
        for path in [
            paths::installed_exe(),
            paths::legacy_installed_exe(),
            paths::config_path(),
            data.join(paths::manifest_file_name()),
        ] {
            let _ = fs::remove_file(path);
        }
        println!(
            "Helper removed. Downloaded models and whisper.cpp kept in {} (use --purge to delete).",
            data.display()
        );
    }
    Ok(())
}

#[derive(Clone, Debug, PartialEq)]
enum Helper {
    Missing,
    UnknownVersion,
    Version(String),
}

impl Helper {
    fn label(&self) -> &str {
        match self {
            Helper::Missing => "missing!",
            Helper::UnknownVersion => "unknown version",
            Helper::Version(version) => version,
        }
    }
}

fn registered_manifest(target: &Target) -> Option<Result<PathBuf, String>> {
    match target {
        Target::Dir(dir) => {
            let file = dir.join("NativeMessagingHosts").join(paths::manifest_file_name());
            file.is_file().then_some(Ok(file))
        }
        Target::Registry(key) => registry::exists(key).then(|| {
            registry::get_default(key)
                .map(PathBuf::from)
                .ok_or_else(|| format!(r"HKCU\{key} does not name a manifest file"))
        }),
    }
}

fn manifest_exe(file: &Path) -> Result<PathBuf, String> {
    let text = fs::read_to_string(file).map_err(|e| format!("cannot read {}: {e}", file.display()))?;
    let value: Value =
        serde_json::from_str(&text).map_err(|e| format!("malformed manifest {}: {e}", file.display()))?;
    let path = value
        .get("path")
        .and_then(Value::as_str)
        .filter(|p| !p.is_empty())
        .ok_or_else(|| format!("malformed manifest {}: missing \"path\"", file.display()))?;
    Ok(file.parent().unwrap_or(Path::new("")).join(path))
}

fn parse_version_output(output: &str) -> Option<String> {
    let version = output.trim().strip_prefix("titl ")?;
    update::parse_version(version).map(|(major, minor, patch)| format!("{major}.{minor}.{patch}"))
}

pub(crate) fn output_within(mut command: Command, timeout: Duration) -> Option<String> {
    let deadline = Instant::now() + timeout;
    let mut child =
        command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    let (sender, receiver) = mpsc::channel();
    if let Some(stdout) = child.stdout.take() {
        thread::spawn(move || {
            let mut bytes = Vec::new();
            let read = stdout.take(MAX_VERSION_OUTPUT).read_to_end(&mut bytes);
            let _ = sender.send(read.ok().map(|_| bytes));
        });
    }
    let output = receiver.recv_timeout(timeout).ok().flatten();
    while output.is_some() {
        match child.try_wait() {
            Ok(Some(status)) => {
                return output.filter(|_| status.success()).map(|o| String::from_utf8_lossy(&o).into_owned());
            }
            Ok(None) if Instant::now() < deadline => thread::sleep(VERSION_POLL),
            _ => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    None
}

fn inspect_helper(exe: &Path, current: Option<&Path>) -> Helper {
    if !exe.is_file() {
        return Helper::Missing;
    }
    let real = absolute(exe).ok();
    if real.is_some() && real == current.and_then(|c| absolute(c).ok()) {
        return Helper::Version(update::CURRENT.to_string());
    }
    let mut command = Command::new(exe);
    command.arg("--version");
    output_within(command, VERSION_TIMEOUT)
        .and_then(|output| parse_version_output(&output))
        .map_or(Helper::UnknownVersion, Helper::Version)
}

#[cfg(unix)]
fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    fs::metadata(path).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn is_executable(path: &Path) -> bool {
    path.is_file()
}

fn titl_command(current: Option<&Path>, path: Option<&OsStr>) -> String {
    let Some(current) = current else { return "titl".into() };
    let name = paths::exe_name("titl");
    let first = path.and_then(|p| env::split_paths(p).map(|dir| dir.join(&name)).find(|exe| is_executable(exe)));
    let real = absolute(current).ok();
    if real.is_some() && real == first.and_then(|exe| absolute(&exe).ok()) {
        return "titl".into();
    }
    let exe = stable(current).unwrap_or_else(|_| current.to_path_buf()).display().to_string();
    if exe.contains(char::is_whitespace) { format!("\"{exe}\"") } else { exe }
}

fn install_command(titl: &str, server: Option<&Path>, found: Option<&Path>, model: Option<&Path>) -> String {
    let mut command = format!("{titl} install");
    if let Some(server) = server.filter(|s| s.is_file() && Some(*s) != found) {
        command += &format!(" --server \"{}\"", server.display());
    }
    if let Some(model) = model.filter(|m| m.is_file()) {
        command += &format!(" --model \"{}\"", model.display());
    }
    command
}

fn helper_warning(exe: &Path, helper: &Helper, current: &str, fix: &str) -> Option<String> {
    match helper {
        Helper::Missing => {
            Some(format!("warning: no helper found at {}, where browsers look for it. Run `{fix}`", exe.display()))
        }
        Helper::Version(version) if update::newer(current, version) => Some(format!(
            "warning: browsers use an older helper, {version} at {}; this titl is {current}. Run `{fix}`",
            exe.display()
        )),
        Helper::UnknownVersion if exe.file_name() == paths::legacy_installed_exe().file_name() => Some(format!(
            "warning: browsers use an older helper at {}; this titl is {current}. Run `{fix}`",
            exe.display()
        )),
        _ => None,
    }
}

struct Registered {
    real: PathBuf,
    exe: PathBuf,
    helper: Helper,
}

fn inspect_once(seen: &mut Vec<Registered>, exe: &Path, inspect: impl FnOnce(&Path) -> Helper) -> Helper {
    let real = absolute(exe).unwrap_or_else(|_| exe.to_path_buf());
    if let Some(known) = seen.iter().find(|r| r.real == real) {
        return known.helper.clone();
    }
    let helper = inspect(exe);
    seen.push(Registered { real, exe: exe.to_path_buf(), helper: helper.clone() });
    helper
}

fn helper_warnings(seen: &[Registered], current: &str, fix: &str) -> Vec<String> {
    seen.iter().filter_map(|r| helper_warning(&r.exe, &r.helper, current, fix)).collect()
}

fn print_registered() {
    let current = env::current_exe().ok();
    let mut seen = Vec::new();
    for browser in paths::browsers() {
        let Some(manifest) = registered_manifest(&browser.target) else { continue };
        let exe = match manifest.and_then(|file| manifest_exe(&file)) {
            Ok(exe) => exe,
            Err(e) => {
                println!("registered: {}, but {e}", browser.name);
                continue;
            }
        };
        let helper = inspect_once(&mut seen, &exe, |exe| inspect_helper(exe, current.as_deref()));
        println!("registered: {}, helper {} ({})", browser.name, exe.display(), helper.label());
    }
    let config = Config::load().ok();
    let fix = install_command(
        &titl_command(current.as_deref(), env::var_os("PATH").as_deref()),
        config.as_ref().map(|c| c.server.as_path()),
        find_server(None).ok().as_deref(),
        config.as_ref().map(|c| c.model.as_path()),
    );
    for warning in helper_warnings(&seen, update::CURRENT, &fix) {
        println!("{warning}");
    }
}

pub fn status() -> Result<(), String> {
    println!("data dir: {}", paths::data_dir().display());
    match Config::load() {
        Ok(c) => {
            if let Some(dir) = &c.extension {
                println!("extension folder: {}", dir.display());
            }
            println!("server:   {} {}", c.server.display(), if c.server.is_file() { "" } else { "(missing!)" });
            println!("whisper:  {}", whisper_cpp::version(&c.server).as_deref().unwrap_or("unknown version"));
            println!("model:    {} {}", c.model.display(), if c.model.is_file() { "" } else { "(missing!)" });
            let flags = crate::diagnostics::server_flags(&c);
            println!("flags:    {}", if flags.is_empty() { "none added".into() } else { flags.join(" ") });
            if let Some(run) = crate::diagnostics::server_run() {
                println!("runs on:  {}", run.backend.as_deref().unwrap_or("unknown (start subtitles once)"));
                if let Some(threads) = run.threads {
                    println!("threads:  {threads}");
                }
            }
        }
        Err(e) => println!("{e}"),
    }
    print_registered();
    let extra = Config::load().map(|c| c.extension_ids).unwrap_or_default();
    let loaded = extension::loaded(&config::extension_ids(&extra));
    if loaded.is_empty() {
        println!("extension: not loaded in any browser (see `titl install` output)");
    }
    for l in loaded {
        println!(
            "extension: {} in {} ({}){}",
            if l.disabled { "disabled" } else { "loaded" },
            l.browser,
            l.profile,
            l.path.map(|p| format!(" from {p}")).unwrap_or_default()
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_install_options() {
        let args: Vec<String> = ["--server", "/x/whisper-server", "--download-model", "small"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let opts = parse(&args).unwrap();
        assert_eq!(opts.server, Some(PathBuf::from("/x/whisper-server")));
        assert_eq!(opts.download_model.as_deref(), Some("small"));
        assert!(parse(&["--bogus".to_string()]).is_err());
        assert!(parse(&["--model".to_string()]).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn homebrew_installs_register_the_stable_opt_path() {
        assert_eq!(
            homebrew_opt_path(Path::new("/opt/homebrew/Cellar/chrome-transcriber/0.1.0/bin/chrome-transcriber-helper")),
            Some(PathBuf::from("/opt/homebrew/opt/chrome-transcriber/bin/chrome-transcriber-helper"))
        );
        assert_eq!(
            homebrew_opt_path(Path::new("/opt/homebrew/Cellar/titl/0.1.7/bin/titl")),
            Some(PathBuf::from("/opt/homebrew/opt/titl/bin/titl"))
        );
        assert_eq!(homebrew_opt_path(Path::new("/usr/local/bin/chrome-transcriber-helper")), None);
    }

    #[cfg(unix)]
    #[test]
    fn server_path_keeps_symlinks_so_upgrades_do_not_break_it() {
        let dir = std::env::temp_dir().join(format!("ct-test-{}", std::process::id()));
        let cellar = dir.join("Cellar/whisper.cpp/1.0/bin");
        fs::create_dir_all(&cellar).unwrap();
        fs::write(cellar.join("whisper-server"), "").unwrap();
        fs::create_dir_all(dir.join("bin")).unwrap();
        let link = dir.join("bin/whisper-server");
        std::os::unix::fs::symlink(cellar.join("whisper-server"), &link).unwrap();
        assert_eq!(find_server(Some(&link)).unwrap(), link);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn parses_server_download_flags() {
        let opts = parse(&["--update-server".to_string(), "--cpu".to_string()]).unwrap();
        assert!(opts.update_server && opts.cpu_only && !opts.serbian);
        assert!(parse(&["--serbian".to_string()]).unwrap().serbian);
        assert_eq!(opts.vad, None);
        assert_eq!(parse(&["--no-vad".to_string()]).unwrap().vad, Some(false));
        assert_eq!(parse(&["--vad".to_string()]).unwrap().vad, Some(true));
    }

    #[test]
    fn the_gpu_flag_saved_at_install_matches_the_model_choice() {
        assert!(has_gpu(true, None, false));
        assert!(has_gpu(false, Some(Build::Cuda), false));
        assert!(!has_gpu(false, Some(Build::Cpu), true));
        assert!(has_gpu(false, None, true));
        assert!(!has_gpu(false, None, false));
    }

    #[test]
    fn default_model_depends_on_gpu() {
        assert_eq!(default_model(true, None, false), model::DEFAULT_MODEL);
        assert_eq!(default_model(false, Some(Build::Cuda), false), model::DEFAULT_MODEL);
        assert_eq!(default_model(false, Some(Build::Cpu), true), model::CPU_MODEL);
        assert_eq!(default_model(false, None, true), model::DEFAULT_MODEL);
        assert_eq!(default_model(false, None, false), model::CPU_MODEL);
    }

    #[test]
    fn manifest_allows_only_the_extension() {
        let ids = config::extension_ids(&["abcdefghijklmnopabcdefghijklmnop".to_string()]);
        let m = manifest(Path::new("/opt/helper"), &ids);
        assert_eq!(m["name"], paths::HOST_NAME);
        assert_eq!(m["allowed_origins"][0], format!("chrome-extension://{}/", paths::UNPACKED_EXTENSION_ID));
        assert_eq!(m["allowed_origins"].as_array().unwrap().last().unwrap(), "chrome-extension://abcdefghijklmnopabcdefghijklmnop/");
        assert_eq!(m["allowed_origins"][1], format!("chrome-extension://{}/", paths::STORE_EXTENSION_IDS[0]));
        assert!(config::valid_extension_id(paths::UNPACKED_EXTENSION_ID));
        assert!(paths::STORE_EXTENSION_IDS.iter().all(|id| config::valid_extension_id(id)));
        assert!(!config::valid_extension_id("not-an-id"));
        assert_eq!(m["type"], "stdio");
    }

    #[test]
    fn reads_the_helper_path_from_the_manifest() {
        let dir = std::env::temp_dir().join(format!("ct-manifest-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("host.json");
        let exe = dir.join("titl");
        assert!(manifest_exe(&file).unwrap_err().contains("cannot read"));
        fs::write(&file, manifest(&exe, &[]).to_string()).unwrap();
        assert_eq!(manifest_exe(&file), Ok(exe.clone()));
        fs::write(&file, r#"{"path": "titl"}"#).unwrap();
        assert_eq!(manifest_exe(&file), Ok(exe));
        for malformed in ["", "{", "[]", "{}", r#"{"path": 1}"#, r#"{"path": ""}"#] {
            fs::write(&file, malformed).unwrap();
            assert!(manifest_exe(&file).unwrap_err().contains("malformed manifest"), "{malformed}");
        }
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn finds_the_manifest_only_where_the_helper_is_registered() {
        let dir = std::env::temp_dir().join(format!("ct-registered-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let hosts = dir.join("NativeMessagingHosts");
        fs::create_dir_all(&hosts).unwrap();
        assert_eq!(registered_manifest(&Target::Dir(dir.clone())), None);
        let file = hosts.join(paths::manifest_file_name());
        fs::write(&file, "").unwrap();
        assert_eq!(registered_manifest(&Target::Dir(dir.clone())), Some(Ok(file)));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn parses_the_version_a_helper_prints() {
        assert_eq!(parse_version_output("titl 0.1.22\n").as_deref(), Some("0.1.22"));
        assert_eq!(parse_version_output("titl 0.1.22\r\n").as_deref(), Some("0.1.22"));
        assert_eq!(parse_version_output("titl v0.1.22\n").as_deref(), Some("0.1.22"));
        for unexpected in ["", "titl", "titl latest", "titl 0.1", "0.1.22", "other 0.1.22", "titl 0.1.22\nmore"] {
            assert_eq!(parse_version_output(unexpected), None, "{unexpected}");
        }
    }

    #[test]
    fn warns_only_about_missing_or_older_helpers() {
        let exe = Path::new("/data/titl");
        let version = |v: &str| Helper::Version(v.to_string());
        let warning = |helper: Helper| helper_warning(exe, &helper, "0.1.10", "titl install");
        let older = warning(version("0.1.9")).unwrap();
        assert!(older.contains("0.1.9 ") && older.contains("0.1.10") && older.contains("`titl install`"));
        let missing = warning(Helper::Missing).unwrap();
        assert!(missing.contains("no helper found at /data/titl") && missing.contains("`titl install`"));
        assert_eq!(warning(version("0.1.10")), None);
        assert_eq!(warning(version("0.1.11")), None);
        assert_eq!(warning(version("0.2.0")), None);
        assert_eq!(warning(Helper::UnknownVersion), None);
    }

    #[test]
    fn a_helper_with_the_old_name_and_no_version_is_older() {
        let old = PathBuf::from("/data").join(paths::exe_name("chrome-transcriber-helper"));
        let warning = |helper: Helper| helper_warning(&old, &helper, "0.1.10", "titl install");
        let unknown = warning(Helper::UnknownVersion).unwrap();
        assert!(unknown.contains("older helper at ") && unknown.contains("`titl install`"));
        assert!(!unknown.contains("unknown"));
        assert!(warning(Helper::Version("0.1.9".into())).unwrap().contains("older helper, 0.1.9 at "));
        assert_eq!(warning(Helper::Version("0.1.10".into())), None);
        assert_eq!(warning(Helper::Version("0.1.11".into())), None);
    }

    #[test]
    fn a_directory_at_the_registered_path_is_a_missing_helper() {
        let dir = std::env::temp_dir();
        let helper = inspect_helper(&dir, None);
        assert_eq!(helper, Helper::Missing);
        let warning = helper_warning(&dir, &helper, "0.1.10", "titl install").unwrap();
        assert!(warning.contains("no helper found at") && !warning.contains("does not exist"));
    }

    #[test]
    fn browsers_sharing_a_helper_cause_one_lookup_and_one_warning() {
        let dir = std::env::temp_dir().join(format!("ct-shared-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("titl");
        fs::write(&exe, "").unwrap();
        let link = dir.join("link");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&exe, &link).unwrap();
        let older = Helper::Version("0.1.9".into());
        let mut lookups = 0;
        let mut seen = Vec::new();
        for path in [&exe, &exe, if cfg!(unix) { &link } else { &exe }] {
            let helper = inspect_once(&mut seen, path, |_| {
                lookups += 1;
                older.clone()
            });
            assert_eq!(helper, older);
        }
        assert_eq!(lookups, 1);
        assert_eq!(helper_warnings(&seen, "0.1.10", "titl install").len(), 1);
        inspect_once(&mut seen, &dir.join("other"), |_| Helper::Missing);
        assert_eq!(helper_warnings(&seen, "0.1.10", "titl install").len(), 2);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_suggested_install_keeps_the_chosen_server_and_model() {
        let dir = std::env::temp_dir().join(format!("ct-suggested {}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let (server, model) = (dir.join("whisper-server"), dir.join("model.bin"));
        let other = Path::new("/other/whisper-server");
        assert_eq!(install_command("titl", None, None, None), "titl install");
        assert_eq!(install_command("titl", Some(&server), Some(other), Some(&model)), "titl install");
        fs::write(&server, "").unwrap();
        fs::write(&model, "").unwrap();
        let with_server = format!("titl install --server \"{}\"", server.display());
        let with_model = format!("--model \"{}\"", model.display());
        assert_eq!(install_command("titl", Some(&server), Some(other), None), with_server);
        assert_eq!(install_command("titl", Some(&server), None, None), with_server);
        assert_eq!(install_command("titl", Some(&server), None, Some(&model)), format!("{with_server} {with_model}"));
        assert_eq!(
            install_command("titl", Some(&server), Some(&server), Some(&model)),
            format!("titl install {with_model}")
        );
        assert_eq!(install_command("/x/titl", None, None, None), "/x/titl install");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn the_suggested_command_runs_this_titl() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let dir = std::env::temp_dir().join(format!("ct-command-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let create = |folder: &str, mode: u32| {
            let exe = dir.join(folder).join("titl");
            fs::create_dir_all(dir.join(folder)).unwrap();
            fs::write(&exe, "").unwrap();
            fs::set_permissions(&exe, fs::Permissions::from_mode(mode)).unwrap();
            exe
        };
        let cellar = create("Cellar/titl/0.1.34/bin", 0o755);
        let spaced = create("my builds", 0o755);
        create("other", 0o755);
        create("plain", 0o644);
        fs::create_dir_all(dir.join("bin")).unwrap();
        fs::create_dir_all(dir.join("folder/titl")).unwrap();
        symlink(&cellar, dir.join("bin/titl")).unwrap();
        let command = |current: &Path, folders: &[&str]| {
            let path = env::join_paths(folders.iter().map(|f| dir.join(f))).unwrap();
            titl_command(Some(current), Some(&path))
        };
        assert_eq!(command(&cellar, &["bin", "other"]), "titl");
        assert_eq!(command(&cellar, &["empty", "plain", "folder", "bin"]), "titl");
        assert_eq!(command(&cellar, &["other", "bin"]), cellar.display().to_string());
        assert_eq!(command(&cellar, &["empty"]), cellar.display().to_string());
        assert_eq!(command(&spaced, &["bin"]), format!("\"{}\"", spaced.display()));
        assert_eq!(titl_command(Some(&cellar), None), cellar.display().to_string());
        assert_eq!(titl_command(None, None), "titl");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_running_helper_is_not_started_to_learn_its_version() {
        let current = env::current_exe().unwrap();
        assert_eq!(inspect_helper(&current, Some(&current)), Helper::Version(update::CURRENT.to_string()));
        assert_eq!(inspect_helper(&current.with_file_name("no-such-helper"), Some(&current)), Helper::Missing);
    }

    #[cfg(unix)]
    #[test]
    fn a_stuck_or_failing_helper_has_no_version() {
        let run = |script: &str, timeout: Duration| {
            let mut command = Command::new("/bin/sh");
            command.args(["-c", script]);
            output_within(command, timeout)
        };
        let long = Duration::from_secs(10);
        let short = Duration::from_millis(200);
        assert_eq!(run("echo titl 0.1.22", long).as_deref(), Some("titl 0.1.22\n"));
        assert_eq!(run("cat; echo titl 0.1.22", long).as_deref(), Some("titl 0.1.22\n"));
        assert_eq!(run("echo titl 0.1.22; exit 1", long), None);
        assert_eq!(output_within(Command::new("/no/such/helper"), long), None);
        let started = Instant::now();
        assert_eq!(run("exec sleep 10", short), None);
        assert_eq!(run("exec >&-; exec sleep 10", short), None);
        assert_eq!(run("sleep 2 & echo titl 0.1.22", short), None);
        assert!(started.elapsed() < Duration::from_secs(5));
    }
}
