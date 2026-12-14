use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Action {
    Status,
    Check,
    Download,
    Install,
    ConfirmStartup,
    OpenLogs,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct View {
    status: &'static str,
    phase: Option<&'static str>,
    current_version: String,
    latest_version: String,
    release_notes: String,
    downloaded_bytes: u64,
    total_bytes: u64,
    bytes_per_second: u64,
    reconnecting: bool,
    install_prepared: bool,
    error: &'static str,
}

impl View {
    fn new(status: &'static str, current_version: String) -> Self {
        Self {
            status,
            phase: None,
            current_version,
            latest_version: String::new(),
            release_notes: String::new(),
            downloaded_bytes: 0,
            total_bytes: 0,
            bytes_per_second: 0,
            reconnecting: false,
            install_prepared: false,
            error: "",
        }
    }
}

#[tauri::command]
pub(crate) async fn desktop_update(
    window: WebviewWindow,
    action: Action,
) -> Result<View, &'static str> {
    let origin = tauri::Url::parse("http://tauri.localhost/index.html").expect("workspace URL");
    if window.label() != "main"
        || !window
            .url()
            .is_ok_and(|url| crate::is_workspace_document(&url, &origin))
    {
        return Err("untrusted_window");
    }
    #[cfg(feature = "windows-release")]
    return implementation::dispatch(window, action).await;
    #[cfg(not(feature = "windows-release"))]
    {
        let _ = action;
        Ok(View::new("disabled", crate::desktop_build().app_version))
    }
}

#[cfg(feature = "windows-release")]
pub(crate) use implementation::Updates;

#[cfg(feature = "windows-release")]
mod implementation {
    use std::{
        fs::{self, OpenOptions},
        io::{Read, Write},
        os::windows::process::CommandExt,
        path::{Path, PathBuf},
        process::Command,
        sync::{Arc, Mutex, atomic::Ordering},
        time::{Duration, Instant, SystemTime, UNIX_EPOCH},
    };

    use semver::Version;
    use serde::{Deserialize, Serialize};
    use tauri::{Manager, WebviewWindow};
    use vetra_desktop::Status;

    use super::{Action, View};
    use crate::{
        Desktop, desktop_build,
        update_transport::{Target, Transport, is_sha256},
    };

    const RECEIPT_FILE: &str = "pending-install.json";
    const PREPARATION_TIMEOUT: Duration = Duration::from_secs(120);

    pub(crate) struct Updates {
        root: PathBuf,
        current: Version,
        instance_id: String,
        portable: bool,
        transport: Option<Transport>,
        state: Mutex<State>,
        operation: tokio::sync::Mutex<()>,
    }

    struct State {
        view: View,
        target: Option<Arc<Target>>,
        installer: Option<PathBuf>,
    }

    #[derive(Deserialize, Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Receipt {
        preparation_id: String,
        instance_id: String,
        build_id: String,
        target_version: Version,
        artifact_digest: String,
        expires_at: u64,
    }

    impl Updates {
        pub(crate) fn new(root: PathBuf, portable: bool) -> Result<Self, Box<dyn std::error::Error>> {
            let current = Version::parse(desktop_build().app_version.trim_start_matches('v'))?;
            let transport = match (
                portable,
                option_env!("VETRA_TAURI_UPDATE_FEED"),
                option_env!("VETRA_TAURI_UPDATE_PUBLIC_KEY"),
            ) {
                (false, Some(url), Some(key)) => Some(Transport::new(url, key, false)?),
                _ => None,
            };
            let enabled = transport.is_some();
            let view = View::new(
                if enabled { "idle" } else { "disabled" },
                format!("v{current}"),
            );
            let instance_id = nonce()?;
            Ok(Self {
                root,
                current,
                instance_id,
                portable,
                transport,
                state: Mutex::new(State {
                    view,
                    target: None,
                    installer: None,
                }),
                operation: Default::default(),
            })
        }

        fn state(&self) -> std::sync::MutexGuard<'_, State> {
            self.state.lock().expect("updater state mutex")
        }

        fn log(&self, event: &str) {
            let Ok(now) = unix_time() else {
                return;
            };
            if fs::create_dir_all(&self.root).is_err() {
                return;
            }
            let path = self.root.join("update.log");
            if fs::metadata(&path).is_ok_and(|file| file.len() > 1024 * 1024) {
                let _ = fs::rename(&path, self.root.join("update.previous.log"));
            }
            if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
                let _ = writeln!(file, "{now} {event}");
            }
        }

        fn error(&self, reason: &'static str) -> &'static str {
            self.log(reason);
            let message = match reason {
                "update_signature_invalid" => "更新文件校验失败，请重新下载。",
                "update_disk_unavailable" => "无法读写更新文件，请检查磁盘空间和权限。",
                "update_download_interrupted" => "更新下载中断，重试时将接着下载。",
                "update_other_windows" => "请保存并关闭其他画布窗口，再安装更新。",
                "update_backend_busy" => "工作区正在处理其他操作，请稍后重试。",
                "update_backend_not_stopped" => "工作区未能安全退出，请重新打开 Vetra 后重试。",
                "update_installer_start_failed" => "无法打开安装程序，请重新打开 Vetra 后重试。",
                _ => "无法完成更新，请查看更新日志后重试。",
            };
            let mut state = self.state();
            state.view.phase = None;
            state.view.status = "error";
            state.view.error = message;
            state.view.reconnecting = false;
            state.view.install_prepared = false;
            message
        }

        async fn check(&self, transport: &Transport) -> Result<(), &'static str> {
            {
                let mut state = self.state();
                if state.installer.is_some() {
                    return Ok(());
                }
                state.view = View::new("checking", format!("v{}", self.current));
                state.target = None;
            }
            let target = transport.check(&self.current).await?;
            let mut state = self.state();
            if let Some(target) = target {
                state.view.latest_version = format!("v{}", target.version);
                state.view.release_notes = target.notes.clone();
                state.view.total_bytes = target.size;
                state.view.status = "available";
                state.target = Some(Arc::new(target));
            } else {
                state.view.status = "idle";
            }
            Ok(())
        }

        async fn download(&self, transport: &Transport) -> Result<(), &'static str> {
            let target = {
                let mut state = self.state();
                let target = state.target.clone().ok_or("update_feed_invalid")?;
                state.view.error = "";
                state.view.status = "downloading";
                state.view.phase = Some("downloading");
                state.installer = None;
                target
            };
            let installer = transport
                .download(
                    &target,
                    &self.root.join("artifacts"),
                    |received, rate, reconnecting| {
                        let mut state = self.state();
                        state.view.downloaded_bytes = received;
                        state.view.bytes_per_second = rate;
                        state.view.reconnecting = reconnecting;
                        state.view.phase = Some(if received == target.size {
                            "verifying"
                        } else {
                            "downloading"
                        });
                    },
                )
                .await?;
            let mut state = self.state();
            state.installer = Some(installer);
            state.view.bytes_per_second = 0;
            state.view.reconnecting = false;
            state.view.status = "ready";
            state.view.phase = None;
            Ok(())
        }

        async fn install(
            &self,
            window: &WebviewWindow,
            desktop: &Desktop,
            transport: &Transport,
        ) -> Result<(), &'static str> {
            let (target, path) = {
                let mut state = self.state();
                let target = state.target.clone().ok_or("update_feed_invalid")?;
                let path = state.installer.clone().ok_or("update_installer_missing")?;
                state.view.error = "";
                state.view.status = "installing";
                state.view.phase = Some("verifying");
                (target, path)
            };
            let installer = match transport.verify(&target, &path).await {
                Ok(installer) => installer,
                Err("update_signature_invalid") => {
                    let mut state = self.state();
                    state.installer = None;
                    state.view.downloaded_bytes = 0;
                    drop(state);
                    let _ = fs::remove_file(&path);
                    return Err("update_signature_invalid");
                }
                Err(reason) => return Err(reason),
            };
            let _storage = desktop
                .storage_operation
                .try_lock()
                .map_err(|_| "update_backend_busy")?;
            let _media = desktop
                .owned_media_save
                .try_lock()
                .map_err(|_| "update_backend_busy")?;
            if !matches!(desktop.backend.status(), Status::Ready(_)) {
                return Err("update_backend_busy");
            }
            let deadline = Instant::now() + PREPARATION_TIMEOUT;
            let receipt = Receipt {
                preparation_id: nonce()?,
                instance_id: self.instance_id.clone(),
                build_id: desktop_build().build_id,
                target_version: target.version.clone(),
                artifact_digest: target.digest.clone(),
                expires_at: unix_time()? + PREPARATION_TIMEOUT.as_secs(),
            };
            {
                let mut windows = desktop.windows.lock().map_err(|_| "update_backend_busy")?;
                if desktop.closing.load(Ordering::Acquire) {
                    return Err("update_backend_busy");
                }
                if !windows.begin_update(Instant::now()) {
                    return Err("update_other_windows");
                }
                desktop.closing.store(true, Ordering::Release);
            }
            self.state().view.phase = Some("preparing");
            self.log("workspace_drain_started");
            if !matches!(desktop.backend.shutdown().await, Status::Stopped) {
                return self.exit_on_failure(window, "update_backend_not_stopped");
            }
            if deadline <= Instant::now() || self.write_receipt(&receipt).is_err() {
                return self.exit_on_failure(window, "update_preparation_invalid");
            }
            {
                let mut state = self.state();
                state.view.phase = Some("restarting");
                state.view.install_prepared = true;
            }
            let launched = Command::new(&installer.path)
                .args(["/S", "/UPDATE"])
                .creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW)
                .current_dir(&self.root)
                .spawn();
            if launched.is_err() {
                return self.exit_on_failure(window, "update_installer_start_failed");
            }
            self.log("installer_started");
            window.app_handle().exit(0);
            Ok(())
        }

        fn exit_on_failure(
            &self,
            window: &WebviewWindow,
            reason: &'static str,
        ) -> Result<(), &'static str> {
            self.error(reason);
            window.app_handle().exit(1);
            Err(reason)
        }

        fn write_receipt(&self, receipt: &Receipt) -> Result<(), &'static str> {
            let pending = self.root.join(RECEIPT_FILE);
            let temporary = self.root.join(format!("{}.tmp", receipt.preparation_id));
            let data = serde_json::to_vec(receipt).map_err(|_| "update_preparation_invalid")?;
            let result = (|| -> std::io::Result<()> {
                let mut file = OpenOptions::new()
                    .create_new(true)
                    .write(true)
                    .open(&temporary)?;
                file.write_all(&data)?;
                file.sync_all()?;
                drop(file);
                fs::rename(&temporary, pending)
            })();
            if result.is_err() {
                let _ = fs::remove_file(temporary);
                return Err("update_disk_unavailable");
            }
            Ok(())
        }

        fn confirm_startup(&self, desktop: &Desktop) -> Result<(), &'static str> {
            if !matches!(desktop.backend.status(), Status::Ready(_)) {
                return Err("update_backend_busy");
            }
            let pending = self.root.join(RECEIPT_FILE);
            let receipt = match fs::File::open(&pending) {
                Ok(file) => {
                    let mut bytes = Vec::new();
                    file.take(4097)
                        .read_to_end(&mut bytes)
                        .map_err(|_| "update_disk_unavailable")?;
                    if bytes.len() > 4096 {
                        return Err("update_preparation_invalid");
                    }
                    serde_json::from_slice::<Receipt>(&bytes)
                        .map_err(|_| "update_preparation_invalid")?
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
                Err(_) => return Err("update_disk_unavailable"),
            };
            if receipt.target_version == self.current && is_sha256(&receipt.artifact_digest) {
                fs::rename(pending, self.root.join("confirmed-install.json"))
                    .map_err(|_| "update_disk_unavailable")?;
                self.log("startup_confirmed");
            }
            Ok(())
        }

        fn open_logs(&self) -> Result<(), &'static str> {
            fs::create_dir_all(&self.root).map_err(|_| "update_disk_unavailable")?;
            let system_root = std::env::var_os("SystemRoot").ok_or("update_disk_unavailable")?;
            Command::new(Path::new(&system_root).join("explorer.exe"))
                .arg(&self.root)
                .spawn()
                .map_err(|_| "update_disk_unavailable")?;
            Ok(())
        }
    }

    pub(crate) async fn dispatch(
        window: WebviewWindow,
        action: Action,
    ) -> Result<View, &'static str> {
        let desktop = window.state::<Desktop>();
        let updates = &desktop.updates;
        if matches!(action, Action::Status) {
            return Ok(updates.state().view.clone());
        }
        if matches!(action, Action::ConfirmStartup) {
            if updates.portable {
                return Ok(updates.state().view.clone());
            }
            // The startup check may already be fetching the feed. Keep the
            // receipt serialized with installation without rejecting startup.
            let _lock = updates.operation.lock().await;
            updates
                .confirm_startup(&desktop)
                .map_err(|reason| updates.error(reason))?;
            if !matches!(
                tokio::task::spawn_blocking(crate::install_backups::prune_after_startup).await,
                Ok(Ok(()))
            ) {
                updates.log("rollback_cleanup_incomplete");
            }
            return Ok(updates.state().view.clone());
        }
        let _lock = updates
            .operation
            .try_lock()
            .map_err(|_| "已有更新操作正在进行")?;
        if matches!(action, Action::OpenLogs) {
            updates
                .open_logs()
                .map_err(|reason| updates.error(reason))?;
            return Ok(updates.state().view.clone());
        }
        if let Some(transport) = &updates.transport {
            let result = match action {
                Action::Check => updates.check(transport).await,
                Action::Download => updates.download(transport).await,
                Action::Install => updates.install(&window, &desktop, transport).await,
                _ => unreachable!(),
            };
            if let Err(reason) = result {
                let message = updates.error(reason);
                if matches!(action, Action::Install) {
                    if reason == "update_signature_invalid" {
                        return Err(reason);
                    }
                    return Err(message);
                }
            }
        }
        Ok(updates.state().view.clone())
    }

    fn unix_time() -> Result<u64, &'static str> {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_secs())
            .map_err(|_| "update_clock_invalid")
    }

    fn nonce() -> Result<String, &'static str> {
        let mut id = [0; 16];
        getrandom::fill(&mut id).map_err(|_| "update_preparation_invalid")?;
        Ok(format!("{:032x}", u128::from_be_bytes(id)))
    }
}
