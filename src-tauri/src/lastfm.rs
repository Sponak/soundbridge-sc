use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const LASTFM_API_URL: &str = "https://ws.audioscrobbler.com/2.0/";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LastFmConfigFile {
    #[serde(default)]
    api_key: String,
    #[serde(default)]
    api_secret: String,
    #[serde(default)]
    session_key: String,
    #[serde(default)]
    username: String,
}

pub struct LastFmManager {
    file: PathBuf,
    http: reqwest::Client,
    cfg: Mutex<LastFmConfigFile>,
    pending_token: Mutex<Option<String>>,
}

/// Pure-Rust RFC 1321 MD5 (zero extra crates, required by Last.fm api_sig)
fn md5_hex(input: &[u8]) -> String {
    const S: [u32; 64] = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
        5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
        4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
        6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K: [u32; 64] = [
        0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
        0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
        0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
        0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
        0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
        0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
        0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
        0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
    ];

    let mut msg = input.to_vec();
    let bit_len = (input.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_le_bytes());

    let mut a0: u32 = 0x67452301;
    let mut b0: u32 = 0xefcdab89;
    let mut c0: u32 = 0x98badcfe;
    let mut d0: u32 = 0x10325476;

    for chunk in msg.chunks_exact(64) {
        let mut m = [0u32; 16];
        for i in 0..16 {
            m[i] = u32::from_le_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);
        for i in 0..64 {
            let (f, g) = match i {
                0..=15 => ((b & c) | ((!b) & d), i),
                16..=31 => ((d & b) | ((!d) & c), (5 * i + 1) % 16),
                32..=47 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | (!d)), (7 * i) % 16),
            };
            let f = f.wrapping_add(a).wrapping_add(K[i]).wrapping_add(m[g]);
            a = d;
            d = c;
            c = b;
            b = b.wrapping_add(f.rotate_left(S[i]));
        }
        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    }

    let mut digest = [0u8; 16];
    digest[0..4].copy_from_slice(&a0.to_le_bytes());
    digest[4..8].copy_from_slice(&b0.to_le_bytes());
    digest[8..12].copy_from_slice(&c0.to_le_bytes());
    digest[12..16].copy_from_slice(&d0.to_le_bytes());
    digest.iter().map(|b| format!("{:02x}", b)).collect()
}

fn sign_params(params: &BTreeMap<String, String>, secret: &str) -> String {
    let mut raw = String::new();
    for (k, v) in params {
        if k == "format" || k == "callback" {
            continue;
        }
        raw.push_str(k);
        raw.push_str(v);
    }
    raw.push_str(secret);
    md5_hex(raw.as_bytes())
}

impl LastFmManager {
    pub fn new(data_dir: &PathBuf) -> Self {
        let _ = fs::create_dir_all(data_dir);
        let file = data_dir.join("lastfm.json");
        let cfg = fs::read_to_string(&file)
            .ok()
            .and_then(|s| serde_json::from_str::<LastFmConfigFile>(&s).ok())
            .unwrap_or_default();
        let http = reqwest::Client::builder()
            .user_agent("SoundBridge/2.0")
            .timeout(Duration::from_secs(12))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            file,
            http,
            cfg: Mutex::new(cfg),
            pending_token: Mutex::new(None),
        }
    }

    fn save_locked(&self, cfg: &LastFmConfigFile) {
        if let Ok(json) = serde_json::to_string_pretty(cfg) {
            let _ = fs::write(&self.file, json);
        }
    }

    pub fn status(&self) -> Value {
        let c = self.cfg.lock().unwrap();
        let has_pending = self.pending_token.lock().unwrap().is_some();
        serde_json::json!({
            "configured": !c.api_key.is_empty() && !c.api_secret.is_empty(),
            "connected": !c.session_key.is_empty(),
            "username": c.username,
            "apiKeyPreview": if c.api_key.len() > 6 { format!("{}…", &c.api_key[..6]) } else { c.api_key.clone() },
            "hasPendingToken": has_pending,
        })
    }

    pub fn save_config(&self, api_key: String, api_secret: String) {
        let mut c = self.cfg.lock().unwrap();
        let k = api_key.trim().to_string();
        let s = api_secret.trim().to_string();
        if !k.is_empty() {
            c.api_key = k;
        }
        if !s.is_empty() {
            c.api_secret = s;
        }
        self.save_locked(&c);
    }

    pub fn disconnect(&self) {
        let mut c = self.cfg.lock().unwrap();
        c.session_key.clear();
        c.username.clear();
        *self.pending_token.lock().unwrap() = None;
        self.save_locked(&c);
    }

    pub async fn start_auth(&self) -> Result<String, String> {
        let (api_key, api_secret) = {
            let c = self.cfg.lock().unwrap();
            (c.api_key.clone(), c.api_secret.clone())
        };
        if api_key.is_empty() || api_secret.is_empty() {
            return Err("Сначала сохрани API Key и Shared Secret из Last.fm".to_string());
        }
        let mut params = BTreeMap::new();
        params.insert("method".to_string(), "auth.getToken".to_string());
        params.insert("api_key".to_string(), api_key.clone());
        let sig = sign_params(&params, &api_secret);
        params.insert("api_sig".to_string(), sig);
        params.insert("format".to_string(), "json".to_string());

        let resp = self
            .http
            .get(LASTFM_API_URL)
            .query(&params)
            .send()
            .await
            .map_err(|e| format!("Ошибка сети Last.fm: {}", e))?;
        let val: Value = resp.json().await.map_err(|e| e.to_string())?;
        let token = val
            .get("token")
            .and_then(|v| v.as_str())
            .ok_or_else(|| {
                val.get("message")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Не удалось получить токен Last.fm")
                    .to_string()
            })?
            .to_string();

        *self.pending_token.lock().unwrap() = Some(token.clone());
        Ok(format!(
            "https://www.last.fm/api/auth/?api_key={}&token={}",
            urlencoding::encode(&api_key),
            urlencoding::encode(&token)
        ))
    }

    pub async fn complete_auth(&self) -> Result<String, String> {
        let token = self
            .pending_token
            .lock()
            .unwrap()
            .clone()
            .ok_or_else(|| "Сначала нажми «Подключить Last.fm» и подтверди доступ в браузере".to_string())?;
        let (api_key, api_secret) = {
            let c = self.cfg.lock().unwrap();
            (c.api_key.clone(), c.api_secret.clone())
        };
        let mut params = BTreeMap::new();
        params.insert("method".to_string(), "auth.getSession".to_string());
        params.insert("api_key".to_string(), api_key);
        params.insert("token".to_string(), token);
        let sig = sign_params(&params, &api_secret);
        params.insert("api_sig".to_string(), sig);
        params.insert("format".to_string(), "json".to_string());

        let resp = self
            .http
            .get(LASTFM_API_URL)
            .query(&params)
            .send()
            .await
            .map_err(|e| format!("Ошибка сети Last.fm: {}", e))?;
        let val: Value = resp.json().await.map_err(|e| e.to_string())?;
        let session = val.get("session").ok_or_else(|| {
            val.get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("Подтверди доступ на странице Last.fm и нажми «Завершить» ещё раз")
                .to_string()
        })?;
        let sk = session
            .get("key")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let name = session
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if sk.is_empty() {
            return Err("Last.fm не вернул ключ сессии".to_string());
        }
        {
            let mut c = self.cfg.lock().unwrap();
            c.session_key = sk;
            c.username = name.clone();
            self.save_locked(&c);
        }
        *self.pending_token.lock().unwrap() = None;
        Ok(name)
    }

    pub async fn update_now_playing(&self, artist: &str, title: &str, duration_sec: u64) {
        let (api_key, api_secret, sk) = {
            let c = self.cfg.lock().unwrap();
            if c.api_key.is_empty() || c.api_secret.is_empty() || c.session_key.is_empty() {
                return;
            }
            (c.api_key.clone(), c.api_secret.clone(), c.session_key.clone())
        };
        if artist.trim().is_empty() || title.trim().is_empty() {
            return;
        }
        let mut params = BTreeMap::new();
        params.insert("method".to_string(), "track.updateNowPlaying".to_string());
        params.insert("api_key".to_string(), api_key);
        params.insert("sk".to_string(), sk);
        params.insert("artist".to_string(), artist.trim().to_string());
        params.insert("track".to_string(), title.trim().to_string());
        if duration_sec > 5 {
            params.insert("duration".to_string(), duration_sec.to_string());
        }
        let sig = sign_params(&params, &api_secret);
        params.insert("api_sig".to_string(), sig);
        params.insert("format".to_string(), "json".to_string());
        let _ = self.http.post(LASTFM_API_URL).form(&params).send().await;
    }

    pub async fn scrobble(&self, artist: &str, title: &str, duration_sec: u64) {
        let (api_key, api_secret, sk) = {
            let c = self.cfg.lock().unwrap();
            if c.api_key.is_empty() || c.api_secret.is_empty() || c.session_key.is_empty() {
                return;
            }
            (c.api_key.clone(), c.api_secret.clone(), c.session_key.clone())
        };
        if artist.trim().is_empty() || title.trim().is_empty() {
            return;
        }
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let mut params = BTreeMap::new();
        params.insert("method".to_string(), "track.scrobble".to_string());
        params.insert("api_key".to_string(), api_key);
        params.insert("sk".to_string(), sk);
        params.insert("artist".to_string(), artist.trim().to_string());
        params.insert("track".to_string(), title.trim().to_string());
        params.insert("timestamp".to_string(), ts.to_string());
        if duration_sec > 5 {
            params.insert("duration".to_string(), duration_sec.to_string());
        }
        let sig = sign_params(&params, &api_secret);
        params.insert("api_sig".to_string(), sig);
        params.insert("format".to_string(), "json".to_string());
        let _ = self.http.post(LASTFM_API_URL).form(&params).send().await;
    }
}
