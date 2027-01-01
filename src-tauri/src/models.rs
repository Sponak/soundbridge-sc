use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub uid: String,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sc_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub filename: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stream_url: Option<String>,
    pub title: String,
    pub artist: String,
    #[serde(default)]
    pub duration_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artwork: Option<String>,
    #[serde(default)]
    pub permalink_url: String,
    #[serde(default)]
    pub genre: String,
    #[serde(default)]
    pub playback_count: u64,
    #[serde(default)]
    pub likes_count: u64,
    #[serde(default)]
    pub liked: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reposted_by: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub offline: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub downloaded_at: Option<u64>,
}

impl Track {
    pub fn canonical_key(&self) -> String {
        if self.source == "soundcloud" {
            if let Some(ref id) = self.sc_id {
                return format!("sc:{}", id);
            }
        }
        if self.source == "local" {
            if let Some(ref f) = self.filename {
                return format!("local:{}", f);
            }
        }
        self.uid.clone()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScUser {
    pub id: u64,
    pub username: String,
    pub permalink: String,
    pub avatar: Option<String>,
    pub likes_count: u64,
    pub followers_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EqState {
    pub enabled: bool,
    pub preset: String,
    pub bands: Vec<f64>,
    pub ai_summary: String,
}

impl Default for EqState {
    fn default() -> Self {
        Self {
            enabled: false,
            preset: "auto".to_string(),
            bands: vec![0.0; 10],
            ai_summary: "Эквалайзер выключен. Включи его, чтобы активировать пресеты или Авто ИИ.".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WidgetPos {
    pub x: i32,
    pub y: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedSettings {
    #[serde(default = "default_volume")]
    pub volume: u8,
    #[serde(default)]
    pub muted: bool,
    #[serde(default = "default_true")]
    pub shuffle: bool,
    #[serde(default = "default_shuffle_mode")]
    pub shuffle_mode: String,
    #[serde(default = "default_repeat")]
    pub repeat: String,
    #[serde(default)]
    pub sink_id: String,
    #[serde(default)]
    pub widget_enabled: bool,
    #[serde(default)]
    pub widget_pos: Option<WidgetPos>,
    #[serde(default)]
    pub auth_profile_gen: u64,
    #[serde(default)]
    pub last_release_tag_ts: String,
    #[serde(default = "default_accent_color")]
    pub accent_color: String,
}

fn default_accent_color() -> String { "#ff5500".to_string() }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LastSession {
    #[serde(default)]
    pub queue: Vec<Track>,
    #[serde(default)]
    pub queue_context_title: String,
    #[serde(default = "default_neg_one")]
    pub current_index: i32,
    #[serde(default)]
    pub position: f64,
    #[serde(default)]
    pub duration: f64,
}

fn default_neg_one() -> i32 { -1 }

fn default_volume() -> u8 { 85 }
fn default_true() -> bool { true }
fn default_shuffle_mode() -> String { "all_no_repeat".to_string() }
fn default_repeat() -> String { "off".to_string() }

impl Default for SavedSettings {
    fn default() -> Self {
        Self {
            volume: 85,
            muted: false,
            shuffle: true,
            shuffle_mode: "all_no_repeat".to_string(),
            repeat: "off".to_string(),
            sink_id: String::new(),
            widget_enabled: false,
            widget_pos: None,
            auth_profile_gen: 0,
            last_release_tag_ts: String::new(),
            accent_color: default_accent_color(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BluetoothDevice {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BluetoothState {
    pub supported: bool,
    pub status: String,
    pub device_id: Option<String>,
    pub device_name: Option<String>,
    pub error: Option<String>,
}

impl Default for BluetoothState {
    fn default() -> Self {
        Self {
            supported: cfg!(windows),
            status: "disconnected".to_string(),
            device_id: None,
            device_name: None,
            error: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub available: bool,
    pub needs_restart: bool,
    pub detected_at: u64,
    #[serde(default)]
    pub download_url: String,
    #[serde(default)]
    pub release_ts: String,
}

impl Default for UpdateInfo {
    fn default() -> Self {
        Self {
            available: false,
            needs_restart: false,
            detected_at: 0,
            download_url: String::new(),
            release_ts: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerState {
    pub queue: Vec<Track>,
    pub queue_context_title: String,
    pub current_index: i32,
    pub is_playing: bool,
    pub position: f64,
    pub duration: f64,
    pub volume: u8,
    pub muted: bool,
    pub shuffle: bool,
    pub shuffle_mode: String,
    pub repeat: String,
    pub sink_id: String,
    pub widget_enabled: bool,
    pub accent_color: String,
    pub bass_boost: i32,
    pub eq: EqState,
    pub pc_connected: bool,
    pub pc_audio_unlocked: bool,
    pub remotes_count: usize,
    pub bluetooth: BluetoothState,
    pub sc_user: Option<ScUser>,
    pub played_count: usize,
    pub offline_count: usize,
    pub update_available: UpdateInfo,
    pub play_nonce: u64,
}
