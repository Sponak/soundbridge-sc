use crate::models::{BluetoothDevice, BluetoothState};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{oneshot, Mutex};

fn bt_now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub struct BluetoothManager {
    script_path: PathBuf,
    state: Arc<Mutex<BluetoothState>>,
    devices: Arc<Mutex<Vec<BluetoothDevice>>>,
    stdin: Arc<Mutex<Option<ChildStdin>>>,
    child: Arc<Mutex<Option<Child>>>,
    pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>>,
    seq: AtomicU64,
    last_activity_ms: AtomicU64,
    on_change: Arc<Mutex<Option<Arc<dyn Fn(BluetoothState) + Send + Sync>>>>,
}

impl BluetoothManager {
    pub fn new(script_path: PathBuf) -> Self {
        Self {
            script_path,
            state: Arc::new(Mutex::new(BluetoothState::default())),
            devices: Arc::new(Mutex::new(Vec::new())),
            stdin: Arc::new(Mutex::new(None)),
            child: Arc::new(Mutex::new(None)),
            pending: Arc::new(Mutex::new(HashMap::new())),
            seq: AtomicU64::new(1),
            last_activity_ms: AtomicU64::new(0),
            on_change: Arc::new(Mutex::new(None)),
        }
    }

    pub async fn set_on_change(&self, cb: Arc<dyn Fn(BluetoothState) + Send + Sync>) {
        *self.on_change.lock().await = Some(cb);
    }

    /// Periodic A2DP status monitor: keeps bt-worker.ps1 checking connection health
    /// AND automatically terminates idle PowerShell when Bluetooth is not active (saves ~35 MB RAM!).
    pub fn start_status_monitor(self: &Arc<Self>) {
        let bt = Arc::clone(self);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(std::time::Duration::from_secs(3)).await;
                let (connected, connecting) = {
                    let st = bt.state.lock().await;
                    (st.status == "connected", st.status == "connecting")
                };
                if !connected {
                    if !connecting && bt.child.lock().await.is_some() {
                        let last = bt.last_activity_ms.load(Ordering::Relaxed);
                        if bt_now_ms().saturating_sub(last) > 45_000 {
                            bt.shutdown().await;
                        }
                    }
                    continue;
                }
                if let Ok(res) = bt.send_cmd(json!({ "cmd": "status" })).await {
                    let st_str = res.get("status").and_then(|v| v.as_str()).unwrap_or("");
                    if st_str == "disconnected" {
                        let mut st = bt.state.lock().await;
                        if st.status != "disconnected" {
                            st.status = "disconnected".to_string();
                            st.device_id = None;
                            st.device_name = None;
                            let snap = st.clone();
                            drop(st);
                            if let Some(cb) = bt.on_change.lock().await.clone() {
                                cb(snap);
                            }
                        }
                        bt.shutdown().await;
                    }
                }
            }
        });
    }

    pub async fn get_state(&self) -> BluetoothState {
        self.state.lock().await.clone()
    }

    async fn ensure_started(&self) -> Result<(), String> {
        if !cfg!(windows) {
            return Err("Bluetooth A2DP Sink поддерживается только на Windows".to_string());
        }
        if !self.script_path.exists() {
            return Err("Не найден скрипт Bluetooth-приёмника bt-worker.ps1".to_string());
        }
        if self.stdin.lock().await.is_some() {
            return Ok(());
        }

        let mut cmd = Command::new("powershell.exe");
        cmd.args([
            "-NoProfile",
            "-MTA",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            self.script_path.to_string_lossy().as_ref(),
        ])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());

        #[cfg(windows)]
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW

        let mut proc = cmd.spawn().map_err(|e| format!("Не удалось запустить PowerShell: {}", e))?;
        let stdin = proc.stdin.take().ok_or("No stdin")?;
        let stdout = proc.stdout.take().ok_or("No stdout")?;

        *self.stdin.lock().await = Some(stdin);
        *self.child.lock().await = Some(proc);

        let pending = self.pending.clone();
        let state = self.state.clone();
        let on_change = self.on_change.clone();
        let stdin_ref = self.stdin.clone();

        tokio::spawn(async move {
            let mut reader = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                let trimmed = line.trim();
                if trimmed.is_empty() || !trimmed.starts_with('{') {
                    continue;
                }
                if let Ok(msg) = serde_json::from_str::<Value>(trimmed) {
                    if let Some(req_id) = msg.get("reqId").and_then(|v| v.as_u64()) {
                        if let Some(tx) = pending.lock().await.remove(&req_id) {
                            let _ = tx.send(msg);
                            continue;
                        }
                    }
                    if msg.get("event").and_then(|v| v.as_str()) == Some("state") {
                        let mut st = state.lock().await;
                        if let Some(s) = msg.get("status").and_then(|v| v.as_str()) {
                            st.status = s.to_string();
                        }
                        if msg.get("deviceId").is_some() {
                            st.device_id = msg.get("deviceId").and_then(|v| v.as_str()).map(|s| s.to_string());
                        }
                        if msg.get("deviceName").is_some() {
                            st.device_name = msg.get("deviceName").and_then(|v| v.as_str()).map(|s| s.to_string());
                        }
                        st.error = msg.get("error").and_then(|v| v.as_str()).map(|s| s.to_string());
                        let snap = st.clone();
                        drop(st);
                        if let Some(cb) = on_change.lock().await.clone() {
                            cb(snap);
                        }
                    }
                }
            }
            *stdin_ref.lock().await = None;
        });

        Ok(())
    }

    async fn send_cmd(&self, mut payload: Value) -> Result<Value, String> {
        self.last_activity_ms.store(bt_now_ms(), Ordering::Relaxed);
        self.ensure_started().await?;
        let req_id = self.seq.fetch_add(1, Ordering::SeqCst);
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("reqId".to_string(), json!(req_id));
        }
        let (tx, rx) = oneshot::channel();
        self.pending.lock().await.insert(req_id, tx);

        {
            let mut guard = self.stdin.lock().await;
            let Some(ref mut stdin) = *guard else {
                self.pending.lock().await.remove(&req_id);
                return Err("Bluetooth worker не запущен".to_string());
            };
            let line = format!("{}\n", payload);
            stdin.write_all(line.as_bytes()).await.map_err(|e| e.to_string())?;
            stdin.flush().await.map_err(|e| e.to_string())?;
        }

        match tokio::time::timeout(std::time::Duration::from_secs(15), rx).await {
            Ok(Ok(val)) => Ok(val),
            _ => {
                self.pending.lock().await.remove(&req_id);
                Err("Таймаут Bluetooth-команды".to_string())
            }
        }
    }

    pub async fn list_devices(&self) -> Vec<BluetoothDevice> {
        if let Ok(res) = self.send_cmd(json!({ "cmd": "list" })).await {
            if let Some(arr) = res.get("devices").and_then(|d| d.as_array()) {
                let devs: Vec<BluetoothDevice> = arr
                    .iter()
                    .filter_map(|d| {
                        Some(BluetoothDevice {
                            id: d.get("id")?.as_str()?.to_string(),
                            name: d.get("name")?.as_str()?.to_string(),
                        })
                    })
                    .collect();
                *self.devices.lock().await = devs.clone();
                return devs;
            }
        }
        self.devices.lock().await.clone()
    }

    pub async fn connect(&self, id: &str, name: &str) -> Result<Value, String> {
        {
            let mut st = self.state.lock().await;
            st.status = "connecting".to_string();
            st.device_id = Some(id.to_string());
            st.device_name = Some(name.to_string());
            st.error = None;
            let snap = st.clone();
            drop(st);
            if let Some(cb) = self.on_change.lock().await.clone() {
                cb(snap);
            }
        }
        let res = self
            .send_cmd(json!({ "cmd": "connect", "id": id, "name": name }))
            .await?;
        let ok = res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
        {
            let mut st = self.state.lock().await;
            if ok {
                st.status = "connected".to_string();
                st.error = None;
            } else {
                st.status = "disconnected".to_string();
                st.error = res.get("error").and_then(|v| v.as_str()).map(|s| s.to_string());
            }
            let snap = st.clone();
            drop(st);
            if let Some(cb) = self.on_change.lock().await.clone() {
                cb(snap);
            }
        }
        Ok(res)
    }

    pub async fn disconnect(&self) {
        if self.stdin.lock().await.is_some() {
            let _ = self.send_cmd(json!({ "cmd": "disconnect" })).await;
        }
        let mut st = self.state.lock().await;
        st.status = "disconnected".to_string();
        st.device_id = None;
        st.device_name = None;
        st.error = None;
        let snap = st.clone();
        drop(st);
        if let Some(cb) = self.on_change.lock().await.clone() {
            cb(snap);
        }
        self.shutdown().await;
    }

    pub async fn shutdown(&self) {
        *self.stdin.lock().await = None;
        if let Some(mut c) = self.child.lock().await.take() {
            let _ = c.kill().await;
        }
    }
}
