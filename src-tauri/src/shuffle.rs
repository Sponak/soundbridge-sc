use crate::models::{AudioVibeProfile, RecentHistoryEntry, Track};
use rand::seq::SliceRandom;
use rand::Rng;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

pub const MAX_RECENT_HISTORY: usize = 80;
const MAX_VIBE_CACHE_ENTRIES: usize = 600;

#[derive(Debug, Default, Serialize, Deserialize)]
struct HistoryFile {
    #[serde(default)]
    played: HashMap<String, u64>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct RecentHistoryFile {
    #[serde(default)]
    items: Vec<RecentHistoryEntry>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct VibeCacheFile {
    #[serde(default)]
    profiles: HashMap<String, AudioVibeProfile>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum VibeCluster {
    Phonk,
    TrapRap,
    ChillLofi,
    NightSynth,
    RockIndie,
    ElectronicDnb,
    PopVocal,
    Unknown,
}

#[derive(Debug, Clone)]
pub struct VibeVector {
    energy: f32,
    dark: f32,
    cluster: VibeCluster,
    cyrillic: bool,
    audio: Option<AudioVibeProfile>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DjMoodTarget {
    #[serde(default)]
    pub mood: String,
    #[serde(default)]
    pub target_energy: Option<f32>,
    #[serde(default)]
    pub target_dark: Option<f32>,
    #[serde(default)]
    pub prefer_russian: Option<bool>,
    #[serde(default)]
    pub prefer_hard: Option<bool>,
}

impl DjMoodTarget {
    pub fn resolved_energy(&self) -> Option<f32> {
        if let Some(e) = self.target_energy {
            return Some(e.clamp(0.05, 0.98));
        }
        match self.mood.as_str() {
            "chill" => Some(0.24),
            "night" => Some(0.42),
            "rap" => Some(0.66),
            "rock" => Some(0.72),
            "energy" => Some(0.88),
            _ => None,
        }
    }

    pub fn resolved_dark(&self) -> Option<f32> {
        if let Some(d) = self.target_dark {
            return Some(d.clamp(0.05, 0.98));
        }
        match self.mood.as_str() {
            "night" => Some(0.80),
            "chill" => Some(0.50),
            "energy" => Some(0.62),
            "rap" => Some(0.64),
            "rock" => Some(0.56),
            _ => None,
        }
    }

    pub fn is_active(&self) -> bool {
        (self.mood != "all" && !self.mood.is_empty())
            || self.target_energy.is_some()
            || self.target_dark.is_some()
            || self.prefer_russian.is_some()
            || self.prefer_hard.is_some()
    }
}

pub struct SmartShuffleManager {
    history_file: PathBuf,
    recent_file: PathBuf,
    vibe_cache_file: PathBuf,
    played: Mutex<HashMap<String, u64>>,
    recent: Mutex<Vec<RecentHistoryEntry>>,
    vibe_cache: Mutex<HashMap<String, AudioVibeProfile>>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn has_cyrillic(s: &str) -> bool {
    s.chars().any(|c| ('\u{0400}'..='\u{04FF}').contains(&c))
}

fn contains_any(hay: &str, needles: &[&str]) -> bool {
    needles.iter().any(|n| hay.contains(n))
}

fn cluster_affinity(a: VibeCluster, b: VibeCluster) -> f32 {
    if a == VibeCluster::Unknown || b == VibeCluster::Unknown {
        return 0.04;
    }
    if a == b {
        return 0.32;
    }
    use VibeCluster::*;
    match (a, b) {
        (Phonk, TrapRap) | (TrapRap, Phonk) => 0.16,
        (Phonk, ElectronicDnb) | (ElectronicDnb, Phonk) => 0.18,
        (Phonk, NightSynth) | (NightSynth, Phonk) => 0.14,
        (TrapRap, ChillLofi) | (ChillLofi, TrapRap) => 0.12,
        (ChillLofi, NightSynth) | (NightSynth, ChillLofi) => 0.20,
        (ChillLofi, PopVocal) | (PopVocal, ChillLofi) => 0.14,
        (NightSynth, ElectronicDnb) | (ElectronicDnb, NightSynth) => 0.18,
        (NightSynth, RockIndie) | (RockIndie, NightSynth) => 0.14,
        (RockIndie, PopVocal) | (PopVocal, RockIndie) => 0.12,
        (PopVocal, ElectronicDnb) | (ElectronicDnb, PopVocal) => 0.12,
        _ => -0.06,
    }
}

fn analyze_track_vibe(track: &Track, audio: Option<AudioVibeProfile>) -> VibeVector {
    let text = format!(
        "{} {} {} {}",
        track.genre.to_lowercase(),
        track.tag_list.to_lowercase(),
        track.title.to_lowercase(),
        track.artist.to_lowercase()
    );

    let cluster = if contains_any(
        &text,
        &[
            "phonk", "фонк", "memphis", "drift", "brazilian", "funk", "cowbell", "808", "sigilkore",
            "krushclub", "jumpstyle",
        ],
    ) {
        VibeCluster::Phonk
    } else if contains_any(
        &text,
        &[
            "lofi", "lo-fi", "chill", "ambient", "study", "sleep", "relax", "acoustic", "piano",
            "instrumental", "downtempo", "чилл", "лоуфай",
        ],
    ) {
        VibeCluster::ChillLofi
    } else if contains_any(
        &text,
        &[
            "synthwave", "retrowave", "darkwave", "witch house", "wave", "night drive", "cyberpunk",
            "vaporwave", "post-punk", "постпанк", "пост-панк", "coldwave", "shoegaze",
        ],
    ) {
        VibeCluster::NightSynth
    } else if contains_any(
        &text,
        &[
            "dnb", "drum and bass", "drum & bass", "jungle", "breakcore", "hardstyle", "techno",
            "trance", "house", "edm", "dubstep", "rave", "electronic", "hyperpop", "electro",
            "garage", "ukg",
        ],
    ) {
        VibeCluster::ElectronicDnb
    } else if contains_any(
        &text,
        &[
            "rock", "metal", "punk", "indie", "grunge", "alt", "alternative", "guitar", "рок",
            "метал", "панк", "инди", "emo",
        ],
    ) {
        VibeCluster::RockIndie
    } else if contains_any(
        &text,
        &[
            "trap", "rap", "hip-hop", "hip hop", "hiphop", "drill", "plugg", "pluggn", "cloud",
            "rage", "opium", "underground", "рэп", "трэп", "хип-хоп", "кальян",
        ],
    ) {
        VibeCluster::TrapRap
    } else if contains_any(&text, &["pop", "vocal", "r&b", "rnb", "soul", "поп", "лирика"]) {
        VibeCluster::PopVocal
    } else {
        VibeCluster::Unknown
    };

    let (mut energy, mut dark) = match cluster {
        VibeCluster::Phonk => (0.86f32, 0.78f32),
        VibeCluster::ElectronicDnb => (0.84, 0.45),
        VibeCluster::RockIndie => (0.70, 0.56),
        VibeCluster::TrapRap => (0.64, 0.62),
        VibeCluster::NightSynth => (0.48, 0.74),
        VibeCluster::PopVocal => (0.52, 0.34),
        VibeCluster::ChillLofi => (0.24, 0.48),
        VibeCluster::Unknown => (0.54, 0.50),
    };

    // Modifiers from title/tags (slowed, sped up, sad, aggressive, etc.)
    if contains_any(&text, &["slowed", "reverb", "замедл", "slow", "chopped"]) {
        energy -= 0.24;
        dark += 0.16;
    }
    if contains_any(&text, &["sped up", "speed up", "nightcore", "ускор", "fast"]) {
        energy += 0.22;
        dark -= 0.08;
    }
    if contains_any(&text, &["sad", "груст", "depress", "lonely", "cry", "pain", "боль", "тоска", "ночь", "night", "dark", "тёмн"]) {
        dark += 0.22;
        energy -= 0.08;
    }
    if contains_any(&text, &["hard", "rage", "aggressive", "bass boosted", "distort", "extreme", "ultra", "slayer", "hell", "kill"]) {
        energy += 0.18;
        dark += 0.14;
    }
    if contains_any(&text, &["chill", "soft", "calm", "sleep", "dream", "warm", "нежно", "спокой"]) {
        energy -= 0.20;
    }
    if contains_any(&text, &["party", "summer", "happy", "dance", "club", "лето", "танц"]) {
        energy += 0.12;
        dark -= 0.22;
    }

    // Layer 2: blend real measured audio energy when cached
    if let Some(ref ap) = audio {
        let audio_e = ap.energy.clamp(0.0, 1.0);
        energy = energy * 0.58 + audio_e * 0.42;
        // Sub-heavy + lower highs tends to feel darker/heavier
        let bass_weight = (ap.sub - ap.high).clamp(-0.5, 0.5);
        dark = (dark + bass_weight * 0.25).clamp(0.0, 1.0);
    }

    VibeVector {
        energy: energy.clamp(0.0, 1.0),
        dark: dark.clamp(0.0, 1.0),
        cluster,
        cyrillic: has_cyrillic(&track.title) || has_cyrillic(&track.artist),
        audio,
    }
}

fn spectral_similarity(a: &AudioVibeProfile, b: &AudioVibeProfile) -> f32 {
    let diff = (a.sub - b.sub).abs()
        + (a.low - b.low).abs()
        + (a.mid - b.mid).abs()
        + (a.high - b.high).abs()
        + (a.energy - b.energy).abs();
    (1.0 - (diff / 2.2)).clamp(0.0, 1.0)
}

fn vibe_compatibility(
    cur: &VibeVector,
    cand: &VibeVector,
    cand_track: &Track,
    recent_artists: &[String],
    related_ids: Option<&HashSet<String>>,
    disliked: Option<&VibeVector>,
    drift_step: bool,
) -> f32 {
    let mut score = 0.0f32;

    // Layer 1: genre cluster + energy + dark/atmosphere + scene/language
    score += cluster_affinity(cur.cluster, cand.cluster);
    let e_sim = 1.0 - (cur.energy - cand.energy).abs();
    let d_sim = 1.0 - (cur.dark - cand.dark).abs();
    if drift_step {
        // Gentle natural drift: slightly prefer neighboring energy instead of identical
        let drift_e = 1.0 - ((cur.energy - cand.energy).abs() - 0.16).abs();
        score += drift_e * 0.24 + d_sim * 0.14;
    } else {
        score += e_sim * 0.28 + d_sim * 0.16;
    }

    if cur.cyrillic == cand.cyrillic {
        score += 0.08;
    }

    // Layer 2: real FFT audio fingerprint similarity
    if let (Some(ref a1), Some(ref a2)) = (&cur.audio, &cand.audio) {
        score += spectral_similarity(a1, a2) * 0.30;
    }

    // Layer 3: SoundCloud /tracks/{id}/related overlap bonus
    if let Some(rel) = related_ids {
        if let Some(ref sid) = cand_track.sc_id {
            if rel.contains(sid) {
                score += 0.35;
            }
        }
    }

    // Anti-artist repeat penalty
    let cand_artist = cand_track.artist.trim().to_lowercase();
    if !cand_artist.is_empty() {
        for (idx, a) in recent_artists.iter().rev().take(3).enumerate() {
            if a == &cand_artist {
                score -= match idx {
                    0 => 0.48,
                    1 => 0.32,
                    _ => 0.18,
                };
                break;
            }
        }
    }

    // Quick-skip penalty: push away from the vibe of a track skipped within ~7s
    if let Some(dis) = disliked {
        let dis_sim = (1.0 - (dis.energy - cand.energy).abs()) * 0.5
            + (1.0 - (dis.dark - cand.dark).abs()) * 0.3
            + if dis.cluster == cand.cluster && dis.cluster != VibeCluster::Unknown {
                0.2
            } else {
                0.0
            };
        if dis_sim > 0.65 {
            score -= (dis_sim - 0.5) * 0.70;
        }
    }

    score
}

impl SmartShuffleManager {
    pub fn new(data_dir: &PathBuf) -> Self {
        let _ = fs::create_dir_all(data_dir);
        let history_file = data_dir.join("played-history.json");
        let recent_file = data_dir.join("recent-history.json");
        let vibe_cache_file = data_dir.join("vibe-cache.json");

        let mut played = HashMap::new();
        if let Ok(text) = fs::read_to_string(&history_file) {
            if let Ok(parsed) = serde_json::from_str::<HistoryFile>(&text) {
                played = parsed.played;
            }
        }

        let mut recent = Vec::new();
        if let Ok(text) = fs::read_to_string(&recent_file) {
            if let Ok(mut parsed) = serde_json::from_str::<RecentHistoryFile>(&text) {
                parsed.items.truncate(MAX_RECENT_HISTORY);
                recent = parsed.items;
            }
        }

        let mut vibe_cache = HashMap::new();
        if let Ok(text) = fs::read_to_string(&vibe_cache_file) {
            if let Ok(parsed) = serde_json::from_str::<VibeCacheFile>(&text) {
                vibe_cache = parsed.profiles;
            }
        }

        Self {
            history_file,
            recent_file,
            vibe_cache_file,
            played: Mutex::new(played),
            recent: Mutex::new(recent),
            vibe_cache: Mutex::new(vibe_cache),
        }
    }

    fn save_locked(&self, map: &HashMap<String, u64>) {
        let payload = HistoryFile { played: map.clone() };
        if let Ok(json) = serde_json::to_string_pretty(&payload) {
            let _ = fs::write(&self.history_file, json);
        }
    }

    fn save_recent_locked(&self, items: &[RecentHistoryEntry]) {
        let payload = RecentHistoryFile {
            items: items.to_vec(),
        };
        if let Ok(json) = serde_json::to_string(&payload) {
            let _ = fs::write(&self.recent_file, json);
        }
    }

    fn save_vibe_cache_locked(&self, map: &HashMap<String, AudioVibeProfile>) {
        let payload = VibeCacheFile {
            profiles: map.clone(),
        };
        if let Ok(json) = serde_json::to_string(&payload) {
            let _ = fs::write(&self.vibe_cache_file, json);
        }
    }

    pub fn record_recent_play(&self, track: &Track) {
        let key = track.canonical_key();
        if key.is_empty() {
            return;
        }
        let mut items = self.recent.lock().unwrap();
        items.retain(|e| e.track.canonical_key() != key);
        items.insert(
            0,
            RecentHistoryEntry {
                track: track.clone(),
                played_at: now_ms(),
            },
        );
        if items.len() > MAX_RECENT_HISTORY {
            items.truncate(MAX_RECENT_HISTORY);
        }
        self.save_recent_locked(&items);
    }

    pub fn get_recent_history(&self) -> Vec<RecentHistoryEntry> {
        self.recent.lock().unwrap().clone()
    }

    pub fn clear_recent_history(&self) {
        let mut items = self.recent.lock().unwrap();
        items.clear();
        self.save_recent_locked(&items);
    }

    pub fn record_audio_vibe(&self, key: &str, profile: AudioVibeProfile) {
        if key.is_empty() {
            return;
        }
        let clean = AudioVibeProfile {
            sub: profile.sub.clamp(0.0, 1.0),
            low: profile.low.clamp(0.0, 1.0),
            mid: profile.mid.clamp(0.0, 1.0),
            high: profile.high.clamp(0.0, 1.0),
            energy: profile.energy.clamp(0.0, 1.0),
        };
        let mut map = self.vibe_cache.lock().unwrap();
        if let Some(prev) = map.get_mut(key) {
            prev.sub = prev.sub * 0.5 + clean.sub * 0.5;
            prev.low = prev.low * 0.5 + clean.low * 0.5;
            prev.mid = prev.mid * 0.5 + clean.mid * 0.5;
            prev.high = prev.high * 0.5 + clean.high * 0.5;
            prev.energy = prev.energy * 0.5 + clean.energy * 0.5;
        } else {
            if map.len() >= MAX_VIBE_CACHE_ENTRIES {
                if let Some(drop_key) = map.keys().next().cloned() {
                    map.remove(&drop_key);
                }
            }
            map.insert(key.to_string(), clean);
        }
        self.save_vibe_cache_locked(&map);
    }

    pub fn build_vibe_chain(
        &self,
        anchor: &Track,
        candidates: &[Track],
        initial_recent_artists: &[String],
        related_ids: Option<&HashSet<String>>,
        disliked_track: Option<&Track>,
    ) -> Vec<Track> {
        if candidates.len() <= 1 {
            return candidates.to_vec();
        }

        let audio_snapshot = self.vibe_cache.lock().unwrap().clone();
        let get_vibe = |t: &Track| -> VibeVector {
            let ap = audio_snapshot.get(&t.canonical_key()).cloned();
            analyze_track_vibe(t, ap)
        };

        let mut cur_vibe = get_vibe(anchor);
        let disliked_vibe = disliked_track.map(|t| get_vibe(t));
        let mut pool: Vec<(Track, VibeVector)> = candidates
            .iter()
            .cloned()
            .map(|t| {
                let v = get_vibe(&t);
                (t, v)
            })
            .collect();

        let mut recent_artists: Vec<String> = initial_recent_artists
            .iter()
            .map(|s| s.trim().to_lowercase())
            .collect();
        let anchor_art = anchor.artist.trim().to_lowercase();
        if !anchor_art.is_empty() {
            recent_artists.push(anchor_art);
        }

        let mut rng = rand::thread_rng();
        let mut out = Vec::with_capacity(pool.len());

        let mut step = 0usize;
        while !pool.is_empty() {
            let use_rel = if step < 3 { related_ids } else { None };
            let use_disliked = if step < 2 { disliked_vibe.as_ref() } else { None };
            let drift_step = step > 0 && step % 6 == 0;

            let mut scored: Vec<(usize, f32)> = pool
                .iter()
                .enumerate()
                .map(|(i, (t, v))| {
                    let s = vibe_compatibility(
                        &cur_vibe,
                        v,
                        t,
                        &recent_artists,
                        use_rel,
                        use_disliked,
                        drift_step,
                    );
                    (i, s)
                })
                .collect();

            scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));

            // Weighted Top-K selection for organic, non-repetitive vibe flow
            let k = scored.len().min(6);
            let top = &scored[..k];
            let min_s = top.last().map(|x| x.1).unwrap_or(0.0);
            let weights: Vec<f32> = top
                .iter()
                .enumerate()
                .map(|(rank, (_, s))| ((s - min_s).max(0.0) + 0.12) / (1.0 + (rank as f32) * 0.22))
                .collect();
            let total_w: f32 = weights.iter().sum();
            let mut pick_r = rng.gen::<f32>() * total_w;
            let mut chosen_slot = 0usize;
            for (idx, w) in weights.iter().enumerate() {
                pick_r -= *w;
                if pick_r <= 0.0 {
                    chosen_slot = idx;
                    break;
                }
            }
            let pool_idx = top[chosen_slot].0;
            let (picked_track, picked_vibe) = pool.swap_remove(pool_idx);
            let p_art = picked_track.artist.trim().to_lowercase();
            if !p_art.is_empty() {
                recent_artists.push(p_art);
                if recent_artists.len() > 6 {
                    recent_artists.remove(0);
                }
            }
            cur_vibe = picked_vibe;
            out.push(picked_track);
            step += 1;
        }

        out
    }

    pub fn vibe_shuffle_collection(
        &self,
        tracks: &[Track],
        seed_track: Option<&Track>,
        related_ids: Option<&HashSet<String>>,
    ) -> Vec<Track> {
        if tracks.len() <= 1 {
            return tracks.to_vec();
        }
        let mut rng = rand::thread_rng();
        // If we have a currently playing track, start the vibe chain near its vibe; otherwise random opener!
        let start_idx = if let Some(seed) = seed_track {
            let chain = self.build_vibe_chain(seed, tracks, &[], related_ids, None);
            return chain;
        } else {
            rng.gen_range(0..tracks.len())
        };
        let first = tracks[start_idx].clone();
        let rest: Vec<Track> = tracks
            .iter()
            .enumerate()
            .filter(|(i, _)| *i != start_idx)
            .map(|(_, t)| t.clone())
            .collect();
        let mut out = Vec::with_capacity(tracks.len());
        out.push(first.clone());
        out.extend(self.build_vibe_chain(&first, &rest, &[], related_ids, None));
        out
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

    pub fn score_track_for_dj(&self, track: &Track, target: &DjMoodTarget) -> f32 {
        let ap = self
            .vibe_cache
            .lock()
            .unwrap()
            .get(&track.canonical_key())
            .cloned();
        let v = analyze_track_vibe(track, ap);
        let mut score = 0.0f32;

        if let Some(te) = target.resolved_energy() {
            score += (1.0 - (v.energy - te).abs()) * 1.15;
        }
        if let Some(td) = target.resolved_dark() {
            score += (1.0 - (v.dark - td).abs()) * 0.70;
        }

        // Cluster alignment with chosen mood
        use VibeCluster::*;
        score += match target.mood.as_str() {
            "chill" => match v.cluster {
                ChillLofi => 0.75,
                NightSynth | PopVocal => 0.25,
                Phonk | ElectronicDnb => -0.65,
                RockIndie => -0.30,
                _ => 0.0,
            },
            "energy" => match v.cluster {
                Phonk | ElectronicDnb => 0.75,
                TrapRap | RockIndie => 0.25,
                ChillLofi => -0.75,
                NightSynth => -0.25,
                _ => 0.0,
            },
            "night" => match v.cluster {
                NightSynth => 0.75,
                ChillLofi | Phonk => 0.25,
                PopVocal => -0.30,
                _ => 0.0,
            },
            "rap" => match v.cluster {
                TrapRap => 0.75,
                Phonk => 0.30,
                RockIndie | ElectronicDnb => -0.35,
                _ => 0.0,
            },
            "rock" => match v.cluster {
                RockIndie => 0.80,
                NightSynth => 0.20,
                Phonk | TrapRap => -0.40,
                _ => 0.0,
            },
            _ => 0.0,
        };

        if let Some(hard) = target.prefer_hard {
            if hard {
                match v.cluster {
                    Phonk | TrapRap | ElectronicDnb | RockIndie => score += 0.45,
                    ChillLofi | PopVocal => score -= 0.55,
                    _ => {}
                }
                if v.energy >= 0.70 {
                    score += 0.35;
                }
            } else {
                match v.cluster {
                    ChillLofi | PopVocal | NightSynth => score += 0.40,
                    Phonk => score -= 0.45,
                    _ => {}
                }
                if v.energy <= 0.62 {
                    score += 0.25;
                }
            }
        }

        if let Some(ru) = target.prefer_russian {
            if ru {
                score += if v.cyrillic { 0.85 } else { -0.35 };
            } else {
                score += if !v.cyrillic { 0.45 } else { -0.55 };
            }
        }

        score
    }

    pub fn pick_dj_seeds(
        &self,
        likes: &[Track],
        target: &DjMoodTarget,
        used: &HashSet<String>,
        count: usize,
    ) -> Vec<Track> {
        if likes.is_empty() || count == 0 {
            return Vec::new();
        }
        let mut pool: Vec<Track> = likes
            .iter()
            .filter(|t| t.sc_id.as_deref().map(|id| !used.contains(id)).unwrap_or(false))
            .cloned()
            .collect();
        if pool.len() < count {
            pool = likes.to_vec();
        }
        let mut rng = rand::thread_rng();
        if !target.is_active() {
            pool.shuffle(&mut rng);
            return pool.into_iter().take(count).collect();
        }

        let mut scored: Vec<(Track, f32)> = pool
            .into_iter()
            .map(|t| {
                let s = self.score_track_for_dj(&t, target) + rng.gen_range(-0.18..0.18);
                (t, s)
            })
            .collect();
        scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        let top_n = scored.len().min((count * 3).max(8));
        let mut top: Vec<Track> = scored.into_iter().take(top_n).map(|(t, _)| t).collect();
        top.shuffle(&mut rng);
        top.into_iter().take(count).collect()
    }

    pub fn curate_dj_wave(
        &self,
        candidates: Vec<Track>,
        target: &DjMoodTarget,
        max_tracks: usize,
    ) -> Vec<Track> {
        if candidates.is_empty() {
            return Vec::new();
        }
        let mut rng = rand::thread_rng();
        let mut scored: Vec<(Track, f32)> = candidates
            .into_iter()
            .map(|t| {
                let jitter = rng.gen_range(-0.16..0.16);
                let s = if target.is_active() {
                    self.score_track_for_dj(&t, target) + jitter
                } else {
                    jitter
                };
                (t, s)
            })
            .collect();
        scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));

        // Enforce max 2 tracks per artist while keeping top mood-matching candidates
        let mut artist_counts: HashMap<String, usize> = HashMap::new();
        let mut picked: Vec<Track> = Vec::with_capacity(max_tracks);
        for (t, _) in scored {
            let akey = t.artist.trim().to_lowercase();
            let cnt = artist_counts.entry(akey).or_insert(0);
            if *cnt >= 2 {
                continue;
            }
            *cnt += 1;
            picked.push(t);
            if picked.len() >= max_tracks {
                break;
            }
        }

        if picked.len() <= 2 {
            return picked;
        }
        // Pick one of the top 4 best-matching tracks as opener, then flow smoothly via Vibe Chain!
        let opener_idx = rng.gen_range(0..picked.len().min(4));
        let opener = picked.remove(opener_idx);
        let chained = self.build_vibe_chain(&opener, &picked, &[], None, None);
        let mut out = Vec::with_capacity(chained.len() + 1);
        out.push(opener);
        out.extend(chained);
        out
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
