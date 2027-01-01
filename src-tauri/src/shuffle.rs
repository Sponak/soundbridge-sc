use crate::models::Track;
use rand::seq::SliceRandom;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Default, Serialize, Deserialize)]
struct HistoryFile {
    #[serde(default)]
    played: HashMap<String, u64>,
}

pub struct SmartShuffleManager {
    history_file: PathBuf,
    played: Mutex<HashMap<String, u64>>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

impl SmartShuffleManager {
    pub fn new(data_dir: &PathBuf) -> Self {
        let _ = fs::create_dir_all(data_dir);
        let history_file = data_dir.join("played-history.json");
        let mut played = HashMap::new();
        if let Ok(text) = fs::read_to_string(&history_file) {
            if let Ok(parsed) = serde_json::from_str::<HistoryFile>(&text) {
                played = parsed.played;
            }
        }
        Self {
            history_file,
            played: Mutex::new(played),
        }
    }

    fn save_locked(&self, map: &HashMap<String, u64>) {
        let payload = HistoryFile { played: map.clone() };
        if let Ok(json) = serde_json::to_string_pretty(&payload) {
            let _ = fs::write(&self.history_file, json);
        }
    }

    pub fn mark_played(&self, track: &Track) -> Option<String> {
        let key = track.canonical_key();
        if key.is_empty() {
            return None;
        }
        let mut map = self.played.lock().unwrap();
        map.insert(key.clone(), now_ms());
        self.save_locked(&map);
        Some(key)
    }

    pub fn get_played_keys(&self) -> Vec<String> {
        self.played.lock().unwrap().keys().cloned().collect()
    }

    pub fn played_count(&self) -> usize {
        self.played.lock().unwrap().len()
    }

    pub fn reset_all(&self) {
        let mut map = self.played.lock().unwrap();
        map.clear();
        self.save_locked(&map);
    }

    pub fn fisher_yates(tracks: &[Track]) -> Vec<Track> {
        let mut out = tracks.to_vec();
        let mut rng = rand::thread_rng();
        out.shuffle(&mut rng);
        out
    }

    pub fn build_smart_shuffle_queue(&self, tracks: &[Track]) -> (Vec<Track>, usize, bool) {
        let total = tracks.len();
        if total == 0 {
            return (Vec::new(), 0, false);
        }
        let mut map = self.played.lock().unwrap();
        let unplayed: Vec<Track> = tracks
            .iter()
            .filter(|t| !map.contains_key(&t.canonical_key()))
            .cloned()
            .collect();
        if unplayed.is_empty() {
            for t in tracks {
                map.remove(&t.canonical_key());
            }
            self.save_locked(&map);
            drop(map);
            return (Self::fisher_yates(tracks), total, true);
        }
        drop(map);
        (Self::fisher_yates(&unplayed), total, false)
    }

    pub fn get_stats(&self, tracks: &[Track]) -> serde_json::Value {
        let map = self.played.lock().unwrap();
        let played = tracks
            .iter()
            .filter(|t| map.contains_key(&t.canonical_key()))
            .count();
        let total = tracks.len();
        serde_json::json!({
            "total": total,
            "played": played,
            "remaining": total.saturating_sub(played)
        })
    }
}
