const fs = require('fs');
const path = require('path');
const sc = require('./soundcloud');

const OFFLINE_DIR = path.join(process.env.SOUNDBRIDGE_DATA_DIR || path.join(__dirname, '..', 'data'), 'offline');
const INDEX_FILE = path.join(OFFLINE_DIR, 'index.json');
fs.mkdirSync(OFFLINE_DIR, { recursive: true });

let indexMap = new Map(); // scId -> metadata entry

(function loadIndex() {
  try {
    if (fs.existsSync(INDEX_FILE)) {
      const raw = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8'));
      if (raw && typeof raw === 'object') {
        for (const [k, v] of Object.entries(raw)) {
          if (v && v.audioFile && fs.existsSync(path.join(OFFLINE_DIR, v.audioFile))) {
            indexMap.set(String(k), v);
          }
        }
      }
    }
  } catch {}
})();

function saveIndex() {
  try {
    const obj = {};
    for (const [k, v] of indexMap.entries()) obj[k] = v;
    fs.writeFileSync(INDEX_FILE, JSON.stringify(obj, null, 2), 'utf8');
  } catch {}
}

function has(scId) {
  const id = String(scId || '');
  const entry = indexMap.get(id);
  if (!entry) return false;
  return fs.existsSync(path.join(OFFLINE_DIR, entry.audioFile));
}

function getEntry(scId) {
  const id = String(scId || '');
  if (!has(id)) return null;
  return indexMap.get(id);
}

function getAudioPath(scId) {
  const e = getEntry(scId);
  return e ? path.join(OFFLINE_DIR, e.audioFile) : null;
}

function getArtworkPath(scId) {
  const e = getEntry(scId);
  if (!e || !e.artworkFile) return null;
  const full = path.join(OFFLINE_DIR, e.artworkFile);
  return fs.existsSync(full) ? full : null;
}

function listTracks() {
  const tracks = [];
  let totalBytes = 0;
  for (const [, e] of indexMap.entries()) {
    const full = path.join(OFFLINE_DIR, e.audioFile);
    if (!fs.existsSync(full)) continue;
    totalBytes += Number(e.sizeBytes) || 0;
    tracks.push({
      uid: `sc-${e.scId}`,
      source: 'soundcloud',
      scId: e.scId,
      title: e.title,
      artist: e.artist,
      durationMs: e.durationMs || 0,
      artwork: e.artworkFile ? `/api/offline/artwork/${encodeURIComponent(e.scId)}` : (e.remoteArtwork || null),
      permalinkUrl: e.permalinkUrl || '',
      genre: e.genre || '',
      playbackCount: e.playbackCount || 0,
      likesCount: e.likesCount || 0,
      liked: false,
      offline: true,
      sizeBytes: e.sizeBytes || 0,
      downloadedAt: e.downloadedAt || 0,
    });
  }
  tracks.sort((a, b) => (b.downloadedAt || 0) - (a.downloadedAt || 0));
  return { tracks, totalBytes, ids: tracks.map(t => t.scId) };
}

function removeTrack(scId) {
  const id = String(scId || '');
  const e = indexMap.get(id);
  if (!e) return false;
  try {
    const af = path.join(OFFLINE_DIR, e.audioFile);
    if (fs.existsSync(af)) fs.unlinkSync(af);
  } catch {}
  try {
    if (e.artworkFile) {
      const art = path.join(OFFLINE_DIR, e.artworkFile);
      if (fs.existsSync(art)) fs.unlinkSync(art);
    }
  } catch {}
  indexMap.delete(id);
  saveIndex();
  return true;
}

async function fetchWithConcurrency(urls, limit = 6) {
  const results = new Array(urls.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, urls.length) }, async () => {
    while (cursor < urls.length) {
      const idx = cursor++;
      const res = await fetch(urls[idx], { headers: { 'User-Agent': sc.UA } });
      if (!res.ok) throw new Error(`Ошибка сегмента ${res.status}`);
      results[idx] = Buffer.from(await res.arrayBuffer());
    }
  });
  await Promise.all(workers);
  return results;
}

async function downloadTrack(track) {
  const scId = String(track?.scId || '');
  if (!scId) throw new Error('Не указан ID трека');
  if (has(scId)) return getEntry(scId);

  const info = await sc.getTrackStream(scId);
  if (info.blocked) throw new Error(info.reason || 'Трек заблокирован в SoundCloud');
  if (info.drmOnly || !info.url) throw new Error('Трек защищён DRM и не может быть сохранён офлайн');

  let audioBuffer;
  let ext = 'm4a';

  if (info.protocol === 'progressive') {
    ext = 'mp3';
    const res = await fetch(info.url, { headers: { 'User-Agent': sc.UA } });
    if (!res.ok) throw new Error(`Ошибка скачивания (${res.status})`);
    audioBuffer = Buffer.from(await res.arrayBuffer());
  } else {
    // Assemble HLS segments (init.mp4 + data*.m4s, ogg/opus, or mp3 chunks) into a single playable local file
    const mt = (info.mimeType || '').toLowerCase();
    ext = mt.includes('mp4') ? 'm4a' : mt.includes('ogg') ? 'ogg' : 'mp3';
    const m3uRes = await fetch(info.url, { headers: { 'User-Agent': sc.UA } });
    if (!m3uRes.ok) throw new Error(`Ошибка HLS плейлиста (${m3uRes.status})`);
    const m3uText = await m3uRes.text();
    if (!m3uText.includes('#EXTM3U')) {
      audioBuffer = Buffer.from(m3uText, 'binary');
    } else {
      const segUrls = [];
      for (const rawLine of m3uText.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        if (line.startsWith('#EXT-X-MAP:')) {
          const m = line.match(/URI="([^"]+)"/);
          if (m) segUrls.push(new URL(m[1], info.url).toString());
        } else if (!line.startsWith('#')) {
          segUrls.push(new URL(line, info.url).toString());
        }
      }
      if (!segUrls.length) throw new Error('Не найдены аудиосегменты HLS');
      const chunks = await fetchWithConcurrency(segUrls, 6);
      audioBuffer = Buffer.concat(chunks);
    }
  }

  if (!audioBuffer || audioBuffer.length < 2048) {
    throw new Error('Пустой аудиофайл');
  }

  const audioFile = `sc_${scId}.${ext}`;
  fs.writeFileSync(path.join(OFFLINE_DIR, audioFile), audioBuffer);

  // Also cache artwork locally so cover art shows even with 0 internet!
  let artworkFile = null;
  if (track.artwork && /^https?:\/\//i.test(track.artwork)) {
    try {
      const artRes = await fetch(track.artwork, { headers: { 'User-Agent': sc.UA } });
      if (artRes.ok) {
        const artBuf = Buffer.from(await artRes.arrayBuffer());
        if (artBuf.length > 200) {
          artworkFile = `art_${scId}.jpg`;
          fs.writeFileSync(path.join(OFFLINE_DIR, artworkFile), artBuf);
        }
      }
    } catch {}
  }

  const entry = {
    scId,
    title: track.title || 'Без названия',
    artist: track.artist || 'SoundCloud',
    durationMs: track.durationMs || info.durationMs || 0,
    genre: track.genre || '',
    permalinkUrl: track.permalinkUrl || info.permalinkUrl || '',
    playbackCount: track.playbackCount || 0,
    likesCount: track.likesCount || 0,
    remoteArtwork: track.artwork || null,
    audioFile,
    artworkFile,
    mimeType: ext === 'mp3' ? 'audio/mpeg' : ext === 'ogg' ? 'audio/ogg' : 'audio/mp4',
    sizeBytes: audioBuffer.length,
    downloadedAt: Date.now(),
  };

  indexMap.set(scId, entry);
  saveIndex();
  return entry;
}

module.exports = {
  has,
  getEntry,
  getAudioPath,
  getArtworkPath,
  listTracks,
  downloadTrack,
  removeTrack,
};
