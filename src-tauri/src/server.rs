use crate::bluetooth::BluetoothManager;
use crate::discord::DiscordRpcManager;
use crate::lastfm::LastFmManager;
use crate::models::{AudioVibeProfile, CustomEqPreset, EqState, LastSession, PlayerState, SavedSettings, Track, UpdateInfo, WidgetHitRect, WidgetPos};
use crate::offline::OfflineManager;
use crate::shuffle::{DjMoodTarget, SmartShuffleManager, MAX_RECENT_HISTORY};
use crate::soundcloud::{SoundCloudClient, UA};
use crate::stats::StatsManager;
use axum::body::Body;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{DefaultBodyLimit, Multipart, Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use base64::Engine;
use bytes::Bytes;
use futures_util::{stream, SinkExt, StreamExt};
use qrcode::render::svg;
use qrcode::QrCode;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::SeekFrom;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::sync::broadcast;
use tower_http::cors::CorsLayer;

// Embedded frontend assets so the compiled Rust binary is 100% self-contained!
const ASSET_INDEX: &str = include_str!("../../public/index.html");
const ASSET_STYLES: &str = include_str!("../../public/styles.css");
const ASSET_PLAYER: &str = include_str!("../../public/player.js");
const ASSET_I18N: &str = include_str!("../../public/i18n.js");
const ASSET_WIDGET_HTML: &str = include_str!("../../public/widget.html");
const ASSET_WIDGET_JS: &str = include_str!("../../public/widget.js");
const ASSET_REMOTE_HTML: &str = include_str!("../../public/remote.html");
const ASSET_REMOTE_JS: &str = include_str!("../../public/remote.js");
const ASSET_MOBILE_HTML: &str = include_str!("../../public/mobile.html");
const ASSET_MOBILE_JS: &str = include_str!("../../public/mobile.js");
const ASSET_MANIFEST_JSON: &str = include_str!("../../public/manifest.json");
const ASSET_SW_JS: &str = include_str!("../../public/sw.js");
const ASSET_ICON_PNG: &[u8] = include_bytes!("../../assets/icon.png");
const ASSET_HLS_JS: &str = include_str!("../../public/vendor/hls.min.js");

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn open_external_path_or_url<P: AsRef<std::ffi::OsStr>>(target: P) {
    let _ = open::that(target);
}

#[cfg(any(target_os = "android", target_os = "ios"))]
fn open_external_path_or_url<P: AsRef<std::ffi::OsStr>>(_target: P) {}

pub const PORT: u16 = 3456;

#[derive(Debug)]
pub enum TauriAction {
    FocusMain,
    OpenLogin,
    CheckLogin(tokio::sync::oneshot::Sender<bool>),
    OpenSoundCloudTrack { url: String, title: String },
    Logout,
    ToggleWidget(bool),
    UpdateWidgetTopmost(bool),
    UpdateWindowGlass(bool),
    DragWidget,
    OpenExternal(String),
    ApplyUpdate { download_url: String, release_ts: String },
    RestartApp,
}

pub struct AppContext {
    pub data_dir: PathBuf,
    pub uploads_dir: PathBuf,
    pub settings_file: PathBuf,
    pub eq_file: PathBuf,
    pub session_file: PathBuf,
    pub last_session_save_ms: AtomicU64,
    pub sc: Arc<SoundCloudClient>,
    pub shuffle: Arc<SmartShuffleManager>,
    pub offline: Arc<OfflineManager>,
    pub bt: Arc<BluetoothManager>,
    pub discord: Arc<DiscordRpcManager>,
    pub lastfm: Arc<LastFmManager>,
    pub stats: Arc<StatsManager>,
    pub state: Mutex<PlayerState>,
    pub saved_settings: Mutex<SavedSettings>,
    pub original_queue_order: Mutex<Vec<Track>>,
    pub session_played: Mutex<HashSet<String>>,
    pub marked_current_played: Mutex<bool>,
    pub scrobbled_current: Mutex<bool>,
    pub last_progress_sec: Mutex<f64>,
    pub lyrics_cache: Mutex<HashMap<String, Value>>,
    pub ws_tx: broadcast::Sender<String>,
    pub clients: Mutex<HashMap<u64, String>>, // client_id -> role
    pub client_seq: AtomicU64,
    pub wave_extending: AtomicBool,
    pub wave_seed_track: Mutex<Option<Track>>,
    pub dj_profile: Mutex<DjMoodTarget>,
    pub sleep_timer_seq: AtomicU64,
    pub widget_hit_regions: Mutex<Vec<WidgetHitRect>>,
    pub tauri_tx: tokio::sync::mpsc::UnboundedSender<TauriAction>,
}

fn load_last_session(path: &PathBuf) -> Option<LastSession> {
    let text = fs::read_to_string(path).ok()?;
    let sess = serde_json::from_str::<LastSession>(&text).ok()?;
    if sess.queue.is_empty() || sess.current_index < 0 || (sess.current_index as usize) >= sess.queue.len() {
        return None;
    }
    Some(sess)
}

fn load_saved_settings(path: &PathBuf) -> SavedSettings {
    if let Ok(text) = fs::read_to_string(path) {
        if let Ok(s) = serde_json::from_str::<SavedSettings>(&text) {
            return s;
        }
    }
    SavedSettings::default()
}

fn load_saved_eq(path: &PathBuf) -> EqState {
    if let Ok(text) = fs::read_to_string(path) {
        if let Ok(mut eq) = serde_json::from_str::<EqState>(&text) {
            if eq.bands.len() == 10 {
                if !eq.enabled {
                    eq.ai_summary =
                        "Эквалайзер выключен. Включи его, чтобы активировать пресеты или Авто ИИ."
                            .to_string();
                } else if eq.ai_summary.trim().is_empty() {
                    eq.ai_summary = if eq.preset == "auto" {
                        "Авто ИИ включён — подстроит звук под каждый трек автоматически."
                            .to_string()
                    } else {
                        "Эквалайзер включён — сохранённые настройки применены.".to_string()
                    };
                }
                return eq;
            }
        }
    }
    EqState::default()
}

impl AppContext {
    pub fn new(
        data_dir: PathBuf,
        uploads_dir: PathBuf,
        bt_script: PathBuf,
        tauri_tx: tokio::sync::mpsc::UnboundedSender<TauriAction>,
    ) -> Arc<Self> {
        let _ = fs::create_dir_all(&data_dir);
        let _ = fs::create_dir_all(&uploads_dir);
        let settings_file = data_dir.join("settings.json");
        let eq_file = data_dir.join("eq.json");
        let session_file = data_dir.join("last-session.json");

        let saved = load_saved_settings(&settings_file);
        let eq = load_saved_eq(&eq_file);
        let restored = load_last_session(&session_file);

        let sc = Arc::new(SoundCloudClient::new(&data_dir));
        let shuffle = Arc::new(SmartShuffleManager::new(&data_dir));
        let resolved_offline_dir = if !saved.offline_dir.trim().is_empty() {
            PathBuf::from(saved.offline_dir.trim())
        } else {
            data_dir.join("offline")
        };
        let offline = Arc::new(OfflineManager::new_with_dir(resolved_offline_dir.clone()));
        let bt = Arc::new(BluetoothManager::new(bt_script));
        let discord = Arc::new(DiscordRpcManager::new());
        let lastfm = Arc::new(LastFmManager::new(&data_dir));
        let stats = Arc::new(StatsManager::new(&data_dir));

        let (init_q, init_ctx_title, init_idx, init_pos, init_dur) = if let Some(s) = restored {
            (s.queue, s.queue_context_title, s.current_index, s.position, s.duration)
        } else {
            (Vec::new(), String::new(), -1, 0.0, 0.0)
        };

        let initial_state = PlayerState {
            queue: init_q,
            queue_context_title: init_ctx_title,
            current_index: init_idx,
            is_playing: false, // Never autoplay on fresh boot — show last track paused!
            position: init_pos,
            duration: init_dur,
            volume: saved.volume.min(100),
            muted: saved.muted,
            shuffle: saved.shuffle,
            shuffle_mode: saved.shuffle_mode.clone(),
            vibe_shuffle: saved.vibe_shuffle,
            repeat: if ["off", "one", "all"].contains(&saved.repeat.as_str()) {
                saved.repeat.clone()
            } else {
                "off".to_string()
            },
            sink_id: saved.sink_id.clone(),
            widget_enabled: saved.widget_enabled,
            widget_opacity: saved.widget_opacity.clamp(40, 100),
            widget_always_on_top: saved.widget_always_on_top,
            widget_click_through: saved.widget_click_through,
            accent_color: sanitize_hex_color(&saved.accent_color),
            adaptive_theme: saved.adaptive_theme,
            discord_rpc: saved.discord_rpc,
            discord_client_id: saved.discord_client_id.clone(),
            win_glass: saved.win_glass,
            language: if ["auto", "ru", "en"].contains(&saved.language.as_str()) {
                saved.language.clone()
            } else {
                "auto".to_string()
            },
            auto_start: saved.auto_start,
            start_minimized: saved.start_minimized,
            close_to_tray: saved.close_to_tray,
            crossfade_sec: saved.crossfade_sec.min(6),
            normalize_volume: saved.normalize_volume,
            wave_mode: if saved.wave_mode == "mix" {
                "mix".to_string()
            } else {
                "discovery".to_string()
            },
            wave_mood: if ["all", "chill", "energy", "night", "rap", "rock"].contains(&saved.wave_mood.as_str()) {
                saved.wave_mood.clone()
            } else {
                "all".to_string()
            },
            offline_dir: resolved_offline_dir.to_string_lossy().to_string(),
            sleep_timer_end_ms: 0,
            custom_eq_presets: saved.custom_eq_presets.clone(),
            bass_boost: 0,
            eq,
            pc_connected: false,
            pc_audio_unlocked: false,
            remotes_count: 0,
            bluetooth: Default::default(),
            sc_user: sc.get_cached_user(),
            played_count: shuffle.played_count(),
            offline_count: offline.count(),
            update_available: UpdateInfo::default(),
            play_nonce: 0,
        };

        let (ws_tx, _) = broadcast::channel(128);
        Arc::new(Self {
            data_dir,
            uploads_dir,
            settings_file,
            eq_file,
            session_file,
            last_session_save_ms: AtomicU64::new(0),
            sc,
            shuffle,
            offline,
            bt,
            discord,
            lastfm,
            stats,
            state: Mutex::new(initial_state),
            saved_settings: Mutex::new(saved),
            original_queue_order: Mutex::new(Vec::new()),
            session_played: Mutex::new(HashSet::new()),
            marked_current_played: Mutex::new(false),
            scrobbled_current: Mutex::new(false),
            last_progress_sec: Mutex::new(0.0),
            lyrics_cache: Mutex::new(HashMap::new()),
            ws_tx,
            clients: Mutex::new(HashMap::new()),
            client_seq: AtomicU64::new(1),
            wave_extending: AtomicBool::new(false),
            wave_seed_track: Mutex::new(None),
            dj_profile: Mutex::new(DjMoodTarget::default()),
            sleep_timer_seq: AtomicU64::new(0),
            widget_hit_regions: Mutex::new(Vec::new()),
            tauri_tx,
        })
    }

    pub fn persist_settings(&self) {
        let st = self.state.lock().unwrap();
        let mut sv = self.saved_settings.lock().unwrap();
        sv.volume = st.volume;
        sv.muted = st.muted;
        sv.shuffle = st.shuffle;
        sv.shuffle_mode = st.shuffle_mode.clone();
        sv.vibe_shuffle = st.vibe_shuffle;
        sv.repeat = st.repeat.clone();
        sv.sink_id = st.sink_id.clone();
        sv.widget_enabled = st.widget_enabled;
        sv.widget_opacity = st.widget_opacity.clamp(40, 100);
        sv.widget_always_on_top = st.widget_always_on_top;
        sv.widget_click_through = st.widget_click_through;
        sv.accent_color = st.accent_color.clone();
        sv.adaptive_theme = st.adaptive_theme;
        sv.discord_rpc = st.discord_rpc;
        sv.discord_client_id = st.discord_client_id.clone();
        sv.win_glass = st.win_glass;
        sv.language = st.language.clone();
        sv.auto_start = st.auto_start;
        sv.start_minimized = st.start_minimized;
        sv.close_to_tray = st.close_to_tray;
        sv.crossfade_sec = st.crossfade_sec.min(6);
        sv.normalize_volume = st.normalize_volume;
        sv.wave_mode = st.wave_mode.clone();
        sv.wave_mood = st.wave_mood.clone();
        sv.offline_dir = st.offline_dir.clone();
        sv.custom_eq_presets = st.custom_eq_presets.clone();
        if let Ok(json) = serde_json::to_string_pretty(&*sv) {
            let _ = fs::write(&self.settings_file, json);
        }
    }

    pub fn get_close_to_tray(&self) -> bool {
        self.state.lock().unwrap().close_to_tray
    }

    pub fn get_widget_always_on_top(&self) -> bool {
        self.state.lock().unwrap().widget_always_on_top
    }

    pub fn get_widget_click_through(&self) -> bool {
        self.state.lock().unwrap().widget_click_through
    }

    pub fn set_widget_hit_regions(&self, rects: Vec<WidgetHitRect>) {
        *self.widget_hit_regions.lock().unwrap() = rects;
    }

    pub fn get_widget_hit_regions(&self) -> Vec<WidgetHitRect> {
        self.widget_hit_regions.lock().unwrap().clone()
    }

    pub fn set_widget_pos(&self, x: i32, y: i32) {
        {
            let mut sv = self.saved_settings.lock().unwrap();
            sv.widget_pos = Some(WidgetPos { x, y });
        }
        self.persist_settings();
    }

    pub fn get_widget_pos(&self) -> Option<WidgetPos> {
        self.saved_settings.lock().unwrap().widget_pos.clone()
    }

    pub fn get_initial_widget_enabled(&self) -> bool {
        self.saved_settings.lock().unwrap().widget_enabled
    }

    pub fn set_applied_release_ts(&self, ts: String) {
        {
            let mut sv = self.saved_settings.lock().unwrap();
            sv.last_release_tag_ts = ts;
        }
        self.persist_settings();
    }

    pub fn persist_last_session(&self) {
        let snap = {
            let st = self.state.lock().unwrap();
            if st.queue.is_empty() || st.current_index < 0 {
                None
            } else {
                // Keep full queue up to 600 items (covers all user likes cleanly)
                let limit = st.queue.len().min(600);
                let idx = (st.current_index as usize).min(limit.saturating_sub(1)) as i32;
                Some(LastSession {
                    queue: st.queue[..limit].to_vec(),
                    queue_context_title: st.queue_context_title.clone(),
                    current_index: idx,
                    position: st.position,
                    duration: st.duration,
                })
            }
        };
        if let Some(sess) = snap {
            if let Ok(s) = serde_json::to_string(&sess) {
                let _ = fs::write(&self.session_file, s);
            }
        } else if self.session_file.exists() {
            let _ = fs::remove_file(&self.session_file);
        }
    }

    pub fn maybe_persist_session_throttled(&self) {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let prev = self.last_session_save_ms.load(Ordering::Relaxed);
        if now.saturating_sub(prev) >= 5000 {
            self.last_session_save_ms.store(now, Ordering::Relaxed);
            self.persist_last_session();
        }
    }

    pub fn persist_eq(&self) {
        let eq = self.state.lock().unwrap().eq.clone();
        let snap = json!({
            "enabled": eq.enabled,
            "preset": eq.preset,
            "bands": eq.bands,
            "aiSummary": eq.ai_summary,
        });
        if let Ok(s) = serde_json::to_string_pretty(&snap) {
            let _ = fs::write(&self.eq_file, s);
        }
    }

    pub fn broadcast_json(&self, val: &Value) {
        if let Ok(txt) = serde_json::to_string(val) {
            let _ = self.ws_tx.send(txt);
        }
    }

    pub fn broadcast_state(&self, event: Option<Value>) {
        let snap = {
            let mut st = self.state.lock().unwrap();
            st.played_count = self.shuffle.played_count();
            st.offline_count = self.offline.count();
            st.clone()
        };
        let mut msg = json!({ "type": "state", "state": snap });
        if let Some(ev) = event {
            msg["event"] = ev;
        }
        self.broadcast_json(&msg);
    }

    pub fn broadcast_command(&self, cmd: &str, extra: Value) {
        let mut msg = json!({ "type": "command", "cmd": cmd });
        if let Some(obj) = extra.as_object() {
            for (k, v) in obj {
                msg[k] = v.clone();
            }
        }
        self.broadcast_json(&msg);
    }

    pub fn get_initial_win_glass(&self) -> bool {
        self.state.lock().unwrap().win_glass
    }

    pub fn sync_integrations(&self, track_started: bool) {
        let (rpc_on, rpc_cid, cur_track, is_playing, pos, dur) = {
            let st = self.state.lock().unwrap();
            let cur = if st.current_index >= 0 {
                st.queue.get(st.current_index as usize).cloned()
            } else {
                None
            };
            (
                st.discord_rpc,
                st.discord_client_id.clone(),
                cur,
                st.is_playing,
                st.position,
                st.duration,
            )
        };

        if track_started {
            *self.scrobbled_current.lock().unwrap() = false;
            *self.last_progress_sec.lock().unwrap() = 0.0;
            if let Some(ref t) = cur_track {
                self.stats.record_play(t);
                let lfm = self.lastfm.clone();
                let artist = t.artist.clone();
                let title = t.title.clone();
                let d_sec = (t.duration_ms / 1000).max(dur as u64);
                tauri::async_runtime::spawn(async move {
                    lfm.update_now_playing(&artist, &title, d_sec).await;
                });
            }
        }

        if rpc_on {
            let d = self.discord.clone();
            tauri::async_runtime::spawn_blocking(move || {
                d.update_activity(true, &rpc_cid, cur_track.as_ref(), is_playing, pos, dur);
            });
        }
    }

    fn record_current_to_recent(&self) {
        let cur = {
            let st = self.state.lock().unwrap();
            if st.current_index >= 0 {
                st.queue.get(st.current_index as usize).cloned()
            } else {
                None
            }
        };
        if let Some(track) = cur {
            self.shuffle.record_recent_play(&track);
        }
    }

    pub fn boost_vibe_with_related_bg(self: &Arc<Self>) {
        let (sc_id, anchor_uid, play_nonce) = {
            let st = self.state.lock().unwrap();
            if !st.shuffle || !st.vibe_shuffle || st.current_index < 0 {
                return;
            }
            if st.queue_context_title == "🌊 Моя волна"
                || st.queue_context_title.starts_with("🌊 Волна: ")
            {
                return;
            }
            let cur_i = st.current_index as usize;
            if cur_i + 2 >= st.queue.len() {
                return;
            }
            let Some(cur) = st.queue.get(cur_i) else {
                return;
            };
            if cur.source != "soundcloud" {
                return;
            }
            let Some(ref sid) = cur.sc_id else {
                return;
            };
            (sid.clone(), cur.uid.clone(), st.play_nonce)
        };

        let ctx = self.clone();
        tauri::async_runtime::spawn(async move {
            let rel_ids = ctx.sc.get_related_ids(&sc_id).await;
            if rel_ids.is_empty() {
                return;
            }
            let changed = {
                let mut st = ctx.state.lock().unwrap();
                if !st.shuffle || !st.vibe_shuffle || st.play_nonce != play_nonce || st.current_index < 0 {
                    return;
                }
                let cur_i = st.current_index as usize;
                let Some(cur) = st.queue.get(cur_i).cloned() else {
                    return;
                };
                if cur.uid != anchor_uid || cur_i + 2 >= st.queue.len() {
                    return;
                }
                let recent_artists: Vec<String> = st.queue[..=cur_i]
                    .iter()
                    .rev()
                    .take(4)
                    .map(|t| t.artist.clone())
                    .collect();
                let upcoming = st.queue[(cur_i + 1)..].to_vec();
                let has_overlap = upcoming
                    .iter()
                    .any(|t| t.sc_id.as_ref().map(|id| rel_ids.contains(id)).unwrap_or(false));
                if !has_overlap {
                    false
                } else {
                    let reordered = ctx.shuffle.build_vibe_chain(
                        &cur,
                        &upcoming,
                        &recent_artists,
                        Some(&rel_ids),
                        None,
                    );
                    let mut new_q = st.queue[..=cur_i].to_vec();
                    new_q.extend(reordered);
                    st.queue = new_q;
                    true
                }
            };
            if changed {
                ctx.persist_last_session();
                ctx.broadcast_state(None);
                ctx.prefetch_upcoming();
            }
        });
    }

    fn apply_shuffle_to_current_queue(&self, enable: bool) {
        let mut st = self.state.lock().unwrap();
        let mut orig = self.original_queue_order.lock().unwrap();
        if st.queue.len() <= 1 {
            return;
        }
        let cur_idx = st.current_index.max(0) as usize;
        if cur_idx >= st.queue.len() {
            return;
        }
        let cur = st.queue[cur_idx].clone();

        if enable {
            if orig.is_empty() {
                *orig = st.queue.clone();
            }
            // Shuffle ALL other tracks across the entire playlist (both before and after current!),
            // so tracks earlier than the current song are never trapped behind it.
            let mut others: Vec<Track> = st
                .queue
                .iter()
                .enumerate()
                .filter(|(idx, _)| *idx != cur_idx)
                .map(|(_, t)| t.clone())
                .collect();
            if st.vibe_shuffle {
                others = self.shuffle.build_vibe_chain(&cur, &others, &[], None, None);
            } else {
                others = SmartShuffleManager::fisher_yates(&others);
            }
            let mut new_q = Vec::with_capacity(st.queue.len());
            new_q.push(cur);
            new_q.extend(others);
            st.queue = new_q;
            st.current_index = 0;
        } else if !orig.is_empty() {
            let current_uids: HashSet<String> = st.queue.iter().map(|t| t.uid.clone()).collect();
            let mut restored: Vec<Track> = orig
                .iter()
                .filter(|t| current_uids.contains(&t.uid))
                .cloned()
                .collect();
            let restored_uids: HashSet<String> = restored.iter().map(|t| t.uid.clone()).collect();
            for t in &st.queue {
                if !restored_uids.contains(&t.uid) {
                    restored.push(t.clone());
                }
            }
            if let Some(pos) = restored.iter().position(|t| t.uid == cur.uid) {
                st.current_index = pos as i32;
            }
            st.queue = restored;
            orig.clear();
        }
    }

    pub fn prefetch_upcoming(self: &Arc<Self>) {
        let upcoming_ids: Vec<String> = {
            let st = self.state.lock().unwrap();
            if st.current_index < 0 {
                Vec::new()
            } else {
                let start = (st.current_index as usize) + 1;
                let end = (start + 2).min(st.queue.len());
                st.queue[start..end]
                    .iter()
                    .filter(|t| t.source == "soundcloud")
                    .filter_map(|t| t.sc_id.clone())
                    .filter(|id| self.offline.get_entry(id).is_none())
                    .collect()
            }
        };
        if upcoming_ids.is_empty() {
            return;
        }
        for sid in upcoming_ids {
            let sc = self.sc.clone();
            tauri::async_runtime::spawn(async move {
                sc.prefetch_track(&sid).await;
            });
        }
    }

    pub fn replace_queue_and_play(
        self: &Arc<Self>,
        tracks: Vec<Track>,
        start_index: usize,
        context_title: String,
        shuffle_mode_opt: Option<bool>,
        shuffle_strategy: &str,
    ) {
        if tracks.is_empty() {
            return;
        }
        {
            let mut st = self.state.lock().unwrap();
            let mut orig = self.original_queue_order.lock().unwrap();
            let mut sp = self.session_played.lock().unwrap();
            let mut mcp = self.marked_current_played.lock().unwrap();

            sp.clear();
            *mcp = false;
            st.queue_context_title = context_title;
            st.shuffle_mode = shuffle_strategy.to_string();

            let use_shuffle = match shuffle_mode_opt {
                Some(b) => {
                    st.shuffle = b;
                    b
                }
                None => st.shuffle,
            };

            let safe_idx = start_index.min(tracks.len().saturating_sub(1));
            if use_shuffle && shuffle_mode_opt.is_none() {
                // Respect user's shuffle toggle: put clicked track first, shuffle remaining!
                *orig = tracks.clone();
                let picked = tracks[safe_idx].clone();
                let rest: Vec<Track> = tracks
                    .iter()
                    .enumerate()
                    .filter(|(i, _)| *i != safe_idx)
                    .map(|(_, t)| t.clone())
                    .collect();
                let mut new_q = vec![picked.clone()];
                if st.vibe_shuffle {
                    new_q.extend(self.shuffle.build_vibe_chain(&picked, &rest, &[], None, None));
                } else {
                    new_q.extend(SmartShuffleManager::fisher_yates(&rest));
                }
                st.queue = new_q;
                st.current_index = 0;
            } else {
                *orig = if use_shuffle { tracks.clone() } else { Vec::new() };
                st.queue = tracks;
                st.current_index = safe_idx as i32;
            }

            if let Some(cur) = st.queue.get(st.current_index as usize) {
                sp.insert(cur.canonical_key());
            }
            st.position = 0.0;
            st.duration = 0.0;
            st.is_playing = true;
            st.play_nonce += 1;
        }
        self.record_current_to_recent();
        self.sync_integrations(true);
        self.persist_settings();
        self.persist_last_session();
        self.broadcast_state(None);
        self.broadcast_command("load_current", json!({ "autoplay": true }));
        self.prefetch_upcoming();
        self.boost_vibe_with_related_bg();
    }

    pub fn enqueue_tracks(&self, tracks: Vec<Track>, play_now: bool) {
        if tracks.is_empty() {
            return;
        }
        let mut should_load = false;
        {
            let mut st = self.state.lock().unwrap();
            let first_new_idx = st.queue.len();
            st.queue.extend(tracks);
            if play_now || st.current_index < 0 {
                st.current_index = first_new_idx as i32;
                st.position = 0.0;
                st.duration = 0.0;
                st.is_playing = true;
                st.play_nonce += 1;
                *self.marked_current_played.lock().unwrap() = false;
                should_load = true;
            }
        }
        self.persist_last_session();
        if should_load {
            self.record_current_to_recent();
            self.sync_integrations(true);
        }
        self.broadcast_state(None);
        if should_load {
            self.broadcast_command("load_current", json!({ "autoplay": true }));
        }
    }

    pub fn maybe_extend_my_wave(self: &Arc<Self>, resume_if_at_end: bool) {
        let (is_my_wave, is_track_wave, fallback_seed) = {
            let st = self.state.lock().unwrap();
            let my_w = st.queue_context_title == "🌊 Моя волна"
                || st.queue_context_title.starts_with("🎧 ИИ-Диджей");
            let tr_w = st.queue_context_title.starts_with("🌊 Волна: ");
            if (!my_w && !tr_w) || st.queue.is_empty() {
                (false, false, None)
            } else {
                let cur = st.current_index.max(0) as usize;
                let remaining = st.queue.len().saturating_sub(cur + 1);
                if remaining > 5 {
                    (false, false, None)
                } else {
                    let seed = st
                        .queue
                        .iter()
                        .rev()
                        .take(5)
                        .find(|t| t.source == "soundcloud" && t.sc_id.is_some())
                        .cloned();
                    (my_w, tr_w, seed)
                }
            }
        };
        if !is_my_wave && !is_track_wave {
            return;
        }
        if self.wave_extending.swap(true, Ordering::SeqCst) {
            return;
        }
        let ctx = self.clone();
        tauri::async_runtime::spawn(async move {
            let fetched: Result<Vec<Track>, String> = if is_my_wave {
                let (w_mode, w_mood) = {
                    let st = ctx.state.lock().unwrap();
                    (st.wave_mode.clone(), st.wave_mood.clone())
                };
                let dj = ctx.dj_profile.lock().unwrap().clone();
                ctx.sc
                    .generate_my_wave(&w_mode, &w_mood, Some(&dj), Some(&ctx.shuffle))
                    .await
                    .map(|(t, _)| t)
            } else {
                let seed = fallback_seed
                    .or_else(|| ctx.wave_seed_track.lock().unwrap().clone());
                match seed {
                    Some(s) => ctx.sc.generate_track_wave(&s, false).await,
                    None => Err("no seed".to_string()),
                }
            };
            ctx.wave_extending.store(false, Ordering::SeqCst);
            let Ok(new_tracks) = fetched else {
                return;
            };
            if new_tracks.is_empty() {
                return;
            }
            let mut should_resume_load = false;
            {
                let mut st = ctx.state.lock().unwrap();
                let still_wave = st.queue_context_title == "🌊 Моя волна"
                    || st.queue_context_title.starts_with("🌊 Волна: ");
                if !still_wave {
                    return;
                }
                let existing_ids: HashSet<String> =
                    st.queue.iter().filter_map(|t| t.sc_id.clone()).collect();
                let mut appended = 0usize;
                for t in new_tracks {
                    if let Some(ref tid) = t.sc_id {
                        if !existing_ids.contains(tid) {
                            st.queue.push(t);
                            appended += 1;
                        }
                    }
                }
                if appended == 0 {
                    return;
                }
                if st.queue.len() > 220 && st.current_index > 80 {
                    let drop_n = (st.current_index - 40) as usize;
                    st.queue.drain(0..drop_n);
                    st.current_index -= drop_n as i32;
                }
                if resume_if_at_end && !st.is_playing {
                    let next_i = st.current_index + 1;
                    if (next_i as usize) < st.queue.len() {
                        st.current_index = next_i;
                        st.position = 0.0;
                        st.duration = 0.0;
                        st.is_playing = true;
                        st.play_nonce += 1;
                        *ctx.marked_current_played.lock().unwrap() = false;
                        should_resume_load = true;
                    }
                }
            }
            ctx.persist_last_session();
            ctx.broadcast_state(Some(json!({ "kind": "wave_extended" })));
            if should_resume_load {
                ctx.broadcast_command("load_current", json!({ "autoplay": true }));
            }
        });
    }

    pub fn handle_control(self: &Arc<Self>, msg: &Value) {
        let action = msg.get("action").and_then(|v| v.as_str()).unwrap_or("");
        match action {
            "play" => {
                let mut need_load = false;
                {
                    let mut st = self.state.lock().unwrap();
                    if st.queue.is_empty() {
                        return;
                    }
                    if st.current_index < 0 {
                        st.current_index = 0;
                        st.play_nonce += 1;
                        need_load = true;
                    }
                    st.is_playing = true;
                }
                self.broadcast_state(None);
                self.sync_integrations(need_load);
                if need_load {
                    self.broadcast_command("load_current", json!({ "autoplay": true }));
                } else {
                    self.broadcast_command("play", json!({}));
                }
            }
            "pause" => {
                self.state.lock().unwrap().is_playing = false;
                self.broadcast_state(None);
                self.sync_integrations(false);
                self.broadcast_command("pause", json!({}));
            }
            "toggle" => {
                let is_playing = self.state.lock().unwrap().is_playing;
                self.handle_control(&json!({ "action": if is_playing { "pause" } else { "play" } }));
            }
            "next" => {
                let from_ended = msg.get("fromEnded").and_then(|v| v.as_bool()).unwrap_or(false);
                let mut stopped = false;
                let mut cycle_done = false;
                {
                    let mut st = self.state.lock().unwrap();
                    if st.queue.is_empty() {
                        return;
                    }
                    let prev_pos = st.position;
                    let skipped_track = if !from_ended && prev_pos >= 0.5 && prev_pos <= 7.0 && st.current_index >= 0 {
                        st.queue.get(st.current_index as usize).cloned()
                    } else {
                        None
                    };
                    let next_i = st.current_index + 1;
                    if (next_i as usize) < st.queue.len() {
                        st.current_index = next_i;
                        st.position = 0.0;
                        st.duration = 0.0;
                        st.is_playing = true;
                        st.play_nonce += 1;
                        *self.marked_current_played.lock().unwrap() = false;
                        if let Some(cur) = st.queue.get(next_i as usize).cloned() {
                            self.session_played.lock().unwrap().insert(cur.canonical_key());
                            // Quick-skip adaptation in Vibe Shuffle: steer upcoming queue away from skipped vibe
                            if st.shuffle
                                && st.vibe_shuffle
                                && skipped_track.is_some()
                                && st.queue_context_title != "🌊 Моя волна"
                                && !st.queue_context_title.starts_with("🌊 Волна: ")
                                && (next_i as usize) + 2 < st.queue.len()
                            {
                                let ni = next_i as usize;
                                let recent_artists: Vec<String> = st.queue[..=ni]
                                    .iter()
                                    .rev()
                                    .take(4)
                                    .map(|t| t.artist.clone())
                                    .collect();
                                let upcoming = st.queue[(ni + 1)..].to_vec();
                                let reordered = self.shuffle.build_vibe_chain(
                                    &cur,
                                    &upcoming,
                                    &recent_artists,
                                    None,
                                    skipped_track.as_ref(),
                                );
                                let mut new_q = st.queue[..=ni].to_vec();
                                new_q.extend(reordered);
                                st.queue = new_q;
                            }
                        }
                    } else if st.repeat == "all"
                        && st.queue_context_title != "🌊 Моя волна"
                        && !st.queue_context_title.starts_with("🌊 Волна: ")
                    {
                        if st.shuffle {
                            if st.vibe_shuffle {
                                let last_t = st.queue.last().cloned();
                                st.queue = self.shuffle.vibe_shuffle_collection(&st.queue, last_t.as_ref(), None);
                            } else {
                                st.queue = SmartShuffleManager::fisher_yates(&st.queue);
                            }
                        }
                        st.current_index = 0;
                        st.position = 0.0;
                        st.duration = 0.0;
                        st.is_playing = true;
                        st.play_nonce += 1;
                        *self.marked_current_played.lock().unwrap() = false;
                    } else {
                        st.is_playing = false;
                        stopped = true;
                        cycle_done = st.shuffle
                            && st.queue_context_title != "🌊 Моя волна"
                            && !st.queue_context_title.starts_with("🌊 Волна: ");
                    }
                }
                if !stopped {
                    self.record_current_to_recent();
                    self.sync_integrations(true);
                } else {
                    self.sync_integrations(false);
                }
                self.broadcast_state(if cycle_done {
                    Some(json!({ "kind": "queue_cycle_complete" }))
                } else {
                    None
                });
                if stopped {
                    self.broadcast_command("pause", json!({}));
                } else {
                    self.persist_last_session();
                    self.broadcast_command("load_current", json!({ "autoplay": true }));
                    self.prefetch_upcoming();
                    self.boost_vibe_with_related_bg();
                }
                // Infinite My Wave: automatically prefetch & append fresh tracks when <= 5 left
                self.maybe_extend_my_wave(stopped);
            }
            "prev" => {
                let mut seek_zero = false;
                {
                    let mut st = self.state.lock().unwrap();
                    if st.queue.is_empty() {
                        return;
                    }
                    let from_media = msg.get("fromMediaKey").and_then(|v| v.as_bool()).unwrap_or(false);
                    if !from_media && st.position > 4.0 {
                        st.position = 0.0;
                        seek_zero = true;
                    } else if st.current_index > 0 {
                        st.current_index -= 1;
                        st.position = 0.0;
                        st.duration = 0.0;
                        st.is_playing = true;
                        st.play_nonce += 1;
                        *self.marked_current_played.lock().unwrap() = false;
                    } else {
                        st.position = 0.0;
                        seek_zero = true;
                    }
                }
                if seek_zero {
                    self.broadcast_command("seek", json!({ "position": 0.0 }));
                } else {
                    self.record_current_to_recent();
                    self.sync_integrations(true);
                    self.persist_last_session();
                    self.broadcast_state(None);
                    self.broadcast_command("load_current", json!({ "autoplay": true }));
                }
            }
            "seek" => {
                if let Some(pos) = msg.get("position").and_then(|v| v.as_f64()) {
                    let safe = pos.max(0.0);
                    self.state.lock().unwrap().position = safe;
                    *self.last_progress_sec.lock().unwrap() = safe;
                    self.broadcast_command("seek", json!({ "position": safe }));
                    self.sync_integrations(false);
                }
            }
            "volume" => {
                if let Some(vol) = msg.get("volume").and_then(|v| v.as_f64()) {
                    let v = vol.round().clamp(0.0, 100.0) as u8;
                    let (muted, eq) = {
                        let mut st = self.state.lock().unwrap();
                        st.volume = v;
                        if v > 0 {
                            st.muted = false;
                        }
                        (st.muted, st.eq.clone())
                    };
                    self.persist_settings();
                    self.broadcast_json(&json!({ "type": "meta", "volume": v, "muted": muted, "eq": eq }));
                    self.broadcast_command("volume", json!({ "volume": v, "muted": muted }));
                }
            }
            "mute" => {
                let (v, muted, eq) = {
                    let mut st = self.state.lock().unwrap();
                    st.muted = !st.muted;
                    (st.volume, st.muted, st.eq.clone())
                };
                self.persist_settings();
                self.broadcast_json(&json!({ "type": "meta", "volume": v, "muted": muted, "eq": eq }));
                self.broadcast_command("volume", json!({ "volume": v, "muted": muted }));
            }
            "shuffle" => {
                let new_val = {
                    let mut st = self.state.lock().unwrap();
                    st.shuffle = !st.shuffle;
                    st.shuffle
                };
                self.apply_shuffle_to_current_queue(new_val);
                self.persist_settings();
                self.broadcast_state(None);
                if new_val {
                    self.prefetch_upcoming();
                    self.boost_vibe_with_related_bg();
                }
            }
            "repeat" => {
                {
                    let mut st = self.state.lock().unwrap();
                    st.repeat = match st.repeat.as_str() {
                        "off" => "all".to_string(),
                        "all" => "one".to_string(),
                        _ => "off".to_string(),
                    };
                }
                self.persist_settings();
                self.broadcast_state(None);
            }
            "eq" => {
                let (v, muted, eq) = {
                    let mut st = self.state.lock().unwrap();
                    if let Some(en) = msg.get("enabled").and_then(|x| x.as_bool()) {
                        st.eq.enabled = en;
                    }
                    if let Some(pr) = msg.get("preset").and_then(|x| x.as_str()) {
                        st.eq.preset = pr.to_string();
                        if msg.get("bands").is_none() {
                            st.eq.bands = match pr {
                                "flat" | "auto" => vec![0.0; 10],
                                "bass" => vec![7.0, 6.0, 4.0, 1.0, 0.0, 0.0, 1.0, 2.0, 3.0, 2.0],
                                "phonk" => vec![8.0, 7.0, 3.0, -2.0, -1.0, 1.0, 3.0, 4.0, 3.0, 2.0],
                                "hiphop" => vec![6.0, 5.0, 2.0, 0.0, -1.0, 1.0, 2.0, 3.0, 2.0, 1.0],
                                "electronic" => vec![6.0, 5.0, 2.0, -1.0, -2.0, 0.0, 2.0, 4.0, 5.0, 4.0],
                                "rock" => vec![4.0, 3.0, 1.0, -1.0, -2.0, 1.0, 3.0, 4.0, 4.0, 3.0],
                                "vocal" => vec![-1.0, 0.0, 1.0, 2.0, 3.0, 4.0, 4.0, 3.0, 2.0, 1.0],
                                "chill" => vec![3.0, 3.0, 2.0, 1.0, 0.0, -1.0, -2.0, -2.0, -3.0, -3.0],
                                "club" => vec![6.0, 5.0, 3.0, 0.0, -1.0, 1.0, 2.0, 4.0, 5.0, 5.0],
                                _ => st.eq.bands.clone(),
                            };
                        }
                    }
                    if let Some(arr) = msg.get("bands").and_then(|x| x.as_array()) {
                        if arr.len() == 10 {
                            st.eq.bands = arr
                                .iter()
                                .map(|x| x.as_f64().unwrap_or(0.0).clamp(-12.0, 12.0))
                                .collect();
                        }
                    }
                    (st.volume, st.muted, st.eq.clone())
                };
                self.persist_eq();
                self.broadcast_json(&json!({ "type": "meta", "volume": v, "muted": muted, "eq": eq }));
                self.broadcast_command("eq", json!({ "eq": eq }));
            }
            "playIndex" => {
                if let Some(idx) = msg.get("index").and_then(|v| v.as_u64()) {
                    let i = idx as usize;
                    let valid = {
                        let mut st = self.state.lock().unwrap();
                        if i < st.queue.len() {
                            let cur = st.queue[i].clone();
                            let mut sp = self.session_played.lock().unwrap();
                            sp.insert(cur.canonical_key());
                            st.position = 0.0;
                            st.duration = 0.0;
                            st.is_playing = true;
                            st.play_nonce += 1;
                            *self.marked_current_played.lock().unwrap() = false;

                            let is_wave = st.queue_context_title == "🌊 Моя волна"
                                || st.queue_context_title.starts_with("🌊 Волна: ");

                            if st.shuffle && !is_wave && st.queue.len() > 2 {
                                // Keep only tracks actually played in this session before `cur` (so Back still works),
                                // and put ALL unplayed tracks from both before AND after `i` into the shuffled pool!
                                let mut played_before: Vec<Track> = Vec::new();
                                let mut unplayed_pool: Vec<Track> = Vec::new();
                                for (pos, t) in st.queue.iter().enumerate() {
                                    if pos == i {
                                        continue;
                                    }
                                    if pos < i && sp.contains(&t.canonical_key()) {
                                        played_before.push(t.clone());
                                    } else {
                                        unplayed_pool.push(t.clone());
                                    }
                                }
                                let recent_artists: Vec<String> = played_before
                                    .iter()
                                    .rev()
                                    .take(4)
                                    .map(|t| t.artist.clone())
                                    .collect();
                                let ordered_rest = if st.vibe_shuffle {
                                    self.shuffle.build_vibe_chain(
                                        &cur,
                                        &unplayed_pool,
                                        &recent_artists,
                                        None,
                                        None,
                                    )
                                } else if unplayed_pool.len() > st.queue.len().saturating_sub(i + 1) {
                                    // Earlier unplayed tracks were pulled in — shuffle the full unplayed pool
                                    SmartShuffleManager::fisher_yates(&unplayed_pool)
                                } else {
                                    unplayed_pool
                                };
                                let new_idx = played_before.len();
                                let mut new_q = played_before;
                                new_q.push(cur);
                                new_q.extend(ordered_rest);
                                st.queue = new_q;
                                st.current_index = new_idx as i32;
                            } else {
                                st.current_index = i as i32;
                            }
                            true
                        } else {
                            false
                        }
                    };
                    if valid {
                        self.record_current_to_recent();
                        self.sync_integrations(true);
                        self.persist_last_session();
                        self.broadcast_state(None);
                        self.broadcast_command("load_current", json!({ "autoplay": true }));
                        self.prefetch_upcoming();
                        self.boost_vibe_with_related_bg();
                        self.maybe_extend_my_wave(false);
                    }
                }
            }
            "addTrack" => {
                if let Some(tv) = msg.get("track") {
                    if let Ok(track) = serde_json::from_value::<Track>(tv.clone()) {
                        let play_now = msg.get("playNow").and_then(|v| v.as_bool()).unwrap_or(false);
                        self.enqueue_tracks(vec![track], play_now);
                    }
                }
            }
            "playNext" => {
                if let Some(tv) = msg.get("track") {
                    if let Ok(track) = serde_json::from_value::<Track>(tv.clone()) {
                        let mut should_load = false;
                        {
                            let mut st = self.state.lock().unwrap();
                            if st.queue.is_empty() || st.current_index < 0 {
                                st.queue.push(track);
                                st.current_index = 0;
                                st.position = 0.0;
                                st.duration = 0.0;
                                st.is_playing = true;
                                st.play_nonce += 1;
                                *self.marked_current_played.lock().unwrap() = false;
                                should_load = true;
                            } else {
                                let insert_at = ((st.current_index as usize) + 1).min(st.queue.len());
                                st.queue.insert(insert_at, track);
                            }
                        }
                        self.persist_last_session();
                        if should_load {
                            self.record_current_to_recent();
                        }
                        self.broadcast_state(None);
                        if should_load {
                            self.broadcast_command("load_current", json!({ "autoplay": true }));
                        }
                        self.prefetch_upcoming();
                    }
                }
            }
            "removeTrack" => {
                if let Some(idx) = msg.get("index").and_then(|v| v.as_u64()) {
                    let i = idx as usize;
                    let mut cmd_to_send: Option<&str> = None;
                    let mut autoplay = false;
                    {
                        let mut st = self.state.lock().unwrap();
                        if i < st.queue.len() {
                            let rem_cur = (i as i32) == st.current_index;
                            let removed = st.queue.remove(i);
                            {
                                let mut orig = self.original_queue_order.lock().unwrap();
                                orig.retain(|t| t.uid != removed.uid);
                            }
                            if st.queue.is_empty() {
                                st.current_index = -1;
                                st.is_playing = false;
                                st.position = 0.0;
                                st.duration = 0.0;
                                cmd_to_send = Some("stop");
                            } else if (i as i32) < st.current_index {
                                st.current_index -= 1;
                            } else if rem_cur {
                                if (st.current_index as usize) >= st.queue.len() {
                                    st.current_index = 0;
                                }
                                st.position = 0.0;
                                st.play_nonce += 1;
                                *self.marked_current_played.lock().unwrap() = false;
                                autoplay = st.is_playing;
                                cmd_to_send = Some("load_current");
                            }
                        }
                    }
                    self.persist_last_session();
                    self.broadcast_state(None);
                    if let Some(c) = cmd_to_send {
                        self.broadcast_command(c, json!({ "autoplay": autoplay }));
                    }
                }
            }
            "clearQueue" => {
                {
                    let mut st = self.state.lock().unwrap();
                    st.queue.clear();
                    self.original_queue_order.lock().unwrap().clear();
                    st.queue_context_title.clear();
                    st.current_index = -1;
                    st.is_playing = false;
                    st.position = 0.0;
                    st.duration = 0.0;
                }
                self.persist_last_session();
                self.broadcast_command("stop", json!({}));
                self.broadcast_state(None);
            }
            _ => {}
        }
    }

    pub fn handle_track_ended(self: &Arc<Self>) {
        let repeat = self.state.lock().unwrap().repeat.clone();
        if repeat == "one" {
            {
                let mut st = self.state.lock().unwrap();
                st.position = 0.0;
                st.play_nonce += 1;
            }
            self.broadcast_command("load_current", json!({ "autoplay": true }));
            return;
        }
        // Mark current played if not already
        let cur_track = {
            let st = self.state.lock().unwrap();
            if st.current_index >= 0 {
                st.queue.get(st.current_index as usize).cloned()
            } else {
                None
            }
        };
        if let Some(t) = cur_track {
            let _ = self.shuffle.mark_played(&t);
        }
        self.handle_control(&json!({ "action": "next", "fromEnded": true }));
    }

    pub fn get_uploaded_library(&self) -> Vec<Track> {
        let mut tracks = Vec::new();
        let meta_path = self.uploads_dir.join("library.json");
        let meta: HashMap<String, Value> = fs::read_to_string(&meta_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();

        if let Ok(rd) = fs::read_dir(&self.uploads_dir) {
            for ent in rd.flatten() {
                let name = ent.file_name().to_string_lossy().to_string();
                let lower = name.to_lowercase();
                if ![".mp3", ".m4a", ".wav", ".flac", ".ogg", ".aac", ".opus", ".webm"]
                    .iter()
                    .any(|ext| lower.ends_with(ext))
                {
                    continue;
                }
                let m = meta.get(&name);
                let title = m
                    .and_then(|v| v.get("title"))
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| {
                        name.rsplit_once('.')
                            .map(|(a, _)| a)
                            .unwrap_or(&name)
                            .replace('_', " ")
                    });
                let artist = m
                    .and_then(|v| v.get("artist"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("С телефона / ПК")
                    .to_string();
                tracks.push(Track {
                    uid: format!("local-{}", name),
                    source: "local".to_string(),
                    sc_id: None,
                    filename: Some(name.clone()),
                    stream_url: Some(format!("/uploads/{}", urlencoding::encode(&name))),
                    title,
                    artist,
                    duration_ms: 0,
                    artwork: None,
                    permalink_url: String::new(),
                    genre: String::new(),
                    tag_list: String::new(),
                    playback_count: 0,
                    likes_count: 0,
                    liked: false,
                    reposted_by: None,
                    offline: true,
                    size_bytes: ent.metadata().ok().map(|md| md.len()),
                    downloaded_at: None,
                });
            }
        }
        tracks
    }
}

fn qr_svg_data_url(text: &str) -> String {
    if let Ok(code) = QrCode::new(text.as_bytes()) {
        let svg_str = code
            .render::<svg::Color>()
            .min_dimensions(220, 220)
            .dark_color(svg::Color("#0f172a"))
            .light_color(svg::Color("#ffffff"))
            .build();
        let b64 = base64::engine::general_purpose::STANDARD.encode(svg_str.as_bytes());
        return format!("data:image/svg+xml;base64,{}", b64);
    }
    String::new()
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn build_network_urls() -> Vec<Value> {
    let mut out = Vec::new();
    if let Ok(ifaces) = local_ip_address::list_afinet_netifas() {
        let mut seen = HashSet::new();
        for (name, ip) in ifaces {
            if !ip.is_ipv4() || ip.is_loopback() {
                continue;
            }
            let ip_str = ip.to_string();
            if ip_str.starts_with("169.254.") || !seen.insert(ip_str.clone()) {
                continue;
            }
            let lower = name.to_lowercase();
            if lower.contains("xray") || lower.contains("vethernet") || lower.contains("wsl") || lower.contains("docker") {
                continue;
            }
            let (label, prio) = if ip_str.starts_with("192.168.") || ip_str.starts_with("10.") {
                (format!("Wi-Fi / LAN ({})", name), 1)
            } else if lower.contains("tailscale") || ip_str.starts_with("100.") {
                ("Tailscale (удалённо)".to_string(), 2)
            } else {
                (name.clone(), 5)
            };
            let remote_url = format!("http://{}:{}/remote", ip_str, PORT);
            let mobile_url = format!("http://{}:{}/mobile", ip_str, PORT);
            let player_url = format!("http://{}:{}", ip_str, PORT);
            let qr = qr_svg_data_url(&remote_url);
            let mobile_qr = qr_svg_data_url(&mobile_url);
            out.push((
                prio,
                json!({
                    "name": name,
                    "label": label,
                    "ip": ip_str,
                    "remoteUrl": remote_url,
                    "mobileUrl": mobile_url,
                    "playerUrl": player_url,
                    "qrDataUrl": qr,
                    "mobileQrDataUrl": mobile_qr
                }),
            ));
        }
    }
    out.sort_by_key(|(p, _)| *p);
    out.into_iter().map(|(_, v)| v).collect()
}

#[cfg(any(target_os = "android", target_os = "ios"))]
fn build_network_urls() -> Vec<Value> {
    Vec::new()
}

async fn serve_file_with_range(path: PathBuf, headers: HeaderMap) -> Response {
    let Ok(mut file) = tokio::fs::File::open(&path).await else {
        return (StatusCode::NOT_FOUND, "Not found").into_response();
    };
    let Ok(meta) = file.metadata().await else {
        return (StatusCode::NOT_FOUND, "Not found").into_response();
    };
    let total = meta.len();
    let mime = mime_guess::from_path(&path)
        .first_or_octet_stream()
        .to_string();

    let (status, start, end) = if let Some(range_val) = headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        if let Some(spec) = range_val.strip_prefix("bytes=") {
            let parts: Vec<&str> = spec.split('-').collect();
            let s = parts.first().and_then(|x| x.parse::<u64>().ok()).unwrap_or(0);
            let e = parts
                .get(1)
                .and_then(|x| x.parse::<u64>().ok())
                .unwrap_or(total.saturating_sub(1))
                .min(total.saturating_sub(1));
            if s <= e && s < total {
                (StatusCode::PARTIAL_CONTENT, s, e)
            } else {
                return (StatusCode::RANGE_NOT_SATISFIABLE, "Invalid range").into_response();
            }
        } else {
            (StatusCode::OK, 0, total.saturating_sub(1))
        }
    } else {
        (StatusCode::OK, 0, total.saturating_sub(1))
    };

    let len = if total == 0 { 0 } else { end - start + 1 };
    if start > 0 && file.seek(SeekFrom::Start(start)).await.is_err() {
        return (StatusCode::INTERNAL_SERVER_ERROR, "Seek error").into_response();
    }

    // Stream in 64 KB chunks so even 50MB FLAC / offline files never spike RAM!
    let reader = file.take(len);
    let body_stream = stream::try_unfold(reader, |mut r| async move {
        let mut buf = vec![0u8; 65536];
        let n = r.read(&mut buf).await?;
        if n == 0 {
            Ok::<Option<(Bytes, tokio::io::Take<tokio::fs::File>)>, std::io::Error>(None)
        } else {
            buf.truncate(n);
            Ok(Some((Bytes::from(buf), r)))
        }
    });

    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, len);
    if status == StatusCode::PARTIAL_CONTENT {
        builder = builder.header(header::CONTENT_RANGE, format!("bytes {}-{}/{}", start, end, total));
    }
    builder.body(Body::from_stream(body_stream)).unwrap()
}

// ---------- WebSocket Handler ----------

async fn ws_handler(ws: WebSocketUpgrade, State(ctx): State<Arc<AppContext>>) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_ws_socket(socket, ctx))
}

async fn handle_ws_socket(socket: WebSocket, ctx: Arc<AppContext>) {
    let client_id = ctx.client_seq.fetch_add(1, Ordering::SeqCst);
    let (mut sender, mut receiver) = socket.split();
    let mut rx = ctx.ws_tx.subscribe();

    // Send initial state
    let init_snap = ctx.state.lock().unwrap().clone();
    if let Ok(s) = serde_json::to_string(&json!({ "type": "state", "state": init_snap })) {
        let _ = sender.send(Message::Text(s)).await;
    }

    let send_task = tokio::spawn(async move {
        while let Ok(msg) = rx.recv().await {
            if sender.send(Message::Text(msg)).await.is_err() {
                break;
            }
        }
    });

    while let Some(Ok(msg)) = receiver.next().await {
        let Message::Text(txt) = msg else { continue };
        let Ok(val) = serde_json::from_str::<Value>(&txt) else { continue };
        let mtype = val.get("type").and_then(|v| v.as_str()).unwrap_or("");

        match mtype {
            "register" => {
                let role = val.get("role").and_then(|v| v.as_str()).unwrap_or("remote").to_string();
                {
                    let mut cls = ctx.clients.lock().unwrap();
                    cls.insert(client_id, role.clone());
                    let mut st = ctx.state.lock().unwrap();
                    st.pc_connected = cls.values().any(|r| r == "pc");
                    st.remotes_count = cls.values().filter(|r| r.as_str() == "remote").count();
                    if role == "pc" {
                        if let Some(u) = val.get("audioUnlocked").and_then(|v| v.as_bool()) {
                            st.pc_audio_unlocked = u;
                        }
                    }
                }
                ctx.broadcast_state(None);
            }
            "pc_unlocked" => {
                let u = val.get("unlocked").and_then(|v| v.as_bool()).unwrap_or(true);
                ctx.state.lock().unwrap().pc_audio_unlocked = u;
                ctx.broadcast_state(None);
            }
            "pc_progress" => {
                let pos = val.get("position").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let dur = val.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let mut marked_key: Option<String> = None;
                let mut scrobble_target: Option<(String, String, u64)> = None;
                let (is_playing, cur_for_stats) = {
                    let mut st = ctx.state.lock().unwrap();
                    st.position = pos;
                    st.duration = dur;
                    let cur_opt = if st.current_index >= 0 {
                        st.queue.get(st.current_index as usize).cloned()
                    } else {
                        None
                    };
                    let mut mcp = ctx.marked_current_played.lock().unwrap();
                    if !*mcp && pos >= 12.0 {
                        if let Some(ref cur) = cur_opt {
                            *mcp = true;
                            marked_key = ctx.shuffle.mark_played(cur);
                        }
                    }
                    let mut scrob = ctx.scrobbled_current.lock().unwrap();
                    let scrobble_threshold = if dur > 20.0 {
                        (dur * 0.5).min(240.0).max(25.0)
                    } else {
                        30.0
                    };
                    if !*scrob && pos >= scrobble_threshold {
                        if let Some(ref cur) = cur_opt {
                            *scrob = true;
                            let d_sec = (cur.duration_ms / 1000).max(dur as u64);
                            scrobble_target = Some((cur.artist.clone(), cur.title.clone(), d_sec));
                        }
                    }
                    (st.is_playing, cur_opt)
                };
                if is_playing {
                    let delta = {
                        let mut prev = ctx.last_progress_sec.lock().unwrap();
                        let d = pos - *prev;
                        *prev = pos;
                        if d >= 0.8 && d <= 6.0 {
                            d.round() as u64
                        } else {
                            0
                        }
                    };
                    if delta > 0 {
                        ctx.stats.add_listen_seconds(delta, cur_for_stats.as_ref());
                    }
                }
                if let Some((art, tit, d_sec)) = scrobble_target {
                    let lfm = ctx.lastfm.clone();
                    tauri::async_runtime::spawn(async move {
                        lfm.scrobble(&art, &tit, d_sec).await;
                    });
                }
                ctx.maybe_persist_session_throttled();
                ctx.broadcast_json(&json!({
                    "type": "progress",
                    "position": pos,
                    "duration": dur,
                    "isPlaying": is_playing
                }));
                if let Some(tk) = marked_key {
                    ctx.broadcast_state(Some(json!({ "kind": "played_marked", "trackKey": tk })));
                }
            }
            "pc_viz" => {
                // Relay compact frequency bars ONLY if a widget client is connected (zero overhead otherwise!)
                let has_widget = ctx.clients.lock().unwrap().values().any(|r| r == "widget");
                if has_widget {
                    if let Some(bars) = val.get("bars") {
                        ctx.broadcast_json(&json!({ "type": "viz", "bars": bars }));
                    }
                }
            }
            "pc_vibe" => {
                if let Some(key) = val.get("key").and_then(|v| v.as_str()) {
                    let sub = val.get("sub").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
                    let low = val.get("low").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
                    let mid = val.get("mid").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
                    let high = val.get("high").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
                    let energy = val.get("energy").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
                    ctx.shuffle.record_audio_vibe(
                        key,
                        AudioVibeProfile { sub, low, mid, high, energy },
                    );
                }
            }
            "pc_ended" => {
                ctx.handle_track_ended();
            }
            "control" => {
                ctx.handle_control(&val);
            }
            _ => {}
        }
    }

    send_task.abort();
    {
        let mut cls = ctx.clients.lock().unwrap();
        cls.remove(&client_id);
        let mut st = ctx.state.lock().unwrap();
        st.pc_connected = cls.values().any(|r| r == "pc");
        st.remotes_count = cls.values().filter(|r| r.as_str() == "remote").count();
    }
    ctx.broadcast_state(None);
}

// ---------- REST Route Handlers ----------

async fn api_info(State(ctx): State<Arc<AppContext>>) -> Json<Value> {
    let bt_state = ctx.bt.get_state().await;
    let sc_user = ctx.state.lock().unwrap().sc_user.clone();
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let host = hostname::get()
        .ok()
        .and_then(|h| h.into_string().ok())
        .unwrap_or_else(|| "Windows-PC".to_string());
    #[cfg(any(target_os = "android", target_os = "ios"))]
    let host = "Mobile".to_string();
    Json(json!({
        "port": PORT,
        "hostname": host,
        "platform": std::env::consts::OS,
        "networks": build_network_urls(),
        "bluetooth": bt_state,
        "scUser": sc_user,
    }))
}

async fn api_state(State(ctx): State<Arc<AppContext>>) -> Json<PlayerState> {
    Json(ctx.state.lock().unwrap().clone())
}

#[derive(Deserialize)]
struct RefreshQuery {
    refresh: Option<String>,
}

async fn api_sc_me(
    State(ctx): State<Arc<AppContext>>,
    Query(q): Query<RefreshQuery>,
) -> Json<Value> {
    let force = q.refresh.as_deref() == Some("1");
    match ctx.sc.get_me(force).await {
        Ok(user) => {
            let changed = {
                let mut st = ctx.state.lock().unwrap();
                let prev = st.sc_user.as_ref().map(|u| u.id);
                let next = user.as_ref().map(|u| u.id);
                st.sc_user = user.clone();
                prev != next
            };
            if changed {
                ctx.broadcast_state(Some(json!({ "kind": "auth" })));
            }
            Json(json!({ "loggedIn": user.is_some(), "user": user }))
        }
        Err(e) => {
            let u = ctx.state.lock().unwrap().sc_user.clone();
            Json(json!({ "loggedIn": u.is_some(), "user": u, "error": e }))
        }
    }
}

async fn api_sc_login(
    State(ctx): State<Arc<AppContext>>,
    body: Option<Json<Value>>,
) -> Response {
    if let Some(Json(val)) = body {
        if let Some(tok) = val.get("oauthToken").and_then(|v| v.as_str()) {
            ctx.sc.save_auth(Some(tok.trim().to_string()), None);
            if let Ok(Some(user)) = ctx.sc.get_me(true).await {
                ctx.state.lock().unwrap().sc_user = Some(user.clone());
                ctx.broadcast_state(Some(json!({ "kind": "auth" })));
                return Json(json!({ "ok": true, "user": user })).into_response();
            }
            ctx.sc.save_auth(None, None);
            return (StatusCode::UNAUTHORIZED, Json(json!({ "ok": false, "error": "Токен недействителен" }))).into_response();
        }
    }

    // Non-blocking: open SoundCloud login window and return immediately so HTTP/UI never hangs!
    let _ = ctx.tauri_tx.send(TauriAction::OpenLogin);
    Json(json!({ "ok": true, "opened": true })).into_response()
}

async fn api_sc_login_check(State(ctx): State<Arc<AppContext>>) -> Response {
    let (tx, rx) = tokio::sync::oneshot::channel();
    if ctx.tauri_tx.send(TauriAction::CheckLogin(tx)).is_err() {
        return Json(json!({ "ok": false, "error": "Проверка входа доступна только в приложении ПК" })).into_response();
    }
    let ok = tokio::time::timeout(std::time::Duration::from_secs(6), rx)
        .await
        .ok()
        .and_then(|r| r.ok())
        .unwrap_or(false);
    if ok {
        let user = ctx.state.lock().unwrap().sc_user.clone();
        return Json(json!({ "ok": true, "user": user })).into_response();
    }
    Json(json!({
        "ok": false,
        "error": "Вход ещё не завершён — заверши вход в окне SoundCloud или вставь oauth_token из обычного браузера"
    }))
    .into_response()
}

async fn api_sc_logout(State(ctx): State<Arc<AppContext>>) -> Json<Value> {
    ctx.sc.save_auth(None, None);
    ctx.state.lock().unwrap().sc_user = None;
    let _ = ctx.tauri_tx.send(TauriAction::Logout);
    ctx.broadcast_state(Some(json!({ "kind": "auth" })));
    Json(json!({ "ok": true }))
}

async fn api_sc_likes(
    State(ctx): State<Arc<AppContext>>,
    Query(q): Query<RefreshQuery>,
) -> Response {
    let force = q.refresh.as_deref() == Some("1");
    match ctx.sc.get_my_likes(force).await {
        Ok(tracks) => {
            let stats = ctx.shuffle.get_stats(&tracks);
            let played = ctx.shuffle.get_played_keys();
            Json(json!({ "tracks": tracks, "stats": stats, "playedKeys": played })).into_response()
        }
        Err(e) => {
            let code = if e.contains("Войди") { StatusCode::UNAUTHORIZED } else { StatusCode::INTERNAL_SERVER_ERROR };
            (code, Json(json!({ "error": e }))).into_response()
        }
    }
}

async fn api_sc_playlists(State(ctx): State<Arc<AppContext>>) -> Response {
    match ctx.sc.get_my_playlists().await {
        Ok(playlists) => Json(json!({ "playlists": playlists })).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_sc_playlist_tracks(
    State(ctx): State<Arc<AppContext>>,
    Json(body): Json<Value>,
) -> Response {
    if let Some(arr) = body.get("rawTrackIds").and_then(|v| v.as_array()) {
        let ids: Vec<String> = arr
            .iter()
            .filter_map(|v| Some(v.to_string().trim_matches('"').to_string()))
            .take(100)
            .collect();
        if !ids.is_empty() {
            let tracks = ctx.sc.fetch_tracks_by_ids(&ids).await;
            return Json(json!({ "tracks": tracks })).into_response();
        }
    }
    let id = body.get("id").and_then(|v| v.as_str());
    let perm = body.get("permalinkUrl").and_then(|v| v.as_str());
    match ctx.sc.get_playlist_tracks(id, perm).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_sc_stream_feed(State(ctx): State<Arc<AppContext>>) -> Response {
    match ctx.sc.get_my_stream().await {
        Ok(tracks) => Json(json!({ "tracks": tracks, "playedKeys": ctx.shuffle.get_played_keys() })).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_sc_recs(State(ctx): State<Arc<AppContext>>) -> Json<Value> {
    let mut data = ctx.sc.get_recommendations().await;
    data["playedKeys"] = json!(ctx.shuffle.get_played_keys());
    Json(data)
}

async fn api_sc_my_wave(
    State(ctx): State<Arc<AppContext>>,
    body: Option<Json<Value>>,
) -> Response {
    let body_val = body.map(|Json(v)| v);
    let local_only = body_val
        .as_ref()
        .and_then(|v| v.get("localOnly"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let (default_mode, default_mood) = {
        let st = ctx.state.lock().unwrap();
        (st.wave_mode.clone(), st.wave_mood.clone())
    };
    let w_mode = body_val
        .as_ref()
        .and_then(|v| v.get("waveMode"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or(default_mode);
    let w_mood = body_val
        .as_ref()
        .and_then(|v| v.get("waveMood"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or(default_mood);

    let dj_profile = body_val
        .as_ref()
        .and_then(|v| v.get("djProfile"))
        .and_then(|p| serde_json::from_value::<DjMoodTarget>(p.clone()).ok())
        .unwrap_or_else(|| DjMoodTarget {
            mood: w_mood.clone(),
            ..Default::default()
        });
    let custom_title = body_val
        .as_ref()
        .and_then(|v| v.get("contextTitle"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| "🌊 Моя волна".to_string());

    if !local_only {
        *ctx.dj_profile.lock().unwrap() = dj_profile.clone();
    }

    match ctx
        .sc
        .generate_my_wave(&w_mode, &w_mood, Some(&dj_profile), Some(&ctx.shuffle))
        .await
    {
        Ok((tracks, seed_artists)) => {
            let cnt = tracks.len();
            if !local_only {
                *ctx.wave_seed_track.lock().unwrap() = None;
                ctx.replace_queue_and_play(
                    tracks.clone(),
                    0,
                    custom_title,
                    Some(true),
                    "all_no_repeat",
                );
            }
            Json(json!({
                "ok": true,
                "queued": cnt,
                "tracks": tracks,
                "seedArtists": seed_artists,
            }))
            .into_response()
        }
        Err(e) => {
            let code = if e.contains("Войди") {
                StatusCode::UNAUTHORIZED
            } else {
                StatusCode::INTERNAL_SERVER_ERROR
            };
            (code, Json(json!({ "ok": false, "error": e }))).into_response()
        }
    }
}

async fn api_sc_dj_tune(
    State(ctx): State<Arc<AppContext>>,
    Json(body): Json<Value>,
) -> Response {
    let (new_profile, w_mode, w_mood) = {
        let mut dj = ctx.dj_profile.lock().unwrap();
        let mut st = ctx.state.lock().unwrap();

        if let Some(m) = body.get("waveMood").and_then(|v| v.as_str()) {
            if ["all", "chill", "energy", "night", "rap", "rock"].contains(&m) {
                st.wave_mood = m.to_string();
                dj.mood = m.to_string();
            }
        }
        if let Some(m) = body.get("waveMode").and_then(|v| v.as_str()) {
            if m == "discovery" || m == "mix" {
                st.wave_mode = m.to_string();
            }
        }
        if let Some(de) = body.get("energyDelta").and_then(|v| v.as_f64()) {
            let base = dj.resolved_energy().unwrap_or(0.55);
            dj.target_energy = Some((base + de as f32).clamp(0.10, 0.95));
        }
        if let Some(dd) = body.get("darkDelta").and_then(|v| v.as_f64()) {
            let base = dj.resolved_dark().unwrap_or(0.50);
            dj.target_dark = Some((base + dd as f32).clamp(0.10, 0.95));
        }
        if let Some(ru) = body.get("preferRussian").and_then(|v| v.as_bool()) {
            dj.prefer_russian = Some(ru);
        }
        if let Some(hard) = body.get("preferHard").and_then(|v| v.as_bool()) {
            dj.prefer_hard = Some(hard);
        }
        (dj.clone(), st.wave_mode.clone(), st.wave_mood.clone())
    };
    ctx.persist_settings();

    // Immediately re-rank upcoming tracks in queue by updated DJ mood
    {
        let mut st = ctx.state.lock().unwrap();
        if st.current_index >= 0 {
            let cur_i = st.current_index as usize;
            if cur_i + 2 < st.queue.len() {
                let upcoming = st.queue[(cur_i + 1)..].to_vec();
                let reordered = ctx.shuffle.curate_dj_wave(upcoming, &new_profile, st.queue.len());
                let mut new_q = st.queue[..=cur_i].to_vec();
                new_q.extend(reordered);
                st.queue = new_q;
            }
        }
    }
    ctx.broadcast_state(None);

    // Also fetch fresh matching tracks in the background and inject them right after the current song
    let ctx_bg = ctx.clone();
    let profile_bg = new_profile.clone();
    tauri::async_runtime::spawn(async move {
        if let Ok((fresh, _)) = ctx_bg
            .sc
            .generate_my_wave(&w_mode, &w_mood, Some(&profile_bg), Some(&ctx_bg.shuffle))
            .await
        {
            if fresh.is_empty() {
                return;
            }
            {
                let mut st = ctx_bg.state.lock().unwrap();
                if st.current_index >= 0 {
                    let cur_i = st.current_index as usize;
                    let keep_prefix = st.queue[..=cur_i].to_vec();
                    let existing_keys: HashSet<String> =
                        keep_prefix.iter().map(|t| t.canonical_key()).collect();
                    let mut new_tail: Vec<Track> = fresh
                        .into_iter()
                        .filter(|t| !existing_keys.contains(&t.canonical_key()))
                        .collect();
                    if !new_tail.is_empty() {
                        let mut new_q = keep_prefix;
                        new_q.append(&mut new_tail);
                        st.queue = new_q;
                    }
                }
            }
            ctx_bg.persist_last_session();
            ctx_bg.broadcast_state(None);
            ctx_bg.prefetch_upcoming();
        }
    });

    Json(json!({ "ok": true, "djProfile": new_profile })).into_response()
}

async fn api_sc_track_wave(
    State(ctx): State<Arc<AppContext>>,
    Json(body): Json<Value>,
) -> Response {
    let Ok(track) = serde_json::from_value::<Track>(body.get("track").cloned().unwrap_or(Value::Null)) else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": "Не передан трек" }))).into_response();
    };
    let local_only = body.get("localOnly").and_then(|v| v.as_bool()).unwrap_or(false);
    let include_seed = body.get("includeSeed").and_then(|v| v.as_bool()).unwrap_or(true);
    match ctx.sc.generate_track_wave(&track, include_seed).await {
        Ok(tracks) => {
            let cnt = tracks.len();
            if !local_only {
                *ctx.wave_seed_track.lock().unwrap() = Some(track.clone());
                let title = format!("🌊 Волна: {}", track.title);
                ctx.replace_queue_and_play(tracks.clone(), 0, title, Some(true), "all_no_repeat");
            }
            Json(json!({
                "ok": true,
                "queued": cnt,
                "seedTitle": track.title,
                "tracks": tracks,
            }))
            .into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "ok": false, "error": e }))).into_response(),
    }
}

async fn api_sc_like(State(ctx): State<Arc<AppContext>>, Json(body): Json<Value>) -> Response {
    let Some(track_id) = body.get("trackId").map(|v| v.to_string().trim_matches('"').to_string()) else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "trackId required" }))).into_response();
    };
    let liked = body.get("liked").and_then(|v| v.as_bool()).unwrap_or(true);

    // If Official SoundCloud API (OAuth 2.1) is connected, toggle directly in 1 click!
    if ctx.sc.has_official_oauth() {
        return match ctx.sc.toggle_like(&track_id, liked).await {
            Ok(r) => {
                {
                    let mut st = ctx.state.lock().unwrap();
                    for t in &mut st.queue {
                        if t.sc_id.as_deref() == Some(track_id.as_str()) {
                            t.liked = liked;
                        }
                    }
                }
                ctx.broadcast_state(Some(json!({ "kind": "like_changed", "trackId": track_id, "liked": liked })));
                Json(r).into_response()
            }
            Err(e) => {
                let needs_oauth = e.starts_with("OAUTH_NOT_CONNECTED:") || e.starts_with("OAUTH_REAUTH_REQUIRED:");
                let clean = e
                    .trim_start_matches("OAUTH_NOT_CONNECTED:")
                    .trim_start_matches("OAUTH_REAUTH_REQUIRED:")
                    .trim()
                    .to_string();
                let status = if needs_oauth {
                    StatusCode::PRECONDITION_FAILED
                } else {
                    StatusCode::INTERNAL_SERVER_ERROR
                };
                (status, Json(json!({ "error": clean, "needsOAuth": needs_oauth }))).into_response()
            }
        };
    }

    // Without Artist Pro / Official Developer App: open the real SoundCloud track page
    // in a visible logged-in window so the user clicks ♥ directly on SoundCloud,
    // and auto-refresh likes in SoundBridge when the window closes!
    let mut permalink = body
        .get("permalinkUrl")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let mut title = body
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();

    if permalink.is_empty() || title.is_empty() {
        let st = ctx.state.lock().unwrap();
        if let Some(t) = st.queue.iter().find(|t| t.sc_id.as_deref() == Some(track_id.as_str())) {
            if permalink.is_empty() {
                permalink = t.permalink_url.clone();
            }
            if title.is_empty() {
                title = t.title.clone();
            }
        }
    }
    if permalink.is_empty() {
        if let Some(u) = ctx.sc.get_track_permalink(&track_id).await {
            permalink = u;
        }
    }

    let valid_sc = url::Url::parse(&permalink)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_lowercase()))
        .map(|h| h == "soundcloud.com" || h.ends_with(".soundcloud.com"))
        .unwrap_or(false);

    if !valid_sc {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Не удалось определить ссылку трека на SoundCloud" })),
        )
            .into_response();
    }

    let local_only = body.get("localOnly").and_then(|v| v.as_bool()).unwrap_or(false);
    if !local_only {
        let _ = ctx.tauri_tx.send(TauriAction::OpenSoundCloudTrack {
            url: permalink.clone(),
            title,
        });
    }
    Json(json!({ "ok": true, "openedWindow": true, "permalinkUrl": permalink })).into_response()
}

// ---------- Official SoundCloud OAuth 2.1 + PKCE APIs ----------

async fn api_sc_oauth_status(State(ctx): State<Arc<AppContext>>) -> Json<Value> {
    Json(ctx.sc.get_oauth_status())
}

async fn api_sc_oauth_config(
    State(ctx): State<Arc<AppContext>>,
    Json(body): Json<Value>,
) -> Response {
    let client_id = body
        .get("clientId")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let client_secret = body
        .get("clientSecret")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    match ctx.sc.save_oauth_app_config(client_id, client_secret) {
        Ok(st) => {
            ctx.broadcast_state(Some(json!({ "kind": "oauth_changed" })));
            Json(json!({ "ok": true, "status": st })).into_response()
        }
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": e }))).into_response(),
    }
}

async fn api_sc_oauth_start(State(ctx): State<Arc<AppContext>>) -> Response {
    match ctx.sc.start_oauth_authorize() {
        Ok(url) => {
            let _ = ctx.tauri_tx.send(TauriAction::OpenExternal(url.clone()));
            Json(json!({ "ok": true, "authorizeUrl": url })).into_response()
        }
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": e }))).into_response(),
    }
}

async fn api_sc_oauth_disconnect(State(ctx): State<Arc<AppContext>>) -> Json<Value> {
    let st = ctx.sc.disconnect_oauth();
    ctx.broadcast_state(Some(json!({ "kind": "oauth_changed" })));
    Json(json!({ "ok": true, "status": st }))
}

#[derive(Deserialize)]
struct OAuthCallbackQuery {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
    error_description: Option<String>,
}

fn esc_html_basic(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn oauth_callback_html(ok: bool, title: &str, message: &str) -> Response {
    let color = if ok { "#4ade80" } else { "#f87171" };
    let icon = if ok { "✓" } else { "✕" };
    let html = format!(
        r#"<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><title>SoundBridge — SoundCloud API</title>
<style>
body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#0e0e11;color:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;}}
.card{{max-width:440px;padding:28px 30px;border-radius:16px;background:#17171c;border:1px solid #2b2b34;text-align:center;box-shadow:0 20px 60px rgba(0,0,0,0.55);}}
.badge{{width:56px;height:56px;border-radius:50%;margin:0 auto 14px;display:grid;place-items:center;font-size:26px;font-weight:900;background:rgba(255,255,255,0.06);color:{color};border:2px solid {color};}}
h1{{margin:0 0 8px;font-size:20px;}}
p{{margin:0;font-size:14px;color:#a1a1aa;line-height:1.5;}}
.hint{{margin-top:16px;font-size:12px;color:#71717a;}}
</style></head><body><div class="card"><div class="badge">{icon}</div><h1>{title}</h1><p>{msg}</p><div class="hint">Эту вкладку можно закрыть и вернуться в SoundBridge.</div></div></body></html>"#,
        color = color,
        icon = icon,
        title = esc_html_basic(title),
        msg = esc_html_basic(message)
    );
    (
        if ok { StatusCode::OK } else { StatusCode::BAD_REQUEST },
        [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
        html,
    )
        .into_response()
}

async fn api_sc_oauth_callback(
    State(ctx): State<Arc<AppContext>>,
    Query(q): Query<OAuthCallbackQuery>,
) -> Response {
    if let Some(err) = q.error {
        let desc = q.error_description.unwrap_or(err);
        return oauth_callback_html(false, "Авторизация отменена", &desc);
    }
    let (Some(code), Some(state)) = (q.code, q.state) else {
        return oauth_callback_html(
            false,
            "Некорректный ответ SoundCloud",
            "Отсутствуют параметры code или state.",
        );
    };
    match ctx.sc.complete_oauth_callback(&code, &state).await {
        Ok(username) => {
            ctx.broadcast_state(Some(json!({ "kind": "oauth_changed", "connected": true, "username": username })));
            let _ = ctx.tauri_tx.send(TauriAction::FocusMain);
            oauth_callback_html(
                true,
                "Официальный API подключён!",
                &format!(
                    "Аккаунт {} подключён. Теперь лайки и снятие лайков в SoundBridge работают напрямую с оригинальным SoundCloud ♥",
                    username
                ),
            )
        }
        Err(e) => oauth_callback_html(false, "Ошибка подключения API", &e),
    }
}

#[derive(Deserialize)]
struct SearchQuery {
    q: Option<String>,
}

async fn api_sc_search(State(ctx): State<Arc<AppContext>>, Query(q): Query<SearchQuery>) -> Response {
    let query = q.q.unwrap_or_default().trim().to_string();
    if query.is_empty() {
        return Json(json!({ "tracks": [] })).into_response();
    }
    match ctx.sc.search_tracks(&query, 24).await {
        Ok(tracks) => Json(json!({ "tracks": tracks, "playedKeys": ctx.shuffle.get_played_keys() })).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

async fn api_sc_resolve(State(ctx): State<Arc<AppContext>>, Json(body): Json<Value>) -> Response {
    let Some(url) = body.get("url").and_then(|v| v.as_str()) else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "Вставьте ссылку SoundCloud" }))).into_response();
    };
    let play_now = body.get("playNow").and_then(|v| v.as_bool()).unwrap_or(true);
    let local_only = body.get("localOnly").and_then(|v| v.as_bool()).unwrap_or(false);
    match ctx.sc.resolve_url(url).await {
        Ok(resolved) => {
            let tracks: Vec<Track> = resolved
                .get("tracks")
                .and_then(|v| serde_json::from_value(v.clone()).ok())
                .unwrap_or_default();
            if tracks.is_empty() {
                return (StatusCode::NOT_FOUND, Json(json!({ "error": "Треки по этой ссылке не найдены" }))).into_response();
            }
            let cnt = tracks.len();
            if !local_only {
                ctx.enqueue_tracks(tracks.clone(), play_now);
            }
            Json(json!({
                "ok": true,
                "kind": resolved.get("kind"),
                "title": resolved.get("title"),
                "count": cnt,
                "tracks": tracks
            }))
            .into_response()
        }
        Err(e) => {
            let is_bad = e.starts_with("INVALID_SC_URL:");
            let msg = e.trim_start_matches("INVALID_SC_URL:").trim();
            (if is_bad { StatusCode::BAD_REQUEST } else { StatusCode::INTERNAL_SERVER_ERROR }, Json(json!({ "error": msg }))).into_response()
        }
    }
}

async fn api_sc_stream(State(ctx): State<Arc<AppContext>>, Path(id): Path<String>) -> Response {
    // Warm up the next 2 tracks in queue in the background while current track loads!
    ctx.prefetch_upcoming();
    if let Some(off) = ctx.offline.get_entry(&id) {
        return Json(json!({
            "offline": true,
            "drmOnly": false,
            "blocked": false,
            "protocol": "progressive",
            "mimeType": off.mime_type,
            "durationMs": off.duration_ms,
            "permalinkUrl": off.permalink_url,
            "proxiedUrl": format!("/api/offline/audio/{}", urlencoding::encode(&id))
        }))
        .into_response();
    }
    match ctx.sc.get_track_stream(&id).await {
        Ok(info) => {
            let proxied = info
                .url
                .as_ref()
                .map(|u| format!("/api/sc/proxy?url={}", urlencoding::encode(u)));
            let mut val = serde_json::to_value(&info).unwrap_or(json!({}));
            val["proxiedUrl"] = json!(proxied);
            Json(val).into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    }
}

#[derive(Deserialize)]
struct ProxyQuery {
    url: String,
}

async fn api_sc_proxy(
    State(ctx): State<Arc<AppContext>>,
    Query(q): Query<ProxyQuery>,
    headers: HeaderMap,
) -> Response {
    if !SoundCloudClient::is_allowed_proxy_url(&q.url) {
        return (StatusCode::FORBIDDEN, "Forbidden proxy URL").into_response();
    }
    // Instant RAM hit (< 1ms) for prefetched HLS manifests, init segments, and first audio segments!
    if headers.get(header::RANGE).is_none() {
        if let Some(cached) = ctx.sc.get_cached_proxy(&q.url) {
            return Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, cached.content_type)
                .header(header::CACHE_CONTROL, "no-cache")
                .body(Body::from(cached.body))
                .unwrap();
        }
    }
    let mut req = ctx.sc.http().get(&q.url).header(header::USER_AGENT, UA);
    if let Some(r) = headers.get(header::RANGE) {
        req = req.header(header::RANGE, r);
    }
    let Ok(upstream) = req.send().await else {
        return (StatusCode::BAD_GATEWAY, "Proxy upstream error").into_response();
    };
    let status = StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let ct = upstream
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();

    let is_m3u8 = ct.contains("mpegurl") || ct.contains("m3u8") || q.url.contains(".m3u8") || q.url.contains("/playlist");
    if is_m3u8 {
        let Ok(text) = upstream.text().await else {
            return (StatusCode::BAD_GATEWAY, "Proxy m3u8 read error").into_response();
        };
        if text.trim_start().starts_with("#EXTM3U") {
            let rewritten = SoundCloudClient::rewrite_m3u8(&text, &q.url);
            ctx.sc.put_cached_proxy(
                q.url.clone(),
                "application/vnd.apple.mpegurl".to_string(),
                bytes::Bytes::from(rewritten.clone()),
            );
            return Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, "application/vnd.apple.mpegurl")
                .header(header::CACHE_CONTROL, "no-cache")
                .body(Body::from(rewritten))
                .unwrap();
        }
        return Response::builder()
            .status(status)
            .header(header::CONTENT_TYPE, if ct.is_empty() { "application/octet-stream" } else { &ct })
            .body(Body::from(text))
            .unwrap();
    }

    let mut builder = Response::builder().status(status);
    if !ct.is_empty() {
        builder = builder.header(header::CONTENT_TYPE, ct);
    }
    for hname in [header::CONTENT_LENGTH, header::CONTENT_RANGE, header::ACCEPT_RANGES] {
        if let Some(v) = upstream.headers().get(&hname) {
            builder = builder.header(hname, v);
        }
    }
    let stream = upstream.bytes_stream();
    builder.body(Body::from_stream(stream)).unwrap()
}

// ---------- Shuffle APIs ----------

async fn api_shuffle_play_likes(State(ctx): State<Arc<AppContext>>, Json(body): Json<Value>) -> Response {
    let include_played = body.get("includePlayed").and_then(|v| v.as_bool()).unwrap_or(false);
    let likes = match ctx.sc.get_my_likes(false).await {
        Ok(l) => l,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response(),
    };
    if likes.is_empty() {
        return (StatusCode::NOT_FOUND, Json(json!({ "error": "В твоих любимых пока нет треков" }))).into_response();
    }
    let (vibe_on, cur_seed) = {
        let st = ctx.state.lock().unwrap();
        let seed = if st.current_index >= 0 {
            st.queue.get(st.current_index as usize).cloned()
        } else {
            None
        };
        (st.vibe_shuffle, seed)
    };
    if include_played {
        let shuffled = if vibe_on {
            ctx.shuffle.vibe_shuffle_collection(&likes, cur_seed.as_ref(), None)
        } else {
            SmartShuffleManager::fisher_yates(&likes)
        };
        let q = shuffled.len();
        let ctx_label = if vibe_on {
            "Все любимые (✨ Вайб-перемешка)"
        } else {
            "Все любимые (Умная перемешка)"
        };
        ctx.replace_queue_and_play(shuffled, 0, ctx_label.to_string(), Some(true), "all_no_repeat");
        return Json(json!({ "ok": true, "mode": "all", "queued": q, "total": likes.len(), "cycleReset": false })).into_response();
    }
    let (mut tracks, total, cycle_reset) = ctx.shuffle.build_smart_shuffle_queue(&likes);
    if vibe_on {
        tracks = ctx.shuffle.vibe_shuffle_collection(&tracks, cur_seed.as_ref(), None);
    }
    let q = tracks.len();
    let ctx_label = if vibe_on {
        "Новые любимые (✨ Вайб-перемешка)"
    } else {
        "Новые любимые (Умная перемешка)"
    };
    ctx.replace_queue_and_play(tracks, 0, ctx_label.to_string(), Some(true), "unplayed_only");
    Json(json!({ "ok": true, "mode": "unplayed", "queued": q, "total": total, "cycleReset": cycle_reset })).into_response()
}

async fn api_shuffle_play_collection(State(ctx): State<Arc<AppContext>>, Json(body): Json<Value>) -> Response {
    let tracks: Vec<Track> = body
        .get("tracks")
        .and_then(|v| serde_json::from_value(v.clone()).ok())
        .unwrap_or_default();
    if tracks.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "Список треков пуст" }))).into_response();
    }
    let start_index = body.get("startIndex").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
    let title = body.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let smart_shuffle = body.get("smartShuffle").and_then(|v| v.as_bool()).unwrap_or(false);
    let include_played = body.get("includePlayed").and_then(|v| v.as_bool()).unwrap_or(true);
    let force_order = body.get("forceOrder").and_then(|v| v.as_bool()).unwrap_or(false);

    if smart_shuffle {
        let (vibe_on, cur_seed) = {
            let st = ctx.state.lock().unwrap();
            let seed = if st.current_index >= 0 {
                st.queue.get(st.current_index as usize).cloned()
            } else {
                None
            };
            (st.vibe_shuffle, seed)
        };
        if include_played {
            let shuffled = if vibe_on {
                ctx.shuffle.vibe_shuffle_collection(&tracks, cur_seed.as_ref(), None)
            } else {
                SmartShuffleManager::fisher_yates(&tracks)
            };
            let q = shuffled.len();
            ctx.replace_queue_and_play(shuffled, 0, if title.is_empty() { "Умная перемешка всех".to_string() } else { title }, Some(true), "all_no_repeat");
            return Json(json!({ "ok": true, "queued": q, "total": tracks.len() })).into_response();
        }
        let (mut built, total, cycle_reset) = ctx.shuffle.build_smart_shuffle_queue(&tracks);
        if vibe_on {
            built = ctx.shuffle.vibe_shuffle_collection(&built, cur_seed.as_ref(), None);
        }
        let q = built.len();
        ctx.replace_queue_and_play(built, 0, if title.is_empty() { "Умная перемешка новых".to_string() } else { title }, Some(true), "unplayed_only");
        return Json(json!({ "ok": true, "queued": q, "total": total, "cycleReset": cycle_reset })).into_response();
    }

    let mode = if force_order { Some(false) } else { None };
    let q = tracks.len();
    ctx.replace_queue_and_play(tracks, start_index, title, mode, "all_no_repeat");
    Json(json!({ "ok": true, "queued": q })).into_response()
}

async fn api_shuffle_history(State(ctx): State<Arc<AppContext>>) -> Json<Value> {
    Json(json!({ "playedKeys": ctx.shuffle.get_played_keys() }))
}

async fn api_shuffle_reset(State(ctx): State<Arc<AppContext>>) -> Json<Value> {
    ctx.shuffle.reset_all();
    ctx.broadcast_state(Some(json!({ "kind": "history_reset" })));
    Json(json!({ "ok": true }))
}

async fn api_history_recent(State(ctx): State<Arc<AppContext>>) -> Json<Value> {
    let entries = ctx.shuffle.get_recent_history();
    Json(json!({
        "ok": true,
        "maxItems": MAX_RECENT_HISTORY,
        "entries": entries
    }))
}

async fn api_history_clear(State(ctx): State<Arc<AppContext>>) -> Json<Value> {
    ctx.shuffle.clear_recent_history();
    ctx.broadcast_state(Some(json!({ "kind": "recent_history_cleared" })));
    Json(json!({ "ok": true }))
}

// ---------- Offline APIs ----------

async fn api_offline_list(State(ctx): State<Arc<AppContext>>) -> Json<Value> {
    let (tracks, total_bytes, ids) = ctx.offline.list_tracks();
    ctx.state.lock().unwrap().offline_count = ids.len();
    Json(json!({ "tracks": tracks, "totalBytes": total_bytes, "ids": ids }))
}

async fn api_offline_download(State(ctx): State<Arc<AppContext>>, Json(body): Json<Value>) -> Response {
    let Ok(track) = serde_json::from_value::<Track>(body.get("track").cloned().unwrap_or(Value::Null)) else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": "Не передан трек" }))).into_response();
    };
    match ctx.offline.download_track(&ctx.sc, &track).await {
        Ok(entry) => {
            let (_, total_bytes, ids) = ctx.offline.list_tracks();
            ctx.state.lock().unwrap().offline_count = ids.len();
            ctx.broadcast_state(Some(json!({ "kind": "offline_changed", "scId": entry.sc_id })));
            Json(json!({ "ok": true, "entry": entry, "totalCount": ids.len(), "totalBytes": total_bytes })).into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "ok": false, "error": e }))).into_response(),
    }
}

async fn api_offline_delete(State(ctx): State<Arc<AppContext>>, Path(id): Path<String>) -> Json<Value> {
    let ok = ctx.offline.remove_track(&id);
    let (_, total_bytes, ids) = ctx.offline.list_tracks();
    ctx.state.lock().unwrap().offline_count = ids.len();
    ctx.broadcast_state(Some(json!({ "kind": "offline_changed", "scId": id })));
    Json(json!({ "ok": ok, "totalCount": ids.len(), "totalBytes": total_bytes }))
}

async fn api_offline_audio(
    State(ctx): State<Arc<AppContext>>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Response {
    let Some(p) = ctx.offline.get_audio_path(&id) else {
        return (StatusCode::NOT_FOUND, "Not found").into_response();
    };
    serve_file_with_range(p, headers).await
}

async fn api_offline_artwork(
    State(ctx): State<Arc<AppContext>>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Response {
    let Some(p) = ctx.offline.get_artwork_path(&id) else {
        return (StatusCode::NOT_FOUND, "Not found").into_response();
    };
    serve_file_with_range(p, headers).await
}

// ---------- Settings, Widget, External Links ----------

fn sanitize_hex_color(raw: &str) -> String {
    let t = raw.trim();
    if t.len() == 7 && t.starts_with('#') && t[1..].chars().all(|c| c.is_ascii_hexdigit()) {
        return t.to_lowercase();
    }
    "#ff5500".to_string()
}

async fn api_settings_sink(State(ctx): State<Arc<AppContext>>, Json(body): Json<Value>) -> Json<Value> {
    let sink_id = body.get("sinkId").and_then(|v| v.as_str()).unwrap_or("").to_string();
    ctx.state.lock().unwrap().sink_id = sink_id.clone();
    ctx.persist_settings();
    Json(json!({ "ok": true, "sinkId": sink_id }))
}

async fn api_settings_theme(State(ctx): State<Arc<AppContext>>, Json(body): Json<Value>) -> Json<Value> {
    let raw = body.get("accentColor").and_then(|v| v.as_str()).unwrap_or("#ff5500");
    let color = sanitize_hex_color(raw);
    ctx.state.lock().unwrap().accent_color = color.clone();
    ctx.persist_settings();
    ctx.broadcast_state(Some(json!({ "kind": "theme_changed", "accentColor": color })));
    Json(json!({ "ok": true, "accentColor": color }))
}

#[cfg(windows)]
fn apply_windows_autostart(enabled: bool, minimized: bool) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
    if enabled {
        let exe = std::env::current_exe()
            .map_err(|e| e.to_string())?
            .to_string_lossy()
            .to_string();
        let val = if minimized {
            format!("\"{}\" --minimized", exe)
        } else {
            format!("\"{}\"", exe)
        };
        let status = std::process::Command::new("reg.exe")
            .args(["add", key, "/v", "SoundBridge", "/t", "REG_SZ", "/d", &val, "/f"])
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .map_err(|e| e.to_string())?;
        if !status.success() {
            return Err("Не удалось записать автозапуск в реестр Windows".to_string());
        }
    } else {
        let _ = std::process::Command::new("reg.exe")
            .args(["delete", key, "/v", "SoundBridge", "/f"])
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }
    Ok(())
}

#[cfg(not(windows))]
fn apply_windows_autostart(_enabled: bool, _minimized: bool) -> Result<(), String> {
    Ok(())
}

async fn api_settings_preferences(
    State(ctx): State<Arc<AppContext>>,
    Json(body): Json<Value>,
) -> Response {
    let mut autostart_changed = false;
    let mut topmost_changed: Option<bool> = None;
    let mut glass_changed: Option<bool> = None;
    let mut discord_changed = false;
    let (auto_start_val, start_min_val, should_resort_vibe, discord_now_on) = {
        let mut st = ctx.state.lock().unwrap();
        if let Some(v) = body.get("autoStart").and_then(|x| x.as_bool()) {
            st.auto_start = v;
            autostart_changed = true;
        }
        if let Some(v) = body.get("startMinimized").and_then(|x| x.as_bool()) {
            st.start_minimized = v;
            autostart_changed = true;
        }
        if let Some(v) = body.get("closeToTray").and_then(|x| x.as_bool()) {
            st.close_to_tray = v;
        }
        if let Some(v) = body.get("widgetOpacity").and_then(|x| x.as_u64()) {
            st.widget_opacity = (v as u8).clamp(40, 100);
        }
        if let Some(v) = body.get("widgetAlwaysOnTop").and_then(|x| x.as_bool()) {
            st.widget_always_on_top = v;
            topmost_changed = Some(v);
        }
        if let Some(v) = body.get("widgetClickThrough").and_then(|x| x.as_bool()) {
            st.widget_click_through = v;
        }
        if let Some(v) = body.get("adaptiveTheme").and_then(|x| x.as_bool()) {
            st.adaptive_theme = v;
        }
        if let Some(v) = body.get("winGlass").and_then(|x| x.as_bool()) {
            st.win_glass = v;
            glass_changed = Some(v);
        }
        if let Some(v) = body.get("language").and_then(|x| x.as_str()) {
            if ["auto", "ru", "en"].contains(&v) {
                st.language = v.to_string();
            }
        }
        if let Some(v) = body.get("discordRpc").and_then(|x| x.as_bool()) {
            st.discord_rpc = v;
            discord_changed = true;
        }
        if let Some(v) = body.get("discordClientId").and_then(|x| x.as_str()) {
            st.discord_client_id = v.trim().chars().filter(|c| c.is_ascii_digit()).take(24).collect();
            discord_changed = true;
        }
        if let Some(v) = body.get("crossfadeSec").and_then(|x| x.as_u64()) {
            st.crossfade_sec = (v as u8).min(6);
        }
        if let Some(v) = body.get("normalizeVolume").and_then(|x| x.as_bool()) {
            st.normalize_volume = v;
        }
        let mut vibe_toggled_on = false;
        if let Some(v) = body.get("vibeShuffle").and_then(|x| x.as_bool()) {
            if v && !st.vibe_shuffle {
                vibe_toggled_on = true;
            }
            st.vibe_shuffle = v;
        }
        if let Some(v) = body.get("waveMode").and_then(|x| x.as_str()) {
            if v == "discovery" || v == "mix" {
                st.wave_mode = v.to_string();
            }
        }
        if let Some(v) = body.get("waveMood").and_then(|x| x.as_str()) {
            if ["all", "chill", "energy", "night", "rap", "rock"].contains(&v) {
                st.wave_mood = v.to_string();
            }
        }
        (st.auto_start, st.start_minimized, vibe_toggled_on && st.shuffle, st.discord_rpc)
    };

    if autostart_changed {
        if let Err(e) = apply_windows_autostart(auto_start_val, start_min_val) {
            return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "ok": false, "error": e }))).into_response();
        }
    }
    if let Some(tm) = topmost_changed {
        let _ = ctx.tauri_tx.send(TauriAction::UpdateWidgetTopmost(tm));
    }
    if let Some(gl) = glass_changed {
        let _ = ctx.tauri_tx.send(TauriAction::UpdateWindowGlass(gl));
    }
    if discord_changed {
        if discord_now_on {
            ctx.sync_integrations(false);
        } else {
            ctx.discord.clear();
        }
    }
    if should_resort_vibe {
        ctx.apply_shuffle_to_current_queue(true);
        ctx.persist_last_session();
    }
    ctx.persist_settings();
    ctx.broadcast_state(Some(json!({ "kind": "settings_changed" })));
    if should_resort_vibe {
        ctx.prefetch_upcoming();
        ctx.boost_vibe_with_related_bg();
    }
    Json(json!({ "ok": true })).into_response()
}

fn dir_size_bytes(dir: &PathBuf) -> u64 {
    let mut sum = 0u64;
    if let Ok(rd) = fs::read_dir(dir) {
        for ent in rd.flatten() {
            let p = ent.path();
            if p.is_dir() {
                sum = sum.saturating_add(dir_size_bytes(&p));
            } else if let Ok(md) = ent.metadata() {
                sum = sum.saturating_add(md.len());
            }
        }
    }
    sum
}

async fn api_settings_storage(State(ctx): State<Arc<AppContext>>) -> Json<Value> {
    let (_, offline_bytes, ids) = ctx.offline.list_tracks();
    let default_dir = ctx.data_dir.join("offline").to_string_lossy().to_string();
    let cur_dir = ctx.offline.get_dir().to_string_lossy().to_string();
    let bug_bytes = dir_size_bytes(&ctx.data_dir.join("bug-reports"));
    let ram_cache_bytes = ctx.sc.proxy_cache_bytes() as u64;
    Json(json!({
        "offlineDir": cur_dir,
        "defaultOfflineDir": default_dir,
        "offlineCount": ids.len(),
        "offlineBytes": offline_bytes,
        "cacheBytes": ram_cache_bytes.saturating_add(bug_bytes),
    }))
}

#[cfg(windows)]
fn pick_folder_dialog_windows(initial_dir: &str) -> Option<String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    let safe_init = initial_dir.replace('\'', "''");
    let script = format!(
        "Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.Form; $f.TopMost = $true; $f.StartPosition = 'CenterScreen'; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = 'Выбери папку для офлайн-треков SoundBridge'; $d.SelectedPath = '{}'; if ($d.ShowDialog($f) -eq 'OK') {{ [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Write-Output $d.SelectedPath }}; $f.Dispose()",
        safe_init
    );
    let out = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-STA", "-Command", &script])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    let picked = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if picked.is_empty() { None } else { Some(picked) }
}

#[cfg(not(windows))]
fn pick_folder_dialog_windows(_initial_dir: &str) -> Option<String> {
    None
}

async fn api_settings_offline_dir(
    State(ctx): State<Arc<AppContext>>,
    Json(body): Json<Value>,
) -> Response {
    let target_dir = if body.get("reset").and_then(|v| v.as_bool()).unwrap_or(false) {
        ctx.data_dir.join("offline")
    } else if body.get("pick").and_then(|v| v.as_bool()).unwrap_or(false) {
        let cur = ctx.offline.get_dir().to_string_lossy().to_string();
        let picked = tokio::task::spawn_blocking(move || pick_folder_dialog_windows(&cur))
            .await
            .ok()
            .flatten();
        let Some(p) = picked else {
            return Json(json!({ "ok": false, "canceled": true })).into_response();
        };
        PathBuf::from(p)
    } else {
        let raw = body.get("path").and_then(|v| v.as_str()).unwrap_or("").trim();
        if raw.is_empty() {
            return (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": "Укажи путь к папке" }))).into_response();
        }
        PathBuf::from(raw)
    };

    match ctx.offline.set_dir(target_dir.clone()) {
        Ok(cnt) => {
            let dir_str = target_dir.to_string_lossy().to_string();
            {
                let mut st = ctx.state.lock().unwrap();
                st.offline_dir = dir_str.clone();
                st.offline_count = cnt;
            }
            ctx.persist_settings();
            ctx.broadcast_state(Some(json!({ "kind": "offline_changed" })));
            Json(json!({ "ok": true, "offlineDir": dir_str, "offlineCount": cnt })).into_response()
        }
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": e }))).into_response(),
    }
}

async fn api_settings_open_offline_dir(State(ctx): State<Arc<AppContext>>) -> Json<Value> {
    let dir = ctx.offline.get_dir();
    let _ = fs::create_dir_all(&dir);
    open_external_path_or_url(dir);
    Json(json!({ "ok": true }))
}

async fn api_settings_clear_cache(State(ctx): State<Arc<AppContext>>) -> Json<Value> {
    let mut freed = ctx.sc.clear_runtime_caches() as u64;
    let bug_dir = ctx.data_dir.join("bug-reports");
    if bug_dir.exists() {
        freed = freed.saturating_add(dir_size_bytes(&bug_dir));
        let _ = fs::remove_dir_all(&bug_dir);
    }
    Json(json!({ "ok": true, "freedBytes": freed }))
}

async fn api_sleep_timer(
    State(ctx): State<Arc<AppContext>>,
    Json(body): Json<Value>,
) -> Json<Value> {
    let minutes = body.get("minutes").and_then(|v| v.as_u64()).unwrap_or(0).min(240);
    let seq = ctx.sleep_timer_seq.fetch_add(1, Ordering::SeqCst) + 1;
    let end_ms = if minutes == 0 {
        0
    } else {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0)
            .saturating_add(minutes * 60 * 1000)
    };
    ctx.state.lock().unwrap().sleep_timer_end_ms = end_ms;
    ctx.broadcast_state(Some(json!({ "kind": "sleep_timer_changed", "endMs": end_ms })));

    if minutes > 0 {
        let c = ctx.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(minutes * 60)).await;
            if c.sleep_timer_seq.load(Ordering::SeqCst) != seq {
                return;
            }
            {
                let mut st = c.state.lock().unwrap();
                st.sleep_timer_end_ms = 0;
                st.is_playing = false;
            }
            c.broadcast_state(Some(json!({ "kind": "sleep_timer_fired" })));
            c.broadcast_command("pause", json!({}));
        });
    }

    Json(json!({ "ok": true, "endMs": end_ms }))
}

async fn api_eq_preset_save(
    State(ctx): State<Arc<AppContext>>,
    Json(body): Json<Value>,
) -> Response {
    let name = body
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .chars()
        .take(28)
        .collect::<String>();
    if name.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": "Введи название пресета" }))).into_response();
    }
    let Some(arr) = body.get("bands").and_then(|v| v.as_array()) else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": "Нужны 10 полос эквалайзера" }))).into_response();
    };
    if arr.len() != 10 {
        return (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": "Нужны 10 полос эквалайзера" }))).into_response();
    }
    let bands: Vec<f64> = arr
        .iter()
        .map(|x| x.as_f64().unwrap_or(0.0).clamp(-12.0, 12.0))
        .collect();
    let id = body
        .get("id")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| format!("usr-{:08x}", rand::random::<u32>()));

    let preset = CustomEqPreset {
        id: id.clone(),
        name,
        bands,
    };

    let list = {
        let mut st = ctx.state.lock().unwrap();
        if let Some(existing) = st.custom_eq_presets.iter_mut().find(|p| p.id == id) {
            *existing = preset.clone();
        } else {
            if st.custom_eq_presets.len() >= 16 {
                st.custom_eq_presets.remove(0);
            }
            st.custom_eq_presets.push(preset.clone());
        }
        st.custom_eq_presets.clone()
    };
    ctx.persist_settings();
    ctx.broadcast_state(Some(json!({ "kind": "eq_presets_changed" })));
    Json(json!({ "ok": true, "preset": preset, "presets": list })).into_response()
}

async fn api_eq_preset_delete(
    State(ctx): State<Arc<AppContext>>,
    Path(id): Path<String>,
) -> Json<Value> {
    let list = {
        let mut st = ctx.state.lock().unwrap();
        st.custom_eq_presets.retain(|p| p.id != id);
        st.custom_eq_presets.clone()
    };
    ctx.persist_settings();
    ctx.broadcast_state(Some(json!({ "kind": "eq_presets_changed" })));
    Json(json!({ "ok": true, "presets": list }))
}

async fn api_widget_toggle(State(ctx): State<Arc<AppContext>>, body: Option<Json<Value>>) -> Json<Value> {
    let enabled = {
        let mut st = ctx.state.lock().unwrap();
        let next = body
            .and_then(|Json(v)| v.get("enabled").and_then(|b| b.as_bool()))
            .unwrap_or(!st.widget_enabled);
        st.widget_enabled = next;
        next
    };
    ctx.persist_settings();
    let _ = ctx.tauri_tx.send(TauriAction::ToggleWidget(enabled));
    ctx.broadcast_state(Some(json!({ "kind": "widget_changed", "enabled": enabled })));
    Json(json!({ "ok": true, "enabled": enabled }))
}

async fn api_widget_drag(State(ctx): State<Arc<AppContext>>) -> Json<Value> {
    let _ = ctx.tauri_tx.send(TauriAction::DragWidget);
    Json(json!({ "ok": true }))
}

async fn api_widget_hit_regions(
    State(ctx): State<Arc<AppContext>>,
    Json(body): Json<Value>,
) -> Json<Value> {
    let rects: Vec<WidgetHitRect> = body
        .get("regions")
        .and_then(|v| serde_json::from_value::<Vec<WidgetHitRect>>(v.clone()).ok())
        .unwrap_or_default()
        .into_iter()
        .take(32)
        .collect();
    ctx.set_widget_hit_regions(rects);
    Json(json!({ "ok": true }))
}

async fn api_open_external(State(ctx): State<Arc<AppContext>>, Json(body): Json<Value>) -> Json<Value> {
    if let Some(url) = body.get("url").and_then(|v| v.as_str()) {
        if url.starts_with("https://") || url.starts_with("http://") || url.starts_with("mailto:") {
            let _ = ctx.tauri_tx.send(TauriAction::OpenExternal(url.to_string()));
            return Json(json!({ "ok": true }));
        }
    }
    Json(json!({ "ok": false }))
}

// ---------- Bug Report API (max 500 chars + up to 5 attachments + safe diagnostics) ----------

async fn api_bug_report(State(ctx): State<Arc<AppContext>>, mut mp: Multipart) -> Response {
    let mut raw_text = String::new();
    let mut include_diag = true;
    let mut files: Vec<(String, Vec<u8>)> = Vec::new();

    while let Ok(Some(field)) = mp.next_field().await {
        let name = field.name().unwrap_or("").to_string();
        if name == "text" {
            if let Ok(t) = field.text().await {
                raw_text = t;
            }
        } else if name == "includeDiag" {
            if let Ok(t) = field.text().await {
                include_diag = t != "false";
            }
        } else if name == "files" && files.len() < 5 {
            let orig = field.file_name().unwrap_or("attachment.bin").to_string();
            // Sanitize filename safely
            let safe: String = orig
                .chars()
                .map(|c| {
                    if c.is_alphanumeric() || matches!(c, '.' | '-' | '_' | ' ') {
                        c
                    } else {
                        '_'
                    }
                })
                .collect();
            let safe = safe.trim().trim_start_matches('.').to_string();
            let final_name = if safe.is_empty() {
                format!("file_{}.bin", files.len() + 1)
            } else {
                safe
            };
            if let Ok(data) = field.bytes().await {
                if !data.is_empty() && data.len() <= 10 * 1024 * 1024 {
                    files.push((final_name, data.to_vec()));
                }
            }
        }
    }

    let trimmed = raw_text.trim().to_string();
    let char_count = trimmed.chars().count();
    if char_count == 0 {
        return (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": "Опиши ошибку (до 500 символов)" }))).into_response();
    }
    if char_count > 500 {
        return (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": "Текст ошибки не должен превышать 500 символов" }))).into_response();
    }

    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let folder_name = format!("bug-{}", ts);
    let report_dir = ctx.data_dir.join("bug-reports").join(&folder_name);
    if fs::create_dir_all(&report_dir).is_err() {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "ok": false, "error": "Не удалось создать папку для отчёта" }))).into_response();
    }

    let mut saved_files = Vec::new();
    for (idx, (fname, data)) in files.into_iter().enumerate() {
        let unique = format!("{}_{}", idx + 1, fname);
        if fs::write(report_dir.join(&unique), &data).is_ok() {
            saved_files.push(unique);
        }
    }

    // Safe diagnostics (NEVER includes OAuth tokens or secrets!)
    let diag = if include_diag {
        let st = ctx.state.lock().unwrap();
        Some(json!({
            "appVersion": env!("CARGO_PKG_VERSION"),
            "os": std::env::consts::OS,
            "arch": std::env::consts::ARCH,
            "loggedIn": st.sc_user.is_some(),
            "queueLen": st.queue.len(),
            "currentIndex": st.current_index,
            "isPlaying": st.is_playing,
            "offlineCount": st.offline_count,
            "eqEnabled": st.eq.enabled,
            "eqPreset": st.eq.preset,
            "widgetEnabled": st.widget_enabled,
            "btStatus": st.bluetooth.status,
            "attachmentsCount": saved_files.len()
        }))
    } else {
        None
    };

    let report_json = json!({
        "timestamp": ts,
        "text": trimmed,
        "attachments": saved_files,
        "diagnostics": diag,
    });
    let _ = fs::write(
        report_dir.join("report.json"),
        serde_json::to_string_pretty(&report_json).unwrap_or_default(),
    );

    let mut body_md = format!("### Описание ошибки\n{}\n", trimmed);
    if !saved_files.is_empty() {
        body_md.push_str(&format!(
            "\n### Вложения\nПрикреплено файлов: {} ({})\n*(Перетащите файлы из открытой папки отчёта прямо сюда)*\n",
            saved_files.len(),
            saved_files.join(", ")
        ));
    }
    if let Some(ref d) = diag {
        body_md.push_str(&format!(
            "\n### Диагностика SoundBridge\n```json\n{}\n```\n",
            serde_json::to_string_pretty(d).unwrap_or_default()
        ));
    }
    let _ = fs::write(report_dir.join("report.txt"), &body_md);

    let short_title: String = trimmed.chars().take(60).collect();
    let title = format!("[Bug] {}", short_title.replace('\n', " "));
    let github_issue_url = format!(
        "https://github.com/Sponak/soundbridge-sc/issues/new?title={}&body={}",
        urlencoding::encode(&title),
        urlencoding::encode(&body_md)
    );
    let mailto_url = format!(
        "mailto:kirillagutin1@gmail.com?subject={}&body={}",
        urlencoding::encode(&title),
        urlencoding::encode(&body_md)
    );

    Json(json!({
        "ok": true,
        "folderName": folder_name,
        "folderPath": report_dir.to_string_lossy().to_string(),
        "savedFiles": saved_files,
        "githubIssueUrl": github_issue_url,
        "mailtoUrl": mailto_url,
        "summaryText": body_md
    }))
    .into_response()
}

async fn api_bug_report_open_folder(
    State(ctx): State<Arc<AppContext>>,
    Json(body): Json<Value>,
) -> Json<Value> {
    if let Some(fname) = body.get("folderName").and_then(|v| v.as_str()) {
        if !fname.is_empty() && !fname.contains("..") && !fname.contains('/') && !fname.contains('\\') {
            let dir = ctx.data_dir.join("bug-reports").join(fname);
            if dir.exists() {
                open_external_path_or_url(dir);
                return Json(json!({ "ok": true }));
            }
        }
    }
    Json(json!({ "ok": false }))
}

async fn api_app_focus(State(ctx): State<Arc<AppContext>>) -> Json<Value> {
    let _ = ctx.tauri_tx.send(TauriAction::FocusMain);
    Json(json!({ "ok": true }))
}

async fn api_app_update(State(ctx): State<Arc<AppContext>>) -> Json<Value> {
    let info = ctx.state.lock().unwrap().update_available.clone();
    if info.available && !info.download_url.is_empty() {
        let _ = ctx.tauri_tx.send(TauriAction::ApplyUpdate {
            download_url: info.download_url,
            release_ts: info.release_ts,
        });
        return Json(json!({ "ok": true, "mode": "installer" }));
    }
    let _ = ctx.tauri_tx.send(TauriAction::RestartApp);
    Json(json!({ "ok": true, "mode": "restart" }))
}

async fn check_github_update_now(ctx: &Arc<AppContext>, notify_ws: bool) -> Result<(bool, String), String> {
    let exe_mtime_sec = std::env::current_exe()
        .ok()
        .and_then(|p| fs::metadata(p).ok())
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let api_url = "https://api.github.com/repos/Sponak/soundbridge-sc/releases/tags/windows-latest";
    let resp = ctx
        .sc
        .http()
        .get(api_url)
        .header(header::USER_AGENT, "SoundBridge-Updater")
        .header(header::ACCEPT, "application/vnd.github+json")
        .send()
        .await
        .map_err(|_| "Не удалось связаться с GitHub (проверь интернет)".to_string())?;

    if !resp.status().is_success() {
        return Err(format!("GitHub вернул статус {}", resp.status().as_u16()));
    }

    let rel = resp
        .json::<Value>()
        .await
        .map_err(|_| "Не удалось разобрать ответ GitHub Releases".to_string())?;

    let assets = rel
        .get("assets")
        .and_then(|a| a.as_array())
        .ok_or_else(|| "В релизе пока нет установочных файлов".to_string())?;

    let setup_asset = assets
        .iter()
        .find(|a| a.get("name").and_then(|n| n.as_str()) == Some("SoundBridge-Setup.exe"))
        .ok_or_else(|| "Файл SoundBridge-Setup.exe ещё собирается на GitHub".to_string())?;

    let dl_url = setup_asset
        .get("browser_download_url")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let updated_at = setup_asset
        .get("updated_at")
        .or_else(|| rel.get("published_at"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    if dl_url.is_empty() || updated_at.is_empty() {
        return Err("Некорректные данные релиза GitHub".to_string());
    }

    let already_applied = ctx
        .saved_settings
        .lock()
        .unwrap()
        .last_release_tag_ts
        == updated_at;
    let rel_epoch = parse_iso8601_utc(&updated_at).unwrap_or(0);

    if !already_applied && rel_epoch > exe_mtime_sec.saturating_add(120) {
        let became_avail = {
            let mut st = ctx.state.lock().unwrap();
            let was = st.update_available.available;
            st.update_available = UpdateInfo {
                available: true,
                needs_restart: true,
                detected_at: std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0),
                download_url: dl_url,
                release_ts: updated_at.clone(),
            };
            !was
        };
        if notify_ws && became_avail {
            ctx.broadcast_state(Some(json!({ "kind": "update_available" })));
        } else if !notify_ws {
            ctx.broadcast_state(None);
        }
        return Ok((true, updated_at));
    }

    Ok((false, updated_at))
}

async fn api_app_check_update(State(ctx): State<Arc<AppContext>>) -> Response {
    match check_github_update_now(&ctx, false).await {
        Ok((available, release_ts)) => Json(json!({
            "ok": true,
            "available": available,
            "releaseTs": release_ts
        }))
        .into_response(),
        Err(e) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "ok": false, "error": e })),
        )
            .into_response(),
    }
}

/// Checks GitHub Releases (`windows-latest`) in the background so the "🔄 Обновить" button appears automatically!
pub fn start_update_checker(ctx: Arc<AppContext>) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(6)).await;
        loop {
            let _ = check_github_update_now(&ctx, true).await;
            tokio::time::sleep(std::time::Duration::from_secs(15 * 60)).await;
        }
    });
}

fn parse_iso8601_utc(s: &str) -> Option<u64> {
    // Parses "YYYY-MM-DDTHH:MM:SSZ" cleanly without extra crates
    let b = s.as_bytes();
    if b.len() < 19 {
        return None;
    }
    let y: i64 = s.get(0..4)?.parse().ok()?;
    let m: i64 = s.get(5..7)?.parse().ok()?;
    let d: i64 = s.get(8..10)?.parse().ok()?;
    let hh: i64 = s.get(11..13)?.parse().ok()?;
    let mm: i64 = s.get(14..16)?.parse().ok()?;
    let ss: i64 = s.get(17..19)?.parse().ok()?;
    // Civil date to days since 1970-01-01 (Howard Hinnant algorithm)
    let y_adj = if m <= 2 { y - 1 } else { y };
    let era = if y_adj >= 0 { y_adj } else { y_adj - 399 } / 400;
    let yoe = (y_adj - era * 400) as u64;
    let m_adj = if m > 2 { m - 3 } else { m + 9 } as u64;
    let doy = (153 * m_adj + 2) / 5 + (d as u64) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + (doe as i64) - 719468;
    let secs = days * 86400 + hh * 3600 + mm * 60 + ss;
    u64::try_from(secs).ok()
}

// ---------- Local / Phone Uploads ----------

async fn api_library(State(ctx): State<Arc<AppContext>>) -> Json<Value> {
    Json(json!({ "tracks": ctx.get_uploaded_library() }))
}

async fn api_upload(State(ctx): State<Arc<AppContext>>, mut mp: Multipart) -> Response {
    let mut play_now = true;
    let mut saved_tracks = Vec::new();
    let meta_path = ctx.uploads_dir.join("library.json");
    let mut meta: HashMap<String, Value> = fs::read_to_string(&meta_path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();

    while let Ok(Some(field)) = mp.next_field().await {
        let fname = field.name().unwrap_or("").to_string();
        if fname == "playNow" {
            if let Ok(txt) = field.text().await {
                play_now = txt != "false";
            }
            continue;
        }
        let orig_name = field.file_name().unwrap_or("audio.mp3").to_string();
        let ext = orig_name
            .rsplit_once('.')
            .map(|(_, e)| format!(".{}", e.to_lowercase()))
            .unwrap_or_else(|| ".mp3".to_string());
        if ![".mp3", ".m4a", ".wav", ".flac", ".ogg", ".aac", ".opus", ".webm"].contains(&ext.as_str()) {
            continue;
        }
        if let Ok(data) = field.bytes().await {
            let safe_name = format!(
                "{}-{:06x}{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis())
                    .unwrap_or(0),
                rand::random::<u32>() & 0xffffff,
                ext
            );
            if fs::write(ctx.uploads_dir.join(&safe_name), &data).is_ok() {
                let title = orig_name
                    .rsplit_once('.')
                    .map(|(a, _)| a)
                    .unwrap_or(&orig_name)
                    .replace('_', " ");
                meta.insert(safe_name.clone(), json!({ "title": title, "artist": "С телефона / ПК" }));
                saved_tracks.push(Track {
                    uid: format!("local-{}", safe_name),
                    source: "local".to_string(),
                    sc_id: None,
                    filename: Some(safe_name.clone()),
                    stream_url: Some(format!("/uploads/{}", urlencoding::encode(&safe_name))),
                    title,
                    artist: "С телефона / ПК".to_string(),
                    duration_ms: 0,
                    artwork: None,
                    permalink_url: String::new(),
                    genre: String::new(),
                    tag_list: String::new(),
                    playback_count: 0,
                    likes_count: 0,
                    liked: false,
                    reposted_by: None,
                    offline: true,
                    size_bytes: Some(data.len() as u64),
                    downloaded_at: None,
                });
            }
        }
    }

    if let Ok(s) = serde_json::to_string_pretty(&meta) {
        let _ = fs::write(&meta_path, s);
    }
    if saved_tracks.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "Нет аудиофайлов для загрузки" }))).into_response();
    }
    let cnt = saved_tracks.len();
    ctx.enqueue_tracks(saved_tracks, play_now);
    Json(json!({ "ok": true, "count": cnt })).into_response()
}

async fn api_library_delete(State(ctx): State<Arc<AppContext>>, Path(filename): Path<String>) -> Response {
    if filename.contains("..") || filename.contains('/') || filename.contains('\\') {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "Invalid filename" }))).into_response();
    }
    let full = ctx.uploads_dir.join(&filename);
    if full.exists() {
        let _ = fs::remove_file(full);
    }
    // Remove stale metadata entry from uploads/library.json
    let meta_path = ctx.uploads_dir.join("library.json");
    if let Ok(text) = fs::read_to_string(&meta_path) {
        if let Ok(mut meta) = serde_json::from_str::<HashMap<String, Value>>(&text) {
            if meta.remove(&filename).is_some() {
                if let Ok(s) = serde_json::to_string_pretty(&meta) {
                    let _ = fs::write(&meta_path, s);
                }
            }
        }
    }
    // Remove deleted local track from live queue if present
    let mut stop_cmd = false;
    let mut load_cmd = false;
    let mut autoplay = false;
    let mut queue_changed = false;
    {
        let mut st = ctx.state.lock().unwrap();
        let mut i = 0;
        while i < st.queue.len() {
            if st.queue[i].filename.as_deref() == Some(filename.as_str()) {
                let rem_cur = (i as i32) == st.current_index;
                st.queue.remove(i);
                queue_changed = true;
                if st.queue.is_empty() {
                    st.current_index = -1;
                    st.is_playing = false;
                    st.position = 0.0;
                    st.duration = 0.0;
                    stop_cmd = true;
                } else if (i as i32) < st.current_index {
                    st.current_index -= 1;
                } else if rem_cur {
                    if (st.current_index as usize) >= st.queue.len() {
                        st.current_index = 0;
                    }
                    st.position = 0.0;
                    st.play_nonce += 1;
                    autoplay = st.is_playing;
                    load_cmd = true;
                }
            } else {
                i += 1;
            }
        }
    }
    if queue_changed {
        ctx.persist_last_session();
        ctx.broadcast_state(None);
        if stop_cmd {
            ctx.broadcast_command("stop", json!({}));
        } else if load_cmd {
            ctx.broadcast_command("load_current", json!({ "autoplay": autoplay }));
        }
    }
    Json(json!({ "ok": true })).into_response()
}

async fn serve_upload(
    State(ctx): State<Arc<AppContext>>,
    Path(filename): Path<String>,
    headers: HeaderMap,
) -> Response {
    if filename.contains("..") || filename.contains('/') || filename.contains('\\') {
        return (StatusCode::BAD_REQUEST, "Invalid").into_response();
    }
    serve_file_with_range(ctx.uploads_dir.join(filename), headers).await
}

// ---------- Bluetooth APIs ----------

async fn api_bt_devices(State(ctx): State<Arc<AppContext>>) -> Json<Value> {
    let devices = ctx.bt.list_devices().await;
    let st = ctx.bt.get_state().await;
    Json(json!({ "devices": devices, "state": st }))
}

async fn api_bt_connect(State(ctx): State<Arc<AppContext>>, Json(body): Json<Value>) -> Response {
    let id = body.get("id").and_then(|v| v.as_str()).unwrap_or("");
    let name = body.get("name").and_then(|v| v.as_str()).unwrap_or("Телефон");
    if id.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": "id required" }))).into_response();
    }
    match ctx.bt.connect(id, name).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "ok": false, "error": e }))).into_response(),
    }
}

async fn api_bt_disconnect(State(ctx): State<Arc<AppContext>>) -> Json<Value> {
    ctx.bt.disconnect().await;
    Json(json!({ "ok": true }))
}

// ---------- Static Asset Handlers ----------

async fn static_html(body: &'static str) -> Response {
    ([(header::CONTENT_TYPE, "text/html; charset=utf-8")], body).into_response()
}
async fn static_css(body: &'static str) -> Response {
    ([(header::CONTENT_TYPE, "text/css; charset=utf-8")], body).into_response()
}
async fn static_js(body: &'static str) -> Response {
    ([(header::CONTENT_TYPE, "application/javascript; charset=utf-8")], body).into_response()
}
async fn static_json(body: &'static str) -> Response {
    ([(header::CONTENT_TYPE, "application/manifest+json; charset=utf-8")], body).into_response()
}
async fn static_png(body: &'static [u8]) -> Response {
    (
        [
            (header::CONTENT_TYPE, "image/png"),
            (header::CACHE_CONTROL, "public, max-age=86400"),
        ],
        body,
    )
        .into_response()
}

#[derive(Deserialize)]
struct LyricsQuery {
    title: Option<String>,
    artist: Option<String>,
    duration: Option<f64>,
}

fn clean_lyrics_text(raw: &str) -> String {
    let mut s = raw.to_string();
    if let Ok(re) = regex::Regex::new(r"(?i)[\(\[](official|video|audio|lyrics|slowed|reverb|sped\s*up|nightcore|prod\.?|bass\s*boost|edit|remix|hq|hd|explicit|clean)[^\)\]]*[\)\]]") {
        s = re.replace_all(&s, " ").to_string();
    }
    if let Ok(re) = regex::Regex::new(r"(?i)\b(prod\.?\s*by|feat\.?|ft\.?)\b.*$") {
        s = re.replace_all(&s, " ").to_string();
    }
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

async fn api_lyrics(
    State(ctx): State<Arc<AppContext>>,
    Query(q): Query<LyricsQuery>,
) -> Json<Value> {
    let raw_title = q.title.unwrap_or_default();
    let raw_artist = q.artist.unwrap_or_default();
    if raw_title.trim().is_empty() {
        return Json(json!({ "ok": false, "found": false, "error": "Нет названия трека" }));
    }

    // If SoundCloud title has "Artist - Song", split cleanly!
    let (mut artist, mut title) = (clean_lyrics_text(&raw_artist), clean_lyrics_text(&raw_title));
    if let Some((left, right)) = title.split_once(" - ") {
        if !left.trim().is_empty() && !right.trim().is_empty() {
            artist = left.trim().to_string();
            title = right.trim().to_string();
        }
    }

    let cache_key = format!("{}|{}", artist.to_lowercase(), title.to_lowercase());
    if let Some(cached) = ctx.lyrics_cache.lock().unwrap().get(&cache_key).cloned() {
        return Json(cached);
    }

    let dur_i = q.duration.unwrap_or(0.0).round() as i64;
    let mut best: Option<Value> = None;

    // 1. Exact LRCLIB lookup
    let mut get_url = format!(
        "https://lrclib.net/api/get?track_name={}&artist_name={}",
        urlencoding::encode(&title),
        urlencoding::encode(&artist)
    );
    if dur_i > 10 {
        get_url.push_str(&format!("&duration={}", dur_i));
    }
    if let Ok(resp) = ctx
        .sc
        .http()
        .get(&get_url)
        .header(header::USER_AGENT, "SoundBridge/2.0 (https://github.com/Sponak/soundbridge-sc)")
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(val) = resp.json::<Value>().await {
                let has_sync = val.get("syncedLyrics").and_then(|v| v.as_str()).map(|s| !s.trim().is_empty()).unwrap_or(false);
                let has_plain = val.get("plainLyrics").and_then(|v| v.as_str()).map(|s| !s.trim().is_empty()).unwrap_or(false);
                if has_sync || has_plain {
                    best = Some(val);
                }
            }
        }
    }

    // 2. Fallback: LRCLIB search
    if best.is_none() {
        let search_q = if artist.is_empty() {
            title.clone()
        } else {
            format!("{} {}", artist, title)
        };
        let search_url = format!(
            "https://lrclib.net/api/search?q={}",
            urlencoding::encode(&search_q)
        );
        if let Ok(resp) = ctx
            .sc
            .http()
            .get(&search_url)
            .header(header::USER_AGENT, "SoundBridge/2.0 (https://github.com/Sponak/soundbridge-sc)")
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(arr) = resp.json::<Vec<Value>>().await {
                    best = arr
                        .iter()
                        .find(|v| v.get("syncedLyrics").and_then(|s| s.as_str()).map(|x| !x.trim().is_empty()).unwrap_or(false))
                        .or_else(|| {
                            arr.iter().find(|v| {
                                v.get("plainLyrics").and_then(|s| s.as_str()).map(|x| !x.trim().is_empty()).unwrap_or(false)
                            })
                        })
                        .cloned();
                }
            }
        }
    }

    // 3. Fallback: lyrics.ovh (free plain lyrics API when LRCLIB has no entry)
    let mut plain_fallback: Option<String> = None;
    if best.is_none() && !artist.is_empty() && !title.is_empty() {
        let ovh_url = format!(
            "https://api.lyrics.ovh/v1/{}/{}",
            urlencoding::encode(&artist),
            urlencoding::encode(&title)
        );
        if let Ok(Ok(resp)) = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            ctx.sc
                .http()
                .get(&ovh_url)
                .header(header::USER_AGENT, "SoundBridge/2.0 (https://github.com/Sponak/soundbridge-sc)")
                .send(),
        )
        .await
        {
            if resp.status().is_success() {
                if let Ok(val) = resp.json::<Value>().await {
                    if let Some(txt) = val.get("lyrics").and_then(|v| v.as_str()) {
                        let cleaned = txt.trim();
                        if cleaned.len() > 24 {
                            plain_fallback = Some(cleaned.to_string());
                        }
                    }
                }
            }
        }
    }

    let result = if let Some(v) = best {
        json!({
            "ok": true,
            "found": true,
            "trackName": v.get("trackName").and_then(|x| x.as_str()).unwrap_or(&title),
            "artistName": v.get("artistName").and_then(|x| x.as_str()).unwrap_or(&artist),
            "syncedLyrics": v.get("syncedLyrics").and_then(|x| x.as_str()).unwrap_or(""),
            "plainLyrics": v.get("plainLyrics").and_then(|x| x.as_str()).unwrap_or(""),
        })
    } else if let Some(plain) = plain_fallback {
        json!({
            "ok": true,
            "found": true,
            "trackName": title,
            "artistName": artist,
            "syncedLyrics": "",
            "plainLyrics": plain,
        })
    } else {
        json!({ "ok": true, "found": false })
    };

    {
        let mut cache = ctx.lyrics_cache.lock().unwrap();
        if cache.len() >= 30 {
            cache.clear();
        }
        cache.insert(cache_key, result.clone());
    }
    Json(result)
}

#[derive(Deserialize)]
struct ArtProxyQuery {
    url: String,
}

async fn api_sc_artwork_proxy(
    State(ctx): State<Arc<AppContext>>,
    Query(q): Query<ArtProxyQuery>,
) -> Response {
    if !SoundCloudClient::is_allowed_proxy_url(&q.url) {
        return (StatusCode::FORBIDDEN, "Blocked artwork host").into_response();
    }
    let Ok(resp) = ctx.sc.http().get(&q.url).header(header::USER_AGENT, UA).send().await else {
        return (StatusCode::BAD_GATEWAY, "Artwork fetch failed").into_response();
    };
    if !resp.status().is_success() {
        return (StatusCode::BAD_GATEWAY, "Artwork error").into_response();
    }
    let ct = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("image/jpeg")
        .to_string();
    let Ok(bytes) = resp.bytes().await else {
        return (StatusCode::BAD_GATEWAY, "Read error").into_response();
    };
    if bytes.len() > 4 * 1024 * 1024 {
        return (StatusCode::PAYLOAD_TOO_LARGE, "Too large").into_response();
    }
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, ct)
        .header(header::CACHE_CONTROL, "public, max-age=3600")
        .body(Body::from(bytes))
        .unwrap()
}

async fn api_stats(State(ctx): State<Arc<AppContext>>) -> Json<Value> {
    Json(ctx.stats.get_summary())
}

async fn api_stats_reset(State(ctx): State<Arc<AppContext>>) -> Json<Value> {
    ctx.stats.reset();
    Json(json!({ "ok": true }))
}

async fn api_discord_status(State(ctx): State<Arc<AppContext>>) -> Json<Value> {
    let (enabled, cid) = {
        let st = ctx.state.lock().unwrap();
        (st.discord_rpc, st.discord_client_id.clone())
    };
    Json(json!({
        "ok": true,
        "enabled": enabled,
        "hasClientId": !cid.is_empty(),
        "status": ctx.discord.get_status(),
    }))
}

async fn api_lastfm_status(State(ctx): State<Arc<AppContext>>) -> Json<Value> {
    Json(ctx.lastfm.status())
}

async fn api_lastfm_config(State(ctx): State<Arc<AppContext>>, Json(body): Json<Value>) -> Json<Value> {
    let k = body.get("apiKey").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let s = body.get("apiSecret").and_then(|v| v.as_str()).unwrap_or("").to_string();
    ctx.lastfm.save_config(k, s);
    Json(json!({ "ok": true, "status": ctx.lastfm.status() }))
}

async fn api_lastfm_start(State(ctx): State<Arc<AppContext>>) -> Response {
    match ctx.lastfm.start_auth().await {
        Ok(auth_url) => {
            let _ = ctx.tauri_tx.send(TauriAction::OpenExternal(auth_url.clone()));
            Json(json!({ "ok": true, "authUrl": auth_url })).into_response()
        }
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": e }))).into_response(),
    }
}

async fn api_lastfm_complete(State(ctx): State<Arc<AppContext>>) -> Response {
    match ctx.lastfm.complete_auth().await {
        Ok(username) => Json(json!({ "ok": true, "username": username })).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": e }))).into_response(),
    }
}

async fn api_lastfm_disconnect(State(ctx): State<Arc<AppContext>>) -> Json<Value> {
    ctx.lastfm.disconnect();
    Json(json!({ "ok": true }))
}

#[derive(Deserialize)]
struct ExportQuery {
    name: Option<String>,
    ext: Option<String>,
}

async fn api_export_track(
    Query(q): Query<ExportQuery>,
    body: Bytes,
) -> Response {
    if body.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({ "ok": false, "error": "Пустые аудиоданные" }))).into_response();
    }
    let raw_name = q.name.unwrap_or_else(|| "SoundBridge-Track".to_string());
    let clean_name: String = raw_name
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            _ => c,
        })
        .take(90)
        .collect();
    let ext = q
        .ext
        .unwrap_or_else(|| "wav".to_string())
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(6)
        .collect::<String>()
        .to_lowercase();
    let ext = if ext.is_empty() { "wav".to_string() } else { ext };
    let default_file = format!("{}.{}", clean_name.trim(), ext);

    let chosen = tokio::task::spawn_blocking(move || -> Result<Option<String>, String> {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            let safe_ps_file = default_file.replace('\'', "''");
            let safe_ps_ext = ext.replace('\'', "");
            let ps = format!(
                "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; \
                 Add-Type -AssemblyName System.Windows.Forms; \
                 $owner = New-Object System.Windows.Forms.Form; \
                 $owner.TopMost = $true; $owner.StartPosition = 'CenterScreen'; \
                 $owner.ShowInTaskbar = $false; $owner.Opacity = 0; $owner.Size = New-Object System.Drawing.Size(1,1); \
                 $owner.Show(); $owner.Activate(); \
                 $d = New-Object System.Windows.Forms.SaveFileDialog; \
                 $d.Title = 'Сохранить трек из SoundBridge'; \
                 $d.FileName = '{}'; \
                 $d.Filter = 'Audio (*.{})|*.{}|All files (*.*)|*.*'; \
                 $d.DefaultExt = '{}'; \
                 $res = $d.ShowDialog($owner); \
                 $owner.Close(); $owner.Dispose(); \
                 if ($res -eq [System.Windows.Forms.DialogResult]::OK) {{ Write-Output $d.FileName }}",
                safe_ps_file, safe_ps_ext, safe_ps_ext, safe_ps_ext
            );
            let out = std::process::Command::new("powershell.exe")
                .args(["-NoProfile", "-STA", "-Command", &ps])
                .creation_flags(CREATE_NO_WINDOW)
                .output()
                .map_err(|e| e.to_string())?;
            let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if path.is_empty() {
                Ok(None)
            } else {
                Ok(Some(path))
            }
        }
        #[cfg(not(windows))]
        {
            Err("Диалог сохранения поддерживается только на Windows".to_string())
        }
    })
    .await
    .map_err(|e| e.to_string());

    match chosen {
        Ok(Ok(Some(path))) => {
            if let Err(e) = fs::write(&path, &body) {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({ "ok": false, "error": format!("Не удалось записать файл: {}", e) })),
                )
                    .into_response();
            }
            Json(json!({ "ok": true, "path": path, "bytes": body.len() })).into_response()
        }
        Ok(Ok(None)) => Json(json!({ "ok": false, "cancelled": true })).into_response(),
        Ok(Err(e)) | Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "error": e })),
        )
            .into_response(),
    }
}

pub fn build_router(ctx: Arc<AppContext>) -> Router {
    Router::new()
        .route("/", get(|| static_html(ASSET_INDEX)))
        .route("/index.html", get(|| static_html(ASSET_INDEX)))
        .route("/styles.css", get(|| static_css(ASSET_STYLES)))
        .route("/player.js", get(|| static_js(ASSET_PLAYER)))
        .route("/i18n.js", get(|| static_js(ASSET_I18N)))
        .route("/widget", get(|| static_html(ASSET_WIDGET_HTML)))
        .route("/widget.html", get(|| static_html(ASSET_WIDGET_HTML)))
        .route("/widget.js", get(|| static_js(ASSET_WIDGET_JS)))
        .route("/remote", get(|| static_html(ASSET_REMOTE_HTML)))
        .route("/remote.html", get(|| static_html(ASSET_REMOTE_HTML)))
        .route("/remote.js", get(|| static_js(ASSET_REMOTE_JS)))
        .route("/mobile", get(|| static_html(ASSET_MOBILE_HTML)))
        .route("/mobile.html", get(|| static_html(ASSET_MOBILE_HTML)))
        .route("/mobile.js", get(|| static_js(ASSET_MOBILE_JS)))
        .route("/manifest.json", get(|| static_json(ASSET_MANIFEST_JSON)))
        .route("/sw.js", get(|| static_js(ASSET_SW_JS)))
        .route("/icon.png", get(|| static_png(ASSET_ICON_PNG)))
        .route("/vendor/hls.min.js", get(|| static_js(ASSET_HLS_JS)))
        .route("/ws", get(ws_handler))
        .route("/api/info", get(api_info))
        .route("/api/state", get(api_state))
        .route("/api/sc/me", get(api_sc_me))
        .route("/api/sc/login", post(api_sc_login))
        .route("/api/sc/login/check", post(api_sc_login_check))
        .route("/api/sc/logout", post(api_sc_logout))
        .route("/api/sc/likes", get(api_sc_likes))
        .route("/api/sc/playlists", get(api_sc_playlists))
        .route("/api/sc/playlist/tracks", post(api_sc_playlist_tracks))
        .route("/api/sc/stream-feed", get(api_sc_stream_feed))
        .route("/api/sc/recs", get(api_sc_recs))
        .route("/api/sc/my-wave", post(api_sc_my_wave))
        .route("/api/sc/dj/tune", post(api_sc_dj_tune))
        .route("/api/sc/track-wave", post(api_sc_track_wave))
        .route("/api/sc/like", post(api_sc_like))
        .route("/api/sc/oauth/status", get(api_sc_oauth_status))
        .route("/api/sc/oauth/config", post(api_sc_oauth_config))
        .route("/api/sc/oauth/start", post(api_sc_oauth_start))
        .route("/api/sc/oauth/callback", get(api_sc_oauth_callback))
        .route("/api/sc/oauth/disconnect", post(api_sc_oauth_disconnect))
        .route("/api/sc/search", get(api_sc_search))
        .route("/api/sc/resolve", post(api_sc_resolve))
        .route("/api/sc/stream/:id", get(api_sc_stream))
        .route("/api/sc/proxy", get(api_sc_proxy))
        .route("/api/sc/artwork-proxy", get(api_sc_artwork_proxy))
        .route("/api/lyrics", get(api_lyrics))
        .route("/api/stats", get(api_stats))
        .route("/api/stats/reset", post(api_stats_reset))
        .route("/api/discord/status", get(api_discord_status))
        .route("/api/lastfm/status", get(api_lastfm_status))
        .route("/api/lastfm/config", post(api_lastfm_config))
        .route("/api/lastfm/start", post(api_lastfm_start))
        .route("/api/lastfm/complete", post(api_lastfm_complete))
        .route("/api/lastfm/disconnect", post(api_lastfm_disconnect))
        .route("/api/export-track", post(api_export_track).layer(DefaultBodyLimit::max(140 * 1024 * 1024)))
        .route("/api/shuffle/play-likes", post(api_shuffle_play_likes))
        .route("/api/shuffle/play-collection", post(api_shuffle_play_collection))
        .route("/api/shuffle/history", get(api_shuffle_history))
        .route("/api/shuffle/reset", post(api_shuffle_reset))
        .route("/api/history/recent", get(api_history_recent))
        .route("/api/history/clear", post(api_history_clear))
        .route("/api/offline/list", get(api_offline_list))
        .route("/api/offline/download", post(api_offline_download))
        .route("/api/offline/:id", delete(api_offline_delete))
        .route("/api/offline/audio/:id", get(api_offline_audio))
        .route("/api/offline/artwork/:id", get(api_offline_artwork))
        .route("/api/settings/sink", post(api_settings_sink))
        .route("/api/settings/theme", post(api_settings_theme))
        .route("/api/settings/preferences", post(api_settings_preferences))
        .route("/api/settings/storage", get(api_settings_storage))
        .route("/api/settings/offline-dir", post(api_settings_offline_dir))
        .route("/api/settings/open-offline-dir", post(api_settings_open_offline_dir))
        .route("/api/settings/clear-cache", post(api_settings_clear_cache))
        .route("/api/sleep-timer", post(api_sleep_timer))
        .route("/api/settings/eq-presets", post(api_eq_preset_save))
        .route("/api/settings/eq-presets/:id", delete(api_eq_preset_delete))
        .route("/api/widget/toggle", post(api_widget_toggle))
        .route("/api/widget/drag", post(api_widget_drag))
        .route("/api/widget/hit-regions", post(api_widget_hit_regions))
        .route("/api/open-external", post(api_open_external))
        .route("/api/bug-report", post(api_bug_report).layer(DefaultBodyLimit::max(60 * 1024 * 1024)))
        .route("/api/bug-report/open-folder", post(api_bug_report_open_folder))
        .route("/api/app/focus", post(api_app_focus))
        .route("/api/app/check-update", post(api_app_check_update))
        .route("/api/app/update", post(api_app_update))
        .route("/api/library", get(api_library))
        .route("/api/upload", post(api_upload).layer(DefaultBodyLimit::max(150 * 1024 * 1024)))
        .route("/api/library/:filename", delete(api_library_delete))
        .route("/uploads/:filename", get(serve_upload))
        .route("/api/bt/devices", get(api_bt_devices))
        .route("/api/bt/connect", post(api_bt_connect))
        .route("/api/bt/disconnect", post(api_bt_disconnect))
        .layer(CorsLayer::permissive())
        .with_state(ctx)
}
