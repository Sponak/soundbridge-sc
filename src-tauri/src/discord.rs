use crate::models::Track;
use serde_json::{json, Value};
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

struct DiscordConn {
    pipe: Option<File>,
    connected_client_id: String,
    last_status: String,
}

pub struct DiscordRpcManager {
    inner: Mutex<DiscordConn>,
}

impl DiscordRpcManager {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(DiscordConn {
                pipe: None,
                connected_client_id: String::new(),
                last_status: "disabled".to_string(),
            }),
        }
    }

    pub fn get_status(&self) -> String {
        self.inner.lock().unwrap().last_status.clone()
    }

    #[cfg(windows)]
    fn write_frame(pipe: &mut File, opcode: u32, payload: &Value) -> std::io::Result<()> {
        let bytes = serde_json::to_vec(payload)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
        let mut header = [0u8; 8];
        header[0..4].copy_from_slice(&opcode.to_le_bytes());
        header[4..8].copy_from_slice(&(bytes.len() as u32).to_le_bytes());
        pipe.write_all(&header)?;
        pipe.write_all(&bytes)?;
        pipe.flush()?;
        Ok(())
    }

    #[cfg(windows)]
    fn read_frame(pipe: &mut File) -> std::io::Result<(u32, Vec<u8>)> {
        let mut header = [0u8; 8];
        pipe.read_exact(&mut header)?;
        let opcode = u32::from_le_bytes([header[0], header[1], header[2], header[3]]);
        let len = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
        if len > 256 * 1024 {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "frame too big"));
        }
        let mut body = vec![0u8; len];
        pipe.read_exact(&mut body)?;
        Ok((opcode, body))
    }

    #[cfg(windows)]
    fn ensure_connected(conn: &mut DiscordConn, client_id: &str) -> bool {
        let cid = client_id.trim();
        if cid.is_empty() || !cid.chars().all(|c| c.is_ascii_digit()) {
            conn.pipe = None;
            conn.connected_client_id.clear();
            conn.last_status = "needs_client_id".to_string();
            return false;
        }
        if conn.pipe.is_some() && conn.connected_client_id == cid {
            return true;
        }
        conn.pipe = None;
        conn.connected_client_id.clear();

        for i in 0..10 {
            let path = format!(r"\\.\pipe\discord-ipc-{}", i);
            if let Ok(mut f) = OpenOptions::new().read(true).write(true).open(&path) {
                let hs = json!({ "v": 1, "client_id": cid });
                if Self::write_frame(&mut f, 0, &hs).is_ok() && Self::read_frame(&mut f).is_ok() {
                    conn.pipe = Some(f);
                    conn.connected_client_id = cid.to_string();
                    conn.last_status = "connected".to_string();
                    return true;
                }
            }
        }
        conn.last_status = "discord_not_running".to_string();
        false
    }

    #[cfg(not(windows))]
    fn ensure_connected(conn: &mut DiscordConn, _client_id: &str) -> bool {
        conn.last_status = "unsupported".to_string();
        false
    }

    pub fn update_activity(
        &self,
        enabled: bool,
        client_id: &str,
        track: Option<&Track>,
        is_playing: bool,
        position_sec: f64,
        duration_sec: f64,
    ) {
        if !enabled {
            self.clear();
            return;
        }
        let mut conn = self.inner.lock().unwrap();
        if !Self::ensure_connected(&mut conn, client_id) {
            return;
        }

        let pid = std::process::id();
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis().to_string())
            .unwrap_or_else(|_| "1".to_string());

        let activity = if let Some(t) = track {
            if !is_playing {
                Value::Null
            } else {
                let details: String = t.title.chars().take(120).collect();
                let state_str: String = format!("by {}", t.artist).chars().take(120).collect();
                let mut act = json!({
                    "type": 2,
                    "details": details,
                    "state": state_str,
                });

                let now_s = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                let dur = if duration_sec > 1.0 {
                    duration_sec
                } else {
                    (t.duration_ms as f64) / 1000.0
                };
                if dur > 1.0 && position_sec >= 0.0 {
                    let start = now_s.saturating_sub(position_sec.floor() as u64);
                    let end = start.saturating_add(dur.ceil() as u64);
                    act["timestamps"] = json!({ "start": start, "end": end });
                } else {
                    act["timestamps"] = json!({ "start": now_s });
                }

                if let Some(ref art) = t.artwork {
                    if art.starts_with("https://") || art.starts_with("http://") {
                        act["assets"] = json!({
                            "large_image": art,
                            "large_text": "SoundBridge · SoundCloud Desktop"
                        });
                    }
                }
                if t.permalink_url.starts_with("https://") {
                    act["buttons"] = json!([
                        { "label": "Открыть на SoundCloud", "url": t.permalink_url },
                        { "label": "Скачать SoundBridge", "url": "https://github.com/Sponak/soundbridge-sc" }
                    ]);
                }
                act
            }
        } else {
            Value::Null
        };

        let payload = json!({
            "cmd": "SET_ACTIVITY",
            "args": {
                "pid": pid,
                "activity": activity
            },
            "nonce": nonce
        });

        #[cfg(windows)]
        {
            if let Some(ref mut pipe) = conn.pipe {
                if Self::write_frame(pipe, 1, &payload).is_err() {
                    conn.pipe = None;
                    conn.connected_client_id.clear();
                    conn.last_status = "discord_not_running".to_string();
                } else {
                    let _ = Self::read_frame(pipe);
                    conn.last_status = "connected".to_string();
                }
            }
        }
    }

    pub fn clear(&self) {
        let mut conn = self.inner.lock().unwrap();
        #[cfg(windows)]
        {
            if let Some(ref mut pipe) = conn.pipe {
                let payload = json!({
                    "cmd": "SET_ACTIVITY",
                    "args": { "pid": std::process::id(), "activity": Value::Null },
                    "nonce": "clear"
                });
                let _ = Self::write_frame(pipe, 1, &payload);
            }
        }
        conn.pipe = None;
        conn.connected_client_id.clear();
        conn.last_status = "disabled".to_string();
    }
}
