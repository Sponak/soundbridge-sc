use crate::models::{ScUser, Track};
use crate::shuffle::{DjMoodTarget, SmartShuffleManager};
use base64::Engine;
use bytes::Bytes;
use futures_util::future::join_all;
use rand::seq::SliceRandom;
use rand::RngCore;
use regex::Regex;
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, AUTHORIZATION, CONTENT_TYPE, USER_AGENT};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use url::Url;

pub const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
pub const OAUTH_REDIRECT_URI: &str = "http://127.0.0.1:3456/api/sc/oauth/callback";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OfficialOAuthFile {
    #[serde(default)]
    client_id: String,
    #[serde(default)]
    client_secret: String,
    #[serde(default)]
    access_token: Option<String>,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    expires_at_ms: u64,
    #[serde(default)]
    connected_username: Option<String>,
}

struct PendingOAuth {
    state: String,
    code_verifier: String,
    created_at: Instant,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AuthFile {
    oauth_token: String,
    user: Option<ScUser>,
    saved_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamInfo {
    pub blocked: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub drm_only: bool,
    pub url: Option<String>,
    pub protocol: String,
    pub mime_type: String,
    pub duration_ms: u64,
    pub permalink_url: String,
}

struct CachedLikes {
    fetched_at: Option<Instant>,
    tracks: Vec<Track>,
}

#[derive(Clone)]
struct CachedStream {
    fetched_at: Instant,
    info: StreamInfo,
}

#[derive(Clone)]
pub struct CachedProxyItem {
    pub content_type: String,
    pub body: Bytes,
    fetched_at: Instant,
}

struct ProxyWarmCache {
    map: HashMap<String, CachedProxyItem>,
    order: VecDeque<String>,
    total_bytes: usize,
}

impl ProxyWarmCache {
    const MAX_BYTES: usize = 12 * 1024 * 1024; // Hard 12 MB RAM cap for instant track switching
    const MAX_ENTRIES: usize = 48;
    const TTL_SECS: u64 = 300; // 5 minutes

    fn new() -> Self {
        Self {
            map: HashMap::new(),
            order: VecDeque::new(),
            total_bytes: 0,
        }
    }

    fn get(&self, key: &str) -> Option<CachedProxyItem> {
        let item = self.map.get(key)?;
        if item.fetched_at.elapsed() > Duration::from_secs(Self::TTL_SECS) {
            return None;
        }
        Some(item.clone())
    }

    fn insert(&mut self, key: String, content_type: String, body: Bytes) {
        if body.len() > 3 * 1024 * 1024 {
            return;
        }
        if let Some(old) = self.map.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(old.body.len());
        }
        while (self.total_bytes + body.len() > Self::MAX_BYTES || self.map.len() >= Self::MAX_ENTRIES)
            && !self.order.is_empty()
        {
            if let Some(oldest) = self.order.pop_front() {
                if let Some(rem) = self.map.remove(&oldest) {
                    self.total_bytes = self.total_bytes.saturating_sub(rem.body.len());
                }
            }
        }
        self.total_bytes += body.len();
        self.order.push_back(key.clone());
        self.map.insert(
            key,
            CachedProxyItem {
                content_type,
                body,
                fetched_at: Instant::now(),
            },
        );
    }
}

pub struct SoundCloudClient {
    http: reqwest::Client,
    auth_file: PathBuf,
    oauth_file: PathBuf,
    client_id: Mutex<(Option<String>, Option<Instant>)>,
    auth_token: Mutex<Option<String>>,
    cached_user: Mutex<Option<ScUser>>,
    cached_likes: Mutex<CachedLikes>,
    official_oauth: Mutex<OfficialOAuthFile>,
    pending_oauth: Mutex<Option<PendingOAuth>>,
    oauth_refresh_lock: tokio::sync::Mutex<()>,
    recent_wave_seeds: Mutex<HashSet<String>>,
    recent_wave_tracks: Mutex<HashSet<String>>,
    stream_cache: Mutex<HashMap<String, CachedStream>>,
    proxy_cache: Mutex<ProxyWarmCache>,
    prefetching_ids: Mutex<HashSet<String>>,
    related_ids_cache: Mutex<(HashMap<String, Vec<String>>, VecDeque<String>)>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn upgrade_artwork(url: Option<&str>) -> Option<String> {
    url.map(|u| u.replace("-large.", "-t500x500."))
}

pub fn normalize_track(t: &Value, extra_liked: bool, reposted_by: Option<String>) -> Option<Track> {
    let id_val = t.get("id")?;
    let id_str = if let Some(n) = id_val.as_u64() {
        n.to_string()
    } else if let Some(s) = id_val.as_str() {
        s.to_string()
    } else {
        return None;
    };
    let title = t.get("title").and_then(|v| v.as_str())?;
    let artist = t
        .get("user")
        .and_then(|u| u.get("username"))
        .and_then(|v| v.as_str())
        .unwrap_or("SoundCloud")
        .to_string();
    let art = t
        .get("artwork_url")
        .and_then(|v| v.as_str())
        .or_else(|| {
            t.get("user")
                .and_then(|u| u.get("avatar_url"))
                .and_then(|v| v.as_str())
        });
    let duration_ms = t
        .get("duration")
        .or_else(|| t.get("full_duration"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0);

    Some(Track {
        uid: format!("sc-{}", id_str),
        source: "soundcloud".to_string(),
        sc_id: Some(id_str),
        filename: None,
        stream_url: None,
        title: title.to_string(),
        artist,
        duration_ms,
        artwork: upgrade_artwork(art),
        permalink_url: t
            .get("permalink_url")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        genre: t
            .get("genre")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        tag_list: t
            .get("tag_list")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .chars()
            .take(200)
            .collect(),
        playback_count: t
            .get("playback_count")
            .and_then(|v| v.as_u64())
            .unwrap_or(0),
        likes_count: t
            .get("likes_count")
            .and_then(|v| v.as_u64())
            .unwrap_or(0),
        liked: extra_liked,
        reposted_by,
        offline: false,
        size_bytes: None,
        downloaded_at: None,
    })
}

impl SoundCloudClient {
    pub fn new(data_dir: &PathBuf) -> Self {
        let _ = fs::create_dir_all(data_dir);
        let auth_file = data_dir.join("auth.json");
        let oauth_file = data_dir.join("sc-oauth.json");
        let mut auth_token = None;
        let mut cached_user = None;

        if let Ok(text) = fs::read_to_string(&auth_file) {
            if let Ok(parsed) = serde_json::from_str::<AuthFile>(&text) {
                if !parsed.oauth_token.is_empty() {
                    auth_token = Some(parsed.oauth_token);
                    cached_user = parsed.user;
                }
            }
        }

        let official_oauth = fs::read_to_string(&oauth_file)
            .ok()
            .and_then(|t| serde_json::from_str::<OfficialOAuthFile>(&t).ok())
            .unwrap_or_default();

        let http = reqwest::Client::builder()
            .user_agent(UA)
            .timeout(Duration::from_secs(20))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        Self {
            http,
            auth_file,
            oauth_file,
            client_id: Mutex::new((None, None)),
            auth_token: Mutex::new(auth_token),
            cached_user: Mutex::new(cached_user),
            cached_likes: Mutex::new(CachedLikes {
                fetched_at: None,
                tracks: Vec::new(),
            }),
            official_oauth: Mutex::new(official_oauth),
            pending_oauth: Mutex::new(None),
            oauth_refresh_lock: tokio::sync::Mutex::new(()),
            recent_wave_seeds: Mutex::new(HashSet::new()),
            recent_wave_tracks: Mutex::new(HashSet::new()),
            stream_cache: Mutex::new(HashMap::new()),
            proxy_cache: Mutex::new(ProxyWarmCache::new()),
            prefetching_ids: Mutex::new(HashSet::new()),
            related_ids_cache: Mutex::new((HashMap::new(), VecDeque::new())),
        }
    }

    pub async fn get_related_ids(&self, sc_id: &str) -> HashSet<String> {
        if sc_id.is_empty() {
            return HashSet::new();
        }
        {
            let guard = self.related_ids_cache.lock().unwrap();
            if let Some(list) = guard.0.get(sc_id) {
                return list.iter().cloned().collect();
            }
        }
        let Ok(rel) = self
            .api_get(
                &format!("/tracks/{}/related", urlencoding::encode(sc_id)),
                &[("limit", "25".to_string())],
            )
            .await
        else {
            return HashSet::new();
        };
        let mut ids: Vec<String> = Vec::new();
        if let Some(arr) = rel.get("collection").and_then(|c| c.as_array()) {
            for item in arr {
                if let Some(idv) = item.get("id") {
                    let s = if let Some(n) = idv.as_u64() {
                        n.to_string()
                    } else if let Some(st) = idv.as_str() {
                        st.to_string()
                    } else {
                        continue;
                    };
                    if s != sc_id {
                        ids.push(s);
                    }
                }
            }
        }
        {
            let mut guard = self.related_ids_cache.lock().unwrap();
            if !guard.0.contains_key(sc_id) {
                if guard.0.len() >= 40 {
                    if let Some(old) = guard.1.pop_front() {
                        guard.0.remove(&old);
                    }
                }
                guard.1.push_back(sc_id.to_string());
                guard.0.insert(sc_id.to_string(), ids.clone());
            }
        }
        ids.into_iter().collect()
    }

    pub fn get_cached_proxy(&self, url: &str) -> Option<CachedProxyItem> {
        self.proxy_cache.lock().unwrap().get(url)
    }

    pub fn put_cached_proxy(&self, url: String, content_type: String, body: Bytes) {
        self.proxy_cache.lock().unwrap().insert(url, content_type, body);
    }

    pub fn clear_runtime_caches(&self) -> usize {
        let freed = {
            let mut pc = self.proxy_cache.lock().unwrap();
            let b = pc.total_bytes;
            pc.map.clear();
            pc.order.clear();
            pc.total_bytes = 0;
            b
        };
        self.stream_cache.lock().unwrap().clear();
        self.cached_likes.lock().unwrap().fetched_at = None;
        self.recent_wave_tracks.lock().unwrap().clear();
        freed
    }

    pub fn proxy_cache_bytes(&self) -> usize {
        self.proxy_cache.lock().unwrap().total_bytes
    }

    /// Pre-resolves track stream URL + prefetches its HLS manifest, init map, and first 2 audio segments
    /// into RAM so switching to the next track is practically instant (< 100 ms)!
    pub async fn prefetch_track(&self, sc_id: &str) {
        let clean = sc_id.trim().to_string();
        if clean.is_empty() {
            return;
        }
        {
            let mut active = self.prefetching_ids.lock().unwrap();
            if !active.insert(clean.clone()) {
                return;
            }
        }
        let info_res = self.get_track_stream(&clean).await;
        if let Ok(info) = info_res {
            if !info.blocked && !info.drm_only {
                if let Some(media_url) = info.url {
                    let is_hls = info.protocol.to_lowercase().contains("hls")
                        || media_url.contains(".m3u8")
                        || media_url.contains("/playlist");
                    if is_hls && self.get_cached_proxy(&media_url).is_none() {
                        let m3u8_text = if let Ok(resp) = self.http.get(&media_url).header(USER_AGENT, UA).send().await {
                            if resp.status().is_success() {
                                if let Ok(raw) = resp.text().await {
                                    if raw.trim_start().starts_with("#EXTM3U") {
                                        let rewritten = Self::rewrite_m3u8(&raw, &media_url);
                                        self.put_cached_proxy(
                                            media_url.clone(),
                                            "application/vnd.apple.mpegurl".to_string(),
                                            Bytes::from(rewritten),
                                        );
                                        Some(raw)
                                    } else {
                                        None
                                    }
                                } else {
                                    None
                                }
                            } else {
                                None
                            }
                        } else {
                            None
                        };

                        // Prefetch #EXT-X-MAP init segment + first 2 audio segments in parallel!
                        if let Some(raw_m3u8) = m3u8_text {
                            let seg_urls = Self::extract_first_hls_segments(&raw_m3u8, &media_url, 2);
                            let futs = seg_urls.into_iter().map(|u| async move {
                                if self.get_cached_proxy(&u).is_some() {
                                    return;
                                }
                                if let Ok(resp) = self.http.get(&u).header(USER_AGENT, UA).send().await {
                                    if resp.status().is_success() {
                                        let ct = resp
                                            .headers()
                                            .get(CONTENT_TYPE)
                                            .and_then(|v| v.to_str().ok())
                                            .unwrap_or("application/octet-stream")
                                            .to_string();
                                        if let Ok(b) = resp.bytes().await {
                                            if b.len() <= 2 * 1024 * 1024 {
                                                self.put_cached_proxy(u, ct, b);
                                            }
                                        }
                                    }
                                }
                            });
                            let _ = join_all(futs).await;
                        }
                    }
                }
            }
        }
        self.prefetching_ids.lock().unwrap().remove(&clean);
    }

    fn extract_first_hls_segments(raw_m3u8: &str, base_url: &str, max_media_segs: usize) -> Vec<String> {
        let base = Url::parse(base_url).ok();
        let re_uri = Regex::new(r#"URI="([^"]+)""#).unwrap();
        let mut urls = Vec::new();
        let mut media_cnt = 0usize;
        for raw_line in raw_m3u8.lines() {
            let line = raw_line.trim();
            if line.is_empty() {
                continue;
            }
            if line.starts_with("#EXT-X-MAP:") {
                if let Some(caps) = re_uri.captures(line) {
                    if let Some(abs) = base.as_ref().and_then(|b| b.join(&caps[1]).ok()) {
                        urls.push(abs.to_string());
                    }
                }
            } else if !line.starts_with('#') {
                if media_cnt < max_media_segs {
                    if let Some(abs) = base.as_ref().and_then(|b| b.join(line).ok()) {
                        urls.push(abs.to_string());
                        media_cnt += 1;
                    }
                }
                if media_cnt >= max_media_segs {
                    break;
                }
            }
        }
        urls
    }

    fn persist_oauth_file(&self) {
        let data = self.official_oauth.lock().unwrap().clone();
        if let Ok(s) = serde_json::to_string_pretty(&data) {
            let _ = fs::write(&self.oauth_file, s);
        }
    }

    pub fn has_official_oauth(&self) -> bool {
        let o = self.official_oauth.lock().unwrap();
        o.access_token.is_some() || o.refresh_token.is_some()
    }

    pub fn invalidate_likes_cache(&self) {
        self.cached_likes.lock().unwrap().fetched_at = None;
    }

    pub async fn get_track_permalink(&self, track_id: &str) -> Option<String> {
        let clean = track_id.trim();
        if clean.is_empty() {
            return None;
        }
        {
            let cached = self.cached_likes.lock().unwrap();
            if let Some(t) = cached.tracks.iter().find(|t| t.sc_id.as_deref() == Some(clean)) {
                if !t.permalink_url.is_empty() {
                    return Some(t.permalink_url.clone());
                }
            }
        }
        if let Ok(val) = self
            .api_get(&format!("/tracks/{}", urlencoding::encode(clean)), &[])
            .await
        {
            if let Some(u) = val.get("permalink_url").and_then(|v| v.as_str()) {
                if !u.is_empty() {
                    return Some(u.to_string());
                }
            }
        }
        None
    }

    pub fn get_oauth_status(&self) -> Value {
        let o = self.official_oauth.lock().unwrap();
        let configured = !o.client_id.trim().is_empty();
        let connected = o.access_token.is_some() || o.refresh_token.is_some();
        json!({
            "configured": configured,
            "hasSecret": !o.client_secret.trim().is_empty(),
            "clientId": o.client_id,
            "connected": connected,
            "username": o.connected_username,
            "redirectUri": OAUTH_REDIRECT_URI,
        })
    }

    pub fn save_oauth_app_config(
        &self,
        client_id: String,
        client_secret: Option<String>,
    ) -> Result<Value, String> {
        let cid = client_id.trim().to_string();
        if cid.is_empty() {
            return Err("Укажи Client ID приложения SoundCloud".to_string());
        }
        {
            let mut o = self.official_oauth.lock().unwrap();
            let changed_id = o.client_id != cid;
            o.client_id = cid;
            if let Some(sec) = client_secret {
                let trimmed = sec.trim().to_string();
                if !trimmed.is_empty() {
                    o.client_secret = trimmed;
                }
            }
            if changed_id {
                o.access_token = None;
                o.refresh_token = None;
                o.expires_at_ms = 0;
                o.connected_username = None;
            }
        }
        self.persist_oauth_file();
        Ok(self.get_oauth_status())
    }

    pub fn disconnect_oauth(&self) -> Value {
        {
            let mut o = self.official_oauth.lock().unwrap();
            o.access_token = None;
            o.refresh_token = None;
            o.expires_at_ms = 0;
            o.connected_username = None;
        }
        *self.pending_oauth.lock().unwrap() = None;
        self.persist_oauth_file();
        self.get_oauth_status()
    }

    pub fn start_oauth_authorize(&self) -> Result<String, String> {
        let client_id = self.official_oauth.lock().unwrap().client_id.trim().to_string();
        if client_id.is_empty() {
            return Err("Сначала сохрани Client ID и Client Secret своего приложения SoundCloud".to_string());
        }

        let mut verifier_bytes = [0u8; 32];
        rand::thread_rng().fill_bytes(&mut verifier_bytes);
        let code_verifier = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(verifier_bytes);

        let challenge_hash = Sha256::digest(code_verifier.as_bytes());
        let code_challenge = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(challenge_hash);

        let mut state_bytes = [0u8; 16];
        rand::thread_rng().fill_bytes(&mut state_bytes);
        let state: String = state_bytes.iter().map(|b| format!("{:02x}", b)).collect();

        *self.pending_oauth.lock().unwrap() = Some(PendingOAuth {
            state: state.clone(),
            code_verifier,
            created_at: Instant::now(),
        });

        let url = format!(
            "https://secure.soundcloud.com/authorize?client_id={}&redirect_uri={}&response_type=code&code_challenge={}&code_challenge_method=S256&state={}",
            urlencoding::encode(&client_id),
            urlencoding::encode(OAUTH_REDIRECT_URI),
            urlencoding::encode(&code_challenge),
            urlencoding::encode(&state)
        );
        Ok(url)
    }

    pub async fn complete_oauth_callback(&self, code: &str, state: &str) -> Result<String, String> {
        let code_verifier = {
            let mut guard = self.pending_oauth.lock().unwrap();
            let pending = guard
                .take()
                .ok_or_else(|| "Сессия авторизации не найдена — нажми «Подключить через SoundCloud» заново".to_string())?;
            if pending.created_at.elapsed() > Duration::from_secs(15 * 60) {
                return Err("Время авторизации истекло — попробуй ещё раз".to_string());
            }
            if pending.state != state {
                return Err("Несовпадение параметра state (защита CSRF) — попробуй ещё раз".to_string());
            }
            pending.code_verifier
        };

        let (client_id, client_secret) = {
            let o = self.official_oauth.lock().unwrap();
            (o.client_id.trim().to_string(), o.client_secret.trim().to_string())
        };
        if client_id.is_empty() {
            return Err("Не указан Client ID".to_string());
        }

        let mut form: Vec<(&str, String)> = vec![
            ("grant_type", "authorization_code".to_string()),
            ("client_id", client_id),
            ("redirect_uri", OAUTH_REDIRECT_URI.to_string()),
            ("code_verifier", code_verifier),
            ("code", code.to_string()),
        ];
        if !client_secret.is_empty() {
            form.push(("client_secret", client_secret));
        }

        let resp = self
            .http
            .post("https://secure.soundcloud.com/oauth/token")
            .header(ACCEPT, "application/json; charset=utf-8")
            .form(&form)
            .send()
            .await
            .map_err(|e| format!("Ошибка сети при обмене токена: {}", e))?;

        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            let short = text.chars().take(220).collect::<String>();
            return Err(format!("SoundCloud отклонил авторизацию ({}): {}", status.as_u16(), short));
        }

        let data: Value = serde_json::from_str(&text)
            .map_err(|_| "Некорректный JSON от SoundCloud OAuth".to_string())?;
        let access_token = data
            .get("access_token")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "SoundCloud не вернул access_token".to_string())?
            .to_string();
        let refresh_token = data
            .get("refresh_token")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());
        let expires_in = data
            .get("expires_in")
            .and_then(|v| v.as_u64())
            .unwrap_or(3600);
        let expires_at_ms = now_ms() + expires_in.saturating_mul(1000);

        // Fetch connected username from official /me endpoint
        let mut username = None;
        if let Ok(me_resp) = self
            .http
            .get("https://api.soundcloud.com/me")
            .header(AUTHORIZATION, format!("OAuth {}", access_token))
            .header(ACCEPT, "application/json; charset=utf-8")
            .send()
            .await
        {
            if me_resp.status().is_success() {
                if let Ok(me_val) = me_resp.json::<Value>().await {
                    username = me_val
                        .get("username")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());
                }
            }
        }

        {
            let mut o = self.official_oauth.lock().unwrap();
            o.access_token = Some(access_token);
            if refresh_token.is_some() {
                o.refresh_token = refresh_token;
            }
            o.expires_at_ms = expires_at_ms;
            o.connected_username = username.clone();
        }
        self.persist_oauth_file();
        Ok(username.unwrap_or_else(|| "SoundCloud".to_string()))
    }

    async fn get_valid_official_token(&self, force_refresh: bool) -> Result<String, String> {
        let _guard = self.oauth_refresh_lock.lock().await;

        let (client_id, client_secret, access_token, refresh_token, expires_at_ms) = {
            let o = self.official_oauth.lock().unwrap();
            (
                o.client_id.trim().to_string(),
                o.client_secret.trim().to_string(),
                o.access_token.clone(),
                o.refresh_token.clone(),
                o.expires_at_ms,
            )
        };

        if !force_refresh {
            if let Some(tok) = access_token {
                if expires_at_ms == 0 || expires_at_ms > now_ms() + 60_000 {
                    return Ok(tok);
                }
            }
        }

        let Some(rtok) = refresh_token else {
            return Err("OAUTH_NOT_CONNECTED: Для лайков подключи Официальный API SoundCloud в Настройках".to_string());
        };
        if client_id.is_empty() {
            return Err("OAUTH_NOT_CONNECTED: Укажи Client ID в Настройках → Официальный API SoundCloud".to_string());
        }

        let mut form: Vec<(&str, String)> = vec![
            ("grant_type", "refresh_token".to_string()),
            ("client_id", client_id),
            ("refresh_token", rtok),
        ];
        if !client_secret.is_empty() {
            form.push(("client_secret", client_secret));
        }

        let resp = self
            .http
            .post("https://secure.soundcloud.com/oauth/token")
            .header(ACCEPT, "application/json; charset=utf-8")
            .form(&form)
            .send()
            .await
            .map_err(|e| format!("Ошибка обновления OAuth-токена: {}", e))?;

        if !resp.status().is_success() {
            // Single-use refresh token is no longer valid — require reconnect
            {
                let mut o = self.official_oauth.lock().unwrap();
                o.access_token = None;
                o.refresh_token = None;
                o.expires_at_ms = 0;
            }
            self.persist_oauth_file();
            return Err("OAUTH_REAUTH_REQUIRED: Сессия Официального API истекла — нажми «Подключить через SoundCloud» в Настройках".to_string());
        }

        let data: Value = resp
            .json()
            .await
            .map_err(|_| "Некорректный ответ при обновлении OAuth-токена".to_string())?;
        let new_access = data
            .get("access_token")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "OAUTH_REAUTH_REQUIRED: Не удалось обновить токен SoundCloud".to_string())?
            .to_string();
        let new_refresh = data
            .get("refresh_token")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());
        let expires_in = data
            .get("expires_in")
            .and_then(|v| v.as_u64())
            .unwrap_or(3600);

        {
            let mut o = self.official_oauth.lock().unwrap();
            o.access_token = Some(new_access.clone());
            if new_refresh.is_some() {
                o.refresh_token = new_refresh;
            }
            o.expires_at_ms = now_ms() + expires_in.saturating_mul(1000);
        }
        self.persist_oauth_file();
        Ok(new_access)
    }

    pub fn http(&self) -> &reqwest::Client {
        &self.http
    }

    pub fn get_cached_user(&self) -> Option<ScUser> {
        self.cached_user.lock().unwrap().clone()
    }

    pub fn has_auth(&self) -> bool {
        self.auth_token.lock().unwrap().is_some()
    }

    fn persist_auth_file(&self) {
        let tok = self.auth_token.lock().unwrap().clone();
        let usr = self.cached_user.lock().unwrap().clone();
        if let Some(oauth_token) = tok {
            let af = AuthFile {
                oauth_token,
                user: usr,
                saved_at: now_ms(),
            };
            if let Ok(s) = serde_json::to_string_pretty(&af) {
                let _ = fs::write(&self.auth_file, s);
            }
        } else if self.auth_file.exists() {
            let _ = fs::remove_file(&self.auth_file);
        }
    }

    pub fn save_auth(&self, token: Option<String>, user: Option<ScUser>) {
        *self.auth_token.lock().unwrap() = token.filter(|s| !s.trim().is_empty());
        if user.is_some() {
            *self.cached_user.lock().unwrap() = user;
        } else if self.auth_token.lock().unwrap().is_none() {
            *self.cached_user.lock().unwrap() = None;
        }
        *self.cached_likes.lock().unwrap() = CachedLikes {
            fetched_at: None,
            tracks: Vec::new(),
        };
        self.persist_auth_file();
    }

    pub async fn get_client_id(&self, force: bool) -> Result<String, String> {
        if !force {
            let guard = self.client_id.lock().unwrap();
            if let (Some(ref id), Some(ts)) = &*guard {
                if ts.elapsed() < Duration::from_secs(60 * 60 * 4) {
                    return Ok(id.clone());
                }
            }
        }

        let html = self
            .http
            .get("https://soundcloud.com")
            .header(USER_AGENT, UA)
            .send()
            .await
            .map_err(|e| format!("SoundCloud недоступен: {}", e))?
            .text()
            .await
            .map_err(|e| e.to_string())?;

        let re_script = Regex::new(r#"https://a-v2\.sndcdn\.com/assets/[^"']+\.js"#).unwrap();
        let re_cid = Regex::new(r#"client_id\s*[:=]\s*["']([a-zA-Z0-9]{24,40})["']"#).unwrap();
        let scripts: Vec<String> = re_script
            .find_iter(&html)
            .map(|m| m.as_str().to_string())
            .collect();

        for script_url in scripts.iter().rev().take(14) {
            if let Ok(resp) = self.http.get(script_url).send().await {
                if let Ok(js) = resp.text().await {
                    if let Some(caps) = re_cid.captures(&js) {
                        let cid = caps[1].to_string();
                        *self.client_id.lock().unwrap() = (Some(cid.clone()), Some(Instant::now()));
                        return Ok(cid);
                    }
                }
            }
        }

        Err("Не удалось получить client_id SoundCloud".to_string())
    }

    async fn api_get(&self, path_or_url: &str, params: &[(&str, String)]) -> Result<Value, String> {
        self.api_get_inner(path_or_url, params, false).await
    }

    async fn api_get_public(&self, path_or_url: &str, params: &[(&str, String)]) -> Result<Value, String> {
        self.api_get_inner(path_or_url, params, true).await
    }

    async fn api_get_inner(
        &self,
        path_or_url: &str,
        params: &[(&str, String)],
        allow_unauth_fallback: bool,
    ) -> Result<Value, String> {
        let mut cid = self.get_client_id(false).await?;
        let mut omit_auth = false;
        let max_attempts = if allow_unauth_fallback && self.has_auth() { 3 } else { 2 };

        for attempt in 0..max_attempts {
            let mut u = if path_or_url.starts_with("http") {
                Url::parse(path_or_url).map_err(|e| e.to_string())?
            } else {
                Url::parse(&format!("https://api-v2.soundcloud.com{}", path_or_url))
                    .map_err(|e| e.to_string())?
            };
            {
                // Replace any stale client_id already present in paginated next_href URLs
                let param_keys: HashSet<&str> = params.iter().map(|(k, _)| *k).collect();
                let existing: Vec<(String, String)> = u
                    .query_pairs()
                    .filter(|(k, _)| k != "client_id" && !param_keys.contains(k.as_ref()))
                    .map(|(k, v)| (k.into_owned(), v.into_owned()))
                    .collect();
                let mut pairs = u.query_pairs_mut();
                pairs.clear();
                for (k, v) in existing {
                    pairs.append_pair(&k, &v);
                }
                pairs.append_pair("client_id", &cid);
                for (k, v) in params {
                    pairs.append_pair(k, v);
                }
            }

            let mut headers = HeaderMap::new();
            headers.insert(USER_AGENT, HeaderValue::from_static(UA));
            if !omit_auth {
                if let Some(ref tok) = *self.auth_token.lock().unwrap() {
                    if let Ok(val) = HeaderValue::from_str(&format!("OAuth {}", tok)) {
                        headers.insert(AUTHORIZATION, val);
                    }
                }
            }

            let resp = self
                .http
                .get(u)
                .headers(headers)
                .send()
                .await
                .map_err(|e| format!("Ошибка сети SoundCloud: {}", e))?;

            let code = resp.status().as_u16();
            if code == 401 && attempt == 0 {
                // Always refresh client_id first (SoundCloud rotates client_id regularly even for logged-in sessions!)
                cid = self.get_client_id(true).await?;
                continue;
            }
            if code == 401 && attempt == 1 && allow_unauth_fallback && !omit_auth && self.has_auth() {
                // Keep public endpoints (tracks, streams, search) working even if OAuth session expired
                omit_auth = true;
                continue;
            }
            if !resp.status().is_success() {
                if code == 401 && self.has_auth() {
                    return Err("Сессия SoundCloud истекла (401) — нажми «Выйти» и войди заново".to_string());
                }
                return Err(format!("SoundCloud API error {}", code));
            }
            return resp.json::<Value>().await.map_err(|e| e.to_string());
        }
        Err("SoundCloud API failed".to_string())
    }

    pub async fn get_me(&self, force: bool) -> Result<Option<ScUser>, String> {
        if !self.has_auth() {
            return Ok(None);
        }
        if !force {
            if let Some(u) = self.get_cached_user() {
                return Ok(Some(u));
            }
        }
        match self.api_get("/me", &[]).await {
            Ok(v) => {
                let user = ScUser {
                    id: v.get("id").and_then(|x| x.as_u64()).unwrap_or(0),
                    username: v
                        .get("username")
                        .and_then(|x| x.as_str())
                        .unwrap_or("User")
                        .to_string(),
                    permalink: v
                        .get("permalink")
                        .and_then(|x| x.as_str())
                        .unwrap_or("")
                        .to_string(),
                    avatar: upgrade_artwork(v.get("avatar_url").and_then(|x| x.as_str())),
                    likes_count: v.get("likes_count").and_then(|x| x.as_u64()).unwrap_or(0),
                    followers_count: v
                        .get("followers_count")
                        .and_then(|x| x.as_u64())
                        .unwrap_or(0),
                };
                *self.cached_user.lock().unwrap() = Some(user.clone());
                self.persist_auth_file();
                Ok(Some(user))
            }
            Err(e) => {
                if e.contains("401") {
                    self.save_auth(None, None);
                    Ok(None)
                } else {
                    Ok(self.get_cached_user())
                }
            }
        }
    }

    pub async fn get_my_likes(&self, force: bool) -> Result<Vec<Track>, String> {
        let user = self
            .get_me(false)
            .await?
            .ok_or_else(|| "Войди в аккаунт SoundCloud".to_string())?;

        if !force {
            let guard = self.cached_likes.lock().unwrap();
            if let Some(ts) = guard.fetched_at {
                if !guard.tracks.is_empty() && ts.elapsed() < Duration::from_secs(180) {
                    return Ok(guard.tracks.clone());
                }
            }
        }

        let mut all = Vec::new();
        let mut seen = HashSet::new();
        let mut next_url: Option<String> = Some(format!(
            "https://api-v2.soundcloud.com/users/{}/track_likes?limit=200&linked_partitioning=1",
            user.id
        ));

        for _ in 0..30 {
            let Some(url) = next_url.take() else { break };
            if all.len() >= 5000 {
                break;
            }
            let data = match self.api_get(&url, &[]).await {
                Ok(v) => v,
                Err(e) => {
                    if all.is_empty() {
                        return Err(e);
                    }
                    break;
                }
            };
            if let Some(coll) = data.get("collection").and_then(|c| c.as_array()) {
                for item in coll {
                    let raw = item.get("track").unwrap_or(item);
                    if let Some(t) = normalize_track(raw, true, None) {
                        if let Some(ref sid) = t.sc_id {
                            if seen.insert(sid.clone()) {
                                all.push(t);
                            }
                        }
                    }
                }
            }
            next_url = data
                .get("next_href")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
        }

        *self.cached_likes.lock().unwrap() = CachedLikes {
            fetched_at: Some(Instant::now()),
            tracks: all.clone(),
        };
        Ok(all)
    }

    pub async fn fetch_tracks_by_ids(&self, ids: &[String]) -> Vec<Track> {
        let mut out = Vec::new();
        for chunk in ids.chunks(50) {
            let joined = chunk.join(",");
            if let Ok(val) = self.api_get("/tracks", &[("ids", joined)]).await {
                if let Some(arr) = val.as_array() {
                    for item in arr {
                        if let Some(t) = normalize_track(item, false, None) {
                            out.push(t);
                        }
                    }
                }
            }
        }
        out
    }

    pub async fn get_my_playlists(&self) -> Result<Vec<Value>, String> {
        let user = self
            .get_me(false)
            .await?
            .ok_or_else(|| "Войди в аккаунт SoundCloud".to_string())?;
        let mut playlists = Vec::new();
        let mut seen = HashSet::new();

        for path in [
            format!("/users/{}/playlists_without_albums", user.id),
            format!("/users/{}/playlist_likes", user.id),
        ] {
            if let Ok(data) = self
                .api_get(&path, &[("limit", "50".to_string()), ("linked_partitioning", "1".to_string())])
                .await
            {
                if let Some(coll) = data.get("collection").and_then(|c| c.as_array()) {
                    for item in coll {
                        let pl = item.get("playlist").unwrap_or(item);
                        let Some(id_val) = pl.get("id") else { continue };
                        let id_str = id_val.to_string().trim_matches('"').to_string();
                        if !seen.insert(id_str.clone()) {
                            continue;
                        }
                        let art = pl
                            .get("artwork_url")
                            .and_then(|v| v.as_str())
                            .or_else(|| {
                                pl.get("tracks")
                                    .and_then(|t| t.as_array())
                                    .and_then(|a| a.first())
                                    .and_then(|t| t.get("artwork_url"))
                                    .and_then(|v| v.as_str())
                            });
                        let raw_ids: Vec<String> = pl
                            .get("tracks")
                            .and_then(|t| t.as_array())
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|x| x.get("id").map(|v| v.to_string().trim_matches('"').to_string()))
                                    .collect()
                            })
                            .unwrap_or_default();
                        let loaded_tracks: Vec<Track> = pl
                            .get("tracks")
                            .and_then(|t| t.as_array())
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|x| normalize_track(x, false, None))
                                    .collect()
                            })
                            .unwrap_or_default();
                        playlists.push(json!({
                            "id": id_str,
                            "title": pl.get("title").and_then(|v| v.as_str()).unwrap_or("Плейлист"),
                            "artist": pl.get("user").and_then(|u| u.get("username")).and_then(|v| v.as_str()).unwrap_or("SoundCloud"),
                            "artwork": upgrade_artwork(art),
                            "trackCount": pl.get("track_count").and_then(|v| v.as_u64()).unwrap_or(raw_ids.len() as u64),
                            "permalinkUrl": pl.get("permalink_url").and_then(|v| v.as_str()).unwrap_or(""),
                            "rawTrackIds": raw_ids,
                            "tracks": loaded_tracks,
                        }));
                    }
                }
            }
        }
        Ok(playlists)
    }

    pub async fn get_playlist_tracks(&self, id: Option<&str>, permalink_url: Option<&str>) -> Result<Value, String> {
        let data = if let Some(u) = permalink_url.filter(|s| !s.is_empty()) {
            self.api_get("/resolve", &[("url", u.to_string())]).await?
        } else if let Some(pid) = id.filter(|s| !s.is_empty()) {
            self.api_get(&format!("/playlists/{}", pid), &[]).await?
        } else {
            return Err("Не указан плейлист".to_string());
        };

        let mut loaded = Vec::new();
        let mut missing_ids = Vec::new();
        if let Some(arr) = data.get("tracks").and_then(|t| t.as_array()) {
            for item in arr {
                if let Some(t) = normalize_track(item, false, None) {
                    loaded.push(t);
                } else if let Some(idv) = item.get("id") {
                    missing_ids.push(idv.to_string().trim_matches('"').to_string());
                }
            }
        }
        if !missing_ids.is_empty() {
            let fetched = self.fetch_tracks_by_ids(&missing_ids[..missing_ids.len().min(100)]).await;
            loaded.extend(fetched);
        }
        Ok(json!({
            "title": data.get("title").and_then(|v| v.as_str()).unwrap_or("Плейлист"),
            "tracks": loaded
        }))
    }

    pub async fn get_my_stream(&self) -> Result<Vec<Track>, String> {
        if !self.has_auth() {
            return Err("Войди в аккаунт SoundCloud".to_string());
        }
        let data = self
            .api_get("/stream", &[("limit", "40".to_string()), ("linked_partitioning", "1".to_string())])
            .await?;
        let mut tracks = Vec::new();
        let mut seen = HashSet::new();
        if let Some(coll) = data.get("collection").and_then(|c| c.as_array()) {
            for item in coll {
                let kind = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
                let reposter = if kind.contains("repost") {
                    item.get("user")
                        .and_then(|u| u.get("username"))
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string())
                } else {
                    None
                };
                if let Some(raw) = item.get("track") {
                    if let Some(t) = normalize_track(raw, false, reposter) {
                        if let Some(ref sid) = t.sc_id {
                            if seen.insert(sid.clone()) {
                                tracks.push(t);
                            }
                        }
                    }
                }
            }
        }
        Ok(tracks)
    }

    pub async fn get_recommendations(&self) -> Value {
        let mut shelves = Vec::new();
        let mut wave_tracks = Vec::new();
        let mut trending = Vec::new();

        if self.has_auth() {
            if let Ok(data) = self
                .api_get("/mixed-selections", &[("variant_ids", String::new()), ("limit", "10".to_string())])
                .await
            {
                if let Some(coll) = data.get("collection").and_then(|c| c.as_array()) {
                    for shelf in coll {
                        let title = shelf.get("title").and_then(|v| v.as_str()).unwrap_or("Для тебя");
                        let desc = shelf.get("description").and_then(|v| v.as_str()).unwrap_or("");
                        let mut items = Vec::new();
                        let mut seen_item = HashSet::new();
                        if let Some(arr) = shelf.get("items").and_then(|i| i.get("collection")).and_then(|a| a.as_array()) {
                            for it in arr {
                                let it_id = it.get("id").or_else(|| it.get("urn")).map(|v| v.to_string()).unwrap_or_default();
                                let it_title = it.get("title").and_then(|v| v.as_str()).unwrap_or("Микс");
                                if !seen_item.insert(format!("{}:{}", it_id, it_title)) {
                                    continue;
                                }
                                let art = it.get("calculated_artwork_url").and_then(|v| v.as_str())
                                    .or_else(|| it.get("artwork_url").and_then(|v| v.as_str()))
                                    .or_else(|| {
                                        it.get("tracks").and_then(|t| t.as_array()).and_then(|a| a.first())
                                            .and_then(|t| t.get("artwork_url")).and_then(|v| v.as_str())
                                    });
                                let raw_ids: Vec<String> = it.get("tracks").and_then(|t| t.as_array())
                                    .map(|a| a.iter().filter_map(|x| x.get("id").map(|v| v.to_string().trim_matches('"').to_string())).collect())
                                    .unwrap_or_default();
                                let loaded: Vec<Track> = it.get("tracks").and_then(|t| t.as_array())
                                    .map(|a| a.iter().filter_map(|x| normalize_track(x, false, None)).collect())
                                    .unwrap_or_default();
                                items.push(json!({
                                    "id": it.get("id").map(|v| v.to_string().trim_matches('"').to_string()).unwrap_or_default(),
                                    "title": it_title,
                                    "subtitle": it.get("short_description").or_else(|| it.get("description")).and_then(|v| v.as_str()).unwrap_or(""),
                                    "artwork": upgrade_artwork(art),
                                    "permalinkUrl": it.get("permalink_url").and_then(|v| v.as_str()).unwrap_or(""),
                                    "trackCount": it.get("track_count").and_then(|v| v.as_u64()).unwrap_or(raw_ids.len() as u64),
                                    "rawTrackIds": raw_ids,
                                    "tracks": loaded,
                                }));
                            }
                        }
                        if !items.is_empty() {
                            shelves.push(json!({
                                "title": title,
                                "description": desc,
                                "items": items
                            }));
                        }
                    }
                }
            }

            // Build personalized Wave from recent likes
            if let Ok(likes) = self.get_my_likes(false).await {
                let liked_ids: HashSet<String> = likes.iter().filter_map(|t| t.sc_id.clone()).collect();
                let mut seen = HashSet::new();
                for seed in likes.iter().take(3) {
                    let Some(ref sid) = seed.sc_id else { continue };
                    if let Ok(rel) = self
                        .api_get(&format!("/tracks/{}/related", sid), &[("limit", "10".to_string())])
                        .await
                    {
                        if let Some(arr) = rel.get("collection").and_then(|c| c.as_array()) {
                            for item in arr {
                                if let Some(t) = normalize_track(item, false, None) {
                                    if let Some(ref tid) = t.sc_id {
                                        if !liked_ids.contains(tid) && seen.insert(tid.clone()) {
                                            wave_tracks.push(t);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        if shelves.is_empty() && wave_tracks.is_empty() {
            if let Ok(t) = self.search_tracks("phonk hip hop 2026", 18).await {
                trending = t;
            }
        }

        json!({
            "shelves": shelves,
            "waveTracks": wave_tracks,
            "trending": trending
        })
    }

    pub async fn generate_my_wave(
        &self,
        mode: &str,
        mood: &str,
        dj_target: Option<&DjMoodTarget>,
        shuffle_mgr: Option<&SmartShuffleManager>,
    ) -> Result<(Vec<Track>, Vec<String>), String> {
        let likes = self.get_my_likes(false).await.unwrap_or_default();
        let mut resolved_target = dj_target.cloned().unwrap_or_default();
        if resolved_target.mood.is_empty() {
            resolved_target.mood = mood.to_string();
        }
        if likes.is_empty() && !resolved_target.is_active() {
            return Err("В твоих любимых пока нет треков — поставь пару лайков или запусти ИИ-Диджея!".to_string());
        }

        let liked_ids: HashSet<String> = likes.iter().filter_map(|t| t.sc_id.clone()).collect();
        let prefer_ru = resolved_target.prefer_russian == Some(true);
        let energy_val = resolved_target.resolved_energy().unwrap_or(0.55);
        let dark_val = resolved_target.resolved_dark().unwrap_or(0.50);
        let prefer_hard = resolved_target.prefer_hard;

        let mut search_queries: Vec<&str> = Vec::new();
        match resolved_target.mood.as_str() {
            "chill" => {
                search_queries.push(if prefer_ru { "русский чилл лирика lo-fi спокойный" } else { "lofi chill ambient beats relax" });
                if dark_val >= 0.62 {
                    search_queries.push(if prefer_ru { "грустный чилл slowed reverb русский" } else { "sad chill slowed reverb ambient" });
                }
            }
            "energy" => {
                if prefer_hard == Some(true) {
                    search_queries.push(if prefer_ru { "русский фонк трэп бас жесткий" } else { "phonk drift hard bass trap 808" });
                } else {
                    search_queries.push(if prefer_ru { "русский днб клубный драйв электроника" } else { "liquid drum and bass house rave energy" });
                }
            }
            "night" => {
                search_queries.push(if prefer_ru { "ночной драйв постпанк slowed русский" } else { "night drive synthwave dark wave slowed" });
                if dark_val >= 0.65 {
                    search_queries.push("witch house dark trap night");
                }
            }
            "rap" => {
                search_queries.push(if prefer_ru { "русский рэп трэп андеграунд 2026" } else { "hip hop rap trap underground 2026" });
            }
            "rock" => {
                search_queries.push(if prefer_ru { "русский рок постпанк инди" } else { "indie rock alt rock post punk" });
            }
            _ => {
                if resolved_target.is_active() {
                    if energy_val >= 0.70 {
                        if prefer_hard == Some(true) {
                            search_queries.push(if prefer_ru { "русский фонк трэп 808 бас" } else { "phonk trap hard electronic bass" });
                        } else {
                            search_queries.push(if prefer_ru { "русский драйв электроника хип хоп" } else { "dance electronic drum and bass upbeat" });
                        }
                    } else if energy_val <= 0.40 {
                        if dark_val >= 0.62 {
                            search_queries.push(if prefer_ru { "русский грустный вайб ночь лирика" } else { "sad night lofi slowed ambient" });
                        } else {
                            search_queries.push(if prefer_ru { "русский чилл спокойный инди" } else { "chill lofi soft indie acoustic" });
                        }
                    } else if prefer_ru {
                        search_queries.push("русский инди рэп электроника 2026");
                    }
                }
            }
        }

        // Pick 5 fresh seed tracks from user's likes that ACTUALLY match the chosen mood/DJ profile!
        let seeds: Vec<Track> = if !likes.is_empty() {
            let mut used = self.recent_wave_seeds.lock().unwrap();
            let picked = if let Some(sm) = shuffle_mgr {
                sm.pick_dj_seeds(&likes, &resolved_target, &used, 5)
            } else {
                let mut fresh: Vec<Track> = likes
                    .iter()
                    .filter(|t| t.sc_id.as_deref().map(|id| !used.contains(id)).unwrap_or(false))
                    .cloned()
                    .collect();
                if fresh.len() < 5 {
                    used.clear();
                    fresh = likes.clone();
                }
                let mut rng = rand::thread_rng();
                fresh.shuffle(&mut rng);
                fresh.into_iter().take(5).collect()
            };
            if used.len() > likes.len().saturating_sub(3) {
                used.clear();
            }
            for p in &picked {
                if let Some(ref sid) = p.sc_id {
                    used.insert(sid.clone());
                }
            }
            picked
        } else {
            Vec::new()
        };

        let mut seed_artists: Vec<String> = Vec::new();
        for s in &seeds {
            if !s.artist.is_empty() && !seed_artists.contains(&s.artist) && seed_artists.len() < 3 {
                seed_artists.push(s.artist.clone());
            }
        }

        // Fetch related tracks for all seeds in parallel for instant wave generation!
        let futs = seeds.iter().filter_map(|s| s.sc_id.clone()).map(|sid| async move {
            self.api_get_public(&format!("/tracks/{}/related", sid), &[("limit", "15".to_string())])
                .await
        });
        let mut results = join_all(futs).await;

        // Also blend targeted mood/vibe search results!
        for mq in search_queries.into_iter().take(2) {
            let offset = (rand::random::<u32>() % 35).to_string();
            if let Ok(sr) = self
                .api_get_public(
                    "/search/tracks",
                    &[
                        ("q", mq.to_string()),
                        ("limit", "30".to_string()),
                        ("offset", offset),
                    ],
                )
                .await
            {
                results.push(Ok(sr));
            }
        }

        let mut raw_candidates: Vec<Track> = Vec::new();
        let mut seen_cand: HashSet<String> = HashSet::new();
        for res in results {
            if let Ok(rel) = res {
                if let Some(arr) = rel.get("collection").and_then(|c| c.as_array()) {
                    for item in arr {
                        // Skip geo-blocked or DRM-only tracks immediately so My Wave never stalls!
                        let policy = item.get("policy").and_then(|v| v.as_str()).unwrap_or("");
                        if policy == "BLOCK" {
                            continue;
                        }
                        if let Some(trans) = item.pointer("/media/transcodings").and_then(|v| v.as_array()) {
                            if !trans.is_empty() {
                                let has_playable = trans.iter().any(|tr| {
                                    let p = tr.pointer("/format/protocol").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
                                    !p.contains("encrypted")
                                });
                                if !has_playable {
                                    continue;
                                }
                            }
                        }
                        if let Some(t) = normalize_track(item, false, None) {
                            if let Some(ref tid) = t.sc_id {
                                if !liked_ids.contains(tid) && seen_cand.insert(tid.clone()) {
                                    raw_candidates.push(t);
                                }
                            }
                        }
                    }
                }
            }
        }

        if raw_candidates.is_empty() && likes.is_empty() {
            return Err("Не удалось подобрать похожие треки — попробуй нажать ещё раз".to_string());
        }

        // Exclude tracks from previous wave, then score & flow smoothly via DJ mood curation!
        let fresh_pool: Vec<Track> = {
            let mut recent_tracks = self.recent_wave_tracks.lock().unwrap();
            if recent_tracks.len() > 320 {
                recent_tracks.clear();
            }
            let filtered: Vec<Track> = raw_candidates
                .iter()
                .filter(|t| t.sc_id.as_deref().map(|id| !recent_tracks.contains(id)).unwrap_or(true))
                .cloned()
                .collect();
            if filtered.len() >= 14 {
                filtered
            } else {
                recent_tracks.clear();
                raw_candidates
            }
        };

        let mut combined_pool = fresh_pool;
        if mode == "mix" && !likes.is_empty() {
            let mut used_ids: HashSet<String> = combined_pool.iter().filter_map(|t| t.sc_id.clone()).collect();
            let fav_seeds = if let Some(sm) = shuffle_mgr {
                sm.pick_dj_seeds(&likes, &resolved_target, &HashSet::new(), 14)
            } else {
                let mut f = likes.clone();
                f.shuffle(&mut rand::thread_rng());
                f.into_iter().take(14).collect()
            };
            for fav in fav_seeds {
                if let Some(ref tid) = fav.sc_id {
                    if used_ids.insert(tid.clone()) {
                        combined_pool.push(fav);
                    }
                }
            }
        }

        let wave: Vec<Track> = if let Some(sm) = shuffle_mgr {
            sm.curate_dj_wave(combined_pool, &resolved_target, 36)
        } else {
            let mut rng = rand::thread_rng();
            combined_pool.shuffle(&mut rng);
            combined_pool.into_iter().take(36).collect()
        };

        {
            let mut recent_tracks = self.recent_wave_tracks.lock().unwrap();
            for t in &wave {
                if let Some(ref tid) = t.sc_id {
                    recent_tracks.insert(tid.clone());
                }
            }
        }

        Ok((wave, seed_artists))
    }

    /// Builds a fresh SoundCloud Station-style wave seeded from one specific track.
    /// Places the seed track first (when `include_seed` is true) followed by shuffled similar playable tracks.
    pub async fn generate_track_wave(
        &self,
        seed: &Track,
        include_seed: bool,
    ) -> Result<Vec<Track>, String> {
        let seed_id = seed
            .sc_id
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| "Волна по треку работает только для треков SoundCloud".to_string())?
            .to_string();

        let rel = self
            .api_get(
                &format!("/tracks/{}/related", urlencoding::encode(&seed_id)),
                &[("limit", "35".to_string())],
            )
            .await?;

        let mut candidates: Vec<Track> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        seen.insert(seed_id.clone());

        if let Some(arr) = rel.get("collection").and_then(|c| c.as_array()) {
            for item in arr {
                let policy = item.get("policy").and_then(|v| v.as_str()).unwrap_or("");
                if policy == "BLOCK" {
                    continue;
                }
                if let Some(trans) = item.pointer("/media/transcodings").and_then(|v| v.as_array()) {
                    if !trans.is_empty() {
                        let has_playable = trans.iter().any(|tr| {
                            let p = tr
                                .pointer("/format/protocol")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_lowercase();
                            !p.contains("encrypted")
                        });
                        if !has_playable {
                            continue;
                        }
                    }
                }
                if let Some(t) = normalize_track(item, false, None) {
                    if let Some(ref tid) = t.sc_id {
                        if seen.insert(tid.clone()) {
                            candidates.push(t);
                        }
                    }
                }
            }
        }

        let mut rng = rand::thread_rng();
        candidates.shuffle(&mut rng);

        // Cap max 3 tracks per artist so the wave stays varied yet faithful to the seed track
        let mut artist_counts: HashMap<String, usize> = HashMap::new();
        let mut filtered: Vec<Track> = Vec::new();
        for t in candidates {
            let akey = t.artist.to_lowercase();
            let cnt = artist_counts.entry(akey).or_insert(0);
            if *cnt >= 3 {
                continue;
            }
            *cnt += 1;
            filtered.push(t);
            if filtered.len() >= 34 {
                break;
            }
        }

        if filtered.is_empty() && !include_seed {
            return Err("Не удалось подобрать похожие треки для этого трека".to_string());
        }

        let mut out = Vec::with_capacity(filtered.len() + 1);
        if include_seed {
            out.push(seed.clone());
        }
        out.extend(filtered);
        Ok(out)
    }

    async fn send_official_like_request(
        &self,
        token: &str,
        track_ref: &str,
        liked: bool,
    ) -> Result<reqwest::Response, String> {
        let url = format!(
            "https://api.soundcloud.com/likes/tracks/{}",
            urlencoding::encode(track_ref)
        );
        let req = if liked {
            self.http.post(&url).body("")
        } else {
            self.http.delete(&url)
        };
        req.header(AUTHORIZATION, format!("OAuth {}", token))
            .header(ACCEPT, "application/json; charset=utf-8")
            .send()
            .await
            .map_err(|e| format!("Ошибка сети при лайке: {}", e))
    }

    pub async fn toggle_like(&self, track_id: &str, liked: bool) -> Result<Value, String> {
        let clean_id = track_id.trim();
        if clean_id.is_empty() {
            return Err("Некорректный ID трека".to_string());
        }
        let urn_ref = if clean_id.starts_with("soundcloud:tracks:") {
            clean_id.to_string()
        } else {
            format!("soundcloud:tracks:{}", clean_id)
        };
        let num_ref = clean_id.trim_start_matches("soundcloud:tracks:").to_string();

        let mut token = self.get_valid_official_token(false).await?;
        let mut resp = self
            .send_official_like_request(&token, &urn_ref, liked)
            .await?;

        // Retry once with refreshed token on 401 Unauthorized
        if resp.status().as_u16() == 401 {
            token = self.get_valid_official_token(true).await?;
            resp = self
                .send_official_like_request(&token, &urn_ref, liked)
                .await?;
        }

        // Fallback to numeric ID if URN returned 400 or 404
        let code = resp.status().as_u16();
        if (code == 400 || code == 404) && num_ref != urn_ref {
            resp = self
                .send_official_like_request(&token, &num_ref, liked)
                .await?;
        }

        let final_code = resp.status().as_u16();
        // Treat 2xx as success; also treat 409 (already liked) on POST or 404 on DELETE as idempotent success
        let ok = resp.status().is_success()
            || (liked && final_code == 409)
            || (!liked && final_code == 404);
        if !ok {
            if final_code == 429 {
                return Err("Лимит SoundCloud API: максимум 500 лайков в сутки — попробуй позже".to_string());
            }
            if final_code == 401 {
                return Err("OAUTH_REAUTH_REQUIRED: Токен Официального API устарел — переподключи в Настройках".to_string());
            }
            return Err(format!("Ошибка SoundCloud API ({})", final_code));
        }

        // Invalidate likes cache so next open reflects the change on SoundCloud
        self.cached_likes.lock().unwrap().fetched_at = None;
        Ok(json!({ "ok": true, "liked": liked }))
    }

    pub async fn search_tracks(&self, query: &str, limit: usize) -> Result<Vec<Track>, String> {
        let data = self
            .api_get(
                "/search/tracks",
                &[("q", query.to_string()), ("limit", limit.to_string())],
            )
            .await?;
        let mut tracks = Vec::new();
        if let Some(arr) = data.get("collection").and_then(|c| c.as_array()) {
            for item in arr {
                if let Some(t) = normalize_track(item, false, None) {
                    tracks.push(t);
                }
            }
        }
        Ok(tracks)
    }

    pub async fn resolve_url(&self, raw_url: &str) -> Result<Value, String> {
        let trimmed = raw_url.trim();
        let parsed = Url::parse(trimmed)
            .map_err(|_| "INVALID_SC_URL: Вставьте корректную ссылку SoundCloud".to_string())?;
        let host = parsed.host_str().unwrap_or("").to_lowercase();
        let allowed = host == "soundcloud.com"
            || host.ends_with(".soundcloud.com")
            || host == "soundcloud.app.goo.gl";
        if !allowed {
            return Err("INVALID_SC_URL: Поддерживаются только ссылки soundcloud.com и on.soundcloud.com".to_string());
        }

        // Follow short links (on.soundcloud.com)
        let mut final_url = trimmed.to_string();
        if host == "on.soundcloud.com" || host == "soundcloud.app.goo.gl" {
            if let Ok(r) = self.http.get(trimmed).send().await {
                final_url = r.url().to_string();
            }
        }

        let data = self.api_get("/resolve", &[("url", final_url)]).await?;
        let kind = data.get("kind").and_then(|v| v.as_str()).unwrap_or("track");
        let mut tracks = Vec::new();

        if kind == "track" {
            if let Some(t) = normalize_track(&data, false, None) {
                tracks.push(t);
            }
        } else if kind == "playlist" {
            let mut missing = Vec::new();
            if let Some(arr) = data.get("tracks").and_then(|t| t.as_array()) {
                for item in arr {
                    if let Some(t) = normalize_track(item, false, None) {
                        tracks.push(t);
                    } else if let Some(idv) = item.get("id") {
                        missing.push(idv.to_string().trim_matches('"').to_string());
                    }
                }
            }
            if !missing.is_empty() {
                tracks.extend(self.fetch_tracks_by_ids(&missing[..missing.len().min(60)]).await);
            }
        } else if kind == "user" {
            if let Some(uid) = data.get("id").and_then(|v| v.as_u64()) {
                if let Ok(ut) = self
                    .api_get(&format!("/users/{}/tracks", uid), &[("limit", "30".to_string())])
                    .await
                {
                    if let Some(arr) = ut.get("collection").and_then(|c| c.as_array()) {
                        for item in arr {
                            if let Some(t) = normalize_track(item, false, None) {
                                tracks.push(t);
                            }
                        }
                    }
                }
            }
        }

        Ok(json!({
            "kind": kind,
            "title": data.get("title").or_else(|| data.get("username")).and_then(|v| v.as_str()).unwrap_or("SoundCloud"),
            "tracks": tracks
        }))
    }

    pub async fn get_track_stream(&self, sc_id: &str) -> Result<StreamInfo, String> {
        // Fast RAM cache hit (< 1ms) for prefetched or recently played tracks!
        {
            let cache = self.stream_cache.lock().unwrap();
            if let Some(entry) = cache.get(sc_id) {
                if entry.fetched_at.elapsed() < Duration::from_secs(420) {
                    return Ok(entry.info.clone());
                }
            }
        }

        let data = self.api_get_public(&format!("/tracks/{}", sc_id), &[]).await?;
        let policy = data.get("policy").and_then(|v| v.as_str()).unwrap_or("");
        let duration_ms = data
            .get("duration")
            .or_else(|| data.get("full_duration"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let permalink_url = data
            .get("permalink_url")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let track_auth = data
            .get("track_authorization")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        if policy == "BLOCK" {
            return Ok(StreamInfo {
                blocked: true,
                reason: Some("Трек недоступен в регионе или заблокирован автором".to_string()),
                drm_only: false,
                url: None,
                protocol: String::new(),
                mime_type: String::new(),
                duration_ms,
                permalink_url,
            });
        }

        let transcodings = data
            .get("media")
            .and_then(|m| m.get("transcodings"))
            .and_then(|t| t.as_array())
            .cloned()
            .unwrap_or_default();

        // Filter out DRM-encrypted streams (cbc-encrypted-hls / ctr-encrypted-hls)
        let mut playable: Vec<&Value> = transcodings
            .iter()
            .filter(|tr| {
                let proto = tr
                    .get("format")
                    .and_then(|f| f.get("protocol"))
                    .and_then(|p| p.as_str())
                    .unwrap_or("")
                    .to_lowercase();
                !proto.contains("encrypted")
            })
            .collect();

        // Score transcodings: prefer full (non-snipped), progressive MP3, HLS MP4 (AAC), HLS MP3; avoid ogg/opus
        playable.sort_by(|a, b| {
            let score = |tr: &Value| -> i32 {
                let mut s = 0i32;
                if tr.get("snipped").and_then(|v| v.as_bool()).unwrap_or(false) {
                    s -= 120;
                }
                let p = tr
                    .pointer("/format/protocol")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_lowercase();
                let m = tr
                    .pointer("/format/mime_type")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_lowercase();
                if p == "progressive" {
                    s += 55;
                } else if p == "hls" {
                    s += 25;
                }
                if m.contains("audio/mp4") {
                    s += 35;
                } else if m.contains("audio/mpeg") {
                    s += 30;
                } else if m.contains("ogg") || m.contains("opus") {
                    s -= 25;
                }
                s
            };
            score(b).cmp(&score(a))
        });

        let auth_params: Vec<(&str, String)> = if track_auth.is_empty() {
            Vec::new()
        } else {
            vec![("track_authorization", track_auth.clone())]
        };

        let mut resolved_stream: Option<(String, String, String)> = None;
        for tr in &playable {
            let Some(tr_url) = tr.get("url").and_then(|v| v.as_str()) else {
                continue;
            };
            let protocol = tr
                .pointer("/format/protocol")
                .and_then(|v| v.as_str())
                .unwrap_or("hls")
                .to_string();
            let mime_type = tr
                .pointer("/format/mime_type")
                .and_then(|v| v.as_str())
                .unwrap_or("audio/mp4")
                .to_string();

            if let Ok(resolved) = self.api_get_public(tr_url, &auth_params).await {
                if let Some(media_url) = resolved
                    .get("url")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                {
                    resolved_stream = Some((media_url.to_string(), protocol, mime_type));
                    break;
                }
            }
        }

        // Official free-download fallback when author enabled direct downloads on SoundCloud
        if resolved_stream.is_none()
            && data.get("downloadable").and_then(|v| v.as_bool()).unwrap_or(false)
            && data.get("has_downloads_left").and_then(|v| v.as_bool()).unwrap_or(true)
        {
            if let Ok(dl) = self
                .api_get_public(&format!("/tracks/{}/download", sc_id), &[])
                .await
            {
                if let Some(uri) = dl
                    .get("redirectUri")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                {
                    resolved_stream = Some((
                        uri.to_string(),
                        "progressive".to_string(),
                        "audio/mpeg".to_string(),
                    ));
                }
            }
        }

        let info = if let Some((media_url, protocol, mime_type)) = resolved_stream {
            StreamInfo {
                blocked: false,
                reason: None,
                drm_only: false,
                url: Some(media_url),
                protocol,
                mime_type,
                duration_ms,
                permalink_url,
            }
        } else {
            StreamInfo {
                blocked: false,
                reason: None,
                drm_only: true,
                url: None,
                protocol: "drm".to_string(),
                mime_type: String::new(),
                duration_ms,
                permalink_url,
            }
        };

        {
            let mut cache = self.stream_cache.lock().unwrap();
            if cache.len() > 80 {
                cache.retain(|_, v| v.fetched_at.elapsed() < Duration::from_secs(300));
            }
            cache.insert(
                sc_id.to_string(),
                CachedStream {
                    fetched_at: Instant::now(),
                    info: info.clone(),
                },
            );
        }

        Ok(info)
    }

    pub fn is_allowed_proxy_url(target: &str) -> bool {
        let Ok(u) = Url::parse(target) else { return false };
        if u.scheme() != "https" && u.scheme() != "http" {
            return false;
        }
        let host = u.host_str().unwrap_or("").to_lowercase();
        host.ends_with(".sndcdn.com")
            || host == "sndcdn.com"
            || host.ends_with(".soundcloud.com")
            || host == "soundcloud.com"
            || host.ends_with(".soundcloud.cloud")
            || host == "soundcloud.cloud"
            || host.ends_with(".akamaized.net")
            || host.ends_with(".cloudfront.net")
            || host.ends_with(".fastly.net")
    }

    pub fn rewrite_m3u8(m3u8: &str, base_url: &str) -> String {
        let base = Url::parse(base_url).ok();
        let re_uri = Regex::new(r#"URI="([^"]+)""#).unwrap();
        let mut out = Vec::new();
        for raw_line in m3u8.lines() {
            let line = raw_line.trim();
            if line.is_empty() {
                out.push(String::new());
                continue;
            }
            if line.starts_with("#EXT-X-MAP:") {
                let replaced = re_uri.replace(line, |caps: &regex::Captures| {
                    let abs = base
                        .as_ref()
                        .and_then(|b| b.join(&caps[1]).ok())
                        .map(|u| u.to_string())
                        .unwrap_or_else(|| caps[1].to_string());
                    format!(r#"URI="/api/sc/proxy?url={}""#, urlencoding::encode(&abs))
                });
                out.push(replaced.to_string());
            } else if line.starts_with('#') {
                out.push(line.to_string());
            } else {
                let abs = base
                    .as_ref()
                    .and_then(|b| b.join(line).ok())
                    .map(|u| u.to_string())
                    .unwrap_or_else(|| line.to_string());
                out.push(format!("/api/sc/proxy?url={}", urlencoding::encode(&abs)));
            }
        }
        out.join("\n")
    }
}
