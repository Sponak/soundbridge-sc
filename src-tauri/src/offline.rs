use crate::models::Track;
use crate::soundcloud::{SoundCloudClient, UA};
use futures_util::stream::{self, StreamExt};
use regex::Regex;
use reqwest::header::USER_AGENT;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use url::Url;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineEntry {
    pub sc_id: String,
    pub title: String,
    pub artist: String,
    #[serde(default)]
    pub duration_ms: u64,
    #[serde(default)]
    pub genre: String,
    #[serde(default)]
    pub permalink_url: String,
    #[serde(default)]
    pub playback_count: u64,
    #[serde(default)]
    pub likes_count: u64,
    pub remote_artwork: Option<String>,
    pub audio_file: String,
    pub artwork_file: Option<String>,
    pub mime_type: String,
    pub size_bytes: u64,
    pub downloaded_at: u64,
}

pub struct OfflineManager {
    offline_dir: Mutex<PathBuf>,
    entries: Mutex<HashMap<String, OfflineEntry>>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn load_entries_from_dir(dir: &PathBuf) -> HashMap<String, OfflineEntry> {
    let _ = fs::create_dir_all(dir);
    let index_file = dir.join("index.json");
    let mut entries = HashMap::new();
    if let Ok(text) = fs::read_to_string(&index_file) {
        if let Ok(map) = serde_json::from_str::<HashMap<String, OfflineEntry>>(&text) {
            for (k, v) in map {
                if dir.join(&v.audio_file).exists() {
                    entries.insert(k, v);
                }
            }
        }
    }
    entries
}

impl OfflineManager {
    pub fn new_with_dir(offline_dir: PathBuf) -> Self {
        let entries = load_entries_from_dir(&offline_dir);
        Self {
            offline_dir: Mutex::new(offline_dir),
            entries: Mutex::new(entries),
        }
    }

    pub fn get_dir(&self) -> PathBuf {
        self.offline_dir.lock().unwrap().clone()
    }

    pub fn set_dir(&self, new_dir: PathBuf) -> Result<usize, String> {
        fs::create_dir_all(&new_dir)
            .map_err(|e| format!("Не удалось открыть или создать папку: {}", e))?;
        let new_entries = load_entries_from_dir(&new_dir);
        let cnt = new_entries.len();
        *self.offline_dir.lock().unwrap() = new_dir;
        *self.entries.lock().unwrap() = new_entries;
        Ok(cnt)
    }

    fn save_locked(&self, map: &HashMap<String, OfflineEntry>) {
        let dir = self.offline_dir.lock().unwrap().clone();
        if let Ok(s) = serde_json::to_string_pretty(map) {
            let _ = fs::write(dir.join("index.json"), s);
        }
    }

    pub fn get_entry(&self, sc_id: &str) -> Option<OfflineEntry> {
        let dir = self.offline_dir.lock().unwrap().clone();
        let map = self.entries.lock().unwrap();
        let e = map.get(sc_id)?.clone();
        if dir.join(&e.audio_file).exists() {
            Some(e)
        } else {
            None
        }
    }

    pub fn get_audio_path(&self, sc_id: &str) -> Option<PathBuf> {
        let dir = self.offline_dir.lock().unwrap().clone();
        let e = self.get_entry(sc_id)?;
        Some(dir.join(e.audio_file))
    }

    pub fn get_artwork_path(&self, sc_id: &str) -> Option<PathBuf> {
        let dir = self.offline_dir.lock().unwrap().clone();
        let e = self.get_entry(sc_id)?;
        let f = e.artwork_file?;
        let full = dir.join(f);
        if full.exists() { Some(full) } else { None }
    }

    pub fn list_tracks(&self) -> (Vec<Track>, u64, Vec<String>) {
        let dir = self.offline_dir.lock().unwrap().clone();
        let map = self.entries.lock().unwrap();
        let mut tracks = Vec::new();
        let mut total_bytes = 0u64;
        for e in map.values() {
            if !dir.join(&e.audio_file).exists() {
                continue;
            }
            total_bytes += e.size_bytes;
            let art = if e.artwork_file.is_some() {
                Some(format!("/api/offline/artwork/{}", urlencoding::encode(&e.sc_id)))
            } else {
                e.remote_artwork.clone()
            };
            tracks.push(Track {
                uid: format!("sc-{}", e.sc_id),
                source: "soundcloud".to_string(),
                sc_id: Some(e.sc_id.clone()),
                filename: None,
                stream_url: None,
                title: e.title.clone(),
                artist: e.artist.clone(),
                duration_ms: e.duration_ms,
                artwork: art,
                permalink_url: e.permalink_url.clone(),
                genre: e.genre.clone(),
                tag_list: String::new(),
                playback_count: e.playback_count,
                likes_count: e.likes_count,
                liked: false,
                reposted_by: None,
                offline: true,
                size_bytes: Some(e.size_bytes),
                downloaded_at: Some(e.downloaded_at),
            });
        }
        tracks.sort_by(|a, b| b.downloaded_at.cmp(&a.downloaded_at));
        let ids: Vec<String> = tracks.iter().filter_map(|t| t.sc_id.clone()).collect();
        (tracks, total_bytes, ids)
    }

    pub fn count(&self) -> usize {
        self.entries.lock().unwrap().len()
    }

    pub fn remove_track(&self, sc_id: &str) -> bool {
        let dir = self.offline_dir.lock().unwrap().clone();
        let mut map = self.entries.lock().unwrap();
        let Some(e) = map.remove(sc_id) else {
            return false;
        };
        let _ = fs::remove_file(dir.join(&e.audio_file));
        if let Some(ref art) = e.artwork_file {
            let _ = fs::remove_file(dir.join(art));
        }
        self.save_locked(&map);
        true
    }

    pub async fn download_track(
        &self,
        sc: &SoundCloudClient,
        track: &Track,
    ) -> Result<OfflineEntry, String> {
        let sc_id = track
            .sc_id
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "Не указан ID трека".to_string())?
            .to_string();

        if let Some(existing) = self.get_entry(&sc_id) {
            return Ok(existing);
        }

        let info = sc.get_track_stream(&sc_id).await?;
        if info.blocked {
            return Err(info
                .reason
                .unwrap_or_else(|| "Трек заблокирован в SoundCloud".to_string()));
        }
        let media_url = info
            .url
            .filter(|_| !info.drm_only)
            .ok_or_else(|| "Трек защищён DRM и не может быть сохранён офлайн".to_string())?;

        let http = sc.http().clone();
        let (audio_bytes, ext): (Vec<u8>, &str) = if info.protocol == "progressive" {
            let resp = http
                .get(&media_url)
                .header(USER_AGENT, UA)
                .send()
                .await
                .map_err(|e| format!("Ошибка скачивания: {}", e))?;
            if !resp.status().is_success() {
                return Err(format!("Ошибка скачивания ({})", resp.status().as_u16()));
            }
            let bytes = resp.bytes().await.map_err(|e| e.to_string())?.to_vec();
            (bytes, "mp3")
        } else {
            let mt = info.mime_type.to_lowercase();
            let ext = if mt.contains("mp4") {
                "m4a"
            } else if mt.contains("ogg") {
                "ogg"
            } else {
                "mp3"
            };
            let m3u_resp = http
                .get(&media_url)
                .header(USER_AGENT, UA)
                .send()
                .await
                .map_err(|e| format!("Ошибка HLS: {}", e))?;
            if !m3u_resp.status().is_success() {
                return Err(format!("Ошибка HLS ({})", m3u_resp.status().as_u16()));
            }
            let raw_bytes = m3u_resp.bytes().await.map_err(|e| e.to_string())?;
            let text = String::from_utf8_lossy(&raw_bytes);
            if !text.contains("#EXTM3U") {
                (raw_bytes.to_vec(), ext)
            } else {
                let base = Url::parse(&media_url).map_err(|e| e.to_string())?;
                let re_uri = Regex::new(r#"URI="([^"]+)""#).unwrap();
                let mut seg_urls = Vec::new();
                for raw_line in text.lines() {
                    let line = raw_line.trim();
                    if line.is_empty() {
                        continue;
                    }
                    if line.starts_with("#EXT-X-MAP:") {
                        if let Some(c) = re_uri.captures(line) {
                            if let Ok(u) = base.join(&c[1]) {
                                seg_urls.push(u.to_string());
                            }
                        }
                    } else if !line.starts_with('#') {
                        if let Ok(u) = base.join(line) {
                            seg_urls.push(u.to_string());
                        }
                    }
                }
                if seg_urls.is_empty() {
                    return Err("Не найдены аудиосегменты HLS".to_string());
                }
                let chunks: Vec<Result<Vec<u8>, String>> = stream::iter(seg_urls)
                    .map(|seg_url| {
                        let c = http.clone();
                        async move {
                            let mut last_err = String::new();
                            for attempt in 0..2 {
                                match c.get(&seg_url).header(USER_AGENT, UA).send().await {
                                    Ok(r) if r.status().is_success() => {
                                        match r.bytes().await {
                                            Ok(b) if !b.is_empty() => return Ok(b.to_vec()),
                                            Ok(_) => last_err = "Пустой сегмент HLS".to_string(),
                                            Err(e) => last_err = e.to_string(),
                                        }
                                    }
                                    Ok(r) => {
                                        last_err = format!("Ошибка сегмента {}", r.status().as_u16());
                                    }
                                    Err(e) => {
                                        last_err = e.to_string();
                                    }
                                }
                                if attempt == 0 {
                                    tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                                }
                            }
                            Err(last_err)
                        }
                    })
                    .buffered(6)
                    .collect()
                    .await;

                let mut combined = Vec::new();
                for ch in chunks {
                    combined.extend_from_slice(&ch?);
                }
                (combined, ext)
            }
        };

        if audio_bytes.len() < 2048 {
            return Err("Пустой аудиофайл".to_string());
        }

        let dir = self.offline_dir.lock().unwrap().clone();
        let _ = fs::create_dir_all(&dir);
        let audio_file = format!("sc_{}.{}", sc_id, ext);
        fs::write(dir.join(&audio_file), &audio_bytes)
            .map_err(|e| format!("Ошибка записи на диск: {}", e))?;

        let mut artwork_file = None;
        if let Some(ref art_url) = track.artwork {
            if art_url.starts_with("http") {
                if let Ok(r) = http.get(art_url).header(USER_AGENT, UA).send().await {
                    if r.status().is_success() {
                        if let Ok(b) = r.bytes().await {
                            if b.len() > 200 {
                                let af = format!("art_{}.jpg", sc_id);
                                if fs::write(dir.join(&af), &b).is_ok() {
                                    artwork_file = Some(af);
                                }
                            }
                        }
                    }
                }
            }
        }

        let mime_type = match ext {
            "mp3" => "audio/mpeg",
            "ogg" => "audio/ogg",
            _ => "audio/mp4",
        }
        .to_string();

        let entry = OfflineEntry {
            sc_id: sc_id.clone(),
            title: track.title.clone(),
            artist: track.artist.clone(),
            duration_ms: if track.duration_ms > 0 {
                track.duration_ms
            } else {
                info.duration_ms
            },
            genre: track.genre.clone(),
            permalink_url: if !track.permalink_url.is_empty() {
                track.permalink_url.clone()
            } else {
                info.permalink_url
            },
            playback_count: track.playback_count,
            likes_count: track.likes_count,
            remote_artwork: track.artwork.clone(),
            audio_file,
            artwork_file,
            mime_type,
            size_bytes: audio_bytes.len() as u64,
            downloaded_at: now_ms(),
        };

        let mut map = self.entries.lock().unwrap();
        map.insert(sc_id, entry.clone());
        self.save_locked(&map);
        Ok(entry)
    }
}
