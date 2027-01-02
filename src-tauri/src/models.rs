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
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub tag_list: String,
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
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_eq_preset")]
    pub preset: String,
    #[serde(default = "default_eq_bands")]
    pub bands: Vec<f64>,
    #[serde(default)]
    pub ai_summary: String,
}

fn default_eq_preset() -> String { "auto".to_string() }
fn default_eq_bands() -> Vec<f64> { vec![0.0; 10] }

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
pub struct WidgetHitRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomEqPreset {
    pub id: String,
    pub name: String,
    pub bands: Vec<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioVibeProfile {
    pub sub: f32,
    pub low: f32,
    pub mid: f32,
    pub high: f32,
    pub energy: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentHistoryEntry {
    pub track: Track,
    pub played_at: u64,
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
    #[serde(default)]
    pub vibe_shuffle: bool,
    #[serde(default = "default_repeat")]
    pub repeat: String,
    #[serde(default)]
    pub sink_id: String,
    #[serde(default)]
    pub widget_enabled: bool,
    #[serde(default)]
    pub widget_pos: Option<WidgetPos>,
    #[serde(default = "default_widget_opacity")]
    pub widget_opacity: u8,
    #[serde(default = "default_true")]
    pub widget_always_on_top: bool,
    #[serde(default = "default_true")]
    pub widget_click_through: bool,
    #[serde(default)]
    pub auth_profile_gen: u64,
    #[serde(default)]
    pub last_release_tag_ts: String,
    #[serde(default = "default_accent_color")]
    pub accent_color: String,
    #[serde(default)]
    pub adaptive_theme: bool,
    #[serde(default)]
    pub discord_rpc: bool,
    #[serde(default)]
    pub discord_client_id: String,
    #[serde(default)]
    pub win_glass: bool,
    #[serde(default = "default_language")]
    pub language: String,
    #[serde(default)]
    pub auto_start: bool,
    #[serde(default)]
    pub start_minimized: bool,
    #[serde(default = "default_true")]
    pub close_to_tray: bool,
    #[serde(default)]
    pub crossfade_sec: u8,
    #[serde(default)]
    pub normalize_volume: bool,
    #[serde(default = "default_wave_mode")]
    pub wave_mode: String,
    #[serde(default = "default_wave_mood")]
    pub wave_mood: String,
    #[serde(default)]
    pub offline_dir: String,
    #[serde(default)]
    pub custom_eq_presets: Vec<CustomEqPreset>,
}

fn default_accent_color() -> String { "#ff5500".to_string() }
fn default_widget_opacity() -> u8 { 95 }
fn default_wave_mode() -> String { "discovery".to_string() }
fn default_wave_mood() -> String { "all".to_string() }
fn default_language() -> String { "auto".to_string() }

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
            vibe_shuffle: false,
            repeat: "off".to_string(),
            sink_id: String::new(),
            widget_enabled: false,
            widget_pos: None,
            widget_opacity: 95,
            widget_always_on_top: true,
            widget_click_through: true,
            auth_profile_gen: 0,
            last_release_tag_ts: String::new(),
            accent_color: default_accent_color(),
            adaptive_theme: false,
            discord_rpc: false,
            discord_client_id: String::new(),
            win_glass: false,
            language: default_language(),
            auto_start: false,
            start_minimized: false,
            close_to_tray: true,
            crossfade_sec: 0,
            normalize_volume: false,
            wave_mode: default_wave_mode(),
            wave_mood: default_wave_mood(),
            offline_dir: String::new(),
            custom_eq_presets: Vec::new(),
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
    pub vibe_shuffle: bool,
    pub repeat: String,
    pub sink_id: String,
    pub widget_enabled: bool,
    pub widget_opacity: u8,
    pub widget_always_on_top: bool,
    pub widget_click_through: bool,
    pub accent_color: String,
    pub adaptive_theme: bool,
    pub discord_rpc: bool,
    pub discord_client_id: String,
    pub win_glass: bool,
    pub language: String,
    pub auto_start: bool,
    pub start_minimized: bool,
    pub close_to_tray: bool,
    pub crossfade_sec: u8,
    pub normalize_volume: bool,
    pub wave_mode: String,
    pub wave_mood: String,
    pub offline_dir: String,
    pub sleep_timer_end_ms: u64,
    pub custom_eq_presets: Vec<CustomEqPreset>,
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
