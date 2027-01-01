mod rpc;
mod security;
mod server;

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};

use security::{BridgeConfig, read_config, write_config};

pub const COMMAND_EVENT: &str = "koine:dev-bridge-command";
pub const PROTOCOL: u32 = 1;
pub const FEATURES: &[&str] = &[
    "app.info",
    "editor.status",
    "documents.list",
    "documents.read",
    "documents.write",
    "documents.open",
    "commands.invoke",
    "settings.read",
    "plugins.list",
    "plugins.inspect",
    "plugins.reload",
    "plugins.setEnabled",
    "diagnostics.info",
    "logs.read",
];

const SESSION_TTL: Duration = Duration::from_secs(12 * 60 * 60);
const COMMAND_TIMEOUT: Duration = Duration::from_secs(30);

pub(super) struct Session {
    pub ip: IpAddr,
    pub expires: Instant,
}

pub(super) struct Shared {
    pub sessions: Mutex<HashMap<String, Session>>,
    pub failures: Mutex<HashMap<IpAddr, (u32, Instant)>>,
    pub pending: Mutex<HashMap<String, mpsc::Sender<Result<Value, String>>>>,
    pub active: AtomicUsize,
    pub whitelist: Mutex<Vec<String>>,
    pub password_hash: Mutex<String>,
}

impl Shared {
    fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            failures: Mutex::new(HashMap::new()),
            pending: Mutex::new(HashMap::new()),
            active: AtomicUsize::new(0),
            whitelist: Mutex::new(Vec::new()),
            password_hash: Mutex::new(String::new()),
        }
    }
}

pub(super) struct BridgeHandle {
    pub stop: Arc<std::sync::atomic::AtomicBool>,
    pub servers: Vec<Arc<tiny_http::Server>>,
    pub threads: Vec<JoinHandle<()>>,
    pub port: u16,
    pub whitelist: Vec<String>,
}

pub struct DevBridge {
    handle: Mutex<Option<BridgeHandle>>,
    shared: Arc<Shared>,
}

impl Default for DevBridge {
    fn default() -> Self {
        Self {
            handle: Mutex::new(None),
            shared: Arc::new(Shared::new()),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeStatus {
    pub running: bool,
    pub port: u16,
    pub whitelist: Vec<String>,
    pub sessions: usize,
    pub password_set: bool,
    pub developer_mode: bool,
}

impl DevBridge {
    pub fn respond(&self, request_id: &str, result: Option<Value>, error: Option<String>) -> bool {
        let Some(sender) = self.shared.pending.lock().unwrap().remove(request_id) else {
            return false;
        };
        let reply = match error {
            Some(error) => Err(error),
            None => Ok(result.unwrap_or(Value::Null)),
        };
        sender.send(reply).is_ok()
    }

    pub fn status(&self) -> BridgeStatus {
        let config = read_config().unwrap_or_default();
        let handle = self.handle.lock().unwrap();
        let running = handle.is_some();
        let port = handle
            .as_ref()
            .map_or(config.port, |value| value.port);
        let whitelist = handle
            .as_ref()
            .map_or_else(|| config.whitelist.clone(), |value| value.whitelist.clone());
        drop(handle);
        let mut sessions = self.shared.sessions.lock().unwrap();
        let now = Instant::now();
        sessions.retain(|_, session| session.expires > now);
        let session_count = sessions.len();
        drop(sessions);
        BridgeStatus {
            running,
            port,
            whitelist,
            sessions: session_count,
            password_set: !config.password_hash.is_empty(),
            developer_mode: config.developer_mode,
        }
    }

    pub fn revoke_sessions(&self) {
        self.shared.sessions.lock().unwrap().clear();
    }

    pub fn stop(&self) {
        let mut guard = self.handle.lock().unwrap();
        if let Some(handle) = guard.take() {
            handle.stop.store(true, Ordering::SeqCst);
            for server in &handle.servers {
                server.unblock();
            }
            for thread in handle.threads {
                let _ = thread.join();
            }
        }
        self.revoke_sessions();
    }

    pub fn configure(
        &self,
        app: &AppHandle,
        config: &BridgeConfig,
    ) -> Result<BridgeStatus, String> {
        self.stop();
        let normalized = security::normalize_whitelist(&config.whitelist)?;
        let addresses = security::bind_addresses(&normalized, config.port);
        if addresses.is_empty() {
            return Err("Developer bridge has no bind address".into());
        }
        let mut servers = Vec::new();
        for address in addresses {
            match tiny_http::Server::http(address) {
                Ok(server) => servers.push(Arc::new(server)),
                Err(error) => {
                    for server in &servers {
                        server.unblock();
                    }
                    return Err(format!("Could not start developer bridge on {address}: {error}"));
                }
            }
        }
        *self.shared.whitelist.lock().unwrap() = normalized.clone();
        *self.shared.password_hash.lock().unwrap() = config.password_hash.clone();
        let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let mut threads = Vec::new();
        for server in &servers {
            threads.push(server::spawn_accept_loop(
                server.clone(),
                app.clone(),
                self.shared.clone(),
                stop.clone(),
            ));
        }
        *self.handle.lock().unwrap() = Some(BridgeHandle {
            stop,
            servers,
            threads,
            port: config.port,
            whitelist: normalized,
        });
        Ok(self.status())
    }
}

pub(super) fn invoke_frontend(
    app: &AppHandle,
    shared: &Arc<Shared>,
    command: &str,
    args: Value,
) -> Result<Value, String> {
    let request_id = security::random_token();
    let (sender, receiver) = mpsc::channel();
    shared
        .pending
        .lock()
        .unwrap()
        .insert(request_id.clone(), sender);
    if let Err(error) = app.emit(
        COMMAND_EVENT,
        json!({ "requestId": request_id, "command": command, "args": args }),
    ) {
        shared.pending.lock().unwrap().remove(&request_id);
        return Err(format!("Could not reach the Koine frontend: {error}"));
    }
    match receiver.recv_timeout(COMMAND_TIMEOUT) {
        Ok(result) => result,
        Err(mpsc::RecvTimeoutError::Timeout) => {
            shared.pending.lock().unwrap().remove(&request_id);
            Err(format!(
                "Koine did not answer {command} within {} seconds",
                COMMAND_TIMEOUT.as_secs()
            ))
        }
        Err(mpsc::RecvTimeoutError::Disconnected) => {
            shared.pending.lock().unwrap().remove(&request_id);
            Err(format!("Koine disconnected while running {command}"))
        }
    }
}

pub fn start_if_enabled(app: AppHandle) {
    let config = match read_config() {
        Ok(value) => value,
        Err(error) => {
            eprintln!("[koine] developer bridge config error: {error}");
            return;
        }
    };
    if !config.developer_mode || !config.enabled || config.password_hash.is_empty() {
        return;
    }
    let Some(bridge) = app.try_state::<DevBridge>() else {
        return;
    };
    match bridge.configure(&app, &config) {
        Ok(_) => eprintln!("[koine] developer bridge listening on {}", config.port),
        Err(error) => eprintln!("[koine] developer bridge did not start: {error}"),
    }
}

#[tauri::command]
pub fn dev_bridge_status(bridge: State<'_, DevBridge>) -> BridgeStatus {
    bridge.status()
}

#[tauri::command]
pub fn dev_bridge_set_developer_mode(
    bridge: State<'_, DevBridge>,
    enabled: bool,
) -> Result<BridgeStatus, String> {
    let mut config = read_config()?;
    config.developer_mode = enabled;
    if !enabled {
        config.enabled = false;
        bridge.stop();
    }
    write_config(&config)?;
    Ok(bridge.status())
}

#[tauri::command]
pub fn dev_bridge_enable(
    app: AppHandle,
    bridge: State<'_, DevBridge>,
    password: Option<String>,
    port: u16,
    whitelist: Vec<String>,
) -> Result<BridgeStatus, String> {
    if port == 0 {
        return Err("Developer bridge port must be between 1 and 65535".into());
    }
    let mut config = read_config()?;
    if !config.developer_mode {
        return Err("Developer mode must be enabled before starting the developer bridge".into());
    }
    let whitelist = security::normalize_whitelist(&whitelist)?;
    if let Some(password) = password.filter(|value| !value.is_empty()) {
        config.password_hash = security::hash_password(&password)?;
    } else if config.password_hash.is_empty() {
        return Err("Developer bridge password must contain at least 8 characters".into());
    }
    config.port = port;
    config.whitelist = whitelist;
    config.enabled = true;
    let status = match bridge.configure(&app, &config) {
        Ok(status) => status,
        Err(error) => {
            config.enabled = false;
            let _ = write_config(&config);
            return Err(error);
        }
    };
    if let Err(error) = write_config(&config) {
        bridge.stop();
        return Err(error);
    }
    Ok(status)
}

#[tauri::command]
pub fn dev_bridge_disable(bridge: State<'_, DevBridge>) -> Result<BridgeStatus, String> {
    bridge.stop();
    let mut config = read_config()?;
    config.enabled = false;
    write_config(&config)?;
    Ok(bridge.status())
}

#[tauri::command]
pub fn dev_bridge_revoke(bridge: State<'_, DevBridge>) -> BridgeStatus {
    bridge.revoke_sessions();
    bridge.status()
}

#[tauri::command]
pub fn dev_bridge_respond(
    bridge: State<'_, DevBridge>,
    request_id: String,
    result: Option<Value>,
    error: Option<String>,
) -> bool {
    bridge.respond(&request_id, result, error)
}
