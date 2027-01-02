(() => {
  const $ = (id) => document.getElementById(id);
  const audio = $('mAudio');

  const EQ_FREQS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
  const EQ_LABELS = ['32', '64', '125', '250', '500', '1K', '2K', '4K', '8K', '16K'];
  const EQ_PRESETS = {
    flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    bass: [7, 6, 4.5, 2, 0, 0, 1, 1.5, 2, 2],
    phonk: [8, 7, 4, 1, -1.5, 0, 2.5, 4, 4.5, 3],
    hiphop: [6, 5, 2.5, 0.5, -1, 1, 2, 1.5, 3, 2.5],
    electronic: [5.5, 4.5, 2, 0, -1, 1.5, 3, 4, 4.5, 4],
    vocal: [-2, -1.5, 0, 2, 4, 4.5, 3.5, 2, 0.5, -1],
    chill: [3, 2, 1, 0, 0, -0.5, -1, -1.5, -2, -2.5],
  };

  const LS_KEY = 'soundbridge_mobile_v1';
  const isAndroidApp = new URLSearchParams(location.search).get('app') === 'android';

  let appState = {
    queue: [],
    currentIndex: -1,
    queueContext: '',
    waveMode: 'discovery',
    waveMood: 'all',
    waveType: null, // 'my' | 'track' | null
    waveSeedTrack: null,
    shuffle: false,
    repeat: 'off', // 'off' | 'all' | 'one'
    accent: '#ff5500',
    eqEnabled: false,
    eqPreset: 'flat',
    eqBands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    fxPreset: 'none',
    speed: 1.0,
  };

  let likesCache = [];
  let playedKeys = new Set();
  let offlineIds = new Set();
  let offlineTracks = [];
  let playlistsCache = [];
  let uploadsCache = [];
  let recsCache = null;
  let feedCache = [];
  let currentPlaylistModalTracks = [];
  let currentUser = null;
  let hls = null;
  let isSeeking = false;
  let waveExtending = false;
  let loadSeq = 0;
  let prefetchedId = null;
  let sleepTimerEnd = 0;
  let sleepTimerIv = null;
  let parsedLyrics = [];
  let lastLyricIdx = -1;
  let deferredPwaPrompt = null;

  // Lazy Web Audio graph (zero overhead until user enables EQ or FX!)
  let audioCtx = null;
  let mediaSrc = null;
  let eqNodes = [];
  let fxLowpass = null;
  let fxConvolver = null;
  let fxWetGain = null;
  let fxDryGain = null;
  let pauseSuspendTimer = null;

  function toast(msg) {
    const box = $('mToasts');
    while (box.children.length >= 2) box.firstChild.remove();
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => el.remove(), 2600);
  }

  function escHtml(s) {
    return String(s || '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function fmtTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    const s = Math.floor(sec);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  function trackKey(t) {
    if (!t) return '';
    if (t.scId) return `sc:${t.scId}`;
    if (t.id) return String(t.id);
    if (t.url) return String(t.url);
    return `${t.artist || ''}|${t.title || ''}`;
  }

  function getArtwork(t, big = false) {
    if (!t) return '';
    if (t.scId && offlineIds.has(String(t.scId))) {
      return `/api/offline/artwork/${encodeURIComponent(t.scId)}`;
    }
    const raw = t.artwork || t.artworkUrl || '';
    if (!raw) return '';
    return big ? raw.replace('-large', '-t500x500') : raw;
  }

  function applyAccent(hex) {
    const clean = String(hex || '').trim().toLowerCase();
    if (!/^#[0-9a-f]{6}$/.test(clean)) return;
    appState.accent = clean;
    const r = parseInt(clean.slice(1, 3), 16);
    const g = parseInt(clean.slice(3, 5), 16);
    const b = parseInt(clean.slice(5, 7), 16);
    const root = document.documentElement.style;
    root.setProperty('--sc', clean);
    root.setProperty('--sc-rgb', `${r}, ${g}, ${b}`);
    root.setProperty('--sc-soft', `rgba(${r}, ${g}, ${b}, 0.17)`);
    root.setProperty('--sc-glow', `rgba(${r}, ${g}, ${b}, 0.38)`);
    if ($('mAccentPicker')) $('mAccentPicker').value = clean;
  }

  function saveLocalState() {
    try {
      const compact = {
        ...appState,
        queue: appState.queue.slice(0, 120),
        currentIndex: Math.min(appState.currentIndex, Math.max(-1, Math.min(appState.queue.length, 120) - 1)),
      };
      localStorage.setItem(LS_KEY, JSON.stringify(compact));
    } catch {}
  }

  function loadLocalState() {
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (saved && typeof saved === 'object') {
        appState = { ...appState, ...saved };
        if (!Array.isArray(appState.queue)) appState.queue = [];
        if (!Array.isArray(appState.eqBands) || appState.eqBands.length !== 10) {
          appState.eqBands = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        }
      }
    } catch {}
  }

  // ---------- Lazy Web Audio Graph (EQ + FX) ----------
  function makeImpulse(ctx, seconds = 2.1, decay = 2.6) {
    const rate = ctx.sampleRate;
    const len = Math.floor(rate * seconds);
    const buf = ctx.createBuffer(2, len, rate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
      }
    }
    return buf;
  }

  function ensureAudioGraph() {
    if (audioCtx) return true;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return false;
    try {
      audioCtx = new Ctx();
      mediaSrc = audioCtx.createMediaElementSource(audio);
      eqNodes = EQ_FREQS.map((freq, i) => {
        const f = audioCtx.createBiquadFilter();
        f.type = i === 0 ? 'lowshelf' : (i === EQ_FREQS.length - 1 ? 'highshelf' : 'peaking');
        f.frequency.value = freq;
        f.Q.value = 1.1;
        f.gain.value = 0;
        return f;
      });
      fxLowpass = audioCtx.createBiquadFilter();
      fxLowpass.type = 'lowpass';
      fxLowpass.frequency.value = 22000;

      fxConvolver = audioCtx.createConvolver();
      fxConvolver.buffer = makeImpulse(audioCtx, 2.0, 2.4);
      fxDryGain = audioCtx.createGain();
      fxWetGain = audioCtx.createGain();
      fxDryGain.gain.value = 1.0;
      fxWetGain.gain.value = 0.0;

      let node = mediaSrc;
      for (const f of eqNodes) {
        node.connect(f);
        node = f;
      }
      node.connect(fxLowpass);
      fxLowpass.connect(fxDryGain);
      fxDryGain.connect(audioCtx.destination);
      fxLowpass.connect(fxConvolver);
      fxConvolver.connect(fxWetGain);
      fxWetGain.connect(audioCtx.destination);
      return true;
    } catch {
      audioCtx = null;
      return false;
    }
  }

  function applyAudioFxAndEq() {
    const needsGraph = appState.eqEnabled || appState.fxPreset === 'slowed' || appState.fxPreset === 'underwater';
    if (needsGraph && ensureAudioGraph()) {
      if (audioCtx.state === 'suspended' && !audio.paused) {
        audioCtx.resume().catch(() => {});
      }
      eqNodes.forEach((f, i) => {
        f.gain.value = appState.eqEnabled ? (Number(appState.eqBands[i]) || 0) : 0;
      });
      if (appState.fxPreset === 'slowed') {
        fxLowpass.frequency.value = 14000;
        fxDryGain.gain.value = 0.72;
        fxWetGain.gain.value = 0.42;
      } else if (appState.fxPreset === 'underwater') {
        fxLowpass.frequency.value = 650;
        fxDryGain.gain.value = 0.85;
        fxWetGain.gain.value = 0.25;
      } else {
        fxLowpass.frequency.value = 22000;
        fxDryGain.gain.value = 1.0;
        fxWetGain.gain.value = 0.0;
      }
    } else if (audioCtx) {
      eqNodes.forEach((f) => { f.gain.value = 0; });
      fxLowpass.frequency.value = 22000;
      fxDryGain.gain.value = 1.0;
      fxWetGain.gain.value = 0.0;
    }

    let rate = Number(appState.speed) || 1.0;
    let keepPitch = true;
    if (appState.fxPreset === 'slowed') {
      rate = 0.84;
      keepPitch = false;
    } else if (appState.fxPreset === 'nightcore') {
      rate = 1.22;
      keepPitch = false;
    }
    audio.playbackRate = Math.max(0.5, Math.min(2.0, rate));
    try {
      audio.preservesPitch = keepPitch;
      audio.webkitPreservesPitch = keepPitch;
      audio.mozPreservesPitch = keepPitch;
    } catch {}

    renderEqUi();
    saveLocalState();
  }

  // ---------- Audio Playback Engine (iOS Native HLS + hls.js + Offline) ----------
  function destroyHls() {
    if (hls) {
      try { hls.destroy(); } catch {}
      hls = null;
    }
  }

  function currentTrack() {
    if (appState.currentIndex < 0 || appState.currentIndex >= appState.queue.length) return null;
    return appState.queue[appState.currentIndex];
  }

  function updateMediaSession(track) {
    if (!('mediaSession' in navigator) || !track) return;
    try {
      const art = getArtwork(track, true);
      const absArt = art ? new URL(art, location.origin).href : new URL('/icon.png', location.origin).href;
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title || 'SoundBridge',
        artist: track.artist || 'SoundCloud',
        album: appState.queueContext || 'SoundBridge',
        artwork: [
          { src: absArt, sizes: '512x512', type: 'image/jpeg' },
        ],
      });
      navigator.mediaSession.playbackState = audio.paused ? 'paused' : 'playing';
    } catch {}
  }

  function setupMediaSessionHandlers() {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.setActionHandler('play', () => togglePlay(true));
      navigator.mediaSession.setActionHandler('pause', () => togglePlay(false));
      navigator.mediaSession.setActionHandler('previoustrack', () => playPrev());
      navigator.mediaSession.setActionHandler('nexttrack', () => playNext());
      navigator.mediaSession.setActionHandler('seekto', (d) => {
        if (d && Number.isFinite(d.seekTime) && Number.isFinite(audio.duration)) {
          audio.currentTime = Math.max(0, Math.min(audio.duration, d.seekTime));
        }
      });
    } catch {}
  }

  function prefetchNextTrack() {
    const next = appState.queue[appState.currentIndex + 1];
    if (!next || next.source !== 'soundcloud' || !next.scId) return;
    const id = String(next.scId);
    if (prefetchedId === id || offlineIds.has(id)) return;
    prefetchedId = id;
    fetch(`/api/sc/stream/${encodeURIComponent(id)}`).catch(() => {});
  }

  async function maybeExtendWave() {
    if (waveExtending || !appState.waveType) return;
    const remaining = appState.queue.length - 1 - appState.currentIndex;
    if (remaining > 4) return;
    waveExtending = true;
    try {
      let data = null;
      if (appState.waveType === 'my') {
        const res = await fetch('/api/sc/my-wave', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            localOnly: true,
            waveMode: appState.waveMode,
            waveMood: appState.waveMood,
          }),
        });
        data = await res.json();
      } else if (appState.waveType === 'track' && appState.waveSeedTrack) {
        const res = await fetch('/api/sc/track-wave', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            localOnly: true,
            includeSeed: false,
            track: appState.waveSeedTrack,
          }),
        });
        data = await res.json();
      }
      if (data && data.ok && Array.isArray(data.tracks) && data.tracks.length) {
        const seen = new Set(appState.queue.map(trackKey));
        const fresh = data.tracks.filter((t) => !seen.has(trackKey(t)));
        if (fresh.length) {
          appState.queue.push(...fresh);
          // Trim head if queue grows huge
          if (appState.queue.length > 200 && appState.currentIndex > 60) {
            const cut = appState.currentIndex - 20;
            appState.queue.splice(0, cut);
            appState.currentIndex -= cut;
          }
          renderQueue();
          saveLocalState();
        }
      }
    } catch {}
    waveExtending = false;
  }

  async function loadAndPlayCurrent(autoPlay = true) {
    const seq = ++loadSeq;
    const track = currentTrack();
    renderNowPlaying();
    renderQueue();
    if (!track) return;

    destroyHls();
    parsedLyrics = [];
    lastLyricIdx = -1;
    saveLocalState();
    updateMediaSession(track);
    maybeExtendWave();

    let url = '';
    let isHls = false;
    let badgeText = 'SoundCloud';

    if (track.source === 'local' || (track.url && track.url.startsWith('/uploads/'))) {
      url = track.url;
      badgeText = 'Локальный файл';
    } else if (track.scId && offlineIds.has(String(track.scId))) {
      url = `/api/offline/audio/${encodeURIComponent(track.scId)}`;
      badgeText = '📥 Офлайн';
    } else if (track.scId) {
      try {
        const res = await fetch(`/api/sc/stream/${encodeURIComponent(track.scId)}`);
        const info = await res.json();
        if (seq !== loadSeq) return;
        if (info.blocked || info.drmOnly || !info.proxiedUrl) {
          toast(`Пропуск (недоступен в SoundCloud): ${track.title}`);
          setTimeout(() => playNext(), 450);
          return;
        }
        url = info.proxiedUrl;
        isHls = !info.offline && (info.protocol === 'hls' || String(info.url || '').includes('.m3u8'));
        badgeText = info.offline ? '📥 Офлайн' : '☁️ SoundCloud';
      } catch {
        if (seq !== loadSeq) return;
        toast('Ошибка загрузки потока — проверь связь');
        return;
      }
    } else if (track.url) {
      url = track.url;
    }

    if (!url || seq !== loadSeq) return;
    $('npSourceBadge').textContent = badgeText;
    $('npSourceBadge').className = badgeText.includes('Офлайн') ? 'badge ok' : 'badge';

    const playNow = () => {
      applyAudioFxAndEq();
      if (!autoPlay) return;
      if (audioCtx && audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
      audio.play().then(() => {
        renderPlayButtons();
        updateMediaSession(track);
        prefetchNextTrack();
      }).catch(() => {
        renderPlayButtons();
        toast('Нажми ▶ чтобы разрешить звук в браузере');
      });
    };

    const nativeHls = audio.canPlayType('application/vnd.apple.mpegurl') !== '';
    if (isHls) {
      // On iOS Safari native HLS works far better in background than MSE/hls.js
      if (nativeHls && !window.Hls?.isSupported()) {
        audio.src = url;
        audio.load();
        playNow();
      } else if (window.Hls && window.Hls.isSupported() && !/iPhone|iPad|iPod/i.test(navigator.userAgent)) {
        hls = new window.Hls({
          maxBufferLength: 24,
          maxMaxBufferLength: 40,
          enableWorker: true,
        });
        hls.loadSource(url);
        hls.attachMedia(audio);
        hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
          if (seq === loadSeq) playNow();
        });
        hls.on(window.Hls.Events.ERROR, (_ev, data) => {
          if (data && data.fatal && seq === loadSeq) {
            destroyHls();
            if (nativeHls) {
              audio.src = url;
              playNow();
            } else {
              toast('Ошибка потока — следующий трек');
              setTimeout(() => playNext(), 600);
            }
          }
        });
      } else {
        audio.src = url;
        audio.load();
        playNow();
      }
    } else {
      audio.src = url;
      audio.load();
      playNow();
    }
  }

  function setQueueAndPlay(tracks, startIdx = 0, context = '', opts = {}) {
    if (!Array.isArray(tracks) || !tracks.length) {
      toast('Нет треков для воспроизведения');
      return;
    }
    let list = tracks.slice();
    let idx = Math.max(0, Math.min(startIdx, list.length - 1));
    if (opts.shuffle) {
      const picked = opts.keepStart ? list[idx] : null;
      for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [list[i], list[j]] = [list[j], list[i]];
      }
      if (picked) {
        const pos = list.findIndex((t) => trackKey(t) === trackKey(picked));
        if (pos > 0) {
          list.splice(pos, 1);
          list.unshift(picked);
        }
      }
      idx = 0;
    }
    appState.queue = list;
    appState.currentIndex = idx;
    appState.queueContext = context;
    appState.shuffle = Boolean(opts.shuffle);
    appState.waveType = opts.waveType || null;
    appState.waveSeedTrack = opts.waveSeedTrack || null;
    loadAndPlayCurrent(true);
  }

  function togglePlay(forcePlay = null) {
    const tr = currentTrack();
    if (!tr) {
      startMyWave();
      return;
    }
    const wantPlay = forcePlay === null ? audio.paused : forcePlay;
    if (wantPlay) {
      if (!audio.src && !hls) {
        loadAndPlayCurrent(true);
        return;
      }
      if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
      audio.play().catch(() => {});
    } else {
      audio.pause();
    }
    renderPlayButtons();
  }

  function playNext(fromEnded = false) {
    if (!appState.queue.length) return;
    if (fromEnded && appState.repeat === 'one') {
      audio.currentTime = 0;
      audio.play().catch(() => {});
      return;
    }
    if (appState.currentIndex + 1 < appState.queue.length) {
      appState.currentIndex += 1;
      loadAndPlayCurrent(true);
    } else if (appState.repeat === 'all') {
      appState.currentIndex = 0;
      loadAndPlayCurrent(true);
    } else if (appState.waveType) {
      maybeExtendWave().then(() => {
        if (appState.currentIndex + 1 < appState.queue.length) {
          appState.currentIndex += 1;
          loadAndPlayCurrent(true);
        }
      });
    }
  }

  function playPrev() {
    if (!appState.queue.length) return;
    if (audio.currentTime > 4) {
      audio.currentTime = 0;
      return;
    }
    if (appState.currentIndex > 0) {
      appState.currentIndex -= 1;
      loadAndPlayCurrent(true);
    } else if (appState.repeat === 'all') {
      appState.currentIndex = appState.queue.length - 1;
      loadAndPlayCurrent(true);
    }
  }

  // Audio events
  audio.addEventListener('play', () => {
    clearTimeout(pauseSuspendTimer);
    renderPlayButtons();
    const tr = currentTrack();
    if (tr) updateMediaSession(tr);
  });
  audio.addEventListener('pause', () => {
    renderPlayButtons();
    if ('mediaSession' in navigator) {
      try { navigator.mediaSession.playbackState = 'paused'; } catch {}
    }
    clearTimeout(pauseSuspendTimer);
    pauseSuspendTimer = setTimeout(() => {
      if (audio.paused && audioCtx && audioCtx.state === 'running') {
        audioCtx.suspend().catch(() => {});
      }
    }, 4000);
  });
  audio.addEventListener('ended', () => playNext(true));
  audio.addEventListener('timeupdate', () => {
    if (isSeeking) return;
    const cur = audio.currentTime || 0;
    const dur = Number.isFinite(audio.duration) ? audio.duration : ((currentTrack()?.durationMs || 0) / 1000);
    $('npCur').textContent = fmtTime(cur);
    $('npDur').textContent = fmtTime(dur);
    if (dur > 0) {
      $('npSeek').max = dur;
      $('npSeek').value = cur;
      $('miniProgressFill').style.width = `${Math.min(100, (cur / dur) * 100)}%`;
      if ('mediaSession' in navigator && typeof navigator.mediaSession.setPositionState === 'function') {
        try {
          navigator.mediaSession.setPositionState({
            duration: dur,
            playbackRate: audio.playbackRate || 1,
            position: Math.min(cur, dur),
          });
        } catch {}
      }
    }
    syncLyricsHighlight(cur);
  });

  // ---------- Rendering ----------
  function renderPlayButtons() {
    const ico = audio.paused ? '▶' : '⏸';
    $('miniPlayBtn').textContent = ico;
    $('npPlay').textContent = ico;
  }

  function renderNowPlaying() {
    const tr = currentTrack();
    $('miniPlayer').classList.toggle('hidden', !tr);
    if (!tr) return;

    const smallArt = getArtwork(tr, false);
    const bigArt = getArtwork(tr, true);
    $('miniArt').innerHTML = smallArt ? `<img src="${escHtml(smallArt)}" alt="" />` : '🎵';
    $('miniTitle').textContent = tr.title || 'Без названия';
    $('miniArtist').textContent = tr.artist || 'SoundCloud';

    $('npArt').innerHTML = bigArt ? `<img src="${escHtml(bigArt)}" alt="" />` : '🎵';
    $('npTitle').textContent = tr.title || 'Без названия';
    $('npArtist').textContent = tr.artist || 'SoundCloud';

    $('npShuffle').classList.toggle('active', appState.shuffle);
    $('npRepeat').classList.toggle('active', appState.repeat !== 'off');
    $('npRepeat').textContent = appState.repeat === 'one' ? '🔂' : '🔁';

    const isOff = tr.scId && offlineIds.has(String(tr.scId));
    $('npOfflineBtn').classList.toggle('active', Boolean(isOff));
    $('npOfflineBtn').innerHTML = isOff ? '<span>✅</span><span>Офлайн</span>' : '<span>⬇</span><span>Офлайн</span>';
    $('npEqBtn').classList.toggle('active', appState.eqEnabled || appState.fxPreset !== 'none');
    $('npLikeBtn').classList.toggle('active', Boolean(tr.liked));
    renderPlayButtons();
  }

  function renderTrackRows(container, tracks, onPlay, opts = {}) {
    if (!tracks || !tracks.length) {
      container.innerHTML = `<div class="empty">${escHtml(opts.emptyText || 'Пусто')}</div>`;
      return;
    }
    const curKey = trackKey(currentTrack());
    const limit = opts.limit || 180;
    const slice = tracks.slice(0, limit);
    container.innerHTML = slice.map((t, i) => {
      const k = trackKey(t);
      const art = getArtwork(t, false);
      const isOff = t.scId && offlineIds.has(String(t.scId));
      const dur = t.durationMs ? fmtTime(t.durationMs / 1000) : '';
      return `
        <div class="track-row ${k === curKey ? 'playing' : ''}" data-idx="${i}">
          <div class="t-art">${art ? `<img src="${escHtml(art)}" loading="lazy" alt="" />` : '🎵'}</div>
          <div class="t-meta">
            <div class="t-title">${isOff ? '📥 ' : ''}${escHtml(t.title || 'Трек')}</div>
            <div class="t-artist">${escHtml(t.artist || '')}${dur ? ` · ${dur}` : ''}</div>
          </div>
          <div class="t-actions">
            ${t.scId ? `<button class="icon-btn" data-act="wave" data-idx="${i}" title="Волна по треку">🌊</button>` : ''}
            ${t.scId ? `<button class="icon-btn" data-act="offline" data-idx="${i}" title="Офлайн">${isOff ? '✅' : '⬇'}</button>` : ''}
            ${opts.removable ? `<button class="icon-btn" data-act="remove" data-idx="${i}" title="Удалить">✕</button>` : ''}
          </div>
        </div>
      `;
    }).join('');

    container.onclick = (e) => {
      const btn = e.target.closest('[data-act]');
      if (btn) {
        e.stopPropagation();
        const idx = Number(btn.dataset.idx);
        const tr = slice[idx];
        if (!tr) return;
        if (btn.dataset.act === 'wave') startTrackWave(tr);
        else if (btn.dataset.act === 'offline') toggleOfflineTrack(tr);
        else if (btn.dataset.act === 'remove' && opts.onRemove) opts.onRemove(idx, tr);
        return;
      }
      const row = e.target.closest('.track-row');
      if (!row) return;
      const idx = Number(row.dataset.idx);
      if (Number.isFinite(idx)) onPlay(idx, slice[idx]);
    };
  }

  function renderQueue() {
    $('mQueueTitle').textContent = `🎶 Очередь (${appState.queue.length})`;
    $('mQueueSubtitle').textContent = appState.queueContext || 'Локальная очередь этого телефона';
    renderTrackRows($('mQueueList'), appState.queue, (idx) => {
      appState.currentIndex = idx;
      loadAndPlayCurrent(true);
    }, {
      emptyText: 'Очередь пуста — запусти Мою волну или выбери трек',
      removable: true,
      onRemove: (idx) => {
        appState.queue.splice(idx, 1);
        if (idx < appState.currentIndex) appState.currentIndex -= 1;
        else if (idx === appState.currentIndex) {
          if (appState.currentIndex >= appState.queue.length) appState.currentIndex = appState.queue.length - 1;
          if (appState.currentIndex >= 0) loadAndPlayCurrent(!audio.paused);
          else { audio.pause(); renderNowPlaying(); }
        }
        renderQueue();
        saveLocalState();
      },
    });
  }

  function renderLikes() {
    const q = ($('mLikesFilter')?.value || '').trim().toLowerCase();
    const list = q
      ? likesCache.filter((t) => `${t.title || ''} ${t.artist || ''}`.toLowerCase().includes(q))
      : likesCache;
    renderTrackRows($('mLikesList'), list, (_idx, tr) => {
      // Never truncate queue to search filter: play full likes starting from selected track
      const fullIdx = likesCache.findIndex((x) => trackKey(x) === trackKey(tr));
      setQueueAndPlay(likesCache, fullIdx >= 0 ? fullIdx : 0, '❤️ Любимые');
    }, { emptyText: currentUser ? 'В любимых пока пусто' : 'Войди в SoundCloud во вкладке Профиль' });
  }

  function renderOffline() {
    renderTrackRows($('mOfflineList'), offlineTracks, (idx) => {
      setQueueAndPlay(offlineTracks, idx, '📥 Офлайн-треки');
    }, { emptyText: 'Пока нет офлайн-треков — нажми ⬇ на любом треке' });
  }

  function renderUploads() {
    renderTrackRows($('mUploadsList'), uploadsCache, (idx) => {
      setQueueAndPlay(uploadsCache, idx, '📂 Локальные файлы');
    }, { emptyText: 'Нет загруженных файлов' });
  }

  function renderPlaylists(container, playlists) {
    if (!playlists || !playlists.length) {
      container.innerHTML = '<div class="empty">Нет плейлистов</div>';
      return;
    }
    container.innerHTML = playlists.map((p, i) => {
      const art = p.artwork ? p.artwork.replace('-large', '-t300x300') : '';
      return `
        <div class="pl-card" data-plidx="${i}">
          <div class="pl-art">${art ? `<img src="${escHtml(art)}" loading="lazy" alt="" />` : '💿'}</div>
          <div class="pl-name">${escHtml(p.title || 'Плейлист')}</div>
          <div class="pl-sub">${escHtml(p.artist || `${p.trackCount || 0} треков`)}</div>
        </div>
      `;
    }).join('');
    container.onclick = (e) => {
      const card = e.target.closest('[data-plidx]');
      if (!card) return;
      const pl = playlists[Number(card.dataset.plidx)];
      if (pl) openPlaylistModal(pl);
    };
  }

  // ---------- API Data Loaders ----------
  async function loadAppInfoAndUser(force = false) {
    try {
      const infoRes = await fetch('/api/info');
      const info = await infoRes.json();
      const onAndroid = isAndroidApp || info.platform === 'android';
      if (onAndroid) {
        $('switchRemoteBtn').classList.add('hidden');
        $('mPwaTipsCard').classList.add('hidden');
        $('mOpenLoginWinBtn').classList.add('hidden');
        $('mSubStatus').textContent = 'Автономный Android-плеер';
      } else {
        $('mSubStatus').textContent = `Звук здесь · сервер ${info.hostname || 'ПК'}`;
      }
    } catch {}

    try {
      const res = await fetch(`/api/sc/me${force ? '?refresh=1' : ''}`);
      const data = await res.json();
      currentUser = data.user || null;
      if (currentUser) {
        $('mUserBox').innerHTML = `Вход выполнен: <b>${escHtml(currentUser.username || currentUser.fullName || 'SoundCloud')}</b>`;
        $('mLoginBox').classList.add('hidden');
        $('mLoggedInActions').classList.remove('hidden');
      } else {
        $('mUserBox').textContent = 'Не выполнен вход в SoundCloud — войди, чтобы слушать Любимые и Мою волну.';
        $('mLoginBox').classList.remove('hidden');
        $('mLoggedInActions').classList.add('hidden');
      }
    } catch {
      $('mUserBox').textContent = 'Нет связи с сервером SoundBridge';
    }
  }

  async function loadOfflineList() {
    try {
      const res = await fetch('/api/offline/list');
      const data = await res.json();
      offlineTracks = data.tracks || [];
      offlineIds = new Set((data.ids || []).map(String));
      renderOffline();
      renderNowPlaying();
    } catch {}
  }

  async function loadLikes(force = false) {
    try {
      const res = await fetch(`/api/sc/likes${force ? '?refresh=1' : ''}`);
      if (!res.ok) {
        renderLikes();
        return;
      }
      const data = await res.json();
      likesCache = data.tracks || [];
      playedKeys = new Set(data.playedKeys || []);
      renderLikes();
    } catch {}
  }

  async function loadPlaylists() {
    try {
      const res = await fetch('/api/sc/playlists');
      const data = await res.json();
      playlistsCache = data.playlists || [];
      const box = $('mPlaylistsList');
      if (!playlistsCache.length) {
        box.innerHTML = '<div class="empty">Плейлистов пока нет</div>';
        return;
      }
      box.innerHTML = playlistsCache.map((p, i) => `
        <div class="track-row" data-pl="${i}">
          <div class="t-art">${p.artwork ? `<img src="${escHtml(p.artwork)}" alt="" />` : '💿'}</div>
          <div class="t-meta">
            <div class="t-title">${escHtml(p.title)}</div>
            <div class="t-artist">${escHtml(p.artist || '')} · ${p.trackCount || (p.tracks?.length || 0)} треков</div>
          </div>
          <span class="muted">›</span>
        </div>
      `).join('');
      box.onclick = (e) => {
        const row = e.target.closest('[data-pl]');
        if (!row) return;
        const pl = playlistsCache[Number(row.dataset.pl)];
        if (pl) openPlaylistModal(pl);
      };
    } catch {}
  }

  async function loadRecs() {
    try {
      const res = await fetch('/api/sc/recs');
      recsCache = await res.json();
      const shelfItems = Array.isArray(recsCache.shelves)
        ? recsCache.shelves.flatMap((s) => Array.isArray(s.items) ? s.items : [])
        : [];
      const pls = shelfItems.length ? shelfItems : (recsCache.playlists || recsCache.mixes || []);
      renderPlaylists($('mRecsPlaylists'), pls);
    } catch {}
  }

  async function loadFeed() {
    try {
      const res = await fetch('/api/sc/stream-feed');
      if (!res.ok) return;
      const data = await res.json();
      feedCache = data.tracks || [];
      renderTrackRows($('mFeedList'), feedCache, (idx) => {
        setQueueAndPlay(feedCache, idx, '⚡ Лента подписок');
      }, { emptyText: 'Лента пуста — подпишись на артистов в SoundCloud', limit: 40 });
    } catch {}
  }

  async function loadUploads() {
    try {
      const res = await fetch('/api/library');
      const data = await res.json();
      uploadsCache = data.tracks || [];
      renderUploads();
    } catch {}
  }

  async function openPlaylistModal(pl) {
    $('mPlModalTitle').textContent = pl.title || 'Плейлист';
    $('mPlModalTracks').innerHTML = '<div class="empty">Загрузка треков...</div>';
    $('playlistModal').classList.remove('hidden');
    try {
      let tracks = Array.isArray(pl.tracks) && pl.tracks.length && pl.tracks[0]?.title ? pl.tracks : null;
      if (!tracks) {
        const res = await fetch('/api/sc/playlist/tracks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: pl.id ? String(pl.id) : undefined,
            permalinkUrl: pl.permalinkUrl || undefined,
            rawTrackIds: pl.rawTrackIds || undefined,
          }),
        });
        const data = await res.json();
        tracks = data.tracks || [];
      }
      currentPlaylistModalTracks = tracks;
      renderTrackRows($('mPlModalTracks'), tracks, (idx) => {
        $('playlistModal').classList.add('hidden');
        setQueueAndPlay(tracks, idx, `💿 ${pl.title || 'Плейлист'}`);
      }, { emptyText: 'В плейлисте нет доступных треков' });
    } catch {
      $('mPlModalTracks').innerHTML = '<div class="empty">Не удалось загрузить плейлист</div>';
    }
  }

  // ---------- Actions ----------
  async function startMyWave() {
    toast('🌊 Запускаю Мою волну...');
    $('mStartWaveBtn').disabled = true;
    try {
      const res = await fetch('/api/sc/my-wave', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          localOnly: true,
          waveMode: appState.waveMode,
          waveMood: appState.waveMood,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        toast(data.error || 'Войди в SoundCloud для Моей волны');
        return;
      }
      setQueueAndPlay(data.tracks || [], 0, '🌊 Моя волна', { shuffle: false, waveType: 'my' });
      toast(`🌊 Моя волна запущена (${(data.tracks || []).length} треков)`);
    } catch {
      toast('Ошибка запуска Моей волны');
    } finally {
      $('mStartWaveBtn').disabled = false;
    }
  }

  async function startTrackWave(track) {
    if (!track) return;
    toast(`🌊 Волна по треку: ${track.title}`);
    try {
      const res = await fetch('/api/sc/track-wave', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ localOnly: true, includeSeed: true, track }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        toast(data.error || 'Не удалось собрать волну');
        return;
      }
      setQueueAndPlay(data.tracks || [], 0, `🌊 Волна: ${track.title}`, {
        waveType: 'track',
        waveSeedTrack: track,
      });
    } catch {
      toast('Ошибка запуска волны');
    }
  }

  async function toggleOfflineTrack(track) {
    if (!track || !track.scId) return;
    const id = String(track.scId);
    if (offlineIds.has(id)) {
      try {
        await fetch(`/api/offline/${encodeURIComponent(id)}`, { method: 'DELETE' });
        toast('Удалено из офлайн-кэша');
        await loadOfflineList();
        renderLikes();
        renderQueue();
      } catch {}
      return;
    }
    toast(`⬇ Скачиваю в офлайн: ${track.title}`);
    try {
      const res = await fetch('/api/offline/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ track }),
      });
      const data = await res.json();
      if (data.ok) {
        toast(`✅ Сохранено офлайн: ${track.title}`);
        await loadOfflineList();
        renderLikes();
        renderQueue();
      } else {
        toast(data.error || 'Не удалось скачать');
      }
    } catch {
      toast('Ошибка скачивания');
    }
  }

  async function doSearch(query) {
    const q = (query || '').trim();
    if (!q) return;
    $('mSearchInput').value = q;
    $('mSearchResults').innerHTML = '<div class="empty">Поиск...</div>';
    try {
      if (/^https?:\/\/.*soundcloud\.com/i.test(q)) {
        const res = await fetch('/api/sc/resolve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: q, localOnly: true }),
        });
        const data = await res.json();
        const tracks = data.tracks || (data.track ? [data.track] : []);
        renderTrackRows($('mSearchResults'), tracks, (idx) => {
          setQueueAndPlay(tracks, idx, '🔗 По ссылке');
        }, { emptyText: 'Трек по ссылке не найден' });
        return;
      }
      const res = await fetch(`/api/sc/search?q=${encodeURIComponent(q)}`);
      const data = await res.json();
      const tracks = data.tracks || [];
      renderTrackRows($('mSearchResults'), tracks, (idx) => {
        setQueueAndPlay(tracks, idx, `🔍 ${q}`);
      }, { emptyText: 'Ничего не найдено' });
    } catch {
      $('mSearchResults').innerHTML = '<div class="empty">Ошибка поиска</div>';
    }
  }

  // ---------- Lyrics ----------
  function parseLrc(text) {
    const lines = [];
    for (const raw of String(text || '').split(/\r?\n/)) {
      const m = raw.match(/\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\](.*)/);
      if (!m) continue;
      const t = Number(m[1]) * 60 + Number(m[2]) + Number((m[3] || '0').padEnd(3, '0')) / 1000;
      const txt = m[4].trim();
      if (txt) lines.push({ t, txt });
    }
    return lines.sort((a, b) => a.t - b.t);
  }

  function syncLyricsHighlight(curSec) {
    if (!parsedLyrics.length || $('lyricsModal').classList.contains('hidden')) return;
    let idx = -1;
    for (let i = 0; i < parsedLyrics.length; i++) {
      if (curSec >= parsedLyrics[i].t - 0.15) idx = i;
      else break;
    }
    if (idx === lastLyricIdx) return;
    lastLyricIdx = idx;
    const nodes = $('mLyricsBody').querySelectorAll('.lyric-line');
    nodes.forEach((n, i) => n.classList.toggle('active', i === idx));
    if (idx >= 0 && nodes[idx]) {
      nodes[idx].scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  async function openLyricsModal() {
    const tr = currentTrack();
    if (!tr) return;
    $('lyricsModal').classList.remove('hidden');
    $('mLyricsBody').innerHTML = '<div class="empty">Ищу текст через LRCLIB...</div>';
    parsedLyrics = [];
    lastLyricIdx = -1;
    try {
      const qs = new URLSearchParams({
        title: tr.title || '',
        artist: tr.artist || '',
        duration: String(Math.round((tr.durationMs || 0) / 1000)),
      });
      const res = await fetch(`/api/lyrics?${qs}`);
      const data = await res.json();
      if (!data.found) {
        $('mLyricsBody').innerHTML = '<div class="empty">Текст песни не найден</div>';
        return;
      }
      if (data.syncedLyrics) {
        parsedLyrics = parseLrc(data.syncedLyrics);
        $('mLyricsBody').innerHTML = parsedLyrics.map((l, i) =>
          `<div class="lyric-line" data-lt="${l.t}" data-li="${i}">${escHtml(l.txt)}</div>`
        ).join('');
        $('mLyricsBody').onclick = (e) => {
          const el = e.target.closest('[data-lt]');
          if (!el) return;
          audio.currentTime = Number(el.dataset.lt) || 0;
        };
        syncLyricsHighlight(audio.currentTime || 0);
      } else if (data.plainLyrics) {
        $('mLyricsBody').innerHTML = `<div style="white-space:pre-wrap;line-height:1.6;font-size:14.5px;color:#d6dceb;">${escHtml(data.plainLyrics)}</div>`;
      } else {
        $('mLyricsBody').innerHTML = '<div class="empty">Текст песни пустой</div>';
      }
    } catch {
      $('mLyricsBody').innerHTML = '<div class="empty">Ошибка загрузки текста</div>';
    }
  }

  // ---------- EQ UI ----------
  function buildEqSliders() {
    $('mEqGrid').innerHTML = EQ_LABELS.map((lbl, i) => `
      <div class="eq-band">
        <span id="mEqVal${i}">0</span>
        <input type="range" min="-12" max="12" step="0.5" value="${appState.eqBands[i] || 0}" data-band="${i}" />
        <span>${lbl}</span>
      </div>
    `).join('');
    $('mEqGrid').addEventListener('input', (e) => {
      const inp = e.target.closest('[data-band]');
      if (!inp) return;
      const idx = Number(inp.dataset.band);
      appState.eqBands[idx] = Number(inp.value);
      appState.eqEnabled = true;
      appState.eqPreset = 'custom';
      applyAudioFxAndEq();
    });
  }

  function renderEqUi() {
    $('mEqToggleBtn').textContent = appState.eqEnabled ? 'Включён ✅' : 'Выключен';
    $('mEqToggleBtn').className = appState.eqEnabled ? 'btn btn-sm btn-sc' : 'btn btn-sm';
    appState.eqBands.forEach((v, i) => {
      const valEl = $(`mEqVal${i}`);
      const inp = $('mEqGrid')?.querySelector(`[data-band="${i}"]`);
      if (valEl) valEl.textContent = v > 0 ? `+${v}` : String(v);
      if (inp && Number(inp.value) !== v) inp.value = v;
    });
    document.querySelectorAll('#mEqPresets [data-eqp]').forEach((b) => {
      b.classList.toggle('active', appState.eqEnabled && b.dataset.eqp === appState.eqPreset);
    });
    document.querySelectorAll('#mFxPresets [data-fx]').forEach((b) => {
      b.classList.toggle('active', b.dataset.fx === appState.fxPreset);
    });
    $('mSpeedSlider').value = appState.speed;
    $('mSpeedVal').textContent = `${Number(appState.speed).toFixed(2).replace(/0$/, '')}×`;
    $('npEqBtn').classList.toggle('active', appState.eqEnabled || appState.fxPreset !== 'none');
  }

  // ---------- Sleep Timer ----------
  function cycleSleepTimer() {
    const steps = [0, 15, 30, 45, 60];
    const now = Date.now();
    const remMin = sleepTimerEnd > now ? Math.ceil((sleepTimerEnd - now) / 60000) : 0;
    const nextMin = steps.find((m) => m > remMin) ?? 0;
    clearInterval(sleepTimerIv);
    if (nextMin === 0) {
      sleepTimerEnd = 0;
      $('npSleepBtn').classList.remove('active');
      $('npSleepLbl').textContent = 'Сон';
      toast('Таймер сна выключен');
      return;
    }
    sleepTimerEnd = Date.now() + nextMin * 60000;
    $('npSleepBtn').classList.add('active');
    const tick = () => {
      const left = Math.max(0, Math.ceil((sleepTimerEnd - Date.now()) / 60000));
      $('npSleepLbl').textContent = `${left}м`;
      if (Date.now() >= sleepTimerEnd) {
        clearInterval(sleepTimerIv);
        sleepTimerEnd = 0;
        audio.pause();
        $('npSleepBtn').classList.remove('active');
        $('npSleepLbl').textContent = 'Сон';
        toast('😴 Таймер сна остановил музыку');
      }
    };
    tick();
    sleepTimerIv = setInterval(tick, 15000);
    toast(`😴 Таймер сна: ${nextMin} мин`);
  }

  // ---------- Event Bindings ----------
  function bindEvents() {
    // Bottom nav
    document.querySelectorAll('.nav-btn[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab;
        document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b === btn));
        document.querySelectorAll('.tab-view').forEach((v) => v.classList.toggle('active', v.id === `view-${tab}`));
        if (tab === 'lib' && !likesCache.length) loadLikes();
        if (tab === 'queue') renderQueue();
      });
    });

    // Library sub-tabs
    document.querySelectorAll('#mLibSubTabs [data-lib]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sub = btn.dataset.lib;
        document.querySelectorAll('#mLibSubTabs [data-lib]').forEach((b) => b.classList.toggle('active', b === btn));
        ['likes', 'playlists', 'offline', 'uploads'].forEach((k) => {
          $(`lib-${k}`).classList.toggle('hidden', k !== sub);
        });
        if (sub === 'playlists' && !playlistsCache.length) loadPlaylists();
        if (sub === 'offline') loadOfflineList();
        if (sub === 'uploads') loadUploads();
      });
    });

    // Wave controls
    $('mStartWaveBtn').addEventListener('click', startMyWave);

    // Interactive short Yes/No AI DJ on Mobile / Android
    let mDjStepIdx = 0;
    let mDjAns = { energy: null, hard: null, dark: null, russian: null, mix: null };
    function renderMobileDjStep(step) {
      mDjStepIdx = step;
      $('mDjStep').textContent = `${step + 1}/4`;
      let q = 'Хочется бодрее?';
      if (step === 1) q = mDjAns.energy ? 'Пожёстче (фонк / бас)?' : 'Ночной или грустный вайб?';
      else if (step === 2) q = 'Больше русских треков?';
      else if (step === 3) q = 'Мешать с любимыми?';
      $('mDjQuestion').textContent = q;
      $('mDjBox').classList.remove('hidden');
    }
    async function launchMobileDj() {
      $('mDjBox').classList.add('hidden');
      const isEnergy = Boolean(mDjAns.energy);
      const isHard = isEnergy ? Boolean(mDjAns.hard) : false;
      const isDark = !isEnergy ? Boolean(mDjAns.dark) : isHard;
      const targetEnergy = isEnergy ? (isHard ? 0.90 : 0.76) : (isDark ? 0.34 : 0.25);
      const targetDark = isDark ? 0.80 : (isEnergy ? 0.42 : 0.44);
      const waveMood = isEnergy ? (isHard ? 'energy' : 'all') : (isDark ? 'night' : 'chill');
      const waveMode = mDjAns.mix ? 'mix' : 'discovery';
      appState.waveMood = waveMood;
      appState.waveMode = waveMode;
      toast('🎧 ИИ-Диджей собирает сет...');
      try {
        const res = await fetch('/api/sc/my-wave', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            localOnly: true,
            waveMode,
            waveMood,
            djProfile: {
              mood: waveMood,
              targetEnergy,
              targetDark,
              preferRussian: Boolean(mDjAns.russian),
              preferHard: isHard,
            },
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok || !Array.isArray(data.tracks) || !data.tracks.length) {
          throw new Error(data.error || 'Не удалось собрать сет');
        }
        appState.waveType = 'my';
        appState.waveSeedTrack = null;
        startQueue(data.tracks, 0, '🎧 ИИ-Диджей', false);
        toast(`🎧 ИИ-Диджей: ${data.tracks.length} треков`);
      } catch (err) {
        toast(err.message || 'Ошибка ИИ-Диджея');
      }
    }
    function answerMobileDj(isYes) {
      if (mDjStepIdx === 0) { mDjAns.energy = isYes; renderMobileDjStep(1); }
      else if (mDjStepIdx === 1) {
        if (mDjAns.energy) mDjAns.hard = isYes;
        else mDjAns.dark = isYes;
        renderMobileDjStep(2);
      } else if (mDjStepIdx === 2) { mDjAns.russian = isYes; renderMobileDjStep(3); }
      else { mDjAns.mix = isYes; launchMobileDj(); }
    }
    $('mDjOpenBtn')?.addEventListener('click', () => {
      mDjAns = { energy: null, hard: null, dark: null, russian: null, mix: null };
      renderMobileDjStep(0);
    });
    $('mDjCloseBtn')?.addEventListener('click', () => $('mDjBox')?.classList.add('hidden'));
    $('mDjYesBtn')?.addEventListener('click', () => answerMobileDj(true));
    $('mDjNoBtn')?.addEventListener('click', () => answerMobileDj(false));
    document.querySelectorAll('#mWaveModeChips [data-wmode]').forEach((b) => {
      b.addEventListener('click', () => {
        appState.waveMode = b.dataset.wmode;
        document.querySelectorAll('#mWaveModeChips [data-wmode]').forEach((x) => x.classList.toggle('active', x === b));
        saveLocalState();
      });
    });
    document.querySelectorAll('#mWaveMoodChips [data-wmood]').forEach((b) => {
      b.addEventListener('click', () => {
        appState.waveMood = b.dataset.wmood;
        document.querySelectorAll('#mWaveMoodChips [data-wmood]').forEach((x) => x.classList.toggle('active', x === b));
        saveLocalState();
      });
    });

    // Quick Shuffle buttons
    $('mQuickShuffleAll').addEventListener('click', async () => {
      if (!likesCache.length) await loadLikes();
      setQueueAndPlay(likesCache, 0, '🔀 Любимые (Перемешка)', { shuffle: true });
    });
    $('mQuickShuffleNew').addEventListener('click', async () => {
      if (!likesCache.length) await loadLikes();
      const fresh = likesCache.filter((t) => !playedKeys.has(trackKey(t)));
      setQueueAndPlay(fresh.length ? fresh : likesCache, 0, '✨ Только новые', { shuffle: true });
    });

    $('mRefreshRecsBtn').addEventListener('click', loadRecs);
    $('mRefreshFeedBtn').addEventListener('click', loadFeed);
    $('mLikesRefreshBtn').addEventListener('click', () => loadLikes(true));
    $('mLikesFilter').addEventListener('input', renderLikes);
    $('mLikesPlayOrder').addEventListener('click', () => setQueueAndPlay(likesCache, 0, '❤️ Любимые'));
    $('mLikesShuffle').addEventListener('click', () => setQueueAndPlay(likesCache, 0, '🔀 Любимые', { shuffle: true }));
    $('mOfflinePlayAll').addEventListener('click', () => setQueueAndPlay(offlineTracks, 0, '📥 Офлайн-треки'));
    $('mUploadsRefresh').addEventListener('click', loadUploads);

    // Search
    $('mSearchBtn').addEventListener('click', () => doSearch($('mSearchInput').value));
    $('mSearchInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') doSearch($('mSearchInput').value);
    });
    document.querySelectorAll('#mSearchChips [data-q]').forEach((b) => {
      b.addEventListener('click', () => doSearch(b.dataset.q));
    });

    // Queue
    $('mClearQueueBtn').addEventListener('click', () => {
      audio.pause();
      destroyHls();
      appState.queue = [];
      appState.currentIndex = -1;
      appState.waveType = null;
      renderNowPlaying();
      renderQueue();
      saveLocalState();
    });

    // Mini player & Now Playing sheet
    $('miniOpenBtn').addEventListener('click', () => $('npSheet').classList.remove('hidden'));
    $('miniArt').addEventListener('click', () => $('npSheet').classList.remove('hidden'));
    $('npCloseBtn').addEventListener('click', () => $('npSheet').classList.add('hidden'));
    $('npQueueJumpBtn').addEventListener('click', () => {
      $('npSheet').classList.add('hidden');
      document.querySelector('.nav-btn[data-tab="queue"]')?.click();
    });
    $('miniPlayBtn').addEventListener('click', () => togglePlay());
    $('miniNextBtn').addEventListener('click', () => playNext());
    $('npPlay').addEventListener('click', () => togglePlay());
    $('npPrev').addEventListener('click', () => playPrev());
    $('npNext').addEventListener('click', () => playNext());

    // Swipe cover left/right to switch tracks on Android / mobile browsers
    let artStartX = 0;
    let artStartY = 0;
    let artSwiping = false;
    $('npArt').addEventListener('touchstart', (e) => {
      if (!e.touches || e.touches.length !== 1) return;
      artStartX = e.touches[0].clientX;
      artStartY = e.touches[0].clientY;
      artSwiping = true;
      $('npArt').style.transition = 'none';
    }, { passive: true });
    $('npArt').addEventListener('touchmove', (e) => {
      if (!artSwiping || !e.touches || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - artStartX;
      const dy = e.touches[0].clientY - artStartY;
      if (Math.abs(dx) > Math.abs(dy) * 1.2) {
        const clamped = Math.max(-140, Math.min(140, dx));
        $('npArt').style.transform = `translateX(${clamped}px) rotate(${clamped / 26}deg)`;
        $('npArt').style.opacity = String(Math.max(0.5, 1 - Math.abs(clamped) / 240));
      }
    }, { passive: true });
    $('npArt').addEventListener('touchend', (e) => {
      if (!artSwiping) return;
      artSwiping = false;
      const dx = ((e.changedTouches && e.changedTouches[0]) ? e.changedTouches[0].clientX : artStartX) - artStartX;
      $('npArt').style.transition = 'transform .22s ease, opacity .22s ease';
      $('npArt').style.transform = '';
      $('npArt').style.opacity = '';
      if (dx < -65) playNext();
      else if (dx > 65) playPrev();
    }, { passive: true });

    $('npShuffle').addEventListener('click', () => {
      appState.shuffle = !appState.shuffle;
      if (appState.shuffle && appState.queue.length > 2) {
        const cur = currentTrack();
        const rest = appState.queue.filter((_, i) => i !== appState.currentIndex);
        for (let i = rest.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [rest[i], rest[j]] = [rest[j], rest[i]];
        }
        appState.queue = cur ? [cur, ...rest] : rest;
        appState.currentIndex = 0;
        renderQueue();
      }
      renderNowPlaying();
      saveLocalState();
    });

    $('npRepeat').addEventListener('click', () => {
      appState.repeat = appState.repeat === 'off' ? 'all' : (appState.repeat === 'all' ? 'one' : 'off');
      renderNowPlaying();
      saveLocalState();
    });

    // Seek bar
    $('npSeek').addEventListener('pointerdown', () => { isSeeking = true; });
    $('npSeek').addEventListener('input', () => { $('npCur').textContent = fmtTime(Number($('npSeek').value)); });
    $('npSeek').addEventListener('change', () => {
      const val = Number($('npSeek').value);
      if (Number.isFinite(val)) audio.currentTime = val;
      isSeeking = false;
    });

    // Now Playing tools
    $('npWaveBtn').addEventListener('click', () => startTrackWave(currentTrack()));
    $('npOfflineBtn').addEventListener('click', () => toggleOfflineTrack(currentTrack()));
    $('npEqBtn').addEventListener('click', () => { renderEqUi(); $('eqModal').classList.remove('hidden'); });
    $('npLyricsBtn').addEventListener('click', openLyricsModal);
    $('npSleepBtn').addEventListener('click', cycleSleepTimer);
    $('npShareBtn').addEventListener('click', () => {
      const u = currentTrack()?.permalinkUrl;
      if (!u) return toast('У этого трека нет ссылки SoundCloud');
      if (navigator.share) navigator.share({ title: currentTrack().title, url: u }).catch(() => {});
      else navigator.clipboard?.writeText(u).then(() => toast('Ссылка скопирована!')).catch(() => {});
    });
    $('npOpenScBtn').addEventListener('click', () => {
      const u = currentTrack()?.permalinkUrl;
      if (u) window.open(u, '_blank');
    });
    $('npLikeBtn').addEventListener('click', async () => {
      const tr = currentTrack();
      if (!tr || !tr.scId) return;
      const nextLiked = !tr.liked;
      try {
        const res = await fetch('/api/sc/like', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            trackId: String(tr.scId),
            liked: nextLiked,
            permalinkUrl: tr.permalinkUrl || '',
            title: tr.title || '',
            localOnly: true,
          }),
        });
        const data = await res.json();
        if (data.openedWindow) {
          if (tr.permalinkUrl) window.open(tr.permalinkUrl, '_blank');
          toast('Поставь ♥ на странице SoundCloud');
        } else if (res.ok && data.ok) {
          tr.liked = nextLiked;
          renderNowPlaying();
          toast(nextLiked ? '♥ Добавлено в любимые' : 'Убрано из любимых');
        } else {
          toast(data.error || 'Открой трек на SoundCloud, чтобы лайкнуть');
        }
      } catch {
        if (tr.permalinkUrl) window.open(tr.permalinkUrl, '_blank');
      }
    });

    // Modals close
    document.querySelectorAll('[data-close-modal]').forEach((b) => {
      b.addEventListener('click', () => $(b.dataset.closeModal).classList.add('hidden'));
    });
    document.querySelectorAll('.modal-bg').forEach((bg) => {
      bg.addEventListener('click', (e) => { if (e.target === bg) bg.classList.add('hidden'); });
    });

    // Playlist modal actions
    $('mPlPlayAll').addEventListener('click', () => {
      $('playlistModal').classList.add('hidden');
      setQueueAndPlay(currentPlaylistModalTracks, 0, `💿 ${$('mPlModalTitle').textContent}`);
    });
    $('mPlShuffleAll').addEventListener('click', () => {
      $('playlistModal').classList.add('hidden');
      setQueueAndPlay(currentPlaylistModalTracks, 0, `🔀 ${$('mPlModalTitle').textContent}`, { shuffle: true });
    });

    // EQ & FX modal controls
    $('mEqToggleBtn').addEventListener('click', () => {
      appState.eqEnabled = !appState.eqEnabled;
      applyAudioFxAndEq();
    });
    document.querySelectorAll('#mEqPresets [data-eqp]').forEach((b) => {
      b.addEventListener('click', () => {
        const p = b.dataset.eqp;
        appState.eqPreset = p;
        appState.eqBands = (EQ_PRESETS[p] || EQ_PRESETS.flat).slice();
        appState.eqEnabled = p !== 'flat';
        applyAudioFxAndEq();
      });
    });
    document.querySelectorAll('#mFxPresets [data-fx]').forEach((b) => {
      b.addEventListener('click', () => {
        appState.fxPreset = b.dataset.fx;
        if (appState.fxPreset === 'none') appState.speed = 1.0;
        applyAudioFxAndEq();
      });
    });
    $('mSpeedSlider').addEventListener('input', () => {
      appState.fxPreset = 'none';
      appState.speed = Number($('mSpeedSlider').value) || 1.0;
      applyAudioFxAndEq();
    });

    // Auth controls
    $('mOpenLoginWinBtn').addEventListener('click', async () => {
      try {
        await fetch('/api/sc/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        toast('Окно входа SoundCloud открыто на ПК');
      } catch {
        toast('Вставь oauth_token ниже для входа');
      }
    });
    $('mTokenToggleBtn')?.addEventListener('click', () => {
      const inp = $('mTokenInput');
      if (inp) inp.type = inp.type === 'password' ? 'text' : 'password';
    });
    async function submitMobileTokenLogin() {
      const inp = $('mTokenInput');
      if (!inp) return;
      let tok = (inp.value || '').trim();
      tok = tok.replace(/^oauth_token\s*=\s*/i, '').replace(/^["']|["']$/g, '').trim();
      if (tok.length < 10) return toast('Вставь корректный oauth_token из Cookies soundcloud.com');
      const btn = $('mTokenSaveBtn');
      if (btn) btn.disabled = true;
      try {
        const res = await fetch('/api/sc/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ oauthToken: tok }),
        });
        const data = await res.json();
        if (res.ok && data.ok) {
          inp.value = '';
          toast('✅ Успешный вход в SoundCloud!');
          await loadAppInfoAndUser(true);
          loadLikes(true);
          loadFeed();
          loadRecs();
        } else {
          toast(data.error || 'Токен недействителен — проверь, что скопировал oauth_token полностью');
        }
      } catch {
        toast('Ошибка входа');
      } finally {
        if (btn) btn.disabled = false;
      }
    }
    $('mTokenSaveBtn').addEventListener('click', submitMobileTokenLogin);
    $('mTokenInput')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitMobileTokenLogin();
      }
    });
    $('mRefreshUserBtn').addEventListener('click', () => {
      loadAppInfoAndUser(true);
      loadLikes(true);
    });
    $('mLogoutBtn').addEventListener('click', async () => {
      await fetch('/api/sc/logout', { method: 'POST' }).catch(() => {});
      likesCache = [];
      feedCache = [];
      await loadAppInfoAndUser(true);
      renderLikes();
      toast('Выход выполнен');
    });

    // Accent picker
    $('mAccentPicker').addEventListener('input', (e) => {
      applyAccent(e.target.value);
      saveLocalState();
    });
    document.querySelectorAll('#mAccentPresets [data-col]').forEach((b) => {
      b.addEventListener('click', () => {
        applyAccent(b.dataset.col);
        saveLocalState();
      });
    });

    // PWA install prompt (Android Chrome)
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredPwaPrompt = e;
      $('installPwaBtn').classList.remove('hidden');
    });
    $('installPwaBtn').addEventListener('click', async () => {
      if (!deferredPwaPrompt) return;
      deferredPwaPrompt.prompt();
      await deferredPwaPrompt.userChoice.catch(() => {});
      deferredPwaPrompt = null;
      $('installPwaBtn').classList.add('hidden');
    });
  }

  // ---------- Init ----------
  loadLocalState();
  applyAccent(appState.accent);
  buildEqSliders();
  renderEqUi();
  setupMediaSessionHandlers();
  bindEvents();

  // Restore saved wave chips
  document.querySelectorAll('#mWaveModeChips [data-wmode]').forEach((x) => {
    x.classList.toggle('active', x.dataset.wmode === appState.waveMode);
  });
  document.querySelectorAll('#mWaveMoodChips [data-wmood]').forEach((x) => {
    x.classList.toggle('active', x.dataset.wmood === appState.waveMood);
  });

  // Restore last paused track without autoplay
  if (appState.currentIndex >= 0 && appState.queue[appState.currentIndex]) {
    renderNowPlaying();
    renderQueue();
  }

  // Register lightweight PWA Service Worker (skip inside local Android APK)
  if ('serviceWorker' in navigator && !isAndroidApp && location.hostname !== '127.0.0.1') {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  // Initial data fetch
  loadAppInfoAndUser();
  loadOfflineList();
  loadLikes();
  loadRecs();
  loadFeed();
})();
