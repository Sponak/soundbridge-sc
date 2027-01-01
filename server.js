const express = require('express');
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const multer = require('multer');
const QRCode = require('qrcode');
const sc = require('./lib/soundcloud');
const bt = require('./lib/bluetooth');
const shuffleMgr = require('./lib/shuffle');
const offlineMgr = require('./lib/offline');

const PORT = Number(process.env.PORT) || 3456;
const UPLOADS_DIR = process.env.SOUNDBRIDGE_UPLOADS_DIR || path.join(__dirname, 'uploads');
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = process.env.SOUNDBRIDGE_DATA_DIR || path.join(__dirname, 'data');
const EQ_FILE = path.join(DATA_DIR, 'eq.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

function loadSavedSettings() {
  const def = {
    volume: 85,
    muted: false,
    shuffle: true,
    shuffleMode: 'all_no_repeat',
    repeat: 'off',
    sinkId: '',
    widgetEnabled: false,
    widgetPos: null,
  };
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') return { ...def, ...parsed };
    }
  } catch {}
  return def;
}

const savedSettings = loadSavedSettings();
let saveSettingsTimer = null;
function persistSettings() {
  if (saveSettingsTimer) clearTimeout(saveSettingsTimer);
  saveSettingsTimer = setTimeout(() => {
    saveSettingsTimer = null;
    try {
      const out = {
        volume: state.volume,
        muted: state.muted,
        shuffle: state.shuffle,
        shuffleMode: state.shuffleMode,
        repeat: state.repeat,
        sinkId: state.sinkId || '',
        widgetEnabled: Boolean(state.widgetEnabled),
        widgetPos: savedSettings.widgetPos || null,
      };
      fs.writeFileSync(SETTINGS_FILE, JSON.stringify(out, null, 2), 'utf8');
    } catch {}
  }, 250);
}

function setWidgetPosition(pos) {
  savedSettings.widgetPos = pos;
  persistSettings();
}
function getSavedWidgetPosition() {
  return savedSettings.widgetPos || null;
}

function loadSavedEq() {
  const def = {
    enabled: false,
    preset: 'auto',
    bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    aiSummary: 'Эквалайзер выключен. Включи его, чтобы активировать пресеты или Авто ИИ.',
  };
  try {
    if (fs.existsSync(EQ_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(EQ_FILE, 'utf8'));
      if (parsed && Array.isArray(parsed.bands) && parsed.bands.length === 10) {
        return { ...def, ...parsed, aiSummary: def.aiSummary };
      }
    }
  } catch {}
  return def;
}

let saveEqTimer = null;
function saveEqFile(eq) {
  if (saveEqTimer) clearTimeout(saveEqTimer);
  const snap = { enabled: eq.enabled, preset: eq.preset, bands: [...eq.bands] };
  saveEqTimer = setTimeout(() => {
    saveEqTimer = null;
    try {
      fs.writeFileSync(EQ_FILE, JSON.stringify(snap, null, 2), 'utf8');
    } catch {}
  }, 350);
}

let electronLoginFn = null;
let electronLogoutFn = null;
let electronRestartFn = null;
let electronWidgetToggleFn = null;

function registerLoginHandlers(loginFn, logoutFn, restartFn = null, widgetToggleFn = null) {
  electronLoginFn = loginFn;
  electronLogoutFn = logoutFn;
  electronRestartFn = restartFn;
  electronWidgetToggleFn = widgetToggleFn;
}

// Track source file timestamps so the app detects code updates automatically
const WATCH_BACKEND = [
  path.join(__dirname, 'electron-main.js'),
  path.join(__dirname, 'server.js'),
  path.join(__dirname, 'lib', 'soundcloud.js'),
  path.join(__dirname, 'lib', 'bluetooth.js'),
  path.join(__dirname, 'lib', 'bt-worker.ps1'),
  path.join(__dirname, 'lib', 'shuffle.js'),
  path.join(__dirname, 'lib', 'offline.js'),
];
const WATCH_FRONTEND = [
  path.join(__dirname, 'public', 'index.html'),
  path.join(__dirname, 'public', 'styles.css'),
  path.join(__dirname, 'public', 'player.js'),
  path.join(__dirname, 'public', 'remote.html'),
  path.join(__dirname, 'public', 'remote.js'),
  path.join(__dirname, 'public', 'widget.html'),
  path.join(__dirname, 'public', 'widget.js'),
];

function snapshotMtimes(files) {
  const map = new Map();
  for (const f of files) {
    try { map.set(f, fs.statSync(f).mtimeMs); } catch {}
  }
  return map;
}

const bootBackendMtimes = snapshotMtimes(WATCH_BACKEND);
const bootFrontendMtimes = snapshotMtimes(WATCH_FRONTEND);
let updateWatcherTimer = null;

const app = express();
app.use(express.json({ limit: '6mb' }));

app.get('/vendor/hls.min.js', (req, res) => {
  res.sendFile(path.join(__dirname, 'node_modules', 'hls.js', 'dist', 'hls.min.js'));
});

app.use(express.static(PUBLIC_DIR));
app.get('/remote', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'remote.html'));
});
app.get('/widget', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'widget.html'));
});

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOADS_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase() || '.mp3';
    const safeName = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`;
    cb(null, safeName);
  },
});

const AUDIO_EXT_RE = /\.(mp3|m4a|wav|flac|ogg|aac|opus|webm)$/i;

const upload = multer({
  storage,
  limits: { fileSize: 150 * 1024 * 1024, files: 30 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (AUDIO_EXT_RE.test(ext)) return cb(null, true);
    cb(new Error('Разрешены только аудиофайлы (MP3, M4A, FLAC, WAV, OGG, AAC, OPUS)'));
  },
});

function decodeFilename(raw) {
  try {
    const decoded = Buffer.from(raw, 'latin1').toString('utf8');
    return decoded.includes('\uFFFD') ? raw : decoded;
  } catch {
    return raw;
  }
}

function cleanTrackTitle(filename) {
  return filename
    .replace(/\.[^/.]+$/, '')
    .replace(/[_]+/g, ' ')
    .trim() || 'Аудио с телефона';
}

function getNetworkUrls() {
  const ifaces = os.networkInterfaces();
  const urls = [];
  for (const [name, list] of Object.entries(ifaces)) {
    for (const info of list || []) {
      if (info.family !== 'IPv4' || info.internal) continue;
      if (info.address.startsWith('169.254.')) continue;
      const lower = name.toLowerCase();
      if (lower.includes('xray') || lower.includes('vethernet') || lower.includes('wsl') || lower.includes('docker')) continue;
      let label = name;
      let priority = 5;
      if (info.address.startsWith('192.168.') || info.address.startsWith('10.')) {
        label = `Wi-Fi / LAN (${name})`;
        priority = 1;
      } else if (lower.includes('tailscale') || info.address.startsWith('100.')) {
        label = 'Tailscale (удалённо)';
        priority = 2;
      }
      urls.push({
        name,
        label,
        ip: info.address,
        remoteUrl: `http://${info.address}:${PORT}/remote`,
        playerUrl: `http://${info.address}:${PORT}`,
        priority,
      });
    }
  }
  urls.sort((a, b) => a.priority - b.priority);
  return urls;
}

// Shared playback & account state (restored from data/settings.json on boot!)
const state = {
  queue: [],
  queueContextTitle: '',
  currentIndex: -1,
  isPlaying: false,
  position: 0,
  duration: 0,
  volume: Number.isFinite(Number(savedSettings.volume))
    ? Math.max(0, Math.min(100, Number(savedSettings.volume)))
    : 85,
  muted: Boolean(savedSettings.muted),
  shuffle: typeof savedSettings.shuffle === 'boolean' ? savedSettings.shuffle : true,
  shuffleMode: savedSettings.shuffleMode || 'all_no_repeat',
  repeat: ['off', 'one', 'all'].includes(savedSettings.repeat) ? savedSettings.repeat : 'off',
  sinkId: savedSettings.sinkId || '',
  widgetEnabled: Boolean(savedSettings.widgetEnabled),
  bassBoost: 0,
  eq: loadSavedEq(),
  pcConnected: false,
  pcAudioUnlocked: false,
  remotesCount: 0,
  bluetooth: bt.state,
  scUser: sc.getCachedUser(),
  playedCount: shuffleMgr.getPlayedKeys().length,
  offlineCount: offlineMgr.listTracks().ids.length,
  updateAvailable: { available: false, needsRestart: false, detectedAt: 0 },
  playNonce: 0,
};

function startUpdateWatcher() {
  if (updateWatcherTimer || process.env.SOUNDBRIDGE_PACKAGED === '1') return;
  updateWatcherTimer = setInterval(() => {
    let backendChanged = false;
    let frontendChanged = false;
    for (const f of WATCH_BACKEND) {
      try {
        const mt = fs.statSync(f).mtimeMs;
        if (bootBackendMtimes.get(f) !== mt) { backendChanged = true; break; }
      } catch {}
    }
    for (const f of WATCH_FRONTEND) {
      try {
        const mt = fs.statSync(f).mtimeMs;
        if (bootFrontendMtimes.get(f) !== mt) { frontendChanged = true; break; }
      } catch {}
    }
    if (backendChanged || frontendChanged) {
      const prev = state.updateAvailable;
      const needsRestart = backendChanged || prev.needsRestart;
      if (!prev.available || prev.needsRestart !== needsRestart) {
        state.updateAvailable = {
          available: true,
          needsRestart,
          detectedAt: Date.now(),
        };
        broadcastState({ kind: 'update_available' });
      }
    }
  }, 3000);
}

let markedCurrentPlayed = false;
let originalQueueOrder = []; // Preserves unshuffled order so toggling shuffle OFF restores cleanly
const sessionPlayedKeys = new Set();

function markSessionPlayed(track) {
  const k = shuffleMgr.getTrackKey(track);
  if (k) sessionPlayedKeys.add(k);
}

function getUploadedLibrary() {
  const files = fs.readdirSync(UPLOADS_DIR)
    .filter(f => /\.(mp3|m4a|wav|flac|ogg|aac|opus|webm)$/i.test(f));
  const metaPath = path.join(UPLOADS_DIR, 'library.json');
  let meta = {};
  try {
    if (fs.existsSync(metaPath)) meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  } catch {}

  return files.map(filename => {
    const m = meta[filename] || {};
    return {
      uid: `local-${filename}`,
      source: 'local',
      filename,
      title: m.title || cleanTrackTitle(filename),
      artist: m.artist || 'С телефона',
      durationMs: m.durationMs || 0,
      artwork: null,
      streamUrl: `/api/uploads/${encodeURIComponent(filename)}`,
      uploadedAt: m.uploadedAt || fs.statSync(path.join(UPLOADS_DIR, filename)).mtimeMs,
    };
  }).sort((a, b) => b.uploadedAt - a.uploadedAt);
}

function saveUploadMeta(filename, data) {
  const metaPath = path.join(UPLOADS_DIR, 'library.json');
  let meta = {};
  try {
    if (fs.existsSync(metaPath)) meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  } catch {}
  meta[filename] = data;
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8');
}

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

function broadcastState(extraEvent = null) {
  state.playedCount = shuffleMgr.getPlayedKeys().length;
  const payload = JSON.stringify({
    type: 'state',
    state,
    event: extraEvent,
  });
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      client.send(payload);
    }
  }
}

function broadcastCommand(cmd, data = {}) {
  const payload = JSON.stringify({ type: 'command', cmd, ...data });
  for (const client of wss.clients) {
    if (client.readyState === 1 && client.role === 'pc') {
      client.send(payload);
    }
  }
}

// Lightweight ~150-byte broadcast for high-frequency controls (volume / mute / EQ)
// instead of serializing a 466-track queue on every slider pixel!
function broadcastMeta() {
  const payload = JSON.stringify({
    type: 'meta',
    volume: state.volume,
    muted: state.muted,
    eq: state.eq,
  });
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      client.send(payload);
    }
  }
}

async function notifyAuthChanged() {
  try {
    state.scUser = await sc.getMe(true);
  } catch {
    state.scUser = null;
  }
  broadcastState({ kind: 'auth' });
}

function updateClientCounts() {
  let pcCount = 0;
  let remoteCount = 0;
  let anyUnlocked = false;
  for (const client of wss.clients) {
    if (client.readyState !== 1) continue;
    if (client.role === 'pc') {
      pcCount++;
      if (client.audioUnlocked) anyUnlocked = true;
    } else if (client.role === 'remote') {
      remoteCount++;
    }
  }
  state.pcConnected = pcCount > 0;
  state.pcAudioUnlocked = anyUnlocked;
  state.remotesCount = remoteCount;
}

bt.on('state', (btState) => {
  state.bluetooth = btState;
  broadcastState({ kind: 'bluetooth' });
});

wss.on('connection', (ws) => {
  ws.role = 'remote';
  ws.audioUnlocked = false;

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    if (msg.type === 'register') {
      ws.role = msg.role === 'pc' ? 'pc' : (msg.role === 'widget' ? 'widget' : 'remote');
      ws.audioUnlocked = Boolean(msg.audioUnlocked);
      updateClientCounts();
      ws.send(JSON.stringify({ type: 'state', state }));
      broadcastState();
      return;
    }

    if (msg.type === 'pc_unlocked') {
      ws.audioUnlocked = Boolean(msg.unlocked);
      updateClientCounts();
      broadcastState();
      return;
    }

    if (msg.type === 'pc_progress' && ws.role === 'pc') {
      state.position = Number(msg.position) || 0;
      if (Number(msg.duration) > 0) state.duration = Number(msg.duration);

      // Mark track as played once listened >= 15s (or >= 30% for very short tracks)
      const cur = state.currentIndex >= 0 ? state.queue[state.currentIndex] : null;
      const threshold = state.duration > 0 ? Math.min(15, state.duration * 0.3) : 15;
      if (cur && !markedCurrentPlayed && state.isPlaying && state.position >= threshold) {
        markedCurrentPlayed = true;
        if (shuffleMgr.markPlayed(cur)) {
          broadcastState({ kind: 'played_marked', trackKey: shuffleMgr.getTrackKey(cur) });
        }
      }

      const progMsg = JSON.stringify({
        type: 'progress',
        position: state.position,
        duration: state.duration,
        isPlaying: state.isPlaying,
      });
      for (const c of wss.clients) {
        if (c.readyState === 1 && c !== ws) c.send(progMsg);
      }
      return;
    }

    if (msg.type === 'pc_ended' && ws.role === 'pc') {
      const cur = state.currentIndex >= 0 ? state.queue[state.currentIndex] : null;
      if (cur && !markedCurrentPlayed) {
        markedCurrentPlayed = true;
        shuffleMgr.markPlayed(cur);
      }
      handleNextTrack(true);
      return;
    }

    if (msg.type === 'control') {
      if (msg.fromMediaKey) dispatchMediaControl(msg.action);
      else handleControl(msg);
    }
  });

  ws.on('close', () => {
    updateClientCounts();
    broadcastState();
  });
});

function handleNextTrack(fromAutoEnd = false) {
  if (!state.queue.length) {
    state.isPlaying = false;
    state.currentIndex = -1;
    broadcastState();
    return;
  }

  // Mark current track played in session (and persistent history if listened enough)
  const cur = state.currentIndex >= 0 ? state.queue[state.currentIndex] : null;
  if (cur) {
    markSessionPlayed(cur);
    if (fromAutoEnd || state.position >= 8) {
      shuffleMgr.markPlayed(cur);
    }
  }

  if (fromAutoEnd && state.repeat === 'one' && state.currentIndex >= 0) {
    state.position = 0;
    state.isPlaying = true;
    state.playNonce++;
    markedCurrentPlayed = false;
    broadcastState();
    broadcastCommand('load_current', { autoplay: true });
    return;
  }

  // Queue order IS the exact playback order (shuffle shuffles state.queue directly!),
  // so Next ALWAYS plays the exact next track in the Queue and Prev ALWAYS returns to the exact previous track!
  let nextIdx = state.currentIndex + 1;
  if (nextIdx >= state.queue.length) {
    if (state.repeat === 'all' || !fromAutoEnd) {
      if (state.shuffle && state.queue.length > 1) {
        // Fresh Fisher-Yates cycle when wrapping around in shuffle mode
        const reshuffled = shuffleMgr.fisherYates(state.queue);
        // Avoid repeating the just-finished song as track #1 of the new cycle
        if (cur && reshuffled[0]?.uid === cur.uid && reshuffled.length > 1) {
          [reshuffled[0], reshuffled[1]] = [reshuffled[1], reshuffled[0]];
        }
        state.queue = reshuffled;
      }
      nextIdx = 0;
    } else {
      state.isPlaying = false;
      state.position = 0;
      broadcastState({ kind: 'queue_cycle_complete' });
      return;
    }
  }

  state.currentIndex = nextIdx;
  state.position = 0;
  state.duration = (state.queue[nextIdx]?.durationMs || 0) / 1000;
  state.isPlaying = true;
  state.playNonce++;
  markedCurrentPlayed = false;
  broadcastState();
  broadcastCommand('load_current', { autoplay: true });
}

function handlePrevTrack() {
  if (!state.queue.length) return;
  if (state.position > 4) {
    state.position = 0;
    broadcastCommand('seek', { position: 0 });
    broadcastState();
    return;
  }
  const prevIdx = state.currentIndex <= 0 ? state.queue.length - 1 : state.currentIndex - 1;
  state.currentIndex = prevIdx;
  state.position = 0;
  state.duration = (state.queue[prevIdx]?.durationMs || 0) / 1000;
  state.isPlaying = true;
  state.playNonce++;
  markedCurrentPlayed = false;
  broadcastState();
  broadcastCommand('load_current', { autoplay: true });
}

function applyShuffleToCurrentQueue(enableShuffle) {
  state.shuffle = Boolean(enableShuffle);
  if (state.queue.length <= 1) return;

  const cur = state.currentIndex >= 0 ? state.queue[state.currentIndex] : null;

  if (state.shuffle) {
    // Remember unshuffled order
    originalQueueOrder = [...state.queue];
    if (state.currentIndex >= 0) {
      // Keep played history (0..currentIndex) intact so Prev ALWAYS goes back to what you just heard!
      // Shuffle ONLY the upcoming tracks right after currentIndex!
      const historyAndCurrent = state.queue.slice(0, state.currentIndex + 1);
      const upcoming = shuffleMgr.fisherYates(state.queue.slice(state.currentIndex + 1));
      state.queue = [...historyAndCurrent, ...upcoming];
    } else {
      state.queue = shuffleMgr.fisherYates(state.queue);
    }
  } else if (originalQueueOrder.length) {
    // Restore original order while keeping currently playing track active
    const existingUids = new Set(state.queue.map(t => t.uid));
    const restored = originalQueueOrder.filter(t => existingUids.has(t.uid));
    // Include any tracks added after shuffling
    const restoredUids = new Set(restored.map(t => t.uid));
    for (const t of state.queue) {
      if (!restoredUids.has(t.uid)) restored.push(t);
    }
    state.queue = restored;
    if (cur) {
      const idx = state.queue.findIndex(t => t.uid === cur.uid);
      if (idx >= 0) state.currentIndex = idx;
    }
  }
}

function replaceQueueAndPlay(tracks, startIndex = 0, contextTitle = '', shuffleMode = null, smartKind = 'all_no_repeat') {
  if (!Array.isArray(tracks) || !tracks.length) return;
  const fresh = tracks.map(t => ({
    ...t,
    uid: `${t.source}-${t.scId || t.filename || 'item'}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
  }));
  sessionPlayedKeys.clear();
  originalQueueOrder = [...fresh];
  state.queue = fresh;
  state.queueContextTitle = contextTitle;
  state.currentIndex = Math.max(0, Math.min(startIndex, fresh.length - 1));
  if (typeof shuffleMode === 'boolean') {
    state.shuffle = shuffleMode;
  } else if (state.shuffle && fresh.length > 1) {
    // If global shuffle button is ON and user clicked a track in any list,
    // put the clicked track FIRST and Fisher-Yates shuffle the rest right behind it!
    const picked = fresh[state.currentIndex];
    const others = fresh.filter((_, i) => i !== state.currentIndex);
    state.queue = [picked, ...shuffleMgr.fisherYates(others)];
    state.currentIndex = 0;
  }
  markSessionPlayed(state.queue[state.currentIndex]);
  state.position = 0;
  state.duration = (state.queue[state.currentIndex]?.durationMs || 0) / 1000;
  state.isPlaying = true;
  if (smartKind) state.shuffleMode = smartKind;
  state.playNonce++;
  markedCurrentPlayed = false;
  broadcastState();
  broadcastCommand('load_current', { autoplay: true });
}

function enqueueTracks(tracks, playNow = false) {
  if (!Array.isArray(tracks) || !tracks.length) return;
  const fresh = tracks.map(t => ({
    ...t,
    uid: `${t.source}-${t.scId || t.filename || 'item'}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
  }));

  const wasEmpty = state.queue.length === 0 || state.currentIndex < 0;

  if (playNow) {
    const insertAt = state.currentIndex >= 0 ? state.currentIndex + 1 : 0;
    state.queue.splice(insertAt, 0, ...fresh);
    state.currentIndex = insertAt;
    state.position = 0;
    state.duration = (fresh[0].durationMs || 0) / 1000;
    state.isPlaying = true;
    state.playNonce++;
    markedCurrentPlayed = false;
    broadcastState();
    broadcastCommand('load_current', { autoplay: true });
  } else {
    state.queue.push(...fresh);
    if (wasEmpty) {
      state.currentIndex = 0;
      state.position = 0;
      state.duration = (fresh[0].durationMs || 0) / 1000;
      state.isPlaying = true;
      state.playNonce++;
      markedCurrentPlayed = false;
      broadcastState();
      broadcastCommand('load_current', { autoplay: true });
    } else {
      broadcastState();
    }
  }
}

function handleControl(msg) {
  switch (msg.action) {
    case 'play':
      if (!state.queue.length) break;
      if (state.currentIndex < 0) {
        state.currentIndex = 0;
        state.isPlaying = true;
        state.playNonce++;
        markedCurrentPlayed = false;
        broadcastState();
        broadcastCommand('load_current', { autoplay: true });
      } else {
        state.isPlaying = true;
        broadcastState();
        broadcastCommand('play');
      }
      break;

    case 'pause':
      state.isPlaying = false;
      broadcastState();
      broadcastCommand('pause');
      break;

    case 'toggle':
      if (state.isPlaying) {
        state.isPlaying = false;
        broadcastState();
        broadcastCommand('pause');
      } else {
        handleControl({ action: 'play' });
      }
      break;

    case 'next':
      handleNextTrack(false);
      break;

    case 'prev':
      handlePrevTrack();
      break;

    case 'seek':
      state.position = Math.max(0, Number(msg.position) || 0);
      broadcastCommand('seek', { position: state.position });
      broadcastState();
      break;

    case 'volume':
      state.volume = Math.max(0, Math.min(100, Number(msg.volume) || 0));
      state.muted = false;
      persistSettings();
      broadcastCommand('volume', { volume: state.volume, muted: false });
      broadcastMeta();
      break;

    case 'mute':
      state.muted = typeof msg.muted === 'boolean' ? msg.muted : !state.muted;
      persistSettings();
      broadcastCommand('volume', { volume: state.volume, muted: state.muted });
      broadcastMeta();
      break;

    case 'bassBoost':
      state.bassBoost = Math.max(0, Math.min(12, Number(msg.value) || 0));
      broadcastCommand('bassBoost', { value: state.bassBoost });
      broadcastMeta();
      break;

    case 'eq': {
      const next = { ...state.eq };
      if (typeof msg.enabled === 'boolean') next.enabled = msg.enabled;
      if (typeof msg.preset === 'string') next.preset = msg.preset;
      if (Array.isArray(msg.bands) && msg.bands.length === 10) {
        next.bands = msg.bands.map(v => Math.max(-12, Math.min(12, Number(v) || 0)));
      }
      if (typeof msg.aiSummary === 'string') next.aiSummary = msg.aiSummary;
      state.eq = next;
      saveEqFile(state.eq);
      broadcastCommand('eq', { eq: state.eq });
      broadcastMeta();
      break;
    }

    case 'shuffle':
      applyShuffleToCurrentQueue(!state.shuffle);
      persistSettings();
      broadcastState();
      break;

    case 'repeat':
      state.repeat = state.repeat === 'off' ? 'all' : state.repeat === 'all' ? 'one' : 'off';
      persistSettings();
      broadcastState();
      break;

    case 'playIndex': {
      const idx = Number(msg.index);
      if (idx >= 0 && idx < state.queue.length) {
        state.currentIndex = idx;
        state.position = 0;
        state.duration = (state.queue[idx].durationMs || 0) / 1000;
        state.isPlaying = true;
        state.playNonce++;
        markedCurrentPlayed = false;
        broadcastState();
        broadcastCommand('load_current', { autoplay: true });
      }
      break;
    }

    case 'addTrack':
      if (msg.track) enqueueTracks([msg.track], Boolean(msg.playNow));
      break;

    case 'removeTrack': {
      const idx = Number(msg.index);
      if (idx >= 0 && idx < state.queue.length) {
        const removingCurrent = idx === state.currentIndex;
        state.queue.splice(idx, 1);
        if (!state.queue.length) {
          state.currentIndex = -1;
          state.isPlaying = false;
          state.position = 0;
          state.duration = 0;
          broadcastCommand('stop');
        } else if (idx < state.currentIndex) {
          state.currentIndex--;
        } else if (removingCurrent) {
          if (state.currentIndex >= state.queue.length) state.currentIndex = 0;
          state.position = 0;
          state.playNonce++;
          markedCurrentPlayed = false;
          broadcastState();
          broadcastCommand('load_current', { autoplay: state.isPlaying });
          break;
        }
        broadcastState();
      }
      break;
    }

    case 'clearQueue':
      state.queue = [];
      originalQueueOrder = [];
      state.queueContextTitle = '';
      state.currentIndex = -1;
      state.isPlaying = false;
      state.position = 0;
      state.duration = 0;
      broadcastCommand('stop');
      broadcastState();
      break;
  }
}

// ---------- REST API ----------

app.get('/api/info', async (req, res) => {
  const networks = getNetworkUrls();
  const withQr = await Promise.all(networks.map(async (n) => ({
    ...n,
    qrDataUrl: await QRCode.toDataURL(n.remoteUrl, {
      margin: 1,
      width: 240,
      color: { dark: '#0f172a', light: '#ffffff' },
    }),
  })));
  res.json({
    port: PORT,
    hostname: os.hostname(),
    networks: withQr,
    bluetooth: bt.state,
    scUser: state.scUser,
  });
});

app.get('/api/state', (req, res) => {
  res.json(state);
});

// ---------- SoundCloud Account, Likes, Playlists, Recs ----------

app.get('/api/sc/me', async (req, res) => {
  try {
    const prevId = state.scUser?.id || null;
    const user = await sc.getMe(req.query.refresh === '1');
    state.scUser = user;
    if ((user?.id || null) !== prevId) broadcastState({ kind: 'auth' });
    res.json({ loggedIn: Boolean(user), user });
  } catch (err) {
    res.json({ loggedIn: Boolean(state.scUser), user: state.scUser, error: err.message });
  }
});

app.post('/api/sc/login', async (req, res) => {
  try {
    // Option A: manual oauth_token paste
    if (req.body?.oauthToken) {
      sc.saveAuth(String(req.body.oauthToken).trim());
      const user = await sc.getMe(true);
      if (!user) {
        sc.saveAuth(null);
        return res.status(401).json({ ok: false, error: 'Токен недействителен' });
      }
      state.scUser = user;
      broadcastState({ kind: 'auth' });
      return res.json({ ok: true, user });
    }

    // Option B: Native Electron SoundCloud Login Window
    if (electronLoginFn) {
      const result = await electronLoginFn();
      const user = await sc.getMe(true);
      state.scUser = user;
      broadcastState({ kind: 'auth' });
      return res.json({ ok: Boolean(user), user, ...result });
    }

    res.status(400).json({ ok: false, error: 'Открой десктопное приложение SoundBridge для входа в SoundCloud' });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/sc/logout', async (req, res) => {
  sc.saveAuth(null);
  state.scUser = null;
  if (electronLogoutFn) await electronLogoutFn();
  broadcastState({ kind: 'auth' });
  res.json({ ok: true });
});

app.get('/api/sc/likes', async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const tracks = await sc.getMyLikes(force);
    const stats = shuffleMgr.getStatsForTracks(tracks);
    const playedKeys = shuffleMgr.getPlayedKeys();
    res.json({ tracks, stats, playedKeys });
  } catch (err) {
    res.status(err.message.includes('Войди') ? 401 : 500).json({ error: err.message });
  }
});

app.get('/api/sc/playlists', async (req, res) => {
  try {
    const playlists = await sc.getMyPlaylists();
    res.json({ playlists });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/sc/playlist/tracks', async (req, res) => {
  try {
    const { id, permalinkUrl, rawTrackIds } = req.body || {};
    if (Array.isArray(rawTrackIds) && rawTrackIds.length) {
      const raw = await sc.fetchTracksByIds(rawTrackIds.slice(0, 100));
      const tracks = raw.map(t => sc.normalizeTrack(t)).filter(Boolean);
      return res.json({ tracks });
    }
    const data = await sc.getPlaylistTracks(id, permalinkUrl);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/sc/stream-feed', async (req, res) => {
  try {
    const tracks = await sc.getMyStream();
    res.json({ tracks, playedKeys: shuffleMgr.getPlayedKeys() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/sc/recs', async (req, res) => {
  try {
    const data = await sc.getRecommendations();
    res.json({ ...data, playedKeys: shuffleMgr.getPlayedKeys() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/sc/like', async (req, res) => {
  try {
    const { trackId, liked } = req.body || {};
    if (!trackId) return res.status(400).json({ error: 'trackId required' });
    const r = await sc.toggleLike(trackId, Boolean(liked));
    // Update liked flag on matching tracks in live queue and broadcast to main window & widget!
    for (const t of state.queue) {
      if (String(t.scId) === String(trackId)) t.liked = Boolean(liked);
    }
    broadcastState({ kind: 'like_changed', trackId: String(trackId), liked: Boolean(liked) });
    res.json(r);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------- Smart No-Repeat Shuffle APIs ----------

app.post('/api/shuffle/play-likes', async (req, res) => {
  try {
    const includePlayed = Boolean(req.body?.includePlayed);
    const likes = await sc.getMyLikes(false);
    if (!likes.length) {
      return res.status(404).json({ error: 'В твоих любимых пока нет треков' });
    }
    if (includePlayed) {
      const shuffledAll = shuffleMgr.fisherYates(likes);
      replaceQueueAndPlay(shuffledAll, 0, 'Все любимые (Умная перемешка)', true, 'all_no_repeat');
      return res.json({
        ok: true,
        mode: 'all',
        queued: shuffledAll.length,
        total: likes.length,
        cycleReset: false,
      });
    }
    const built = shuffleMgr.buildSmartShuffleQueue(likes);
    replaceQueueAndPlay(built.tracks, 0, 'Новые любимые (Умная перемешка)', true, 'unplayed_only');
    res.json({
      ok: true,
      mode: 'unplayed',
      queued: built.tracks.length,
      total: built.totalCount,
      cycleReset: built.cycleReset,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/shuffle/play-collection', (req, res) => {
  try {
    const { tracks, startIndex = 0, title = '', smartShuffle = false, includePlayed = true, forceOrder = false } = req.body || {};
    if (!Array.isArray(tracks) || !tracks.length) {
      return res.status(400).json({ error: 'Список треков пуст' });
    }
    if (smartShuffle) {
      if (includePlayed) {
        const shuffledAll = shuffleMgr.fisherYates(tracks);
        replaceQueueAndPlay(shuffledAll, 0, title || 'Умная перемешка всех', true, 'all_no_repeat');
        return res.json({ ok: true, queued: shuffledAll.length, total: tracks.length });
      }
      const built = shuffleMgr.buildSmartShuffleQueue(tracks);
      replaceQueueAndPlay(built.tracks, 0, title || 'Умная перемешка новых', true, 'unplayed_only');
      return res.json({ ok: true, queued: built.tracks.length, total: built.totalCount, cycleReset: built.cycleReset });
    } else {
      // forceOrder=true explicitly disables shuffle ("Играть по порядку"); otherwise respect current toggle
      const mode = forceOrder ? false : null;
      replaceQueueAndPlay(tracks, Number(startIndex) || 0, title, mode, 'all_no_repeat');
      return res.json({ ok: true, queued: tracks.length });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/shuffle/history', (req, res) => {
  res.json({ playedKeys: shuffleMgr.getPlayedKeys() });
});

app.post('/api/shuffle/reset', (req, res) => {
  shuffleMgr.resetAll();
  broadcastState({ kind: 'history_reset' });
  res.json({ ok: true });
});

// ---------- SoundCloud Search / Resolve / Stream Proxy ----------

app.get('/api/sc/search', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    if (!q) return res.json({ tracks: [] });
    const tracks = await sc.searchTracks(q, 24);
    res.json({ tracks, playedKeys: shuffleMgr.getPlayedKeys() });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Ошибка поиска SoundCloud' });
  }
});

app.post('/api/sc/resolve', async (req, res) => {
  try {
    const { url, playNow = true } = req.body || {};
    if (!url || typeof url !== 'string') {
      return res.status(400).json({ error: 'Вставьте ссылку SoundCloud' });
    }
    const resolved = await sc.resolveUrl(url);
    if (!resolved.tracks.length) {
      return res.status(404).json({ error: 'Треки по этой ссылке не найдены' });
    }
    enqueueTracks(resolved.tracks, Boolean(playNow));
    res.json({
      ok: true,
      kind: resolved.kind,
      title: resolved.title,
      count: resolved.tracks.length,
      tracks: resolved.tracks,
    });
  } catch (err) {
    const isClientErr = String(err.message || '').startsWith('INVALID_SC_URL:');
    const cleanMsg = String(err.message || 'Не удалось открыть ссылку SoundCloud').replace(/^INVALID_SC_URL:\s*/, '');
    res.status(isClientErr ? 400 : 500).json({ error: cleanMsg });
  }
});

app.get('/api/sc/stream/:id', async (req, res) => {
  try {
    const id = String(req.params.id || '');
    // Offline-first! If track is downloaded locally, play instantly with 0 internet & 0 VPN!
    const offEntry = offlineMgr.getEntry(id);
    if (offEntry) {
      return res.json({
        offline: true,
        drmOnly: false,
        blocked: false,
        protocol: 'progressive',
        mimeType: offEntry.mimeType || 'audio/mp4',
        durationMs: offEntry.durationMs || 0,
        permalinkUrl: offEntry.permalinkUrl || '',
        proxiedUrl: `/api/offline/audio/${encodeURIComponent(id)}`,
      });
    }
    const info = await sc.getTrackStream(id);
    const proxiedUrl = info.url ? `/api/sc/proxy?url=${encodeURIComponent(info.url)}` : null;
    res.json({ ...info, proxiedUrl });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Ошибка получения аудиопотока' });
  }
});

// ---------- Offline Track Cache API ----------

app.get('/api/offline/list', (req, res) => {
  const data = offlineMgr.listTracks();
  state.offlineCount = data.ids.length;
  res.json(data);
});

app.post('/api/offline/download', async (req, res) => {
  try {
    const track = req.body?.track;
    if (!track || !track.scId) return res.status(400).json({ error: 'Не передан трек для скачивания' });
    const entry = await offlineMgr.downloadTrack(track);
    const list = offlineMgr.listTracks();
    state.offlineCount = list.ids.length;
    broadcastState({ kind: 'offline_changed', scId: entry.scId });
    res.json({ ok: true, entry, totalCount: list.ids.length, totalBytes: list.totalBytes });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || 'Не удалось скачать трек офлайн' });
  }
});

app.delete('/api/offline/:id', (req, res) => {
  const ok = offlineMgr.removeTrack(req.params.id);
  const list = offlineMgr.listTracks();
  state.offlineCount = list.ids.length;
  broadcastState({ kind: 'offline_changed', scId: String(req.params.id) });
  res.json({ ok, totalCount: list.ids.length, totalBytes: list.totalBytes });
});

app.get('/api/offline/audio/:id', (req, res) => {
  const p = offlineMgr.getAudioPath(req.params.id);
  if (!p) return res.status(404).send('Not found');
  res.sendFile(p);
});

app.get('/api/offline/artwork/:id', (req, res) => {
  const p = offlineMgr.getArtworkPath(req.params.id);
  if (!p) return res.status(404).send('Not found');
  res.sendFile(p);
});

// ---------- Persistent Settings & Floating Widget API ----------

app.post('/api/settings/sink', (req, res) => {
  state.sinkId = String(req.body?.sinkId || '');
  persistSettings();
  res.json({ ok: true, sinkId: state.sinkId });
});

app.post('/api/widget/toggle', (req, res) => {
  const enabled = typeof req.body?.enabled === 'boolean' ? req.body.enabled : !state.widgetEnabled;
  state.widgetEnabled = enabled;
  persistSettings();
  if (electronWidgetToggleFn) electronWidgetToggleFn(enabled);
  broadcastState({ kind: 'widget_changed', enabled });
  res.json({ ok: true, enabled });
});

app.get('/api/sc/proxy', async (req, res) => {
  const targetUrl = String(req.query.url || '');
  if (!sc.isAllowedProxyUrl(targetUrl)) {
    return res.status(403).send('Forbidden proxy URL');
  }

  try {
    const headers = { 'User-Agent': sc.UA };
    if (req.headers.range) headers['Range'] = req.headers.range;

    const upstream = await fetch(targetUrl, { headers });
    if (!upstream.ok && upstream.status !== 206) {
      return res.status(upstream.status).send('Upstream error');
    }

    const ct = upstream.headers.get('content-type') || '';
    const isPlaylist =
      ct.includes('mpegurl') ||
      ct.includes('m3u8') ||
      targetUrl.includes('.m3u8') ||
      targetUrl.includes('/playlist');

    if (isPlaylist) {
      const text = await upstream.text();
      if (text.trimStart().startsWith('#EXTM3U')) {
        const rewritten = sc.rewriteM3u8(text, targetUrl);
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        res.setHeader('Cache-Control', 'no-cache');
        return res.send(rewritten);
      }
      res.setHeader('Content-Type', ct || 'application/octet-stream');
      return res.send(text);
    }

    res.status(upstream.status);
    if (ct) res.setHeader('Content-Type', ct);
    const cl = upstream.headers.get('content-length');
    if (cl) res.setHeader('Content-Length', cl);
    const cr = upstream.headers.get('content-range');
    if (cr) res.setHeader('Content-Range', cr);
    const ar = upstream.headers.get('accept-ranges');
    if (ar) res.setHeader('Accept-Ranges', ar);

    const buf = Buffer.from(await upstream.arrayBuffer());
    res.send(buf);
  } catch (err) {
    res.status(502).send(err.message || 'Proxy error');
  }
});

// ---------- Local / Phone File Uploads ----------

app.post('/api/upload', (req, res) => {
  upload.array('files', 30)(req, res, (uploadErr) => {
    if (uploadErr) {
      return res.status(400).json({ error: uploadErr.message || 'Ошибка загрузки файла' });
    }
    try {
      const files = req.files || [];
      if (!files.length) return res.status(400).json({ error: 'Файлы не выбраны' });
      const playNow = req.body?.playNow !== 'false';
      const tracks = files.map(f => {
        const origName = decodeFilename(f.originalname || f.filename);
        const title = cleanTrackTitle(origName);
        saveUploadMeta(f.filename, {
          title,
          artist: 'С телефона',
          uploadedAt: Date.now(),
        });
        return {
          source: 'local',
          filename: f.filename,
          title,
          artist: 'С телефона',
          durationMs: 0,
          artwork: null,
          streamUrl: `/api/uploads/${encodeURIComponent(f.filename)}`,
        };
      });

      enqueueTracks(tracks, playNow);
      res.json({ ok: true, count: tracks.length, tracks });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Ошибка загрузки файла' });
    }
  });
});

app.get('/api/uploads/:filename', (req, res) => {
  const safe = path.basename(req.params.filename);
  if (!AUDIO_EXT_RE.test(safe)) return res.status(403).send('Forbidden');
  const full = path.join(UPLOADS_DIR, safe);
  if (!fs.existsSync(full)) return res.status(404).send('Not found');
  res.sendFile(full);
});

app.get('/api/library', (req, res) => {
  res.json({ tracks: getUploadedLibrary() });
});

app.delete('/api/library/:filename', (req, res) => {
  const safe = path.basename(req.params.filename);
  if (!AUDIO_EXT_RE.test(safe)) return res.status(400).json({ error: 'Недопустимое имя файла' });
  const full = path.join(UPLOADS_DIR, safe);
  if (fs.existsSync(full)) fs.unlinkSync(full);
  // Also clean up metadata entry from library.json
  const metaPath = path.join(UPLOADS_DIR, 'library.json');
  try {
    if (fs.existsSync(metaPath)) {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      if (meta[safe]) {
        delete meta[safe];
        fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8');
      }
    }
  } catch {}
  res.json({ ok: true });
});

// ---------- Bluetooth A2DP Sink Receiver API ----------

app.get('/api/bt/devices', async (req, res) => {
  try {
    const devices = await bt.listDevices();
    res.json({ supported: bt.supported, state: bt.state, devices });
  } catch (err) {
    res.status(500).json({ supported: bt.supported, state: bt.state, devices: [], error: err.message });
  }
});

app.post('/api/bt/connect', async (req, res) => {
  try {
    const { id, name } = req.body || {};
    if (!id) return res.status(400).json({ error: 'Не выбрано устройство' });
    const result = await bt.connect(id, name);
    res.json({ ok: true, state: result });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message, state: bt.state });
  }
});

app.post('/api/bt/disconnect', async (req, res) => {
  try {
    const result = await bt.disconnect();
    res.json({ ok: true, state: result });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message, state: bt.state });
  }
});

// Self-update / Relaunch endpoint
app.post('/api/app/update', (req, res) => {
  const needsRestart = Boolean(state.updateAvailable?.needsRestart || req.body?.forceRestart);
  if (!needsRestart) {
    // Refresh frontend baseline so banner clears after reload
    for (const f of WATCH_FRONTEND) {
      try { bootFrontendMtimes.set(f, fs.statSync(f).mtimeMs); } catch {}
    }
    state.updateAvailable = { available: false, needsRestart: false, detectedAt: 0 };
    broadcastState();
    return res.json({ ok: true, mode: 'reload' });
  }

  if (electronRestartFn) {
    res.json({ ok: true, mode: 'relaunch' });
    setTimeout(() => electronRestartFn(), 180);
    return;
  }

  res.json({ ok: true, mode: 'reload' });
});

function startServer(port = PORT, retriesLeft = 6) {
  return new Promise((resolve, reject) => {
    if (bt.supported) bt.start();
    startUpdateWatcher();
    // Restore SoundCloud user profile immediately from disk cache, then refresh in background
    if (sc.hasAuth()) {
      state.scUser = sc.getCachedUser();
      sc.getMe(true).then(u => {
        if (u) {
          state.scUser = u;
          broadcastState({ kind: 'auth' });
        }
      }).catch(() => {});
    }

    const onError = (err) => {
      if (err.code === 'EADDRINUSE' && retriesLeft > 0) {
        setTimeout(() => {
          startServer(port, retriesLeft - 1).then(resolve, reject);
        }, 300);
        return;
      }
      reject(err);
    };

    server.once('error', onError);
    server.listen(port, '0.0.0.0', () => {
      server.removeListener('error', onError);
      console.log(`\n  SoundBridge 2027 запущен!`);
      console.log(`  Плеер на ПК:       http://localhost:${port}`);
      for (const n of getNetworkUrls()) {
        console.log(`  Пульт с телефона:  ${n.remoteUrl}  [${n.label}]`);
      }
      console.log('');
      resolve({ port, networks: getNetworkUrls() });
    });
  });
}

function stopServer() {
  if (updateWatcherTimer) { clearInterval(updateWatcherTimer); updateWatcherTimer = null; }
  try { bt.shutdown(); } catch {}
  return new Promise((resolve) => {
    const done = setTimeout(resolve, 450);
    try {
      for (const c of wss.clients) { try { c.terminate(); } catch {} }
      wss.close();
    } catch {}
    try {
      server.close(() => { clearTimeout(done); resolve(); });
    } catch {
      clearTimeout(done);
      resolve();
    }
  });
}

if (require.main === module) {
  startServer(PORT).catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });

  process.on('SIGINT', () => {
    stopServer();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    stopServer();
    process.exit(0);
  });
}

let lastMediaTrigger = { action: '', at: 0 };
function dispatchMediaControl(action) {
  const now = Date.now();
  // Prevent double-skip if both OS globalShortcut and Chromium mediaSession fire together
  if (lastMediaTrigger.action === action && (now - lastMediaTrigger.at) < 280) return;
  lastMediaTrigger = { action, at: now };
  handleControl({ action });
}

module.exports = {
  startServer,
  stopServer,
  registerLoginHandlers,
  notifyAuthChanged,
  dispatchMediaControl,
  setWidgetPosition,
  getSavedWidgetPosition,
  getInitialWidgetEnabled: () => Boolean(state.widgetEnabled),
  PORT,
};
