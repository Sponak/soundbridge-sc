use crate::models::Track;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_TRACK_STATS: usize = 500;
const MAX_ARTIST_STATS: usize = 300;
const MAX_GENRE_STATS: usize = 100;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackStatEntry {
    pub track: Track,
    pub plays: u64,
    pub seconds: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListeningStatsFile {
    #[serde(default)]
    total_seconds: u64,
    #[serde(default)]
    total_plays: u64,
    #[serde(default)]
    tracks: HashMap<String, TrackStatEntry>,
    #[serde(default)]
    artists: HashMap<String, u64>,
    #[serde(default)]
    genres: HashMap<String, u64>,
}

pub struct StatsManager {
    file: PathBuf,
    data: Mutex<ListeningStatsFile>,
    last_save_ms: AtomicU64,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

impl StatsManager {
    pub fn new(data_dir: &PathBuf) -> Self {
        let _ = fs::create_dir_all(data_dir);
        let file = data_dir.join("listening-stats.json");
        let data = fs::read_to_string(&file)
            .ok()
            .and_then(|s| serde_json::from_str::<ListeningStatsFile>(&s).ok())
            .unwrap_or_default();
        Self {
            file,
            data: Mutex::new(data),
            last_save_ms: AtomicU64::new(0),
        }
    }

    fn save_locked(&self, d: &ListeningStatsFile) {
        if let Ok(json) = serde_json::to_string(d) {
            let _ = fs::write(&self.file, json);
            self.last_save_ms.store(now_ms(), Ordering::SeqCst);
        }
    }

    pub fn record_play(&self, track: &Track) {
        let key = track.canonical_key();
        if key.is_empty() {
            return;
        }
        let mut d = self.data.lock().unwrap();
        d.total_plays = d.total_plays.saturating_add(1);

        if let Some(ent) = d.tracks.get_mut(&key) {
            ent.plays = ent.plays.saturating_add(1);
            ent.track = track.clone();
        } else {
            if d.tracks.len() >= MAX_TRACK_STATS {
                if let Some(min_k) = d
                    .tracks
                    .iter()
                    .min_by_key(|(_, v)| v.plays)
                    .map(|(k, _)| k.clone())
                {
                    d.tracks.remove(&min_k);
                }
            }
            d.tracks.insert(
                key,
                TrackStatEntry {
                    track: track.clone(),
                    plays: 1,
                    seconds: 0,
                },
            );
        }

        let artist = track.artist.trim().to_string();
        if !artist.is_empty() && artist != "SoundCloud" {
            if !d.artists.contains_key(&artist) && d.artists.len() >= MAX_ARTIST_STATS {
                if let Some(min_k) = d
                    .artists
                    .iter()
                    .min_by_key(|(_, v)| **v)
                    .map(|(k, _)| k.clone())
                {
                    d.artists.remove(&min_k);
                }
            }
            *d.artists.entry(artist).or_insert(0) += 1;
        }

        let genre = track.genre.trim().to_string();
        if !genre.is_empty() {
            if !d.genres.contains_key(&genre) && d.genres.len() >= MAX_GENRE_STATS {
                if let Some(min_k) = d
                    .genres
                    .iter()
                    .min_by_key(|(_, v)| **v)
                    .map(|(k, _)| k.clone())
                {
                    d.genres.remove(&min_k);
                }
            }
            *d.genres.entry(genre).or_insert(0) += 1;
        }

        self.save_locked(&d);
    }

    pub fn add_listen_seconds(&self, secs: u64, track: Option<&Track>) {
        if secs == 0 || secs > 30 {
            return;
        }
        let mut d = self.data.lock().unwrap();
        d.total_seconds = d.total_seconds.saturating_add(secs);
        if let Some(t) = track {
            let key = t.canonical_key();
            if let Some(ent) = d.tracks.get_mut(&key) {
                ent.seconds = ent.seconds.saturating_add(secs);
            }
        }
        // Save at most once every 20 seconds to avoid disk churn
        let now = now_ms();
        let prev = self.last_save_ms.load(Ordering::SeqCst);
        if now.saturating_sub(prev) >= 20_000 {
            self.save_locked(&d);
        }
    }

    pub fn get_summary(&self) -> Value {
        let d = self.data.lock().unwrap();
        let mut artists: Vec<(String, u64)> = d
            .artists
            .iter()
            .map(|(k, v)| (k.clone(), *v))
            .collect();
        artists.sort_by(|a, b| b.1.cmp(&a.1));
        artists.truncate(8);

        let mut tracks: Vec<TrackStatEntry> = d.tracks.values().cloned().collect();
        tracks.sort_by(|a, b| b.plays.cmp(&a.plays).then_with(|| b.seconds.cmp(&a.seconds)));
        tracks.truncate(12);

        let mut genres: Vec<(String, u64)> = d
            .genres
            .iter()
            .map(|(k, v)| (k.clone(), *v))
            .collect();
        genres.sort_by(|a, b| b.1.cmp(&a.1));
        genres.truncate(6);

        json!({
            "ok": true,
            "totalSeconds": d.total_seconds,
            "totalPlays": d.total_plays,
            "uniqueTracks": d.tracks.len(),
            "uniqueArtists": d.artists.len(),
            "topArtists": artists.into_iter().map(|(name, plays)| json!({ "name": name, "plays": plays })).collect::<Vec<_>>(),
            "topTracks": tracks,
            "topGenres": genres.into_iter().map(|(name, plays)| json!({ "name": name, "plays": plays })).collect::<Vec<_>>(),
        })
    }

    pub fn reset(&self) {
        let mut d = self.data.lock().unwrap();
        *d = ListeningStatsFile::default();
        self.save_locked(&d);
    }
}
