(() => {
  const qp = new URLSearchParams(location.search);
  const isDesktopApp = qp.get('desktop') === '1';
  const isTauriApp = qp.get('tauri') === '1';
  if (isDesktopApp) document.body.classList.add('desktop-app');

  const $ = (id) => document.getElementById(id);
  const audioEl = $('audioEl');
  const canvas = $('visualizer');
  const ctx2d = canvas.getContext('2d');

  let ws = null;
  let state = null;
  let hls = null;
  let lastLoadKey = null;
  let loadSeq = 0;
  let isLoadingTrack = false;
  let audioUnlocked = isDesktopApp || isTauriApp;
  let isSeeking = false;
  let usingWidget = false;
  let scWidget = null;
  let widgetProgressTimer = null;
  let widgetWatchdogTimer = null;

  // Data caches
  let playedSet = new Set();
  let likedIds = new Set();
  let offlineIds = new Set();
  let offlineTracks = [];
  let offlineTotalBytes = 0;
  let downloadingIds = new Set();
  let batchOfflineRunning = false;
  let batchOfflineCancel = false;
  let appliedSinkId = '';
  let currentAccentHex = '#ff5500';
  let consecutiveSkipCount = 0;
  let pendingSeekFrac = null; // { trackKey, frac } when clicking waveform of non-playing track
  let hasDoneInitialSync = false;
  let lastQueueStructureSig = '';
  let lastQueueActiveIdx = -1;
  let likesTracks = [];
  let likesStats = { total: 0, played: 0, remaining: 0 };
  let feedTracks = [];
  let searchTracks = [];
  let localTracks = [];
  let currentPlaylist = { title: '', artist: '', artwork: null, tracks: [] };
  let previousView = 'home';
  let btDevices = [];
  let networks = [];
  let selectedNetIdx = 0;

  // Web Audio API (10-Band EQ + Anti-Clipping Compressor + Live Auto-AI Analyzer)
  const EQ_FREQS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
  const EQ_LABELS = ['32', '64', '125', '250', '500', '1K', '2K', '4K', '8K', '16K'];
  const EQ_PRESETS = {
    auto:       { label: '✨ Авто ИИ (под каждую песню)', short: 'Авто ИИ', ai: true, bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
    flat:       { label: '⚪ Ровный (Flat)',               short: 'Flat',    bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
    bass:       { label: '🔥 Bass Boost',                 short: 'Bass',    bands: [7, 6, 4, 1, 0, 0, 1, 2, 3, 2] },
    phonk:      { label: '⚡ Phonk / Trap / 808',          short: 'Phonk',   bands: [8, 7, 3, -2, -1, 1, 3, 4, 3, 2] },
    hiphop:     { label: '🎤 Рэп / Хип-Хоп',              short: 'Рэп',     bands: [6, 5, 2, 0, -1, 1, 2, 3, 2, 1] },
    electronic: { label: '🎛 Электроника / DnB',           short: 'EDM',     bands: [6, 5, 2, -1, -2, 0, 2, 4, 5, 4] },
    rock:       { label: '🎸 Рок / Метал',                short: 'Рок',     bands: [4, 3, 1, -1, -2, 1, 3, 4, 4, 3] },
    vocal:      { label: '🎙 Чистый вокал / Поп',         short: 'Вокал',   bands: [-1, 0, 1, 2, 3, 4, 4, 3, 2, 1] },
    chill:      { label: '🌙 Ночной / Lo-Fi',             short: 'Ночной',  bands: [3, 3, 2, 1, 0, -1, -2, -2, -3, -3] },
    club:       { label: '🪩 Клуб / Объём',               short: 'Клуб',    bands: [6, 5, 3, 0, -1, 1, 2, 4, 5, 5] },
    custom:     { label: '🎚 Своя настройка',             short: 'Своя',    bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  };

  let audioCtx = null;
  let sourceNode = null;
  let eqFilters = [];
  let normAnalyser = null;
  let normGain = null;
  let xfadeGain = null;
  let compressor = null;
  let analyser = null;
  let freqData = null;
  let timeData = null;
  let normSmoothedRms = 0.19;
  let crossfadeOutTriggeredKey = '';
  let activeCustomEqId = null;
  let activeSleepMinutes = 0;

  // Local Auto-AI EQ state (OFF by default for everyone)
  let eqState = {
    enabled: false,
    preset: 'auto',
    bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    aiSummary: 'Эквалайзер выключен. Включи его, чтобы активировать пресеты или Авто ИИ.',
  };
  let aiTrackUid = null;
  let aiBaseBands = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  let aiBaseLabel = 'Универсальный баланс';
  let aiSamples = { count: 0, sub: 0, low: 0, mid: 0, high: 0 };
  let aiLastApplyTs = 0;

  function toast(msg, kind = '') {
    const box = $('toasts');
    while (box.children.length >= 2) box.firstChild.remove();
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => el.remove(), 3200);
  }

  function fmtTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    const s = Math.floor(sec);
    return `${Math.floor(s / 60)}:${(s % 60) < 10 ? '0' : ''}${s % 60}`;
  }

  function fmtPlays(n) {
    if (!n) return '';
    if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return String(n);
  }

  function escHtml(str) {
    return String(str || '').replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function trackKey(t) {
    if (!t) return '';
    if (t.source === 'soundcloud' && t.scId) return `sc:${t.scId}`;
    if (t.source === 'local' && t.filename) return `local:${t.filename}`;
    return t.uid || '';
  }

  function thumbUrl(url) {
    if (!url) return '';
    return String(url).replace('-t500x500.', '-large.');
  }

  // Deterministic SoundCloud-style waveform bars per track (24 bars = half the DOM nodes)
  function makeWaveformHtml(seedStr, progressFrac = 0) {
    let h = 2166136261;
    const s = String(seedStr || 'sc');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const bars = 24;
    let html = '';
    for (let i = 0; i < bars; i++) {
      h ^= h << 13; h ^= h >>> 17; h ^= h << 5;
      const pct = 22 + (Math.abs(h) % 78);
      const lit = progressFrac > 0 && (i / bars) <= progressFrac ? ' lit' : '';
      html += `<span class="sc-wave-bar${lit}" style="height:${pct}%"></span>`;
    }
    return html;
  }

  // ---------- Web Audio Pipeline (10-Band EQ + Soft Limiter + Analyzer) ----------
  function ensureAudioGraph() {
    if (audioCtx) {
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    audioCtx = new AC();
    sourceNode = audioCtx.createMediaElementSource(audioEl);

    eqFilters = EQ_FREQS.map((freq, idx) => {
      const f = audioCtx.createBiquadFilter();
      f.type = idx === 0 ? 'lowshelf' : idx === EQ_FREQS.length - 1 ? 'highshelf' : 'peaking';
      f.frequency.value = freq;
      f.Q.value = 1.35;
      f.gain.value = 0;
      return f;
    });

    // Dedicated pre-gain analyzer for volume normalization (prevents feedback pumping!)
    normAnalyser = audioCtx.createAnalyser();
    normAnalyser.fftSize = 256;
    timeData = new Uint8Array(normAnalyser.fftSize);

    // Audio FX stage (Speed/Pitch on audioEl + Filter + Lazy Reverb + 8D Panner)
    fxFilter = audioCtx.createBiquadFilter();
    fxFilter.type = 'allpass';
    fxFilter.frequency.value = 20000;
    fxFilter.Q.value = 1.0;

    fxDryGain = audioCtx.createGain();
    fxDryGain.gain.value = 1.0;
    fxWetGain = audioCtx.createGain();
    fxWetGain.gain.value = 0.0;
    fxPanner = audioCtx.createStereoPanner ? audioCtx.createStereoPanner() : null;
    if (fxPanner) fxPanner.pan.value = 0;

    // Soft mastering limiter prevents distortion/clipping when user boosts bass or highs
    normGain = audioCtx.createGain();
    normGain.gain.value = 1.0;

    xfadeGain = audioCtx.createGain();
    xfadeGain.gain.value = 1.0;

    compressor = audioCtx.createDynamicsCompressor();
    compressor.threshold.value = -4;
    compressor.knee.value = 18;
    compressor.ratio.value = 4;
    compressor.attack.value = 0.005;
    compressor.release.value = 0.14;

    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.8;
    freqData = new Uint8Array(analyser.frequencyBinCount);

    let node = sourceNode;
    for (const f of eqFilters) {
      node.connect(f);
      node = f;
    }
    node.connect(fxFilter);
    const fxMerge = fxPanner || normGain;
    fxFilter.connect(fxDryGain);
    fxDryGain.connect(fxMerge);
    fxWetGain.connect(fxMerge);

    if (fxPanner) {
      // Tap pre-normGain signal into normAnalyser so loudness measurement never oscillates!
      fxPanner.connect(normAnalyser);
      fxPanner.connect(normGain);
    } else {
      fxDryGain.connect(normAnalyser);
      fxWetGain.connect(normAnalyser);
    }
    normGain.connect(xfadeGain);
    xfadeGain.connect(compressor);
    compressor.connect(analyser);
    analyser.connect(audioCtx.destination);

    applyEqToFilters(true);
    applyFxToAudio();
  }

  // ---------- Audio FX Engine (Speed / Pitch / Reverb / 8D / Underwater / Hall / Radio) ----------
  let fxFilter = null;
  let fxDryGain = null;
  let fxWetGain = null;
  let fxConvolver = null;
  let fxPanner = null;
  let fx8dTimer = null;
  let fx8dPhase = 0;

  const fxState = {
    preset: 'none',
    speed: 1.0,
    linkPitch: false,
    reverb: 0,
  };

  function createReverbImpulse(ctx, seconds = 2.6, decay = 2.8) {
    const rate = ctx.sampleRate;
    const len = Math.floor(rate * seconds);
    const buf = ctx.createBuffer(2, len, rate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
      }
    }
    return buf;
  }

  function ensureReverbConvolver() {
    if (!audioCtx || !fxFilter || !fxWetGain || fxConvolver) return;
    fxConvolver = audioCtx.createConvolver();
    fxConvolver.buffer = createReverbImpulse(audioCtx, 2.7, 2.6);
    fxFilter.connect(fxConvolver);
    fxConvolver.connect(fxWetGain);
  }

  function hasActiveAudioFx() {
    return fxState.preset !== 'none' || Math.abs(fxState.speed - 1.0) > 0.01 || fxState.reverb > 0;
  }

  function applyFxToAudio() {
    const sp = Math.max(0.5, Math.min(2.0, Number(fxState.speed) || 1.0));
    try {
      audioEl.preservesPitch = !fxState.linkPitch;
      audioEl.mozPreservesPitch = !fxState.linkPitch;
      audioEl.webkitPreservesPitch = !fxState.linkPitch;
      audioEl.playbackRate = sp;
    } catch {}

    if (audioCtx && fxFilter && fxDryGain && fxWetGain) {
      const now = audioCtx.currentTime;
      if (fxState.preset === 'underwater') {
        fxFilter.type = 'lowpass';
        fxFilter.frequency.setTargetAtTime(480, now, 0.06);
        fxFilter.Q.setTargetAtTime(2.4, now, 0.06);
      } else if (fxState.preset === 'radio') {
        fxFilter.type = 'bandpass';
        fxFilter.frequency.setTargetAtTime(1350, now, 0.06);
        fxFilter.Q.setTargetAtTime(1.2, now, 0.06);
      } else {
        fxFilter.type = 'allpass';
        fxFilter.frequency.setTargetAtTime(20000, now, 0.05);
        fxFilter.Q.setTargetAtTime(1.0, now, 0.05);
      }

      const wet = Math.max(0, Math.min(1, (Number(fxState.reverb) || 0) / 100));
      if (wet > 0.01) ensureReverbConvolver();
      fxDryGain.gain.setTargetAtTime(1.0 - wet * 0.35, now, 0.06);
      fxWetGain.gain.setTargetAtTime(wet * 0.85, now, 0.06);
    }

    if (fx8dTimer) {
      clearInterval(fx8dTimer);
      fx8dTimer = null;
    }
    if (fxState.preset === '8d' && fxPanner && audioCtx) {
      fx8dTimer = setInterval(() => {
        if (!fxPanner || !audioCtx || audioEl.paused) return;
        fx8dPhase += 0.085;
        fxPanner.pan.setTargetAtTime(Math.sin(fx8dPhase) * 0.88, audioCtx.currentTime, 0.05);
      }, 60);
    } else if (fxPanner && audioCtx) {
      fxPanner.pan.setTargetAtTime(0, audioCtx.currentTime, 0.06);
    }

    // Sync FX UI controls
    if ($('fxSpeedRange')) $('fxSpeedRange').value = sp.toFixed(2);
    if ($('fxSpeedVal')) $('fxSpeedVal').textContent = `${sp.toFixed(2)}×`;
    if ($('fxLinkPitchCheck')) $('fxLinkPitchCheck').checked = Boolean(fxState.linkPitch);
    if ($('fxReverbRange')) $('fxReverbRange').value = String(Math.round(fxState.reverb));
    if ($('fxReverbVal')) $('fxReverbVal').textContent = `${Math.round(fxState.reverb)}%`;
    document.querySelectorAll('#fxPresetsGrid [data-fx-preset]').forEach(b => {
      b.classList.toggle('active', b.dataset.fxPreset === fxState.preset);
    });
  }

  function updateVolumeNormalization() {
    if (!normGain || !audioCtx || !normAnalyser || !timeData) return;
    const now = audioCtx.currentTime;
    if (!state?.normalizeVolume || audioEl.paused) {
      normGain.gain.setTargetAtTime(1.0, now, 0.25);
      return;
    }
    normAnalyser.getByteTimeDomainData(timeData);
    let sumSq = 0;
    for (let i = 0; i < timeData.length; i++) {
      const v = (timeData[i] - 128) / 128;
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / timeData.length);
    if (rms < 0.015) return; // Ignore silence / intros
    normSmoothedRms = normSmoothedRms * 0.92 + rms * 0.08;
    const targetRms = 0.19;
    const desiredGain = Math.max(0.55, Math.min(1.85, targetRms / Math.max(0.04, normSmoothedRms)));
    normGain.gain.setTargetAtTime(desiredGain, now, 0.45);
  }

  function resetCrossfadeGain() {
    crossfadeOutTriggeredKey = '';
    if (!xfadeGain || !audioCtx) return;
    const now = audioCtx.currentTime;
    xfadeGain.gain.cancelScheduledValues(now);
    xfadeGain.gain.setTargetAtTime(1.0, now, 0.08);
  }

  function triggerCrossfadeIn() {
    if (!xfadeGain || !audioCtx) return;
    const sec = Math.max(0, Math.min(6, Number(state?.crossfadeSec) || 0));
    const now = audioCtx.currentTime;
    xfadeGain.gain.cancelScheduledValues(now);
    if (sec <= 0) {
      xfadeGain.gain.setValueAtTime(1.0, now);
      return;
    }
    const fadeInDur = Math.min(sec, 2.5);
    xfadeGain.gain.setValueAtTime(0.02, now);
    xfadeGain.gain.linearRampToValueAtTime(1.0, now + fadeInDur);
  }

  function applyEqToFilters(instant = false) {
    if (!eqFilters.length || !audioCtx) return;
    const now = audioCtx.currentTime;
    const active = Boolean(eqState.enabled);
    for (let i = 0; i < eqFilters.length; i++) {
      const target = active ? Math.max(-12, Math.min(12, Number(eqState.bands[i]) || 0)) : 0;
      if (instant) {
        eqFilters[i].gain.setValueAtTime(target, now);
      } else {
        eqFilters[i].gain.setTargetAtTime(target, now, 0.12);
      }
    }
  }

  // ---------- Lightweight Local Auto-AI Audio Classifier + Spectral Tuner ----------
  function classifyTrackForAi(track) {
    const text = `${track?.genre || ''} ${track?.title || ''} ${track?.artist || ''}`.toLowerCase();

    // Already heavily bass-boosted tracks: protect clarity and prevent mud/clipping!
    if (/bass\s*boost|earrape|extreme\s*bass/.test(text)) {
      return { label: 'Bass Boosted (защита чистоты)', bands: [1, 1, 0, -3, -1, 1, 2, 3, 3, 2] };
    }
    if (/slowed|reverb|chopped/.test(text)) {
      return { label: 'Slowed + Reverb (воздух и чистота)', bands: [3, 2, 0, -3, -2, 1, 2, 4, 5, 4] };
    }
    if (/sped\s*up|nightcore/.test(text)) {
      return { label: 'Sped Up (мягкие верха + плотный низ)', bands: [4, 4, 2, 0, 0, 0, -1, -2, -2, -1] };
    }
    if (/phonk|brazilian|funk|memphis|drift|cowbell/.test(text)) {
      return { label: 'Phonk / 808 (ударный низ + панч)', bands: [6, 5, 2, -2, -1, 1, 3, 3, 2, 2] };
    }
    if (/plugg|trap|drill|rap|hip[\s-]*hop|рэп|хип|underground|cloud/.test(text)) {
      return { label: 'Рэп / Trap / Plugg (глубокий 808 + вокал)', bands: [5, 4, 2, -1, -1, 2, 3, 2, 2, 1] };
    }
    if (/dnb|drum|house|techno|trance|edm|electronic|dubstep|electro|hyperpop|hardstyle|club|rave/.test(text)) {
      return { label: 'Электроника / Клуб (драйв + искристые верха)', bands: [5, 4, 2, -1, -2, 0, 2, 4, 4, 4] };
    }
    if (/rock|metal|punk|grunge|post-punk|постпанк|рок|метал|indie|alt/.test(text)) {
      return { label: 'Рок / Инди (плотные гитары + чёткость)', bands: [3, 2, 1, -1, -1, 1, 3, 4, 3, 2] };
    }
    if (/lofi|lo-fi|chill|ambient|sleep|study|jazz|piano|acoustic|акустик/.test(text)) {
      return { label: 'Lo-Fi / Chill (тёплая мягкость)', bands: [2, 2, 1, 1, 0, 1, 0, -1, -1, 1] };
    }
    if (/pop|vocal|r&b|rnb|soul|ballad|поп/.test(text)) {
      return { label: 'Поп / Вокал (чистый голос + баланс)', bands: [2, 2, 1, 0, 1, 3, 3, 2, 2, 2] };
    }
    return { label: 'Адаптивный профиль', bands: [3, 2, 1, -1, 0, 1, 2, 2, 2, 2] };
  }

  let vibeReportedTrackKey = '';

  function resetAiForTrack(track) {
    aiTrackUid = track ? track.uid : null;
    aiSamples = { count: 0, sub: 0, low: 0, mid: 0, high: 0 };
    aiLastApplyTs = 0;
    vibeReportedTrackKey = '';

    if (!track) {
      aiBaseLabel = 'Ожидание трека...';
      aiBaseBands = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      if (eqState.preset === 'auto') {
        eqState.aiSummary = 'Включи трек — ИИ подберёт эквалайзер автоматически.';
        renderEqUi();
      }
      return;
    }

    const cls = classifyTrackForAi(track);
    aiBaseLabel = cls.label;
    aiBaseBands = [...cls.bands];

    if (eqState.enabled && eqState.preset === 'auto') {
      eqState.bands = [...aiBaseBands];
      eqState.aiSummary = `${aiBaseLabel} · слушаю спектр трека...`;
      applyEqToFilters(false);
      renderEqUi();
    }
  }

  function updateAutoAiFromSpectrum() {
    if (!analyser || !freqData || audioEl.paused || !audioCtx) return;

    // Bin width = sampleRate / fftSize (e.g. 48000 / 256 = 187.5 Hz/bin)
    const binHz = audioCtx.sampleRate / analyser.fftSize;
    const avgRange = (hzStart, hzEnd) => {
      const i0 = Math.max(0, Math.floor(hzStart / binHz));
      const i1 = Math.min(freqData.length - 1, Math.max(i0, Math.ceil(hzEnd / binHz)));
      let sum = 0;
      for (let i = i0; i <= i1; i++) sum += freqData[i];
      return (sum / (i1 - i0 + 1)) / 255;
    };

    const sub = avgRange(20, 220);
    const low = avgRange(220, 750);
    const mid = avgRange(750, 3800);
    const high = avgRange(3800, 16000);

    // Update live zone bars if EQ drawer is visible
    if (!$('drawer-eq').classList.contains('hidden')) {
      $('aiZoneSub').style.width = `${Math.round(sub * 100)}%`;
      $('aiZoneLow').style.width = `${Math.round(low * 100)}%`;
      $('aiZoneMid').style.width = `${Math.round(mid * 100)}%`;
      $('aiZoneHigh').style.width = `${Math.round(high * 100)}%`;
    }

    // Ignore silence / quiet intros
    const totalEnergy = sub + low + mid + high;
    if (totalEnergy < 0.25) return;

    // Exponential moving average so AI adapts smoothly without jitter
    const alpha = aiSamples.count < 40 ? 0.14 : 0.03;
    if (aiSamples.count === 0) {
      aiSamples.sub = sub;
      aiSamples.low = low;
      aiSamples.mid = mid;
      aiSamples.high = high;
    } else {
      aiSamples.sub += (sub - aiSamples.sub) * alpha;
      aiSamples.low += (low - aiSamples.low) * alpha;
      aiSamples.mid += (mid - aiSamples.mid) * alpha;
      aiSamples.high += (high - aiSamples.high) * alpha;
    }
    aiSamples.count++;

    // Layer 2 Vibe Flow: report real FFT audio fingerprint once per track (~28 frames)
    if (aiSamples.count >= 28 && state?.currentIndex >= 0) {
      const curT = state.queue?.[state.currentIndex];
      const curK = trackKey(curT);
      if (curK && vibeReportedTrackKey !== curK) {
        vibeReportedTrackKey = curK;
        const tot = aiSamples.sub + aiSamples.low + aiSamples.mid + aiSamples.high + 0.001;
        const energy = Math.max(0, Math.min(1, tot / 2.2));
        sendWs({
          type: 'pc_vibe',
          key: curK,
          sub: +(aiSamples.sub / tot).toFixed(3),
          low: +(aiSamples.low / tot).toFixed(3),
          mid: +(aiSamples.mid / tot).toFixed(3),
          high: +(aiSamples.high / tot).toFixed(3),
          energy: +energy.toFixed(3),
        });
      }
    }

    if (!eqState.enabled || eqState.preset !== 'auto') return;

    const now = performance.now();
    // Apply refined spectral adjustment every ~900ms after gathering initial audio
    if (aiSamples.count >= 24 && (now - aiLastApplyTs) > 900) {
      aiLastApplyTs = now;
      const tot = aiSamples.sub + aiSamples.low + aiSamples.mid + aiSamples.high + 0.001;
      const rSub = aiSamples.sub / tot;
      const rLow = aiSamples.low / tot;
      const rMid = aiSamples.mid / tot;
      const rHigh = aiSamples.high / tot;

      // Perceptual headphone target ratios (modern warm-clear curve)
      const dSub = Math.max(-3.5, Math.min(4.0, (0.37 - rSub) * 18));
      const dMud = Math.max(-3.5, Math.min(1.5, (0.26 - rLow) * 14));
      const dMid = Math.max(-2.0, Math.min(3.0, (0.22 - rMid) * 14));
      const dHigh = Math.max(-2.5, Math.min(4.0, (0.15 - rHigh) * 20));

      const deltas = [
        dSub * 0.95,
        dSub * 0.85,
        dSub * 0.45 + dMud * 0.3,
        dMud,
        dMud * 0.65 + dMid * 0.2,
        dMid * 0.85,
        dMid * 0.9,
        dHigh * 0.75 + dMid * 0.25,
        dHigh * 0.95,
        dHigh * 0.85,
      ];

      const refined = aiBaseBands.map((base, idx) =>
        Math.round(Math.max(-9, Math.min(9, base + deltas[idx])) * 2) / 2
      );

      eqState.bands = refined;
      applyEqToFilters(false);

      // Build human-friendly Russian explanation of what the AI tuned
      const notes = [];
      if (dSub > 1.0) notes.push('+саб-бас');
      else if (dSub < -1.0) notes.push('сглажен бас');
      if (dMud < -0.9) notes.push('убрана мутность');
      if (dMid > 0.9) notes.push('+вокал');
      if (dHigh > 1.0) notes.push('+воздух верхов');
      else if (dHigh < -0.9) notes.push('мягкие верха');

      eqState.aiSummary = notes.length
        ? `${aiBaseLabel} · ИИ подстроил: ${notes.join(', ')}`
        : `${aiBaseLabel} · оптимальный баланс`;
      renderEqSlidersOnly();
      if ($('eqAiSummary')) $('eqAiSummary').textContent = eqState.aiSummary;
    }
  }

  function markUnlocked() {
    ensureAudioGraph();
    if (!audioUnlocked) {
      audioUnlocked = true;
      sendWs({ type: 'pc_unlocked', unlocked: true });
    }
  }

  window.addEventListener('pointerdown', () => {
    if (!audioUnlocked) markUnlocked();
  }, { passive: true });

  // Open external links cleanly in default browser when running inside Tauri
  document.addEventListener('click', (e) => {
    if (!isTauriApp) return;
    const link = e.target.closest('a[target="_blank"][href]');
    if (!link) return;
    const href = link.getAttribute('href') || '';
    if (/^https?:\/\//i.test(href)) {
      e.preventDefault();
      fetch('/api/open-external', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: href }),
      }).catch(() => {});
    }
  });

  // Headphone Output Selector (persisted across restarts!)
  async function applySavedSink(sinkId) {
    if (!sinkId || typeof audioEl.setSinkId !== 'function') return;
    if (appliedSinkId === sinkId) return;
    const sel = $('sinkSelect');
    const exists = Array.from(sel.options).some(o => o.value === sinkId);
    if (!exists) return;
    try {
      await audioEl.setSinkId(sinkId);
      sel.value = sinkId;
      appliedSinkId = sinkId;
    } catch {}
  }

  async function loadAudioOutputs() {
    if (!navigator.mediaDevices?.enumerateDevices || typeof audioEl.setSinkId !== 'function') return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const outputs = devices.filter(d => d.kind === 'audiooutput' && d.label);
      if (!outputs.length) return;
      $('sinkSelect').innerHTML = '';
      outputs.forEach(d => {
        const opt = document.createElement('option');
        opt.value = d.deviceId;
        opt.textContent = `🎧 ${d.label}`;
        $('sinkSelect').appendChild(opt);
      });
      if (state?.sinkId) await applySavedSink(state.sinkId);
    } catch {}
  }
  loadAudioOutputs();
  $('sinkSelect').addEventListener('change', async () => {
    if (typeof audioEl.setSinkId !== 'function') return;
    const sinkId = $('sinkSelect').value;
    try {
      await audioEl.setSinkId(sinkId);
      appliedSinkId = sinkId;
      fetch('/api/settings/sink', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sinkId }),
      }).catch(() => {});
      toast('Наушники переключены и сохранены!', 'ok');
    } catch (e) {
      toast('Ошибка выбора вывода: ' + e.message, 'err');
    }
  });

  function parseHexRgb(hex) {
    const clean = String(hex || '').trim().toLowerCase();
    if (!/^#[0-9a-f]{6}$/.test(clean)) return { hex: '#ff5500', r: 255, g: 85, b: 0 };
    return {
      hex: clean,
      r: parseInt(clean.slice(1, 3), 16),
      g: parseInt(clean.slice(3, 5), 16),
      b: parseInt(clean.slice(5, 7), 16),
    };
  }

  function rgbToHex(r, g, b) {
    const clamp = (n) => Math.max(0, Math.min(255, Math.round(Number(n) || 0)));
    return '#' + [clamp(r), clamp(g), clamp(b)].map(v => v.toString(16).padStart(2, '0')).join('');
  }

  function applyAccentColor(hex, syncInputs = true) {
    const { hex: h, r, g, b } = parseHexRgb(hex);
    currentAccentHex = h;
    const hover = rgbToHex(r + (255 - r) * 0.16, g + (255 - g) * 0.16, b + (255 - b) * 0.16);
    const light = rgbToHex(r + (255 - r) * 0.42, g + (255 - g) * 0.42, b + (255 - b) * 0.42);
    const root = document.documentElement.style;
    root.setProperty('--sc', h);
    root.setProperty('--sc-rgb', `${r}, ${g}, ${b}`);
    root.setProperty('--sc-hover', hover);
    root.setProperty('--sc-light', light);
    root.setProperty('--sc-soft', `rgba(${r}, ${g}, ${b}, 0.16)`);
    root.setProperty('--sc-glow', `rgba(${r}, ${g}, ${b}, 0.36)`);

    if (syncInputs) {
      if ($('accentColorPicker')) $('accentColorPicker').value = h;
      if ($('accentHexInput') && document.activeElement !== $('accentHexInput')) $('accentHexInput').value = h;
      if ($('rgbR')) $('rgbR').value = r;
      if ($('rgbG')) $('rgbG').value = g;
      if ($('rgbB')) $('rgbB').value = b;
      if ($('rgbRVal')) $('rgbRVal').textContent = String(r);
      if ($('rgbGVal')) $('rgbGVal').textContent = String(g);
      if ($('rgbBVal')) $('rgbBVal').textContent = String(b);
      document.querySelectorAll('#rgbPresetsGrid .rgb-swatch').forEach(sw => {
        sw.classList.toggle('active', (sw.dataset.color || '').toLowerCase() === h);
      });
    }
  }

  // Visualizer behind bottom scrubber — runs ONLY while playing (~20 FPS, 0% CPU when paused!)
  let vizRafId = null;
  let lastVizTs = 0;
  let lastWidgetVizTs = 0;
  function emitWidgetVizBars(nowTs) {
    if (!state?.widgetEnabled || !analyser || !freqData || audioEl.paused) return;
    if (nowTs - lastWidgetVizTs < 85) return;
    lastWidgetVizTs = nowTs;
    const count = 20;
    const bars = [];
    for (let i = 0; i < count; i++) {
      const idx = Math.min(freqData.length - 1, Math.floor((i / count) * freqData.length * 0.8));
      bars.push(Math.round((freqData[idx] / 255) * 20));
    }
    sendWs({ type: 'pc_viz', bars });
  }

  function drawVisualizer(ts = 0) {
    vizRafId = null;
    if (audioEl.paused || document.hidden) {
      ctx2d.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }
    vizRafId = requestAnimationFrame(drawVisualizer);
    if (ts - lastVizTs < 48) return;
    lastVizTs = ts;
    const w = canvas.width;
    const h = canvas.height;
    ctx2d.clearRect(0, 0, w, h);
    if (!analyser || !freqData) return;
    analyser.getByteFrequencyData(freqData);
    updateAutoAiFromSpectrum();
    updateVolumeNormalization();
    emitWidgetVizBars(ts);
    const bars = 36;
    const gap = 3;
    const bw = (w - gap * (bars - 1)) / bars;
    ctx2d.fillStyle = currentAccentHex;
    for (let i = 0; i < bars; i++) {
      const idx = Math.min(freqData.length - 1, Math.floor((i / bars) * freqData.length * 0.85));
      const bh = Math.max(2, (freqData[idx] / 255) * h);
      ctx2d.fillRect(i * (bw + gap), h - bh, bw, bh);
    }
  }
  function startVisualizerLoop() {
    if (!vizRafId && !audioEl.paused && !document.hidden) {
      vizRafId = requestAnimationFrame(drawVisualizer);
    }
  }
  let audioSuspendTimer = null;
  audioEl.addEventListener('play', () => {
    if (audioSuspendTimer) { clearTimeout(audioSuspendTimer); audioSuspendTimer = null; }
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    startVisualizerLoop();
  });
  audioEl.addEventListener('pause', () => {
    if (vizRafId) { cancelAnimationFrame(vizRafId); vizRafId = null; }
    ctx2d.clearRect(0, 0, canvas.width, canvas.height);
    if (state?.widgetEnabled) sendWs({ type: 'pc_viz', bars: [] });
    if (audioSuspendTimer) clearTimeout(audioSuspendTimer);
    audioSuspendTimer = setTimeout(() => {
      if (audioEl.paused && audioCtx && audioCtx.state === 'running') {
        audioCtx.suspend().catch(() => {});
      }
    }, 4000);
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) startVisualizerLoop();
  });

  // Keep Auto-AI spectral equalizer, normalization & floating widget visualizer alive even when main window is in System Tray!
  setInterval(() => {
    if (!document.hidden || audioEl.paused || !analyser || !freqData) return;
    const needAi = eqState.enabled && eqState.preset === 'auto';
    const curK = state?.currentIndex >= 0 ? trackKey(state.queue?.[state.currentIndex]) : '';
    const needVibe = Boolean(state?.vibeShuffle) && Boolean(curK) && vibeReportedTrackKey !== curK;
    const needNorm = Boolean(state?.normalizeVolume);
    const needWidget = Boolean(state?.widgetEnabled);
    if (!needAi && !needVibe && !needNorm && !needWidget) return;
    analyser.getByteFrequencyData(freqData);
    if (needAi || needVibe) updateAutoAiFromSpectrum();
    if (needNorm) updateVolumeNormalization();
    if (needWidget) emitWidgetVizBars(performance.now());
  }, 150);

  // ---------- WebSocket Sync ----------
  function sendWs(obj) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
  }
  function control(action, extra = {}) {
    markUnlocked();
    sendWs({ type: 'control', action, ...extra });
  }

  function connectWs() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${proto}//${location.host}/ws`);
    ws.onopen = () => sendWs({ type: 'register', role: 'pc', audioUnlocked });

    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }

      if (msg.type === 'state') {
        const prevUserId = state?.scUser?.id || null;
        state = msg.state;
        if (msg.event?.kind === 'played_marked' && msg.event.trackKey) {
          playedSet.add(msg.event.trackKey);
          updateLikesStatsUi();
          refreshActiveTrackMarks();
          sessionTracksPlayedForStar++;
          if (sessionTracksPlayedForStar >= 4) maybeShowStarPrompt();
        }
        if (msg.event?.kind === 'history_reset') {
          playedSet.clear();
          updateLikesStatsUi();
          refreshActiveTrackMarks();
        }
        if (msg.event?.kind === 'recent_history_cleared') {
          recentHistoryTracks = [];
          renderRecentHistory();
        }
        if (msg.event?.kind === 'queue_cycle_complete') {
          toast('Все треки в круге прослушаны! Нажми «Перемешать новые» для нового круга.', 'ok');
        }
        if (msg.event?.kind === 'auth' || (state.scUser?.id || null) !== prevUserId) {
          onAuthStateUpdated();
        }
        if (msg.event?.kind === 'update_available') {
          toast('✨ Доступно обновление SoundBridge — нажми «🔄 Обновить» вверху!', 'ok');
        }
        if (msg.event?.kind === 'like_changed' && msg.event.trackId) {
          syncLikedHeartsInDom(msg.event.trackId, Boolean(msg.event.liked));
        }
        if (msg.event?.kind === 'likes_refresh') {
          if (state.scUser) loadLikes(true, true);
        }
        if (msg.event?.kind === 'oauth_changed') {
          loadOAuthStatus();
          if (msg.event.connected) {
            toast(`♥ Официальный API SoundCloud подключён (${msg.event.username || 'OK'})! Лайки теперь работают!`, 'ok');
          }
        }
        if (msg.event?.kind === 'offline_changed') {
          if (!batchOfflineRunning) scheduleOfflineListReload();
        }
        if (msg.event?.kind === 'theme_changed' && msg.event.accentColor) {
          applyAccentColor(msg.event.accentColor);
          drawEqCurveCanvas();
        }
        if (msg.event?.kind === 'sleep_timer_fired') {
          toast('🌙 Таймер сна сработал — музыка остановлена', 'ok');
        }
        if (msg.event?.kind === 'eq_presets_changed') {
          renderCustomEqPresets();
        }
        if (state.sinkId && state.sinkId !== appliedSinkId) {
          applySavedSink(state.sinkId);
        }
        renderState();
        syncTrackIfNeeded();
      } else if (msg.type === 'meta' && state) {
        state.volume = msg.volume;
        state.muted = msg.muted;
        if (msg.eq) state.eq = msg.eq;
        applyVolume();
        $('muteBtn').textContent = state.muted || state.volume === 0 ? '🔇' : state.volume < 45 ? '🔉' : '🔊';
        $('volBar').value = state.volume;
        if (state.eq) {
          const needSync = state.eq.preset !== eqState.preset || state.eq.enabled !== eqState.enabled || (state.eq.preset === 'custom' && JSON.stringify(state.eq.bands) !== JSON.stringify(eqState.bands));
          if (needSync) syncEqFromServer(state.eq);
          else updateEqButtonLabel();
        }
      } else if (msg.type === 'command') {
        handleCommand(msg);
      }
    };
    ws.onclose = () => setTimeout(connectWs, 1500);
  }
  connectWs();

  // ---------- Audio Playback Engine ----------
  function destroyHls() {
    if (hls) { hls.destroy(); hls = null; }
  }
  function hideWidgetFallback() {
    usingWidget = false;
    scWidget = null;
    if (widgetProgressTimer) { clearInterval(widgetProgressTimer); widgetProgressTimer = null; }
    if (widgetWatchdogTimer) { clearTimeout(widgetWatchdogTimer); widgetWatchdogTimer = null; }
    const oldFrame = $('scFallbackFrame');
    if (oldFrame) {
      try { oldFrame.src = 'about:blank'; } catch {}
      try { oldFrame.remove(); } catch {}
    }
    $('scWidgetWrap').classList.remove('visible');
    $('scWidgetWrap').innerHTML = '';
  }

  function ensureScWidgetApi() {
    if (window.SC && window.SC.Widget) return Promise.resolve(true);
    return new Promise((resolve) => {
      let existing = document.querySelector('script[src*="w.soundcloud.com/player/api.js"]');
      if (!existing) {
        existing = document.createElement('script');
        existing.src = 'https://w.soundcloud.com/player/api.js';
        document.head.appendChild(existing);
      }
      const start = Date.now();
      const poll = setInterval(() => {
        if (window.SC && window.SC.Widget) {
          clearInterval(poll);
          resolve(true);
        } else if (Date.now() - start > 5000) {
          clearInterval(poll);
          resolve(false);
        }
      }, 100);
    });
  }

  function skipUnplayableTrack(trackTitle, reason, expectedSeq) {
    if (expectedSeq !== loadSeq) return;
    consecutiveSkipCount++;
    toast(`⛔ «${trackTitle}»: ${reason || 'недоступен'} — пропускаю`, 'err');
    if (consecutiveSkipCount <= 5 && state?.queue?.length > 1) {
      setTimeout(() => {
        if (expectedSeq === loadSeq) control('next');
      }, 450);
    }
  }

  async function showWidgetFallback(permalinkUrl, expectedSeq, trackTitle = '') {
    destroyHls();
    audioEl.pause();
    audioEl.removeAttribute('src');
    usingWidget = true;
    isLoadingTrack = false;

    await ensureScWidgetApi();
    if (expectedSeq !== loadSeq) return;

    const src = `https://w.soundcloud.com/player/?url=${encodeURIComponent(permalinkUrl)}&color=%23ff5500&auto_play=true&hide_related=true&show_comments=false&show_user=true`;
    $('scWidgetWrap').innerHTML = `<iframe id="scFallbackFrame" allow="autoplay; encrypted-media" src="${src}"></iframe>`;
    $('scWidgetWrap').classList.add('visible');

    const iframe = $('scFallbackFrame');
    let widgetStarted = false;

    // Watchdog: standard WebView2/Electron lacks Widevine CDM, so DRM-only tracks stall at 0:00.
    // Skip quickly (2.5s) instead of freezing playback!
    if (widgetWatchdogTimer) clearTimeout(widgetWatchdogTimer);
    widgetWatchdogTimer = setTimeout(() => {
      if (expectedSeq !== loadSeq || !usingWidget || widgetStarted || !state?.isPlaying) return;
      skipUnplayableTrack(trackTitle, 'защищён DRM (Widevine) на SoundCloud', expectedSeq);
    }, 2500);

    if (iframe && window.SC && window.SC.Widget) {
      const w = window.SC.Widget(iframe);
      scWidget = w;
      w.bind(window.SC.Widget.Events.READY, () => {
        if (expectedSeq !== loadSeq || !usingWidget) return;
        w.setVolume(state?.muted ? 0 : (state?.volume ?? 85));
        if (state?.isPlaying) w.play();
      });
      w.bind(window.SC.Widget.Events.PLAY, () => {
        if (expectedSeq !== loadSeq || !usingWidget) return;
        consecutiveSkipCount = 0;
      });
      w.bind(window.SC.Widget.Events.ERROR, () => {
        if (expectedSeq !== loadSeq || !usingWidget) return;
        if (widgetWatchdogTimer) { clearTimeout(widgetWatchdogTimer); widgetWatchdogTimer = null; }
        skipUnplayableTrack(trackTitle, 'ограничен SoundCloud (DRM)', expectedSeq);
      });
      w.bind(window.SC.Widget.Events.FINISH, () => {
        if (expectedSeq !== loadSeq || !usingWidget) return;
        sendWs({ type: 'pc_ended' });
      });
      w.bind(window.SC.Widget.Events.PLAY_PROGRESS, (ev) => {
        if (expectedSeq !== loadSeq || !usingWidget) return;
        const pos = (ev.currentPosition || 0) / 1000;
        if (pos > 0.25) {
          widgetStarted = true;
          consecutiveSkipCount = 0;
          if (widgetWatchdogTimer) { clearTimeout(widgetWatchdogTimer); widgetWatchdogTimer = null; }
        }
        const dur = (state?.queue[state?.currentIndex]?.durationMs || 0) / 1000;
        if (!isSeeking) {
          $('curTime').textContent = fmtTime(pos);
          if (dur > 0) {
            $('durTime').textContent = fmtTime(dur);
            $('seekBar').max = dur;
            $('seekBar').value = pos;
          }
        }
        const now = Date.now();
        if (now - lastProgressSent > 700) {
          lastProgressSent = now;
          sendWs({ type: 'pc_progress', position: pos, duration: dur });
          updateActiveRowWaveform(dur > 0 ? pos / dur : 0);
        }
      });
    }
  }

  async function loadCurrentTrack(autoplay = true, force = false) {
    if (!state || state.currentIndex < 0 || !state.queue[state.currentIndex]) {
      stopPlayback();
      return;
    }
    const track = state.queue[state.currentIndex];
    const key = `${track.uid}:${state.playNonce}`;
    if (!force && key === lastLoadKey) return;
    lastLoadKey = key;
    const mySeq = ++loadSeq;
    isLoadingTrack = true;
    resetAiForTrack(track);

    hideWidgetFallback();
    destroyHls();
    audioEl.pause();
    audioEl.autoplay = Boolean(autoplay || state?.isPlaying);
    audioEl.removeAttribute('src');
    try { audioEl.load(); } catch {}

    // Compute desired start offset (from waveform click or reload resume) BEFORE HLS starts buffering
    let targetSeekSec = 0;
    const curTk = trackKey(track);
    if (pendingSeekFrac && pendingSeekFrac.trackKey === curTk) {
      const estDur = (track.durationMs || 0) / 1000;
      if (estDur > 0) targetSeekSec = Math.max(0, estDur * pendingSeekFrac.frac);
      pendingSeekFrac = null;
    } else if (!hasDoneInitialSync && state?.position > 2) {
      targetSeekSec = state.position;
    }
    hasDoneInitialSync = true;

    try {
      if (track.source === 'local') {
        audioEl.src = track.streamUrl;
        audioEl.load();
      } else if (track.source === 'soundcloud') {
        const res = await fetch(`/api/sc/stream/${encodeURIComponent(track.scId)}`);
        const data = await res.json();
        if (mySeq !== loadSeq) return;
        if (!res.ok) throw new Error(data.error || 'Поток недоступен');

        // Geo/author-blocked track (policy: BLOCK): auto-skip cleanly instead of stalling!
        if (data.blocked) {
          isLoadingTrack = false;
          skipUnplayableTrack(track.title, data.reason, mySeq);
          return;
        }

        // DRM-protected track (only cbc/ctr-encrypted-hls): play seamlessly via official SC.Widget!
        if (data.drmOnly || !data.proxiedUrl) {
          if (track.permalinkUrl) {
            await showWidgetFallback(track.permalinkUrl, mySeq, track.title);
            return;
          }
          isLoadingTrack = false;
          skipUnplayableTrack(track.title, 'нет потока', mySeq);
          return;
        }

        const isHls = String(data.protocol || '').toLowerCase().includes('hls');
        if (isHls && window.Hls && window.Hls.isSupported()) {
          const hlsInst = new window.Hls({
            enableWorker: false,
            startFragPrefetch: true,
            lowLatencyMode: false,
            startPosition: targetSeekSec > 0 ? targetSeekSec : 0,
            maxBufferLength: 12,
            maxMaxBufferLength: 24,
            backBufferLength: 6,
          });
          hls = hlsInst;

          await new Promise((resolve, reject) => {
            let settled = false;
            const done = (fn, arg) => {
              if (settled) return;
              settled = true;
              clearTimeout(timeout);
              fn(arg);
            };
            const timeout = setTimeout(() => done(reject, new Error('HLS timeout')), 12000);

            hlsInst.on(window.Hls.Events.MEDIA_ATTACHED, () => {
              if (mySeq !== loadSeq) return done(resolve);
              hlsInst.loadSource(data.proxiedUrl);
            });
            hlsInst.on(window.Hls.Events.MANIFEST_PARSED, () => {
              hlsInst.startLoad(targetSeekSec > 0 ? targetSeekSec : 0);
              done(resolve);
            });
            let netRetries = 0;
            let mediaRetries = 0;
            hlsInst.on(window.Hls.Events.ERROR, (_, errData) => {
              if (mySeq !== loadSeq || !errData.fatal) return;
              if (errData.type === window.Hls.ErrorTypes.MEDIA_ERROR && mediaRetries < 2) {
                mediaRetries++;
                try { hlsInst.recoverMediaError(); return; } catch {}
              }
              if (errData.type === window.Hls.ErrorTypes.NETWORK_ERROR && netRetries < 2) {
                netRetries++;
                try { hlsInst.startLoad(); return; } catch {}
              }
              if (!settled) {
                done(reject, new Error(errData.details || 'HLS error'));
              } else {
                // Fatal error occurred AFTER manifest parsed (e.g. audio segment failed) — recover cleanly!
                skipUnplayableTrack(track.title, 'сбой загрузки сегмента', mySeq);
              }
            });
            hlsInst.attachMedia(audioEl);
          });
          if (mySeq !== loadSeq) return;
        } else {
          audioEl.src = data.proxiedUrl;
          audioEl.load();
        }
      }

      if (mySeq !== loadSeq) return;
      isLoadingTrack = false;
      consecutiveSkipCount = 0;
      applyVolume();
      applyFxToAudio();

      if (targetSeekSec > 0 && !hls) {
        const applyTargetSeek = () => {
          if (mySeq !== loadSeq) return;
          try { audioEl.currentTime = targetSeekSec; } catch {}
        };
        if (audioEl.readyState >= 1) applyTargetSeek();
        else audioEl.addEventListener('loadedmetadata', applyTargetSeek, { once: true });
      }

      if (autoplay || state?.isPlaying) {
        ensureAudioGraph();
        crossfadeOutTriggeredKey = '';
        normSmoothedRms = 0.19;
        triggerCrossfadeIn();
        await safePlay(mySeq);
      }
    } catch (err) {
      if (mySeq !== loadSeq) return;
      isLoadingTrack = false;
      if (track.source === 'soundcloud' && track.permalinkUrl) {
        await showWidgetFallback(track.permalinkUrl, mySeq, track.title);
      } else {
        skipUnplayableTrack(track.title, err.message, mySeq);
      }
    }
  }

  async function safePlay(expectedSeq = loadSeq) {
    if (usingWidget || expectedSeq !== loadSeq) return;
    ensureAudioGraph();
    if (audioCtx && audioCtx.state === 'suspended') {
      try { await audioCtx.resume(); } catch {}
    }

    const attempt = async () => {
      if (expectedSeq !== loadSeq || !state?.isPlaying) return true;
      try {
        await audioEl.play();
        markUnlocked();
        return true;
      } catch (err) {
        return false;
      }
    };

    if (await attempt()) return;

    // Wait for audio buffer (canplay) and retry cleanly so track switches never stall!
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        audioEl.removeEventListener('canplay', onReady);
        audioEl.removeEventListener('loadeddata', onReady);
        audioEl.removeEventListener('loadedmetadata', onReady);
        clearTimeout(t1);
        clearTimeout(t2);
        resolve();
      };
      const onReady = async () => {
        if (await attempt()) finish();
      };
      audioEl.addEventListener('canplay', onReady);
      audioEl.addEventListener('loadeddata', onReady);
      audioEl.addEventListener('loadedmetadata', onReady);
      const t1 = setTimeout(onReady, 100);
      const t2 = setTimeout(async () => { await attempt(); finish(); }, 900);
    });
  }

  function stopPlayback() {
    loadSeq++;
    isLoadingTrack = false;
    lastLoadKey = null;
    hideWidgetFallback();
    destroyHls();
    audioEl.pause();
    audioEl.removeAttribute('src');
  }

  function applyVolume() {
    if (!state) return;
    audioEl.volume = state.muted ? 0 : Math.max(0, Math.min(1, state.volume / 100));
    if (usingWidget && scWidget) {
      try { scWidget.setVolume(state.muted ? 0 : state.volume); } catch {}
    }
    applyEqToFilters(false);
  }

  function syncEqFromServer(srvEq) {
    if (!srvEq) return;
    const presetChanged = srvEq.preset !== eqState.preset;
    const enabledChanged = srvEq.enabled !== eqState.enabled;
    eqState.enabled = Boolean(srvEq.enabled);
    eqState.preset = srvEq.preset || 'auto';

    if (eqState.preset === 'auto') {
      if (presetChanged || enabledChanged) {
        const cur = state?.currentIndex >= 0 ? state.queue[state.currentIndex] : null;
        resetAiForTrack(cur);
      }
    } else if (EQ_PRESETS[eqState.preset] && eqState.preset !== 'custom') {
      eqState.bands = [...EQ_PRESETS[eqState.preset].bands];
    } else if (Array.isArray(srvEq.bands) && srvEq.bands.length === 10) {
      eqState.bands = srvEq.bands.map(v => Number(v) || 0);
    }
    applyEqToFilters(false);
    renderEqUi();
  }

  function syncTrackIfNeeded() {
    if (!state) return;
    applyVolume();
    if (state.currentIndex < 0) {
      if (lastLoadKey) stopPlayback();
      return;
    }
    const cur = state.queue[state.currentIndex];
    if (!cur) return;
    const key = `${cur.uid}:${state.playNonce}`;
    if (key !== lastLoadKey) {
      // On fresh startup with a restored paused track, show track & timestamp without auto-playing!
      if (!lastLoadKey && !state.isPlaying) {
        const dur = state.duration > 0 ? state.duration : ((cur.durationMs || 0) / 1000);
        const pos = Math.max(0, Math.min(dur || state.position || 0, state.position || 0));
        $('curTime').textContent = fmtTime(pos);
        $('durTime').textContent = fmtTime(dur);
        $('seekBar').max = dur || 100;
        $('seekBar').value = pos;
        return;
      }
      loadCurrentTrack(state.isPlaying);
    }
  }

  function handleCommand(msg) {
    if (msg.cmd === 'load_current') loadCurrentTrack(Boolean(msg.autoplay));
    else if (msg.cmd === 'play') {
      if (!lastLoadKey && state?.currentIndex >= 0 && state.queue[state.currentIndex]) {
        loadCurrentTrack(true, true);
      } else if (usingWidget && scWidget) {
        try { scWidget.play(); } catch {}
      } else {
        safePlay();
      }
    } else if (msg.cmd === 'pause') {
      if (usingWidget && scWidget) { try { scWidget.pause(); } catch {} }
      else audioEl.pause();
    } else if (msg.cmd === 'stop') stopPlayback();
    else if (msg.cmd === 'seek' && Number.isFinite(msg.position)) {
      resetCrossfadeGain();
      if (usingWidget && scWidget) { try { scWidget.seekTo(msg.position * 1000); } catch {} }
      else { try { audioEl.currentTime = msg.position; } catch {} }
    } else if (msg.cmd === 'volume') applyVolume();
    else if (msg.cmd === 'eq' && msg.eq) syncEqFromServer(msg.eq);
  }

  let lastProgressSent = 0;
  audioEl.addEventListener('timeupdate', () => {
    if (isLoadingTrack) return;
    const pos = audioEl.currentTime || 0;
    const dur = Number.isFinite(audioEl.duration) && audioEl.duration > 0
      ? audioEl.duration
      : ((state?.queue[state?.currentIndex]?.durationMs || 0) / 1000);

    if (!isSeeking) {
      $('curTime').textContent = fmtTime(pos);
      $('durTime').textContent = fmtTime(dur);
      $('seekBar').max = dur || 100;
      $('seekBar').value = pos;
    }
    syncActiveLyricLine(pos);

    const now = Date.now();
    if (now - lastProgressSent > 700) {
      lastProgressSent = now;
      sendWs({ type: 'pc_progress', position: pos, duration: dur, isPlaying: !audioEl.paused });
      updateActiveRowWaveform(dur > 0 ? pos / dur : 0);
    }

    // Smooth crossfade out near end of track when Crossfade (1..6s) is enabled
    const xfadeSec = Math.max(0, Math.min(6, Number(state?.crossfadeSec) || 0));
    if (xfadeSec > 0 && dur > xfadeSec + 4 && !audioEl.paused && state?.repeat !== 'one') {
      const rem = dur - pos;
      const curKey = `${state?.queue[state?.currentIndex]?.uid || ''}:${state?.playNonce || 0}`;
      if (rem <= xfadeSec && rem > 0.2 && crossfadeOutTriggeredKey !== curKey) {
        crossfadeOutTriggeredKey = curKey;
        if (xfadeGain && audioCtx) {
          const t0 = audioCtx.currentTime;
          xfadeGain.gain.cancelScheduledValues(t0);
          xfadeGain.gain.setValueAtTime(Math.max(0.05, xfadeGain.gain.value), t0);
          xfadeGain.gain.linearRampToValueAtTime(0.02, t0 + Math.max(0.25, rem - 0.15));
        }
      }
      if (rem <= 0.35 && crossfadeOutTriggeredKey === curKey) {
        crossfadeOutTriggeredKey = curKey + ':sent';
        sendWs({ type: 'pc_ended' });
      }
    }
  });

  audioEl.addEventListener('ended', () => sendWs({ type: 'pc_ended' }));

  function updateActiveRowWaveform(frac) {
    document.querySelectorAll('.sc-row.playing .sc-wave').forEach(w => {
      const bars = w.children;
      const litCount = Math.floor(bars.length * frac);
      for (let i = 0; i < bars.length; i++) {
        bars[i].classList.toggle('lit', i <= litCount);
      }
    });
  }

  // ---------- Render Global State ----------
  function renderState() {
    if (!state) return;

    // Account & Profile Dropdown UI
    const u = state.scUser;
    const hasUpdate = Boolean(state.updateAvailable?.available);
    $('appUpdateBtn')?.classList.toggle('hidden', !hasUpdate);
    $('settingsApplyUpdateBtn')?.classList.toggle('hidden', !hasUpdate);
    if (hasUpdate && $('settingsUpdateStatus')) {
      $('settingsUpdateStatus').textContent = '✨ Доступно обновление!';
      $('settingsUpdateStatus').style.color = '#4ade80';
    }
    document.body.classList.toggle('win-glass-mode', Boolean(state.winGlass));
    if (window.SBi18n && state.language) {
      window.SBi18n.applyLanguage(state.language);
    }
    if (!state.adaptiveTheme && state.accentColor && state.accentColor.toLowerCase() !== currentAccentHex.toLowerCase()) {
      applyAccentColor(state.accentColor);
    }
    const wOn = Boolean(state.widgetEnabled);
    const wBadge = $('widgetMenuBadge');
    if (wBadge) {
      wBadge.textContent = wOn ? 'ВКЛ' : 'ВЫКЛ';
      wBadge.classList.toggle('on', wOn);
    }
    if ($('settingsWidgetCheck')) $('settingsWidgetCheck').checked = wOn;
    syncSettingsControlsFromState();

    $('scLoginBtn').classList.toggle('hidden', Boolean(u));
    $('scLogoutBtn')?.classList.toggle('hidden', !u);
    $('logoutMenuSep')?.classList.toggle('hidden', !u);
    $('loginPromoBanner').classList.toggle('hidden', Boolean(u));
    $('homeQuickLogged').classList.toggle('hidden', !u);
    const av = $('scUserAvatar');
    const avFb = $('scUserAvatarFallback');
    if (u) {
      $('scUserName').textContent = u.username;
      if (u.avatar) {
        av.src = u.avatar;
        av.classList.remove('hidden');
        avFb?.classList.add('hidden');
      } else {
        av.removeAttribute('src');
        av.classList.add('hidden');
        if (avFb) { avFb.textContent = (u.username || 'U')[0].toUpperCase(); avFb.classList.remove('hidden'); }
      }
    } else {
      $('scUserName').textContent = 'Меню';
      av.removeAttribute('src');
      av.classList.add('hidden');
      if (avFb) { avFb.textContent = '☰'; avFb.classList.remove('hidden'); }
    }

    // Remote status
    const rc = state.remotesCount || 0;
    $('remoteDot').className = rc > 0 ? 'dot green' : 'dot';
    if ($('remoteMenuBadge')) $('remoteMenuBadge').textContent = String(rc);
    $('remoteConnectedLabel').textContent = `Подключено телефонов по Wi-Fi: ${rc}`;

    // Bluetooth
    renderBtState(state.bluetooth);

    // Bottom Player
    const cur = state.currentIndex >= 0 ? state.queue[state.currentIndex] : null;
    const btConn = state.bluetooth?.status === 'connected';

    if (btConn && !state.isPlaying) {
      $('nowTitle').textContent = `Bluetooth: ${state.bluetooth.deviceName || 'Телефон'}`;
      $('nowArtist').textContent = 'Звук с телефона → Наушники ПК';
      $('nowArt').innerHTML = '📱';
    } else if (cur) {
      $('nowTitle').textContent = cur.title;
      $('nowArtist').textContent = cur.artist;
      $('nowArt').innerHTML = cur.artwork ? `<img src="${escHtml(cur.artwork)}" />` : (cur.source === 'local' ? '🎧' : '☁️');
      const curLiked = Boolean(cur.liked || (cur.scId && likedIds.has(String(cur.scId))));
      $('nowLikeBtn').classList.toggle('liked', curLiked);
      updateMediaSession(cur, state.isPlaying);
      if (state.adaptiveTheme) applyAdaptiveThemeFromTrack(cur);
      if (activeDrawerId === 'drawer-lyrics') {
        const curLyricKey = trackKey(cur);
        if (curLyricKey && curLyricKey !== lastLoadedLyricsKey) loadLyricsForTrack(cur);
      }
    } else {
      $('nowTitle').textContent = 'Выбери трек';
      $('nowArtist').textContent = 'SoundBridge → Наушники ПК';
      $('nowArt').innerHTML = '☁️';
      $('nowLikeBtn').classList.remove('liked');
      updateMediaSession(null, false);
    }

    $('playPauseBtn').textContent = state.isPlaying ? '⏸' : '▶';
    $('shuffleBtn').classList.toggle('active', Boolean(state.shuffle));
    $('shuffleBtn').classList.toggle('vibe-active', Boolean(state.shuffle && state.vibeShuffle));
    $('shuffleBtn').title = state.shuffle
      ? (state.vibeShuffle
        ? '✨ Вайб-перемешка: ВКЛ (продолжает настроение текущей песни)'
        : 'Умная перемешка без повторов: ВКЛ')
      : 'Перемешка: ВЫКЛ';
    if ($('view-history')?.classList.contains('active')) {
      const curKeyNow = trackKey(cur);
      if (curKeyNow && curKeyNow !== lastHistorySeenTrackKey) {
        lastHistorySeenTrackKey = curKeyNow;
        loadRecentHistory();
      }
    }
    $('repeatBtn').classList.toggle('active', state.repeat !== 'off');
    $('repeatBtn').textContent = state.repeat === 'one' ? '🔂' : '🔁';
    $('muteBtn').textContent = state.muted || state.volume === 0 ? '🔇' : state.volume < 45 ? '🔉' : '🔊';
    $('volBar').value = state.volume;
    if (state.eq) {
      const needSync = state.eq.preset !== eqState.preset || state.eq.enabled !== eqState.enabled || (state.eq.preset === 'custom' && JSON.stringify(state.eq.bands) !== JSON.stringify(eqState.bands));
      if (needSync) syncEqFromServer(state.eq);
      else updateEqButtonLabel();
    }

    // Queue Drawer
    $('queueCount').textContent = String(state.queue.length);
    $('queueContextLabel').textContent = state.queueContextTitle || '';
    renderQueueDrawer();
    highlightPlayingRows();
  }

  function highlightPlayingRows() {
    const cur = state?.currentIndex >= 0 ? state.queue[state.currentIndex] : null;
    const curKey = trackKey(cur);
    document.querySelectorAll('.sc-row[data-tkey]').forEach(row => {
      const isNow = curKey && row.dataset.tkey === curKey;
      row.classList.toggle('playing', Boolean(isNow));
      const btn = row.querySelector('.sc-play-circle');
      if (btn) btn.textContent = (isNow && state?.isPlaying) ? '⏸' : '▶';
    });
  }

  function refreshActiveTrackMarks() {
    document.querySelectorAll('.sc-row[data-tkey]').forEach(row => {
      const isPlayed = playedSet.has(row.dataset.tkey);
      row.classList.toggle('played-row', isPlayed);
      const chip = row.querySelector('.played-chip');
      if (chip) chip.classList.toggle('hidden', !isPlayed);
    });
  }

  function renderQueueDrawer() {
    const el = $('queueList');
    if (!state?.queue?.length) {
      lastQueueStructureSig = '';
      lastQueueActiveIdx = -1;
      el.innerHTML = '<div class="empty-state">Очередь пуста. Включи любой трек или нажми «Перемешать ВСЕ»!</div>';
      return;
    }

    // Only rebuild the full DOM when queue items or played count actually changed
    // Render a compact window around currentIndex (max 80 rows) to keep WebView RAM low!
    const winStart = Math.max(0, state.currentIndex - 15);
    const winEnd = Math.min(state.queue.length, winStart + 80);
    const sig = `${state.queue.length}:${winStart}:${winEnd}:${state.playedCount}:${state.queue.slice(winStart, winEnd).map(t => t.uid).join('|')}`;
    if (sig !== lastQueueStructureSig) {
      lastQueueStructureSig = sig;
      lastQueueActiveIdx = state.currentIndex;
      let html = '';
      for (let i = winStart; i < winEnd; i++) {
        const t = state.queue[i];
        const isCur = i === state.currentIndex;
        const isPl = playedSet.has(trackKey(t));
        html += `
          <div class="track-item ${isCur ? 'active' : ''}" data-q-row="${i}" ${isCur ? 'id="activeQueueRow"' : ''}>
            <div class="item-art">${t.artwork ? `<img src="${escHtml(thumbUrl(t.artwork))}" loading="lazy" decoding="async" />` : (t.source === 'local' ? '🎵' : '☁️')}</div>
            <div class="item-info" data-q-play="${i}">
              <div class="item-title">${isCur ? '▶ ' : `${i + 1}. `}${escHtml(t.title)}</div>
              <div class="item-sub">${escHtml(t.artist)}${isPl ? ' · ✓ прослушан' : ''}</div>
            </div>
            <button class="btn btn-sm" data-q-rm="${i}" title="Убрать">✕</button>
          </div>
        `;
      }
      if (winEnd < state.queue.length) {
        html += `<div style="text-align:center;font-size:12px;color:var(--text-muted);padding:8px;">… и ещё ${state.queue.length - winEnd} треков в очереди</div>`;
      }
      el.innerHTML = html;
      if (!$('drawer-queue').classList.contains('hidden')) {
        $('activeQueueRow')?.scrollIntoView({ block: 'nearest' });
      }
      return;
    }

    // Fast O(1) active-row highlight update when only currentIndex changed
    if (state.currentIndex !== lastQueueActiveIdx) {
      const oldRow = el.querySelector('.track-item.active');
      if (oldRow) {
        const oi = Number(oldRow.dataset.qRow);
        oldRow.classList.remove('active');
        oldRow.removeAttribute('id');
        const ot = oldRow.querySelector('.item-title');
        if (ot && state.queue[oi]) ot.textContent = `${oi + 1}. ${state.queue[oi].title}`;
      }
      const newRow = el.querySelector(`[data-q-row="${state.currentIndex}"]`);
      if (newRow) {
        newRow.classList.add('active');
        newRow.id = 'activeQueueRow';
        const nt = newRow.querySelector('.item-title');
        if (nt && state.queue[state.currentIndex]) nt.textContent = `▶ ${state.queue[state.currentIndex].title}`;
        if (!$('drawer-queue').classList.contains('hidden')) {
          newRow.scrollIntoView({ block: 'nearest' });
        }
      }
      lastQueueActiveIdx = state.currentIndex;
    }
  }

  function syncLikedHeartsInDom(scId, isLiked) {
    const idStr = String(scId);
    if (isLiked) likedIds.add(idStr);
    else likedIds.delete(idStr);
    document.querySelectorAll(`[data-like-scid="${idStr}"]`).forEach(b => b.classList.toggle('liked', isLiked));
    const cur = state?.currentIndex >= 0 ? state.queue[state.currentIndex] : null;
    if (cur && String(cur.scId) === idStr) {
      cur.liked = isLiked;
      $('nowLikeBtn').classList.toggle('liked', isLiked);
    }
  }

  // ---------- Reusable SoundCloud Track Row Renderer (Chunked for Low RAM!) ----------
  function renderTrackRows(container, tracks, listType, maxItems = 60) {
    if (!tracks.length) {
      container.innerHTML = '<div class="empty-state">Треков пока нет.</div>';
      return;
    }
    const cur = state?.currentIndex >= 0 ? state.queue[state.currentIndex] : null;
    const curKey = trackKey(cur);
    const slice = tracks.slice(0, maxItems);

    const rowsHtml = slice.map((t, i) => {
      const tk = trackKey(t);
      const isNow = curKey && tk === curKey;
      const isPlayed = playedSet.has(tk);
      const playsStr = fmtPlays(t.playbackCount);
      return `
        <div class="sc-row ${isNow ? 'playing' : ''} ${isPlayed ? 'played-row' : ''}" data-tkey="${escHtml(tk)}" data-list="${listType}" data-idx="${i}">
          <div class="sc-row-art" data-play-row="${i}">
            ${t.artwork ? `<img src="${escHtml(thumbUrl(t.artwork))}" loading="lazy" decoding="async" />` : (t.source === 'local' ? '🎵' : '☁️')}
          </div>
          <button class="sc-play-circle" data-play-row="${i}" title="Воспроизвести">${isNow && state?.isPlaying ? '⏸' : '▶'}</button>
          <div class="sc-row-body">
            <div class="sc-row-top">
              <div style="min-width:0;">
                <div class="sc-row-artist">
                  ${escHtml(t.artist)}${t.repostedBy ? ` · ↻ ${escHtml(t.repostedBy)}` : ''}${playsStr ? ` · ▶ ${playsStr}` : ''}
                </div>
                <div class="sc-row-title" data-play-row="${i}">${escHtml(t.title)}</div>
              </div>
              <span class="played-chip ${isPlayed ? '' : 'hidden'}">✓ Прослушано</span>
            </div>
            <div class="sc-wave" data-wave-row="${i}" title="Кликни по волне для перемотки">${makeWaveformHtml(tk, isNow ? 0.3 : 0)}</div>
          </div>
          <div class="sc-row-actions">
            ${t.source === 'soundcloud' ? `<button class="icon-act ${(t.liked || likedIds.has(String(t.scId))) ? 'liked' : ''}" data-like-row="${i}" data-like-scid="${escHtml(t.scId)}" title="Лайк в SoundCloud">♥</button>` : ''}
            ${t.source === 'soundcloud' && listType !== 'offline' ? (() => {
              const sid = String(t.scId);
              const isSaved = offlineIds.has(sid);
              const isBusy = downloadingIds.has(sid);
              return `<button class="icon-act ${isSaved ? 'offline-saved' : isBusy ? 'offline-busy' : ''}" data-dl-row="${i}" data-dl-scid="${escHtml(sid)}" title="${isSaved ? 'Сохранено офлайн (нажми чтобы удалить)' : 'Скачать офлайн (без интернета)'}">${isBusy ? '⏳' : isSaved ? '✓' : '⬇'}</button>`;
            })() : ''}
            <button class="icon-act" data-add-row="${i}" title="В очередь">+</button>
            ${listType === 'offline' && t.scId ? `<button class="icon-act" data-del-offline="${i}" title="Удалить из офлайн-памяти">🗑</button>` : ''}
            ${listType === 'local' && t.filename ? `<button class="icon-act" data-del-local="${i}" title="Удалить файл с ПК">🗑</button>` : ''}
            <button class="icon-act track-more-btn" data-more-row="${i}" title="Ещё действия (Волна по треку и др.)">⋮</button>
            <span class="sc-dur">${t.durationMs ? fmtTime(t.durationMs / 1000) : ''}</span>
          </div>
        </div>
      `;
    }).join('');

    const moreHtml = tracks.length > maxItems
      ? `<div style="text-align:center;margin-top:10px;"><button class="btn" data-show-more="${maxItems + 80}">Показать ещё (показано ${slice.length} из ${tracks.length})</button></div>`
      : '';
    container.innerHTML = rowsHtml + moreHtml;
    const moreBtn = container.querySelector('[data-show-more]');
    if (moreBtn) {
      moreBtn.addEventListener('click', () => {
        renderTrackRows(container, tracks, listType, Number(moreBtn.dataset.showMore) || (maxItems + 80));
      });
    }
  }

  function wireTrackListClicks(container, getTracks, contextTitle, getFullQueueTracks = null) {
    container.addEventListener('click', async (e) => {
      const tracks = getTracks();

      // Click on SoundCloud waveform seeks cleanly!
      const waveEl = e.target.closest('[data-wave-row]');
      if (waveEl) {
        const idx = Number(waveEl.dataset.waveRow);
        const t = tracks[idx];
        if (!t) return;
        const rect = waveEl.getBoundingClientRect();
        const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
        const cur = state?.currentIndex >= 0 ? state.queue[state.currentIndex] : null;
        if (cur && trackKey(cur) === trackKey(t)) {
          const dur = Number.isFinite(audioEl.duration) && audioEl.duration > 0
            ? audioEl.duration
            : ((t.durationMs || 0) / 1000);
          if (dur > 0) {
            control('seek', { position: dur * frac });
            updateActiveRowWaveform(frac);
          }
          return;
        }
        // Start playing this track from queue context AND seek straight to clicked waveform position!
        consecutiveSkipCount = 0;
        pendingSeekFrac = { trackKey: trackKey(t), frac };
        const queueSrc = getFullQueueTracks ? getFullQueueTracks(t) : { tracks, startIndex: idx };
        await fetch('/api/shuffle/play-collection', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tracks: queueSrc.tracks, startIndex: queueSrc.startIndex, title: contextTitle, smartShuffle: false }),
        });
        return;
      }

      const delOfflineBtn = e.target.closest('[data-del-offline]');
      if (delOfflineBtn) {
        const t = tracks[Number(delOfflineBtn.dataset.delOffline)];
        if (!t?.scId) return;
        await removeOfflineTrack(t.scId, t.title);
        return;
      }

      const dlBtn = e.target.closest('[data-dl-row]');
      if (dlBtn) {
        const t = tracks[Number(dlBtn.dataset.dlRow)];
        if (!t?.scId) return;
        const sid = String(t.scId);
        if (downloadingIds.has(sid)) return;
        if (offlineIds.has(sid)) {
          if (confirm(`Удалить «${t.title}» из офлайн-памяти?`)) {
            await removeOfflineTrack(sid, t.title);
          }
          return;
        }
        await downloadSingleOffline(t);
        return;
      }

      const delLocalBtn = e.target.closest('[data-del-local]');
      if (delLocalBtn) {
        const t = tracks[Number(delLocalBtn.dataset.delLocal)];
        if (!t?.filename) return;
        if (!confirm(`Удалить файл «${t.title}» с ПК?`)) return;
        try {
          const res = await fetch(`/api/library/${encodeURIComponent(t.filename)}`, { method: 'DELETE' });
          if (!res.ok) throw new Error('Не удалось удалить файл');
          toast(`Удалён файл: ${t.title}`, 'ok');
          loadLocalFiles();
        } catch (err) {
          toast(err.message, 'err');
        }
        return;
      }

      const playBtn = e.target.closest('[data-play-row]');
      if (playBtn) {
        consecutiveSkipCount = 0;
        pendingSeekFrac = null;
        const idx = Number(playBtn.dataset.playRow);
        const t = tracks[idx];
        if (!t) return;
        const cur = state?.currentIndex >= 0 ? state.queue[state.currentIndex] : null;
        if (cur && trackKey(cur) === trackKey(t)) {
          control('toggle');
          return;
        }
        // Preserve full Likes collection even when filter box is active
        const queueSrc = getFullQueueTracks ? getFullQueueTracks(t) : { tracks, startIndex: idx };
        await fetch('/api/shuffle/play-collection', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tracks: queueSrc.tracks, startIndex: queueSrc.startIndex, title: contextTitle, smartShuffle: false }),
        });
        return;
      }

      const moreBtn = e.target.closest('[data-more-row]');
      if (moreBtn) {
        e.stopPropagation();
        const t = tracks[Number(moreBtn.dataset.moreRow)];
        if (t) openTrackContextMenu(moreBtn, t);
        return;
      }

      const addBtn = e.target.closest('[data-add-row]');
      if (addBtn) {
        const t = tracks[Number(addBtn.dataset.addRow)];
        if (t) {
          control('addTrack', { track: t, playNow: false });
          toast(`В очереди: ${t.title}`, 'ok');
        }
        return;
      }

      const likeBtn = e.target.closest('[data-like-row]');
      if (likeBtn) {
        const idx = Number(likeBtn.dataset.likeRow);
        const t = tracks[idx];
        if (!t || !t.scId) return;
        const currentlyLiked = Boolean(t.liked || likedIds.has(String(t.scId)));
        const nextLiked = !currentlyLiked;
        try {
          const res = await fetch('/api/sc/like', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              trackId: t.scId,
              liked: nextLiked,
              permalinkUrl: t.permalinkUrl || '',
              title: t.title || '',
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            if (data.needsOAuth) {
              openOAuthSettings();
              toast(data.error || 'Подключи Официальный API SoundCloud в Настройках ♥', 'err');
              return;
            }
            throw new Error(data.error || 'Не удалось изменить лайк');
          }
          if (data.openedWindow) {
            toast('Открыл трек на SoundCloud — нажми ♥ там и закрой окно, лайк обновится сам!', 'ok');
            return;
          }
          t.liked = nextLiked;
          syncLikedHeartsInDom(t.scId, nextLiked);
          toast(nextLiked ? `♥ Добавлено в любимые: ${t.title}` : `Убрано из любимых`, 'ok');
        } catch (err) {
          toast(err.message, 'err');
        }
      }
    });
  }

  // ---------- Shared Three-Dots Track Context Menu (⋮ + 🌊 Волна по треку) ----------
  let activeCtxTrack = null;

  function closeTrackContextMenu() {
    activeCtxTrack = null;
    $('trackCtxMenu')?.classList.add('hidden');
  }

  async function startTrackWave(track) {
    if (!track || track.source !== 'soundcloud' || !track.scId) {
      toast('Волна по треку доступна только для треков SoundCloud', 'err');
      return;
    }
    toast(`🌊 Собираю волну по треку «${track.title}»...`);
    try {
      const res = await fetch('/api/sc/track-wave', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ track }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Не удалось запустить волну по треку');
      toast(`🌊 Волна по треку «${track.title}»: ${data.queued} треков!`, 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function toggleTrackLikeAction(track) {
    if (!track || track.source !== 'soundcloud' || !track.scId) return;
    const currentlyLiked = Boolean(track.liked || likedIds.has(String(track.scId)));
    const nextLiked = !currentlyLiked;
    try {
      const res = await fetch('/api/sc/like', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          trackId: track.scId,
          liked: nextLiked,
          permalinkUrl: track.permalinkUrl || '',
          title: track.title || '',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.needsOAuth) {
          openOAuthSettings();
          toast(data.error || 'Подключи Официальный API SoundCloud в Настройках ♥', 'err');
          return;
        }
        throw new Error(data.error || 'Не удалось изменить лайк');
      }
      if (data.openedWindow) {
        toast('Открыл трек на SoundCloud — нажми ♥ там и закрой окно, лайк обновится сам!', 'ok');
        return;
      }
      track.liked = nextLiked;
      syncLikedHeartsInDom(track.scId, nextLiked);
      toast(nextLiked ? `♥ Добавлено в любимые: ${track.title}` : 'Убрано из любимых', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  function openTrackContextMenu(anchorEl, track) {
    const menu = $('trackCtxMenu');
    if (!menu || !track) return;
    if (activeCtxTrack && activeCtxTrack.uid === track.uid && !menu.classList.contains('hidden')) {
      closeTrackContextMenu();
      return;
    }
    activeCtxTrack = track;
    const isSc = track.source === 'soundcloud' && Boolean(track.scId);
    const sid = isSc ? String(track.scId) : '';
    const isLiked = isSc && Boolean(track.liked || likedIds.has(sid));
    const isSaved = isSc && offlineIds.has(sid);

    let html = `
      <div class="tctx-head">
        <div class="tctx-title">${escHtml(track.title)}</div>
        <div class="tctx-artist">${escHtml(track.artist || 'SoundCloud')}</div>
      </div>
    `;
    if (isSc) {
      html += `<button class="tctx-item wave-accent" data-tctx="wave"><span>🌊</span><span>Волна по треку</span></button>`;
    }
    html += `
      <button class="tctx-item" data-tctx="play-next"><span>⏭</span><span>Включить следующим</span></button>
      <button class="tctx-item" data-tctx="add-queue"><span>➕</span><span>Добавить в конец очереди</span></button>
      <button class="tctx-item" data-tctx="lyrics"><span>🎤</span><span>Текст песни (Караоке)</span></button>
      <button class="tctx-item" data-tctx="export"><span>💾</span><span>${hasActiveAudioFx() || eqState.enabled ? 'Экспортировать с FX (WAV)' : 'Экспортировать аудио'}</span></button>
    `;
    if (isSc) {
      html += `
        <div class="tctx-sep"></div>
        <button class="tctx-item" data-tctx="like"><span>${isLiked ? '💔' : '♥'}</span><span>${isLiked ? 'Убрать из любимых' : 'Добавить в любимые'}</span></button>
        <button class="tctx-item" data-tctx="offline"><span>${isSaved ? '🗑' : '⬇'}</span><span>${isSaved ? 'Удалить из офлайн-памяти' : 'Скачать офлайн'}</span></button>
        <div class="tctx-sep"></div>
        <button class="tctx-item" data-tctx="artist"><span>🎤</span><span>Найти треки артиста</span></button>
      `;
      if (track.permalinkUrl) {
        html += `
          <button class="tctx-item" data-tctx="copy-link"><span>🔗</span><span>Копировать ссылку</span></button>
          <button class="tctx-item" data-tctx="open-sc"><span>☁️</span><span>Открыть на SoundCloud ↗</span></button>
        `;
      }
    } else if (track.filename) {
      html += `
        <div class="tctx-sep"></div>
        <button class="tctx-item danger" data-tctx="del-local"><span>🗑</span><span>Удалить файл с ПК</span></button>
      `;
    }

    menu.innerHTML = html;
    menu.classList.remove('hidden');

    // Smart viewport positioning (flips up or left if near edge!)
    const rect = anchorEl.getBoundingClientRect();
    const mw = menu.offsetWidth || 240;
    const mh = menu.offsetHeight || 260;
    let left = rect.right - mw;
    if (left < 10) left = Math.min(window.innerWidth - mw - 10, rect.left);
    if (left + mw > window.innerWidth - 10) left = window.innerWidth - mw - 10;
    let top = rect.bottom + 6;
    if (top + mh > window.innerHeight - 10) {
      top = Math.max(10, rect.top - mh - 6);
    }
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
  }

  $('trackCtxMenu')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-tctx]');
    if (!btn || !activeCtxTrack) return;
    const act = btn.dataset.tctx;
    const t = activeCtxTrack;
    closeTrackContextMenu();

    if (act === 'wave') {
      await startTrackWave(t);
    } else if (act === 'lyrics') {
      if (activeDrawerId !== 'drawer-lyrics') openDrawer('drawer-lyrics');
      loadLyricsForTrack(t, true);
    } else if (act === 'export') {
      await exportTrackWithFx(t);
    } else if (act === 'play-next') {
      control('playNext', { track: t });
      toast(`⏭ Включится следующим: ${t.title}`, 'ok');
    } else if (act === 'add-queue') {
      control('addTrack', { track: t, playNow: false });
      toast(`Добавлено в очередь: ${t.title}`, 'ok');
    } else if (act === 'like') {
      await toggleTrackLikeAction(t);
    } else if (act === 'offline' && t.scId) {
      const sid = String(t.scId);
      if (offlineIds.has(sid)) {
        if (confirm(`Удалить «${t.title}» из офлайн-памяти?`)) {
          await removeOfflineTrack(sid, t.title);
        }
      } else {
        await downloadSingleOffline(t);
      }
    } else if (act === 'artist' && t.artist) {
      $('scSearchInput').value = t.artist;
      showView('search');
      runSearch(t.artist);
    } else if (act === 'copy-link' && t.permalinkUrl) {
      navigator.clipboard?.writeText(t.permalinkUrl)
        .then(() => toast('🔗 Ссылка на трек скопирована!', 'ok'))
        .catch(() => toast(t.permalinkUrl));
    } else if (act === 'open-sc' && t.permalinkUrl) {
      openExternalSafe(t.permalinkUrl);
    } else if (act === 'del-local' && t.filename) {
      if (confirm(`Удалить файл «${t.title}» с ПК?`)) {
        const res = await fetch(`/api/library/${encodeURIComponent(t.filename)}`, { method: 'DELETE' });
        if (res.ok) {
          toast(`Удалён файл: ${t.title}`, 'ok');
          loadLocalFiles();
        }
      }
    }
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('#trackCtxMenu') && !e.target.closest('[data-more-row]') && !e.target.closest('#nowMoreBtn')) {
      closeTrackContextMenu();
    }
  });
  window.addEventListener('scroll', closeTrackContextMenu, true);

  $('nowMoreBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const cur = state?.currentIndex >= 0 ? state.queue[state.currentIndex] : null;
    if (!cur) return toast('Сначала включи любой трек');
    openTrackContextMenu($('nowMoreBtn'), cur);
  });

  // ---------- Navigation & Views ----------
  function showView(name) {
    if (name !== 'playlist') previousView = name;
    document.querySelectorAll('.view-section').forEach(s => s.classList.remove('active'));
    $(`view-${name}`).classList.add('active');
    document.querySelectorAll('.sc-nav-btn').forEach(b => b.classList.toggle('active', b.dataset.view === name));

    if (name === 'library') {
      if (state?.scUser && !likesTracks.length) loadLikes();
      loadLocalFiles();
    } else if (name === 'feed' && state?.scUser && !feedTracks.length) {
      loadFeed();
    } else if (name === 'history') {
      loadRecentHistory();
    }
  }

  document.querySelectorAll('.sc-nav-btn').forEach(b => b.addEventListener('click', () => showView(b.dataset.view)));
  $('logoBtn').addEventListener('click', () => showView('home'));
  $('backFromPlaylistBtn').addEventListener('click', () => showView(previousView || 'home'));

  // Library Subtabs
  document.querySelectorAll('.subtab').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.subtab').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const t = btn.dataset.libtab;
      $('libtab-likes').classList.toggle('hidden', t !== 'likes');
      $('libtab-offline').classList.toggle('hidden', t !== 'offline');
      $('libtab-playlists').classList.toggle('hidden', t !== 'playlists');
      $('libtab-files').classList.toggle('hidden', t !== 'files');
      if (t === 'offline') loadOfflineList();
      if (t === 'playlists' && state?.scUser) loadPlaylists();
      if (t === 'files') loadLocalFiles();
    });
  });

  // Profile Dropdown Menu
  function closeProfileMenu() {
    $('profileDropdown')?.classList.add('hidden');
    $('profileMenuBtn')?.classList.remove('open');
  }
  $('profileMenuBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const dd = $('profileDropdown');
    if (!dd) return;
    const willOpen = dd.classList.contains('hidden');
    dd.classList.toggle('hidden', !willOpen);
    $('profileMenuBtn')?.classList.toggle('open', willOpen);
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#profileMenuWrap')) closeProfileMenu();
  });

  // Floating Always-On-Top Widget Toggle
  async function toggleFloatingWidget(explicitEnabled = null) {
    const next = typeof explicitEnabled === 'boolean' ? explicitEnabled : !Boolean(state?.widgetEnabled);
    try {
      const res = await fetch('/api/widget/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: next }),
      });
      const data = await res.json();
      if (state) state.widgetEnabled = Boolean(data.enabled);
      renderState();
      toast(data.enabled
        ? (state?.widgetClickThrough !== false
            ? '📌 Виджет включён! Перетаскивай его за значок ✥ (пустое место пропускает клики)'
            : '📌 Виджет включён поверх всех окон')
        : 'Виджет выключен', 'ok');
    } catch (err) {
      toast('Ошибка виджета: ' + err.message, 'err');
    }
  }
  $('toggleWidgetBtn')?.addEventListener('click', () => {
    closeProfileMenu();
    toggleFloatingWidget();
  });
  $('settingsWidgetCheck')?.addEventListener('change', () => {
    toggleFloatingWidget($('settingsWidgetCheck').checked);
  });
  $('settingsOpenEqBtn')?.addEventListener('click', () => {
    renderEqUi();
    openDrawer('drawer-eq');
  });

  // RGB Theme Color Controls (Settings Drawer)
  let themeSaveTimer = null;
  function setAndPersistAccent(hex, syncInputs = true) {
    const parsed = parseHexRgb(hex);
    applyAccentColor(parsed.hex, syncInputs);
    if (state) state.accentColor = parsed.hex;
    if (themeSaveTimer) clearTimeout(themeSaveTimer);
    themeSaveTimer = setTimeout(() => {
      fetch('/api/settings/theme', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accentColor: parsed.hex }),
      }).catch(() => {});
    }, 100);
  }
  $('accentColorPicker')?.addEventListener('input', () => setAndPersistAccent($('accentColorPicker').value, true));
  $('accentHexInput')?.addEventListener('input', () => {
    const v = $('accentHexInput').value.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(v)) setAndPersistAccent(v, true);
  });
  ['rgbR', 'rgbG', 'rgbB'].forEach(id => {
    $(id)?.addEventListener('input', () => {
      const hex = rgbToHex($('rgbR').value, $('rgbG').value, $('rgbB').value);
      setAndPersistAccent(hex, true);
    });
  });
  $('rgbPresetsGrid')?.addEventListener('click', (e) => {
    const sw = e.target.closest('.rgb-swatch');
    if (sw?.dataset.color) setAndPersistAccent(sw.dataset.color, true);
  });
  $('resetAccentBtn')?.addEventListener('click', () => {
    setAndPersistAccent('#ff5500', true);
    toast('Цвет сброшен на стандартный оранжевый', 'ok');
  });

  // Drawers (toggleable; Queue & EQ stay non-blocking with zero blur!)
  let activeDrawerId = null;
  function openDrawer(id) {
    if (activeDrawerId === id) {
      closeDrawers();
      return;
    }
    closeDrawers();
    activeDrawerId = id;
    const needsBackdrop = (id === 'drawer-login' || id === 'drawer-bt' || id === 'drawer-remote' || id === 'drawer-dev' || id === 'drawer-bug' || id === 'drawer-settings' || id === 'drawer-stats');
    $('drawerBackdrop').classList.toggle('hidden', !needsBackdrop);
    $(id).classList.remove('hidden');
    if (id === 'drawer-bt') loadBtDevices();
    if (id === 'drawer-remote') loadServerInfo();
    if (id === 'drawer-settings') { loadOAuthStatus(); loadStorageInfo(); loadDiscordStatus(); loadLastFmStatus(); syncSettingsControlsFromState(); }
    if (id === 'drawer-eq') { renderEqUi(); renderCustomEqPresets(); drawEqCurveCanvas(); applyFxToAudio(); }
    if (id === 'drawer-lyrics') {
      const cur = state?.currentIndex >= 0 ? state.queue[state.currentIndex] : null;
      if (cur) loadLyricsForTrack(cur);
    }
    if (id === 'drawer-stats') loadListeningStats();
    if (id === 'drawer-queue') setTimeout(() => $('activeQueueRow')?.scrollIntoView({ block: 'center' }), 30);
  }

  // ---------- Extended Settings Controls (All 8 Settings!) ----------
  async function savePreferences(patch, toastMsg = '') {
    try {
      const res = await fetch('/api/settings/preferences', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || 'Не удалось сохранить настройку');
      if (state) Object.assign(state, patch);
      if (toastMsg) toast(toastMsg, 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  function formatSleepRemaining(endMs) {
    if (!endMs) return 'Выкл';
    const remSec = Math.max(0, Math.ceil((endMs - Date.now()) / 1000));
    if (remSec <= 0) return 'Выкл';
    const m = Math.floor(remSec / 60);
    const s = remSec % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  }

  function syncSettingsControlsFromState() {
    if (!state) return;
    if ($('settingsWidgetTopmostCheck')) $('settingsWidgetTopmostCheck').checked = state.widgetAlwaysOnTop !== false;
    if ($('settingsWidgetClickThroughCheck')) $('settingsWidgetClickThroughCheck').checked = state.widgetClickThrough !== false;
    const wOp = Number.isFinite(Number(state.widgetOpacity)) ? Number(state.widgetOpacity) : 95;
    if ($('settingsWidgetOpacity')) $('settingsWidgetOpacity').value = String(wOp);
    if ($('settingsWidgetOpacityVal')) $('settingsWidgetOpacityVal').textContent = `${wOp}%`;

    const xf = Number.isFinite(Number(state.crossfadeSec)) ? Number(state.crossfadeSec) : 0;
    if ($('settingsCrossfade')) $('settingsCrossfade').value = String(xf);
    if ($('settingsCrossfadeVal')) $('settingsCrossfadeVal').textContent = xf > 0 ? `${xf} сек` : 'Выкл';

    if ($('settingsNormalizeCheck')) $('settingsNormalizeCheck').checked = Boolean(state.normalizeVolume);
    if ($('settingsVibeShuffleCheck')) $('settingsVibeShuffleCheck').checked = Boolean(state.vibeShuffle);
    if ($('settingsAdaptiveThemeCheck')) $('settingsAdaptiveThemeCheck').checked = Boolean(state.adaptiveTheme);
    if ($('settingsWinGlassCheck')) $('settingsWinGlassCheck').checked = Boolean(state.winGlass);
    if ($('settingsLanguage')) $('settingsLanguage').value = state.language || 'auto';
    if ($('settingsDiscordRpcCheck')) $('settingsDiscordRpcCheck').checked = Boolean(state.discordRpc);
    if ($('settingsDiscordCidInput') && document.activeElement !== $('settingsDiscordCidInput')) {
      $('settingsDiscordCidInput').value = state.discordClientId || '';
    }
    const waveMode = state.waveMode || 'discovery';
    const waveMood = state.waveMood || 'all';
    if ($('settingsWaveMode')) $('settingsWaveMode').value = waveMode;
    if ($('settingsWaveMood')) $('settingsWaveMood').value = waveMood;
    syncWavePopoverUi(waveMode, waveMood);
    if ($('settingsAutoStartCheck')) $('settingsAutoStartCheck').checked = Boolean(state.autoStart);
    if ($('settingsStartMinCheck')) {
      $('settingsStartMinCheck').checked = Boolean(state.startMinimized);
      $('settingsStartMinCheck').disabled = !state.autoStart;
    }
    if ($('settingsCloseAction')) $('settingsCloseAction').value = state.closeToTray !== false ? 'tray' : 'quit';
    if ($('settingsOfflineDirText') && state.offlineDir) $('settingsOfflineDirText').textContent = state.offlineDir;

    const sleepEnd = Number(state.sleepTimerEndMs) || 0;
    if (sleepEnd === 0) activeSleepMinutes = 0;
    if ($('sleepTimerStatus')) $('sleepTimerStatus').textContent = formatSleepRemaining(sleepEnd);
    document.querySelectorAll('#sleepTimerChips .sleep-chip').forEach(b => {
      const m = Number(b.dataset.sleepMin);
      b.classList.toggle('active', sleepEnd === 0 ? m === 0 : m === activeSleepMinutes);
    });
  }

  // Update sleep timer countdown once a second only when active!
  setInterval(() => {
    const sleepEnd = Number(state?.sleepTimerEndMs) || 0;
    if (sleepEnd > 0 && $('sleepTimerStatus')) {
      $('sleepTimerStatus').textContent = formatSleepRemaining(sleepEnd);
    }
  }, 1000);

  let wOpTimer = null;
  $('settingsWidgetOpacity')?.addEventListener('input', () => {
    const v = Number($('settingsWidgetOpacity').value);
    if ($('settingsWidgetOpacityVal')) $('settingsWidgetOpacityVal').textContent = `${v}%`;
    if (wOpTimer) clearTimeout(wOpTimer);
    wOpTimer = setTimeout(() => savePreferences({ widgetOpacity: v }), 90);
  });
  $('settingsWidgetTopmostCheck')?.addEventListener('change', () => {
    const v = $('settingsWidgetTopmostCheck').checked;
    savePreferences({ widgetAlwaysOnTop: v }, v ? 'Виджет закреплён поверх всех окон' : 'Виджет больше не перекрывает другие окна');
  });
  $('settingsWidgetClickThroughCheck')?.addEventListener('change', () => {
    const v = $('settingsWidgetClickThroughCheck').checked;
    savePreferences(
      { widgetClickThrough: v },
      v
        ? 'Сквозные клики по пустому месту виджета включены (перетаскивание за ✥)'
        : 'Сквозные клики выключены — виджет полностью перехватывает клики'
    );
  });
  $('authorWatermarkBtn')?.addEventListener('click', () => {
    openDrawer('drawer-dev');
  });
  $('settingsCrossfade')?.addEventListener('input', () => {
    const v = Number($('settingsCrossfade').value);
    if ($('settingsCrossfadeVal')) $('settingsCrossfadeVal').textContent = v > 0 ? `${v} сек` : 'Выкл';
  });
  $('settingsCrossfade')?.addEventListener('change', () => {
    const v = Number($('settingsCrossfade').value);
    savePreferences({ crossfadeSec: v }, v > 0 ? `Кроссфейд: ${v} сек` : 'Кроссфейд выключен');
  });
  $('settingsNormalizeCheck')?.addEventListener('change', () => {
    const v = $('settingsNormalizeCheck').checked;
    savePreferences({ normalizeVolume: v }, v ? 'Нормализация громкости включена' : 'Нормализация громкости выключена');
  });
  $('settingsVibeShuffleCheck')?.addEventListener('change', () => {
    const v = $('settingsVibeShuffleCheck').checked;
    savePreferences(
      { vibeShuffle: v },
      v ? '✨ Вайб-перемешка включена — очередь продолжит настроение трека!' : 'Вайб-перемешка выключена (обычная умная перемешка)'
    );
  });
  const WAVE_MOOD_SHORT_LABELS = {
    all: '',
    chill: '🌙 Чилл',
    energy: '⚡ Энергия',
    night: '🚗 Драйв',
    rap: '🎤 Рэп',
    rock: '🎸 Рок',
  };

  function syncWavePopoverUi(mode, mood) {
    const m = mode || 'discovery';
    const v = mood || 'all';
    document.querySelectorAll('#wavePopModeGrid .wave-pop-chip').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.waveMode === m);
    });
    document.querySelectorAll('#wavePopMoodGrid .wave-pop-chip').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.waveMood === v);
    });
    const badge = $('homeMyWaveBadge');
    if (badge) {
      const parts = [];
      if (m === 'mix') parts.push('Микс');
      if (WAVE_MOOD_SHORT_LABELS[v]) parts.push(WAVE_MOOD_SHORT_LABELS[v]);
      if (parts.length) {
        badge.textContent = parts.join(' · ');
        badge.classList.remove('hidden');
      } else {
        badge.textContent = '';
        badge.classList.add('hidden');
      }
    }
  }

  let wavePopCloseTimer = null;
  function openWavePopover() {
    if (wavePopCloseTimer) {
      clearTimeout(wavePopCloseTimer);
      wavePopCloseTimer = null;
    }
    const wrap = $('homeMyWaveWrap');
    const pop = $('homeMyWavePopover');
    if (!wrap || !pop) return;
    pop.style.left = '0px';
    pop.style.right = 'auto';
    pop.classList.remove('hidden');
    wrap.classList.add('open');
    const rect = pop.getBoundingClientRect();
    if (rect.right > window.innerWidth - 14) {
      const shift = Math.min(rect.right - (window.innerWidth - 14), rect.left - 14);
      if (shift > 0) pop.style.left = `${-Math.round(shift)}px`;
    }
  }

  function closeWavePopover(immediate = false) {
    if (wavePopCloseTimer) {
      clearTimeout(wavePopCloseTimer);
      wavePopCloseTimer = null;
    }
    const doClose = () => {
      $('homeMyWavePopover')?.classList.add('hidden');
      $('homeMyWaveWrap')?.classList.remove('open');
    };
    if (immediate) doClose();
    else wavePopCloseTimer = setTimeout(doClose, 200);
  }

  $('homeMyWaveWrap')?.addEventListener('mouseenter', openWavePopover);
  $('homeMyWaveWrap')?.addEventListener('mouseleave', () => closeWavePopover(false));
  $('homeMyWavePopover')?.addEventListener('mouseenter', openWavePopover);
  $('homeMyWavePopover')?.addEventListener('mouseleave', () => closeWavePopover(false));
  document.addEventListener('click', (e) => {
    const wrap = $('homeMyWaveWrap');
    if (wrap && !wrap.contains(e.target)) closeWavePopover(true);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeWavePopover(true);
  });

  let pendingWavePrefSave = Promise.resolve();

  $('wavePopModeGrid')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.wave-pop-chip[data-wave-mode]');
    if (!btn) return;
    const v = btn.dataset.waveMode;
    if (state) state.waveMode = v;
    if ($('settingsWaveMode')) $('settingsWaveMode').value = v;
    syncWavePopoverUi(v, state?.waveMood || $('settingsWaveMood')?.value || 'all');
    pendingWavePrefSave = savePreferences({ waveMode: v }, v === 'mix' ? 'Волна: микс новых + любимых' : 'Волна: только новые открытия');
  });

  $('wavePopMoodGrid')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.wave-pop-chip[data-wave-mood]');
    if (!btn) return;
    const v = btn.dataset.waveMood;
    if (state) state.waveMood = v;
    if ($('settingsWaveMood')) $('settingsWaveMood').value = v;
    syncWavePopoverUi(state?.waveMode || $('settingsWaveMode')?.value || 'discovery', v);
    pendingWavePrefSave = savePreferences({ waveMood: v }, 'Вайб «Моей волны» обновлён!');
  });

  $('wavePopoverStartBtn')?.addEventListener('click', () => {
    closeWavePopover(true);
    startMyWave();
  });

  $('settingsWaveMode')?.addEventListener('change', () => {
    const v = $('settingsWaveMode').value;
    if (state) state.waveMode = v;
    syncWavePopoverUi(v, state?.waveMood || $('settingsWaveMood')?.value || 'all');
    savePreferences({ waveMode: v }, v === 'mix' ? 'Волна: микс новых + любимых' : 'Волна: только новые открытия');
  });
  $('settingsWaveMood')?.addEventListener('change', () => {
    const v = $('settingsWaveMood').value;
    if (state) state.waveMood = v;
    syncWavePopoverUi(state?.waveMode || $('settingsWaveMode')?.value || 'discovery', v);
    savePreferences({ waveMood: v }, 'Вайб «Моей волны» обновлён — нажми «🌊 Моя волна»!');
  });
  $('settingsAutoStartCheck')?.addEventListener('change', () => {
    const v = $('settingsAutoStartCheck').checked;
    if ($('settingsStartMinCheck')) $('settingsStartMinCheck').disabled = !v;
    savePreferences({ autoStart: v, startMinimized: Boolean($('settingsStartMinCheck')?.checked) }, v ? 'Автозапуск с Windows включён' : 'Автозапуск с Windows выключен');
  });
  $('settingsStartMinCheck')?.addEventListener('change', () => {
    const v = $('settingsStartMinCheck').checked;
    savePreferences({ autoStart: Boolean($('settingsAutoStartCheck')?.checked), startMinimized: v }, v ? 'При автозапуске окно свернётся в трей' : 'При автозапуске откроется главное окно');
  });
  $('settingsCloseAction')?.addEventListener('change', () => {
    const toTray = $('settingsCloseAction').value === 'tray';
    savePreferences({ closeToTray: toTray }, toTray ? 'Крестик (✕) сворачивает в трей' : 'Крестик (✕) закрывает приложение полностью');
  });

  $('sleepTimerChips')?.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-sleep-min]');
    if (!b) return;
    const mins = Number(b.dataset.sleepMin);
    activeSleepMinutes = mins;
    try {
      const res = await fetch('/api/sleep-timer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ minutes: mins }),
      });
      const data = await res.json();
      if (state) state.sleepTimerEndMs = data.endMs || 0;
      document.querySelectorAll('#sleepTimerChips .sleep-chip').forEach(x => x.classList.toggle('active', x === b));
      if ($('sleepTimerStatus')) $('sleepTimerStatus').textContent = formatSleepRemaining(data.endMs || 0);
      toast(mins > 0 ? `🌙 Таймер сна установлен на ${mins} мин` : 'Таймер сна отключён', 'ok');
    } catch {}
  });

  async function loadStorageInfo() {
    try {
      const res = await fetch('/api/settings/storage');
      const d = await res.json();
      if ($('settingsOfflineDirText')) $('settingsOfflineDirText').textContent = d.offlineDir || '';
      const offMb = ((d.offlineBytes || 0) / (1024 * 1024)).toFixed(1);
      const cacheMb = ((d.cacheBytes || 0) / (1024 * 1024)).toFixed(1);
      if ($('settingsStorageMeta')) {
        $('settingsStorageMeta').textContent = `Офлайн: ${d.offlineCount || 0} треков (${offMb} МБ) · Кэш: ${cacheMb} МБ`;
      }
    } catch {}
  }

  $('settingsPickOfflineDirBtn')?.addEventListener('click', async () => {
    const btn = $('settingsPickOfflineDirBtn');
    btn.disabled = true;
    btn.textContent = '📂 Выбери папку...';
    try {
      const res = await fetch('/api/settings/offline-dir', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pick: true }),
      });
      const d = await res.json();
      if (d.canceled) return;
      if (!res.ok || !d.ok) throw new Error(d.error || 'Не удалось сменить папку');
      toast(`Папка офлайн-треков изменена! Найдено треков: ${d.offlineCount}`, 'ok');
      loadStorageInfo();
      loadOfflineList();
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = '📂 Выбрать папку';
    }
  });
  $('settingsOpenOfflineDirBtn')?.addEventListener('click', () => {
    fetch('/api/settings/open-offline-dir', { method: 'POST' }).catch(() => {});
  });
  $('settingsResetOfflineDirBtn')?.addEventListener('click', async () => {
    const res = await fetch('/api/settings/offline-dir', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reset: true }),
    });
    const d = await res.json();
    if (d.ok) {
      toast('Папка офлайн-треков сброшена по умолчанию', 'ok');
      loadStorageInfo();
      loadOfflineList();
    }
  });
  $('settingsClearCacheBtn')?.addEventListener('click', async () => {
    const res = await fetch('/api/settings/clear-cache', { method: 'POST' });
    const d = await res.json();
    const mb = ((d.freedBytes || 0) / (1024 * 1024)).toFixed(1);
    toast(`🧹 Кэш очищен (освобождено ${mb} МБ)`, 'ok');
    loadStorageInfo();
  });

  function openOAuthSettings() {
    if (activeDrawerId !== 'drawer-settings') openDrawer('drawer-settings');
    else loadOAuthStatus();
    setTimeout(() => $('oauthSettingsSection')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
  }

  async function loadOAuthStatus() {
    try {
      const res = await fetch('/api/sc/oauth/status');
      const st = await res.json();
      const badge = $('oauthStatusBadge');
      if (badge) {
        if (st.connected) {
          badge.textContent = `✓ Подключён${st.username ? ' · ' + st.username : ''}`;
          badge.className = 'oauth-status connected';
        } else if (st.configured) {
          badge.textContent = 'Нужен вход';
          badge.className = 'oauth-status ready';
        } else {
          badge.textContent = 'Не настроен';
          badge.className = 'oauth-status';
        }
      }
      if ($('oauthRedirectUriText') && st.redirectUri) {
        $('oauthRedirectUriText').textContent = st.redirectUri;
      }
      const cidEl = $('oauthClientIdInput');
      if (cidEl && document.activeElement !== cidEl) {
        cidEl.value = st.clientId || '';
      }
      const secEl = $('oauthClientSecretInput');
      if (secEl && document.activeElement !== secEl) {
        secEl.value = '';
        secEl.placeholder = st.hasSecret ? '•••••••• (секрет сохранён)' : 'Вставь Client Secret...';
      }
      $('oauthDisconnectBtn')?.classList.toggle('hidden', !st.connected);
      if ($('oauthConnectBtn')) {
        $('oauthConnectBtn').textContent = st.connected ? '↻ Переподключить SoundCloud' : '🔗 Подключить SoundCloud';
      }
    } catch {}
  }

  $('openScAppsBtn')?.addEventListener('click', () => openExternalSafe('https://soundcloud.com/you/apps'));
  $('copyOauthRedirectBtn')?.addEventListener('click', () => {
    const uri = $('oauthRedirectUriText')?.textContent?.trim();
    if (uri) navigator.clipboard?.writeText(uri).then(() => toast('Redirect URI скопирован!', 'ok')).catch(() => {});
  });

  async function saveOAuthKeysIfEntered(silent = false) {
    const clientId = ($('oauthClientIdInput')?.value || '').trim();
    const clientSecret = ($('oauthClientSecretInput')?.value || '').trim();
    if (!clientId) {
      if (!silent) toast('Вставь Client ID своего приложения SoundCloud', 'err');
      return false;
    }
    const payload = { clientId };
    if (clientSecret) payload.clientSecret = clientSecret;
    const res = await fetch('/api/sc/oauth/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      toast(data.error || 'Не удалось сохранить ключи', 'err');
      return false;
    }
    if (!silent) toast('Ключи Официального API сохранены!', 'ok');
    loadOAuthStatus();
    return true;
  }

  $('oauthSaveBtn')?.addEventListener('click', () => saveOAuthKeysIfEntered(false));
  $('oauthConnectBtn')?.addEventListener('click', async () => {
    const ok = await saveOAuthKeysIfEntered(true);
    if (!ok) return;
    try {
      const res = await fetch('/api/sc/oauth/start', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || 'Не удалось запустить авторизацию');
      toast('Открыл браузер — подтверди доступ SoundCloud, и всё подключится само!', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  });
  $('oauthDisconnectBtn')?.addEventListener('click', async () => {
    if (!confirm('Отключить Официальный API SoundCloud?')) return;
    await fetch('/api/sc/oauth/disconnect', { method: 'POST' });
    toast('Официальный API отключён');
    loadOAuthStatus();
  });
  function closeDrawers() {
    activeDrawerId = null;
    $('drawerBackdrop').classList.add('hidden');
    document.querySelectorAll('.drawer').forEach(d => d.classList.add('hidden'));
  }
  $('drawerBackdrop').addEventListener('click', closeDrawers);
  document.querySelectorAll('[data-close-drawer]').forEach(b => b.addEventListener('click', closeDrawers));
  $('openSettingsBtn')?.addEventListener('click', () => { closeProfileMenu(); openDrawer('drawer-settings'); });
  $('openBtBtn').addEventListener('click', () => { closeProfileMenu(); openDrawer('drawer-bt'); });
  $('heroBtBtn').addEventListener('click', () => openDrawer('drawer-bt'));
  $('openRemoteBtn').addEventListener('click', () => { closeProfileMenu(); openDrawer('drawer-remote'); });
  $('openBugBtn')?.addEventListener('click', () => { closeProfileMenu(); openDrawer('drawer-bug'); });
  $('devToBugBtn')?.addEventListener('click', () => openDrawer('drawer-bug'));
  $('devStarGithubBtn')?.addEventListener('click', () => {
    markStarPromptRated();
    openExternalSafe('https://github.com/Sponak/soundbridge-sc');
    toast('Спасибо за ⭐ на GitHub! Это помогает развивать SoundBridge ♥', 'ok');
  });
  const openDonatePage = () => {
    closeProfileMenu();
    openExternalSafe('https://www.donationalerts.com/r/soundbridge');
    toast('Спасибо за поддержку SoundBridge! 💜', 'ok');
  };
  $('openDonateBtn')?.addEventListener('click', openDonatePage);
  $('devDonateBtn')?.addEventListener('click', openDonatePage);
  $('openDevBtn')?.addEventListener('click', () => { closeProfileMenu(); openDrawer('drawer-dev'); });
  $('openStatsBtn')?.addEventListener('click', () => { closeProfileMenu(); openDrawer('drawer-stats'); });
  $('openLyricsBtn')?.addEventListener('click', () => openDrawer('drawer-lyrics'));

  // ---------- Adaptive Artwork Theme ----------
  let lastAdaptiveArtUrl = '';
  function applyAdaptiveThemeFromTrack(track) {
    if (!state?.adaptiveTheme || !track?.artwork) return;
    if (track.artwork === lastAdaptiveArtUrl) return;
    lastAdaptiveArtUrl = track.artwork;
    const src = track.artwork.startsWith('/')
      ? track.artwork
      : `/api/sc/artwork-proxy?url=${encodeURIComponent(track.artwork)}`;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = 24;
        c.height = 24;
        const g = c.getContext('2d');
        g.drawImage(img, 0, 0, 24, 24);
        const px = g.getImageData(0, 0, 24, 24).data;
        let bestScore = -1;
        let br = 255, bg = 85, bb = 0;
        for (let i = 0; i < px.length; i += 4) {
          const r = px[i], gr = px[i + 1], b = px[i + 2];
          const max = Math.max(r, gr, b), min = Math.min(r, gr, b);
          const lum = (max + min) / 510;
          if (lum < 0.16 || lum > 0.88) continue;
          const sat = max === min ? 0 : (max - min) / (max > 127 ? (510 - max - min) : (max + min));
          const score = sat * 1.6 + (1 - Math.abs(lum - 0.52));
          if (score > bestScore) {
            bestScore = score;
            br = r; bg = gr; bb = b;
          }
        }
        // Lift dark accents slightly so UI stays readable on dark mode
        const boost = Math.max(br, bg, bb) < 145 ? 1.35 : 1.0;
        const hr = Math.min(255, Math.round(br * boost)).toString(16).padStart(2, '0');
        const hg = Math.min(255, Math.round(bg * boost)).toString(16).padStart(2, '0');
        const hb = Math.min(255, Math.round(bb * boost)).toString(16).padStart(2, '0');
        applyAccentColor(`#${hr}${hg}${hb}`, false);
      } catch {}
    };
    img.src = src;
  }

  $('settingsAdaptiveThemeCheck')?.addEventListener('change', async () => {
    const v = $('settingsAdaptiveThemeCheck').checked;
    lastAdaptiveArtUrl = '';
    await savePreferences({ adaptiveTheme: v }, v ? '🎨 Автоцвет под обложку включён!' : 'Автоцвет выключен');
    if (v) {
      const cur = state?.currentIndex >= 0 ? state.queue[state.currentIndex] : null;
      if (cur) applyAdaptiveThemeFromTrack(cur);
    } else if (state?.accentColor) {
      applyAccentColor(state.accentColor, true);
    }
  });

  $('settingsWinGlassCheck')?.addEventListener('change', async () => {
    const v = $('settingsWinGlassCheck').checked;
    document.body.classList.toggle('win-glass-mode', v);
    await savePreferences({ winGlass: v }, v ? '🪟 Стеклянный эффект Mica включён' : 'Стеклянный эффект выключен');
  });

  $('settingsLanguage')?.addEventListener('change', async () => {
    const v = $('settingsLanguage').value || 'auto';
    if (window.SBi18n) window.SBi18n.applyLanguage(v);
    await savePreferences(
      { language: v },
      v === 'en' ? '🌐 Language switched to English' : (v === 'ru' ? '🌐 Язык переключён на Русский' : '🌐 Язык: Авто (по системе) / Auto')
    );
  });

  // ---------- Discord Rich Presence Settings ----------
  async function loadDiscordStatus() {
    try {
      const res = await fetch('/api/discord/status');
      const d = await res.json();
      const badge = $('discordStatusBadge');
      if (!badge) return;
      badge.classList.remove('connected', 'ready');
      if (!d.enabled) {
        badge.textContent = 'Выкл';
      } else if (d.status === 'connected') {
        badge.textContent = '✓ Подключён';
        badge.classList.add('connected');
      } else if (d.status === 'needs_client_id') {
        badge.textContent = 'Нужен App ID';
        badge.classList.add('ready');
      } else {
        badge.textContent = 'Discord не запущен';
      }
    } catch {}
  }

  $('openDiscordDevBtn')?.addEventListener('click', () => openExternalSafe('https://discord.com/developers/applications'));
  $('settingsDiscordRpcCheck')?.addEventListener('change', async () => {
    const v = $('settingsDiscordRpcCheck').checked;
    const cid = ($('settingsDiscordCidInput')?.value || '').trim();
    await savePreferences({ discordRpc: v, discordClientId: cid }, v ? '🎮 Discord Rich Presence включён' : 'Discord Rich Presence выключен');
    setTimeout(loadDiscordStatus, 500);
  });
  $('settingsDiscordSaveBtn')?.addEventListener('click', async () => {
    const cid = ($('settingsDiscordCidInput')?.value || '').trim();
    await savePreferences({ discordClientId: cid }, cid ? 'Discord Application ID сохранён' : 'Discord Application ID очищен');
    setTimeout(loadDiscordStatus, 500);
  });

  // ---------- Last.fm Scrobbling Settings ----------
  async function loadLastFmStatus() {
    try {
      const res = await fetch('/api/lastfm/status');
      const d = await res.json();
      const badge = $('lastfmStatusBadge');
      if (badge) {
        badge.classList.remove('connected', 'ready');
        if (d.connected) {
          badge.textContent = `✓ ${d.username || 'Подключён'}`;
          badge.classList.add('connected');
        } else if (d.configured) {
          badge.textContent = 'Ключи готовы';
          badge.classList.add('ready');
        } else {
          badge.textContent = 'Не настроен';
        }
      }
      $('lastfmDisconnectBtn')?.classList.toggle('hidden', !d.connected);
      $('lastfmCompleteBtn')?.classList.toggle('hidden', !d.hasPendingToken || d.connected);
    } catch {}
  }

  $('openLastfmApiBtn')?.addEventListener('click', () => openExternalSafe('https://www.last.fm/api/account/create'));
  $('lastfmSaveBtn')?.addEventListener('click', async () => {
    const apiKey = ($('lastfmKeyInput')?.value || '').trim();
    const apiSecret = ($('lastfmSecretInput')?.value || '').trim();
    if (!apiKey && !apiSecret) return toast('Вставь API Key и Shared Secret', 'err');
    await fetch('/api/lastfm/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey, apiSecret }),
    });
    toast('Ключи Last.fm сохранены!', 'ok');
    loadLastFmStatus();
  });
  $('lastfmConnectBtn')?.addEventListener('click', async () => {
    const apiKey = ($('lastfmKeyInput')?.value || '').trim();
    const apiSecret = ($('lastfmSecretInput')?.value || '').trim();
    if (apiKey || apiSecret) {
      await fetch('/api/lastfm/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey, apiSecret }),
      });
    }
    const res = await fetch('/api/lastfm/start', { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) return toast(data.error || 'Не удалось начать вход Last.fm', 'err');
    $('lastfmCompleteBtn')?.classList.remove('hidden');
    toast('Подтверди доступ в открывшемся браузере и нажми «✓ Завершить вход»!', 'ok');
  });
  $('lastfmCompleteBtn')?.addEventListener('click', async () => {
    const res = await fetch('/api/lastfm/complete', { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) return toast(data.error || 'Сначала подтверди доступ в браузере', 'err');
    toast(`📻 Last.fm подключён (${data.username || 'OK'})!`, 'ok');
    loadLastFmStatus();
  });
  $('lastfmDisconnectBtn')?.addEventListener('click', async () => {
    await fetch('/api/lastfm/disconnect', { method: 'POST' });
    toast('Last.fm отключён', 'ok');
    loadLastFmStatus();
  });

  // ---------- Audio FX UI Wiring ----------
  $('fxPresetsGrid')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-fx-preset]');
    if (!btn) return;
    ensureAudioGraph();
    const p = btn.dataset.fxPreset;
    fxState.preset = p;
    if (p === 'none') {
      fxState.speed = 1.0; fxState.linkPitch = false; fxState.reverb = 0;
    } else if (p === 'slowed') {
      fxState.speed = 0.82; fxState.linkPitch = true; fxState.reverb = 46;
    } else if (p === 'nightcore') {
      fxState.speed = 1.24; fxState.linkPitch = true; fxState.reverb = 8;
    } else if (p === '8d') {
      fxState.speed = 1.0; fxState.linkPitch = false; fxState.reverb = 18;
    } else if (p === 'underwater') {
      fxState.speed = 0.94; fxState.linkPitch = false; fxState.reverb = 28;
    } else if (p === 'hall') {
      fxState.speed = 1.0; fxState.linkPitch = false; fxState.reverb = 62;
    } else if (p === 'radio') {
      fxState.speed = 1.0; fxState.linkPitch = false; fxState.reverb = 12;
    }
    applyFxToAudio();
  });
  $('fxSpeedRange')?.addEventListener('input', () => {
    ensureAudioGraph();
    fxState.speed = Number($('fxSpeedRange').value) || 1.0;
    applyFxToAudio();
  });
  $('fxLinkPitchCheck')?.addEventListener('change', () => {
    ensureAudioGraph();
    fxState.linkPitch = $('fxLinkPitchCheck').checked;
    applyFxToAudio();
  });
  $('fxReverbRange')?.addEventListener('input', () => {
    ensureAudioGraph();
    fxState.reverb = Number($('fxReverbRange').value) || 0;
    applyFxToAudio();
  });
  $('fxResetBtn')?.addEventListener('click', () => {
    fxState.preset = 'none';
    fxState.speed = 1.0;
    fxState.linkPitch = false;
    fxState.reverb = 0;
    applyFxToAudio();
    toast('Эффекты FX сброшены', 'ok');
  });

  // ---------- Synced Lyrics / Karaoke (LRCLIB) ----------
  let lastLoadedLyricsKey = '';
  let parsedLyricLines = [];
  let activeLyricIdx = -1;

  function parseLrcText(lrc) {
    const out = [];
    for (const raw of String(lrc || '').split(/\r?\n/)) {
      const m = raw.match(/^\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)$/);
      if (!m) continue;
      const t = Number(m[1]) * 60 + Number(m[2]);
      const text = (m[3] || '').trim();
      if (text) out.push({ time: t, text });
    }
    return out.sort((a, b) => a.time - b.time);
  }

  function syncActiveLyricLine(posSec) {
    if (!parsedLyricLines.length || activeDrawerId !== 'drawer-lyrics') return;
    let idx = -1;
    for (let i = 0; i < parsedLyricLines.length; i++) {
      if (posSec + 0.25 >= parsedLyricLines[i].time) idx = i;
      else break;
    }
    if (idx === activeLyricIdx) return;
    activeLyricIdx = idx;
    const rows = document.querySelectorAll('#lyricsBody .lyric-line');
    rows.forEach((el, i) => {
      el.classList.toggle('active', i === idx);
      el.classList.toggle('past', idx >= 0 && i < idx);
    });
    if (idx >= 0 && rows[idx]) {
      rows[idx].scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  async function loadLyricsForTrack(track, force = false) {
    const body = $('lyricsBody');
    const sub = $('lyricsTrackSub');
    if (!body || !track) return;
    const tk = trackKey(track);
    if (!force && tk === lastLoadedLyricsKey && parsedLyricLines.length) return;
    lastLoadedLyricsKey = tk;
    parsedLyricLines = [];
    activeLyricIdx = -1;
    if (sub) sub.textContent = `${track.title} — ${track.artist || 'SoundCloud'}`;
    body.innerHTML = '<div class="empty-state">Ищу синхронизированный текст (LRCLIB)...</div>';

    try {
      const dur = Math.round((track.durationMs || 0) / 1000);
      const url = `/api/lyrics?title=${encodeURIComponent(track.title || '')}&artist=${encodeURIComponent(track.artist || '')}&duration=${dur}`;
      const res = await fetch(url);
      const data = await res.json();
      if (!data.found) {
        body.innerHTML = '<div class="empty-state">Текст для этого трека не найден в открытой базе LRCLIB.<br/><span style="font-size:11.5px;opacity:0.7;">(Для редких ремиксов и андеграунда на SoundCloud текстов часто нет.)</span></div>';
        return;
      }
      if (data.syncedLyrics) {
        parsedLyricLines = parseLrcText(data.syncedLyrics);
        if (parsedLyricLines.length) {
          body.innerHTML = `<div class="lyrics-lines">${parsedLyricLines.map((l, i) =>
            `<div class="lyric-line" data-lyric-time="${l.time}" data-lyric-idx="${i}">${escHtml(l.text)}</div>`
          ).join('')}</div>`;
          syncActiveLyricLine(audioEl.currentTime || 0);
          return;
        }
      }
      if (data.plainLyrics) {
        body.innerHTML = `<div class="lyrics-plain">${escHtml(data.plainLyrics)}</div>`;
      } else {
        body.innerHTML = '<div class="empty-state">Текст не найден.</div>';
      }
    } catch {
      body.innerHTML = '<div class="empty-state">Не удалось загрузить текст (проверь интернет).</div>';
    }
  }

  $('lyricsBody')?.addEventListener('click', (e) => {
    const line = e.target.closest('.lyric-line[data-lyric-time]');
    if (!line) return;
    const t = Number(line.dataset.lyricTime);
    if (Number.isFinite(t)) control('seek', { position: t });
  });
  $('lyricsReloadBtn')?.addEventListener('click', () => {
    const cur = state?.currentIndex >= 0 ? state.queue[state.currentIndex] : null;
    if (cur) loadLyricsForTrack(cur, true);
  });

  // ---------- Local Listening Stats (Mini-Wrapped) ----------
  let statsTopTracksCache = [];

  function fmtListenDuration(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (h > 0) return `${h} ч ${m} мин`;
    if (m > 0) return `${m} мин`;
    return `${s} сек`;
  }

  async function loadListeningStats() {
    const body = $('statsBody');
    if (!body) return;
    try {
      const res = await fetch('/api/stats');
      const d = await res.json();
      statsTopTracksCache = (d.topTracks || []).map(x => x.track).filter(Boolean);
      const maxArtist = Math.max(1, ...(d.topArtists || []).map(a => a.plays));

      body.innerHTML = `
        <div class="stats-kpi-grid">
          <div class="stats-kpi">
            <div class="stats-kpi-val">${escHtml(fmtListenDuration(d.totalSeconds))}</div>
            <div class="stats-kpi-lbl">Время прослушивания</div>
          </div>
          <div class="stats-kpi">
            <div class="stats-kpi-val">${d.totalPlays || 0}</div>
            <div class="stats-kpi-lbl">Всего прослушиваний</div>
          </div>
          <div class="stats-kpi">
            <div class="stats-kpi-val">${d.uniqueTracks || 0}</div>
            <div class="stats-kpi-lbl">Уникальных треков</div>
          </div>
          <div class="stats-kpi">
            <div class="stats-kpi-val">${d.uniqueArtists || 0}</div>
            <div class="stats-kpi-lbl">Артистов</div>
          </div>
        </div>

        <div class="stats-block">
          <div class="stats-block-title">🎤 Топ артистов</div>
          ${(d.topArtists || []).length ? d.topArtists.map(a => `
            <div class="stats-bar-row">
              <div class="stats-bar-head"><span>${escHtml(a.name)}</span><span style="color:var(--text-muted);">${a.plays}</span></div>
              <div class="stats-bar-track"><div class="stats-bar-fill" style="width:${Math.round((a.plays / maxArtist) * 100)}%;"></div></div>
            </div>
          `).join('') : '<div style="font-size:12px;color:var(--text-muted);">Пока нет данных — послушай пару треков!</div>'}
        </div>

        <div class="stats-block">
          <div class="stats-block-title">🔥 Топ треков</div>
          ${(d.topTracks || []).length ? d.topTracks.map((entry, idx) => `
            <div class="stats-track-row" data-stats-play="${idx}">
              <span style="width:18px;font-size:11.5px;color:var(--text-dim);text-align:right;">${idx + 1}.</span>
              <div class="stats-track-art">${entry.track?.artwork ? `<img src="${escHtml(thumbUrl(entry.track.artwork))}" loading="lazy" />` : '🎵'}</div>
              <div style="min-width:0;flex:1;">
                <div style="font-size:12.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(entry.track?.title || '')}</div>
                <div style="font-size:11px;color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(entry.track?.artist || '')} · ${entry.plays} раз</div>
              </div>
            </div>
          `).join('') : '<div style="font-size:12px;color:var(--text-muted);">Пока пусто</div>'}
        </div>

        ${(d.topGenres || []).length ? `
          <div class="stats-block">
            <div class="stats-block-title">🏷 Любимые жанры</div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;">
              ${d.topGenres.map(g => `<span class="pm-badge" style="padding:4px 9px;font-size:11.5px;">${escHtml(g.name)} · ${g.plays}</span>`).join('')}
            </div>
          </div>
        ` : ''}

        <div style="font-size:11px;color:var(--text-dim);text-align:center;">
          100% локально на твоём ПК — без телеметрии и отправки в облако.
        </div>
      `;
    } catch {
      body.innerHTML = '<div class="empty-state">Не удалось загрузить статистику.</div>';
    }
  }

  $('statsBody')?.addEventListener('click', async (e) => {
    const row = e.target.closest('[data-stats-play]');
    if (!row || !statsTopTracksCache.length) return;
    const idx = Number(row.dataset.statsPlay);
    await fetch('/api/shuffle/play-collection', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tracks: statsTopTracksCache, startIndex: idx, title: 'Топ треков (Wrapped)', smartShuffle: false }),
    });
  });

  $('statsResetBtn')?.addEventListener('click', async () => {
    if (!confirm('Сбросить всю локальную статистику прослушиваний?')) return;
    await fetch('/api/stats/reset', { method: 'POST' });
    toast('Статистика сброшена', 'ok');
    loadListeningStats();
  });

  // ---------- Track Export (Original OR Rendered with Active FX/EQ -> WAV) ----------
  function encodeWav16(audioBuffer) {
    const numCh = Math.min(2, audioBuffer.numberOfChannels);
    const rate = audioBuffer.sampleRate;
    const len = audioBuffer.length;
    const dataBytes = len * numCh * 2;
    const buf = new ArrayBuffer(44 + dataBytes);
    const view = new DataView(buf);
    const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataBytes, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, numCh, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * numCh * 2, true);
    view.setUint16(32, numCh * 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, dataBytes, true);
    const chans = [];
    for (let c = 0; c < numCh; c++) chans.push(audioBuffer.getChannelData(c));
    let off = 44;
    for (let i = 0; i < len; i++) {
      for (let c = 0; c < numCh; c++) {
        const s = Math.max(-1, Math.min(1, chans[c][i]));
        view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
        off += 2;
      }
    }
    return new Uint8Array(buf);
  }

  async function exportTrackWithFx(track) {
    if (!track) return;
    try {
      let audioUrl = '';
      let origExt = 'mp3';
      if (track.source === 'local' && track.filename) {
        audioUrl = `/uploads/${encodeURIComponent(track.filename)}`;
        origExt = (track.filename.split('.').pop() || 'mp3').toLowerCase();
      } else if (track.scId) {
        const sid = String(track.scId);
        if (!offlineIds.has(sid)) {
          toast(`⬇ Сначала кэширую «${track.title}» для экспорта...`);
          const dlRes = await fetch('/api/offline/download', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ track }),
          });
          const dlData = await dlRes.json().catch(() => ({}));
          if (!dlRes.ok || !dlData.ok) throw new Error(dlData.error || 'Не удалось скачать трек для экспорта');
          offlineIds.add(sid);
          syncOfflineButtonsInDom();
        }
        audioUrl = `/api/offline/audio/${encodeURIComponent(sid)}`;
        origExt = 'm4a';
      } else {
        throw new Error('Этот трек нельзя экспортировать');
      }

      const rawResp = await fetch(audioUrl);
      if (!rawResp.ok) throw new Error('Не удалось прочитать аудиофайл');
      const rawBuf = await rawResp.arrayBuffer();
      const ct = (rawResp.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('mpeg')) origExt = 'mp3';
      else if (ct.includes('wav')) origExt = 'wav';
      else if (ct.includes('flac')) origExt = 'flac';

      const useFxRender = hasActiveAudioFx() || eqState.enabled;
      let outBytes;
      let outExt = origExt;
      let outName = `${track.artist || 'SoundBridge'} - ${track.title || 'Track'}`;

      if (useFxRender) {
        toast('🎛 Рендерю трек с текущими эффектами / EQ (WAV)...');
        ensureAudioGraph();
        const decoded = await audioCtx.decodeAudioData(rawBuf.slice(0));
        const speed = Math.max(0.5, Math.min(2.0, Number(fxState.speed) || 1.0));
        const outLen = Math.ceil(decoded.length / speed) + Math.floor(decoded.sampleRate * (fxState.reverb > 0 ? 1.8 : 0.1));
        const oac = new OfflineAudioContext(Math.min(2, decoded.numberOfChannels), outLen, decoded.sampleRate);

        const src = oac.createBufferSource();
        src.buffer = decoded;
        src.playbackRate.value = speed;

        let n = src;
        if (eqState.enabled) {
          EQ_FREQS.forEach((freq, idx) => {
            const f = oac.createBiquadFilter();
            f.type = idx === 0 ? 'lowshelf' : idx === EQ_FREQS.length - 1 ? 'highshelf' : 'peaking';
            f.frequency.value = freq;
            f.Q.value = 1.35;
            f.gain.value = eqState.bands[idx] || 0;
            n.connect(f);
            n = f;
          });
        }

        const flt = oac.createBiquadFilter();
        if (fxState.preset === 'underwater') { flt.type = 'lowpass'; flt.frequency.value = 480; flt.Q.value = 2.4; }
        else if (fxState.preset === 'radio') { flt.type = 'bandpass'; flt.frequency.value = 1350; flt.Q.value = 1.2; }
        else { flt.type = 'allpass'; flt.frequency.value = 20000; }
        n.connect(flt);

        const comp = oac.createDynamicsCompressor();
        comp.threshold.value = -4; comp.knee.value = 18; comp.ratio.value = 4;

        const wet = Math.max(0, Math.min(1, (Number(fxState.reverb) || 0) / 100));
        const dryG = oac.createGain();
        dryG.gain.value = 1.0 - wet * 0.35;
        flt.connect(dryG);
        dryG.connect(comp);

        if (wet > 0.01) {
          const conv = oac.createConvolver();
          conv.buffer = createReverbImpulse(oac, 2.7, 2.6);
          const wetG = oac.createGain();
          wetG.gain.value = wet * 0.85;
          flt.connect(conv);
          conv.connect(wetG);
          wetG.connect(comp);
        }

        comp.connect(oac.destination);
        src.start(0);
        const rendered = await oac.startRendering();
        outBytes = encodeWav16(rendered);
        outExt = 'wav';
        outName += fxState.preset !== 'none' ? ` (${fxState.preset})` : ' (FX)';
      } else {
        outBytes = new Uint8Array(rawBuf);
      }

      const saveRes = await fetch(`/api/export-track?name=${encodeURIComponent(outName)}&ext=${encodeURIComponent(outExt)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: outBytes,
      });
      const saveData = await saveRes.json().catch(() => ({}));
      if (saveData.cancelled) return;
      if (!saveRes.ok || !saveData.ok) throw new Error(saveData.error || 'Не удалось сохранить файл');
      toast(`💾 Экспортировано: ${saveData.path}`, 'ok');
    } catch (err) {
      toast(err.message || 'Ошибка экспорта', 'err');
    }
  }

  // ---------- Rare GitHub Star Rating Prompt ----------
  const GH_STAR_KEY = 'sb_gh_star_prompt_v1';
  const GH_STAR_COOLDOWN_MS = 10 * 24 * 60 * 60 * 1000; // Once every 10 days at most
  let sessionTracksPlayedForStar = 0;
  let starPromptShownThisSession = false;

  function readStarState() {
    try {
      const raw = JSON.parse(localStorage.getItem(GH_STAR_KEY) || '{}');
      return {
        launches: Number(raw.launches) || 0,
        lastShownAt: Number(raw.lastShownAt) || 0,
        rated: Boolean(raw.rated),
        never: Boolean(raw.never),
      };
    } catch {
      return { launches: 0, lastShownAt: 0, rated: false, never: false };
    }
  }
  function saveStarState(st) {
    try { localStorage.setItem(GH_STAR_KEY, JSON.stringify(st)); } catch {}
  }
  function markStarPromptRated() {
    const st = readStarState();
    st.rated = true;
    st.lastShownAt = Date.now();
    saveStarState(st);
    $('ghStarCard')?.classList.add('hidden');
  }
  function snoozeStarPrompt(forever = false) {
    const st = readStarState();
    st.lastShownAt = Date.now();
    if (forever) st.never = true;
    saveStarState(st);
    $('ghStarCard')?.classList.add('hidden');
  }
  function maybeShowStarPrompt() {
    if (starPromptShownThisSession || document.hidden) return;
    const st = readStarState();
    if (st.rated || st.never) return;
    if (st.launches < 2) return;
    if (st.lastShownAt && (Date.now() - st.lastShownAt) < GH_STAR_COOLDOWN_MS) return;
    starPromptShownThisSession = true;
    st.lastShownAt = Date.now();
    saveStarState(st);
    $('ghStarCard')?.classList.remove('hidden');
  }

  // Record launch once per app start
  {
    const st = readStarState();
    st.launches = (st.launches || 0) + 1;
    saveStarState(st);
  }
  $('ghStarGoBtn')?.addEventListener('click', () => {
    markStarPromptRated();
    openExternalSafe('https://github.com/Sponak/soundbridge-sc');
    toast('Спасибо за ⭐ на GitHub! Это помогает развивать SoundBridge ♥', 'ok');
  });
  $('ghStarLaterBtn')?.addEventListener('click', () => snoozeStarPrompt(false));
  $('ghStarCloseBtn')?.addEventListener('click', () => snoozeStarPrompt(false));
  $('ghStarNeverBtn')?.addEventListener('click', () => {
    snoozeStarPrompt(true);
    toast('Ок, больше не будем напоминать');
  });
  // Also gently check after 8 minutes of active listening if not already triggered by tracks
  setTimeout(() => {
    if (!audioEl.paused || sessionTracksPlayedForStar >= 2) maybeShowStarPrompt();
  }, 8 * 60 * 1000);
  $('copyDevEmailBtn')?.addEventListener('click', () => {
    const mail = $('devEmailText')?.textContent?.trim();
    if (mail) navigator.clipboard?.writeText(mail).then(() => toast('Почта скопирована!', 'ok')).catch(() => {});
  });

  // ---------- Bug Report Drawer (max 500 chars + up to 5 attachments + Ctrl+V screenshot) ----------
  let bugFiles = [];
  let lastBugResult = null;

  function openExternalSafe(url) {
    if (!url) return;
    if (isTauriApp) {
      fetch('/api/open-external', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      }).catch(() => {});
    } else {
      window.open(url, '_blank', 'noopener');
    }
  }

  function updateBugCounter() {
    const inp = $('bugTextInput');
    const cnt = $('bugCharCount');
    if (!inp || !cnt) return;
    if (inp.value.length > 500) inp.value = inp.value.slice(0, 500);
    const len = inp.value.length;
    cnt.textContent = `${len} / 500`;
    cnt.classList.toggle('warn', len >= 420 && len < 500);
    cnt.classList.toggle('max', len >= 500);
  }

  function renderBugAttachments() {
    const list = $('bugAttachmentsList');
    if (!list) return;
    if (!bugFiles.length) {
      list.innerHTML = '';
      return;
    }
    list.innerHTML = bugFiles.map((f, idx) => `
      <div class="bug-attach-item">
        <span class="bug-attach-name">📄 ${escHtml(f.name)} (${(f.size / 1024).toFixed(0)} КБ)</span>
        <button class="btn btn-sm" data-bug-rm="${idx}" title="Убрать">✕</button>
      </div>
    `).join('');
  }

  function addBugFiles(fileList) {
    for (const f of Array.from(fileList || [])) {
      if (bugFiles.length >= 5) {
        toast('Максимум 5 вложений на один отчёт', 'err');
        break;
      }
      if (f.size > 10 * 1024 * 1024) {
        toast(`Файл «${f.name}» больше 10 МБ — пропущен`, 'err');
        continue;
      }
      bugFiles.push(f);
    }
    renderBugAttachments();
  }

  $('bugTextInput')?.addEventListener('input', updateBugCounter);
  $('bugTextInput')?.addEventListener('paste', (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const pastedFiles = [];
    for (const it of items) {
      if (it.kind === 'file') {
        const f = it.getAsFile();
        if (f) pastedFiles.push(f);
      }
    }
    if (pastedFiles.length) addBugFiles(pastedFiles);
  });
  $('bugPickFilesBtn')?.addEventListener('click', () => $('bugFileInput')?.click());
  $('bugFileInput')?.addEventListener('change', () => {
    addBugFiles($('bugFileInput').files);
    $('bugFileInput').value = '';
  });
  $('bugDropzone')?.addEventListener('dragover', (e) => { e.preventDefault(); $('bugDropzone').classList.add('drag'); });
  $('bugDropzone')?.addEventListener('dragleave', () => $('bugDropzone').classList.remove('drag'));
  $('bugDropzone')?.addEventListener('drop', (e) => {
    e.preventDefault();
    $('bugDropzone').classList.remove('drag');
    addBugFiles(e.dataTransfer.files);
  });
  $('bugAttachmentsList')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-bug-rm]');
    if (!b) return;
    bugFiles.splice(Number(b.dataset.bugRm), 1);
    renderBugAttachments();
  });

  $('bugSubmitBtn')?.addEventListener('click', async () => {
    const text = ($('bugTextInput')?.value || '').trim();
    if (!text) return toast('Напиши краткое описание ошибки (до 500 символов)', 'err');
    if (text.length > 500) return toast('Максимум 500 символов', 'err');

    const btn = $('bugSubmitBtn');
    btn.disabled = true;
    btn.textContent = '⏳ Сохраняю отчёт...';
    try {
      const fd = new FormData();
      fd.append('text', text);
      fd.append('includeDiag', $('bugIncludeDiagCheck')?.checked ? 'true' : 'false');
      for (const f of bugFiles) fd.append('files', f, f.name);

      const res = await fetch('/api/bug-report', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Ошибка отправки отчёта');

      lastBugResult = data;
      $('bugSuccessBox')?.classList.remove('hidden');
      $('bugSuccessHint').textContent = data.savedFiles?.length
        ? `Сохранено вложений: ${data.savedFiles.length}. Нажми кнопку ниже, чтобы отправить разработчику в GitHub Issues или на почту.`
        : 'Текст и диагностика готовы! Нажми кнопку ниже, чтобы отправить разработчику.';
      $('bugTextInput').value = '';
      bugFiles = [];
      updateBugCounter();
      renderBugAttachments();
      toast('✓ Отчёт об ошибке сформирован!', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = '📨 Сохранить и отправить отчёт';
    }
  });

  $('bugOpenGithubBtn')?.addEventListener('click', () => {
    if (lastBugResult?.githubIssueUrl) openExternalSafe(lastBugResult.githubIssueUrl);
  });
  $('bugOpenMailBtn')?.addEventListener('click', () => {
    if (lastBugResult?.mailtoUrl) openExternalSafe(lastBugResult.mailtoUrl);
  });
  $('bugOpenFolderBtn')?.addEventListener('click', () => {
    if (!lastBugResult?.folderName) return;
    fetch('/api/bug-report/open-folder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folderName: lastBugResult.folderName }),
    }).catch(() => {});
  });
  $('openQueueBtn').addEventListener('click', () => openDrawer('drawer-queue'));
  $('openEqBtn').addEventListener('click', () => {
    renderEqUi();
    openDrawer('drawer-eq');
  });

  async function triggerAppUpdate(btn) {
    if (!btn) return;
    const origText = btn.textContent;
    btn.disabled = true;
    btn.textContent = '⏳ Обновляю...';
    try {
      const res = await fetch('/api/app/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (data.mode === 'reload') {
        location.reload();
      } else if (data.mode === 'installer') {
        toast('⬇ Скачиваю и запускаю установщик обновления SoundBridge...', 'ok');
      } else {
        toast('Перезапускаю SoundBridge с обновлением...', 'ok');
      }
    } catch {
      btn.disabled = false;
      btn.textContent = origText;
      location.reload();
    }
  }

  $('appUpdateBtn')?.addEventListener('click', () => triggerAppUpdate($('appUpdateBtn')));
  $('settingsApplyUpdateBtn')?.addEventListener('click', () => triggerAppUpdate($('settingsApplyUpdateBtn')));

  $('settingsCheckUpdateBtn')?.addEventListener('click', async () => {
    const btn = $('settingsCheckUpdateBtn');
    const stEl = $('settingsUpdateStatus');
    if (!btn) return;
    btn.disabled = true;
    btn.textContent = '⏳ Проверяю...';
    if (stEl) {
      stEl.textContent = 'Проверяю GitHub...';
      stEl.style.color = 'var(--text-muted)';
    }
    try {
      const res = await fetch('/api/app/check-update', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || 'Не удалось проверить обновления');
      if (data.available) {
        if (stEl) {
          stEl.textContent = '✨ Доступно обновление!';
          stEl.style.color = '#4ade80';
        }
        $('settingsApplyUpdateBtn')?.classList.remove('hidden');
        $('appUpdateBtn')?.classList.remove('hidden');
        toast('✨ Найдено свежее обновление SoundBridge! Нажми «Установить» или «🔄 Обновить».', 'ok');
      } else {
        if (stEl) {
          stEl.textContent = '✓ Последняя версия';
          stEl.style.color = '#86efac';
        }
        toast('✓ У тебя уже установлена самая свежая версия SoundBridge!', 'ok');
      }
    } catch (err) {
      if (stEl) {
        stEl.textContent = 'Ошибка проверки';
        stEl.style.color = '#fca5a5';
      }
      toast(err.message, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = '🔍 Проверить обновления';
    }
  });

  // ---------- Equalizer UI Wiring ----------
  function buildEqControlsOnce() {
    // Presets grid
    const presetKeys = ['auto', 'flat', 'bass', 'phonk', 'hiphop', 'electronic', 'rock', 'vocal', 'chill', 'club', 'custom'];
    $('eqPresetsGrid').innerHTML = presetKeys.map(key => {
      const p = EQ_PRESETS[key];
      const isAi = key === 'auto';
      return `<button class="eq-preset-btn ${isAi ? 'ai-pill' : ''}" data-eq-preset="${key}">
        <span>${p.label}</span>
        ${isAi ? '<span style="font-size:11px;opacity:0.85;">Локальный ИИ</span>' : ''}
      </button>`;
    }).join('');

    // 10 vertical sliders
    $('eqSlidersGrid').innerHTML = EQ_FREQS.map((_, idx) => `
      <div class="eq-band">
        <span class="eq-band-val" id="eqVal-${idx}">0</span>
        <div class="eq-band-slider-wrap">
          <input type="range" id="eqSlider-${idx}" data-eq-band="${idx}" min="-12" max="12" step="0.5" value="0" />
        </div>
        <span class="eq-band-hz">${EQ_LABELS[idx]}</span>
      </div>
    `).join('');
  }
  buildEqControlsOnce();

  function updateEqButtonLabel() {
    const btn = $('openEqBtn');
    if (!btn) return;
    if (!eqState.enabled) {
      btn.textContent = '🎚 EQ · Выкл';
      btn.classList.remove('eq-on');
      return;
    }
    if (eqState.preset === 'custom' && activeCustomEqId) {
      const cp = (state?.customEqPresets || []).find(x => x.id === activeCustomEqId);
      if (cp) {
        btn.textContent = `🎚 EQ · ${cp.name}`;
        btn.classList.add('eq-on');
        return;
      }
    }
    const p = EQ_PRESETS[eqState.preset] || EQ_PRESETS.custom;
    btn.textContent = `🎚 EQ · ${p.short}`;
    btn.classList.toggle('eq-on', eqState.preset !== 'flat');
  }

  function renderEqSlidersOnly() {
    for (let i = 0; i < 10; i++) {
      const val = Number(eqState.bands[i]) || 0;
      const sl = $(`eqSlider-${i}`);
      const lbl = $(`eqVal-${i}`);
      if (sl) sl.value = val;
      if (lbl) lbl.textContent = val > 0 ? `+${val}` : String(val);
    }
    drawEqCurveCanvas();
  }

  // ---------- Interactive Drawable EQ Curve Canvas + Custom Saved Lines ----------
  function drawEqCurveCanvas() {
    const cv = $('eqCurveCanvas');
    if (!cv) return;
    const c = cv.getContext('2d');
    if (!c) return;
    const w = cv.width;
    const h = cv.height;
    const padX = 18;
    const padY = 12;
    const usableW = w - padX * 2;
    const usableH = h - padY * 2;
    c.clearRect(0, 0, w, h);

    // Subtle dB grid (+12, +6, 0, -6, -12)
    c.lineWidth = 1;
    [-12, -6, 0, 6, 12].forEach(db => {
      const y = padY + ((12 - db) / 24) * usableH;
      c.strokeStyle = db === 0 ? 'rgba(148,163,184,0.34)' : 'rgba(148,163,184,0.12)';
      c.beginPath();
      c.moveTo(padX, y);
      c.lineTo(w - padX, y);
      c.stroke();
    });

    const pts = [];
    for (let i = 0; i < 10; i++) {
      const val = eqState.enabled ? Math.max(-12, Math.min(12, Number(eqState.bands[i]) || 0)) : 0;
      const x = padX + (i / 9) * usableW;
      const y = padY + ((12 - val) / 24) * usableH;
      pts.push({ x, y, val });
    }

    // Build smooth spline path
    const traceCurve = () => {
      c.beginPath();
      c.moveTo(pts[0].x, pts[0].y);
      for (let i = 0; i < pts.length - 1; i++) {
        const p0 = pts[Math.max(0, i - 1)];
        const p1 = pts[i];
        const p2 = pts[i + 1];
        const p3 = pts[Math.min(pts.length - 1, i + 2)];
        const cp1x = p1.x + (p2.x - p0.x) / 6;
        const cp1y = Math.max(padY - 4, Math.min(h - padY + 4, p1.y + (p2.y - p0.y) / 6));
        const cp2x = p2.x - (p3.x - p1.x) / 6;
        const cp2y = Math.max(padY - 4, Math.min(h - padY + 4, p2.y - (p3.y - p1.y) / 6));
        c.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2.x, p2.y);
      }
    };

    // Gradient fill under the EQ curve
    const zeroY = padY + usableH / 2;
    traceCurve();
    c.lineTo(pts[9].x, zeroY);
    c.lineTo(pts[0].x, zeroY);
    c.closePath();
    const parsed = parseHexRgb(currentAccentHex);
    const grad = c.createLinearGradient(0, padY, 0, h - padY);
    grad.addColorStop(0, `rgba(${parsed.r},${parsed.g},${parsed.b},0.34)`);
    grad.addColorStop(0.5, `rgba(${parsed.r},${parsed.g},${parsed.b},0.10)`);
    grad.addColorStop(1, `rgba(${parsed.r},${parsed.g},${parsed.b},0.28)`);
    c.fillStyle = eqState.enabled ? grad : 'rgba(148,163,184,0.08)';
    c.fill();

    // Glowing main spline stroke
    traceCurve();
    c.strokeStyle = eqState.enabled ? currentAccentHex : '#64748b';
    c.lineWidth = 2.6;
    c.stroke();

    // Control dots for all 10 bands
    for (const p of pts) {
      c.beginPath();
      c.arc(p.x, p.y, 4.2, 0, Math.PI * 2);
      c.fillStyle = eqState.enabled ? currentAccentHex : '#64748b';
      c.fill();
      c.lineWidth = 1.6;
      c.strokeStyle = '#ffffff';
      c.stroke();
    }
  }

  let isDrawingEqCurve = false;
  let lastCurveBandIdx = -1;
  let lastCurveDbVal = 0;
  function handleEqCurvePointer(e) {
    const cv = $('eqCurveCanvas');
    if (!cv) return;
    const rect = cv.getBoundingClientRect();
    const padFrac = 18 / cv.width;
    const padYFrac = 12 / cv.height;
    const relX = Math.max(0, Math.min(1, ((e.clientX - rect.left) / Math.max(1, rect.width) - padFrac) / (1 - padFrac * 2)));
    const relY = Math.max(0, Math.min(1, ((e.clientY - rect.top) / Math.max(1, rect.height) - padYFrac) / (1 - padYFrac * 2)));
    const idx = Math.round(relX * 9);
    const db = Math.round((12 - relY * 24) * 2) / 2;

    eqState.enabled = true;
    eqState.preset = 'custom';
    activeCustomEqId = null;
    if (lastCurveBandIdx >= 0 && Math.abs(idx - lastCurveBandIdx) > 1) {
      const lo = Math.min(lastCurveBandIdx, idx);
      const hi = Math.max(lastCurveBandIdx, idx);
      for (let k = lo; k <= hi; k++) {
        const frac = (k - lastCurveBandIdx) / (idx - lastCurveBandIdx);
        eqState.bands[k] = Math.round((lastCurveDbVal + (db - lastCurveDbVal) * frac) * 2) / 2;
      }
    } else {
      eqState.bands[idx] = db;
    }
    lastCurveBandIdx = idx;
    lastCurveDbVal = db;

    applyEqToFilters(true);
    renderEqUi();
    if (eqSendTimer) clearTimeout(eqSendTimer);
    eqSendTimer = setTimeout(() => {
      control('eq', { enabled: true, preset: 'custom', bands: eqState.bands });
    }, 80);
  }

  $('eqCurveCanvas')?.addEventListener('pointerdown', (e) => {
    isDrawingEqCurve = true;
    lastCurveBandIdx = -1;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    handleEqCurvePointer(e);
  });
  $('eqCurveCanvas')?.addEventListener('pointermove', (e) => {
    if (!isDrawingEqCurve) return;
    handleEqCurvePointer(e);
  });
  window.addEventListener('pointerup', () => {
    isDrawingEqCurve = false;
    lastCurveBandIdx = -1;
  });

  function renderCustomEqPresets() {
    const grid = $('eqCustomPresetsGrid');
    if (!grid) return;
    const list = state?.customEqPresets || [];
    if (!list.length) {
      grid.innerHTML = '<div style="font-size:11.5px;color:var(--text-dim);">Сохрани свою нарисованную линию, чтобы включать её в 1 клик.</div>';
      return;
    }
    grid.innerHTML = list.map(p => `
      <div class="eq-custom-chip ${eqState.enabled && eqState.preset === 'custom' && activeCustomEqId === p.id ? 'active' : ''}" data-custom-eq-id="${escHtml(p.id)}">
        <span>✏️ ${escHtml(p.name)}</span>
        <button type="button" class="eq-custom-del" data-del-custom-eq="${escHtml(p.id)}" title="Удалить">✕</button>
      </div>
    `).join('');
  }

  $('eqSavePresetBtn')?.addEventListener('click', async () => {
    const inp = $('eqSavePresetName');
    const name = (inp?.value || '').trim();
    if (!name) return toast('Введи название для своей линии эквалайзера', 'err');
    try {
      const res = await fetch('/api/settings/eq-presets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, bands: eqState.bands }),
      });
      const d = await res.json();
      if (!res.ok || !d.ok) throw new Error(d.error || 'Не удалось сохранить');
      if (state) state.customEqPresets = d.presets || [];
      if (d.preset?.id) activeCustomEqId = d.preset.id;
      if (inp) inp.value = '';
      renderEqUi();
      toast(`💾 Линия «${name}» сохранена!`, 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  $('eqCustomPresetsGrid')?.addEventListener('click', async (e) => {
    const delBtn = e.target.closest('[data-del-custom-eq]');
    if (delBtn) {
      e.stopPropagation();
      const id = delBtn.dataset.delCustomEq;
      const res = await fetch(`/api/settings/eq-presets/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const d = await res.json();
      if (state) state.customEqPresets = d.presets || [];
      if (activeCustomEqId === id) activeCustomEqId = null;
      renderEqUi();
      toast('Пресет удалён');
      return;
    }
    const chip = e.target.closest('[data-custom-eq-id]');
    if (!chip) return;
    const p = (state?.customEqPresets || []).find(x => x.id === chip.dataset.customEqId);
    if (!p || !Array.isArray(p.bands) || p.bands.length !== 10) return;
    eqState.enabled = true;
    eqState.preset = 'custom';
    activeCustomEqId = p.id;
    eqState.bands = [...p.bands];
    applyEqToFilters(false);
    renderEqUi();
    control('eq', { enabled: true, preset: 'custom', bands: eqState.bands });
    toast(`🎚 Включена линия «${p.name}»`, 'ok');
  });

  function renderEqUi() {
    updateEqButtonLabel();
    renderCustomEqPresets();
    if ($('eqEnabledCheck')) $('eqEnabledCheck').checked = Boolean(eqState.enabled);
    document.querySelectorAll('[data-eq-preset]').forEach(b => {
      b.classList.toggle('active', b.dataset.eqPreset === eqState.preset);
    });
    const aiBox = $('eqAiBox');
    if (aiBox) {
      const isAi = eqState.enabled && eqState.preset === 'auto';
      aiBox.classList.toggle('idle', !isAi);
      $('eqAiSummary').textContent = isAi
        ? eqState.aiSummary
        : eqState.enabled
          ? `Выбран пресет: ${(EQ_PRESETS[eqState.preset]?.label || 'Своя настройка')}. Нажми «✨ Авто ИИ», чтобы эквалайзер сам подстраивался под каждую песню.`
          : 'Эквалайзер выключен — звук идёт без обработки.';
    }
    renderEqSlidersOnly();
  }

  $('eqEnabledCheck').addEventListener('change', () => {
    eqState.enabled = $('eqEnabledCheck').checked;
    applyEqToFilters(false);
    renderEqUi();
    control('eq', { enabled: eqState.enabled, preset: eqState.preset, bands: eqState.bands });
  });

  $('eqResetBtn').addEventListener('click', () => {
    eqState.enabled = true;
    eqState.preset = 'flat';
    activeCustomEqId = null;
    eqState.bands = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    applyEqToFilters(false);
    renderEqUi();
    control('eq', { enabled: true, preset: 'flat', bands: eqState.bands });
  });

  $('eqPresetsGrid').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-eq-preset]');
    if (!btn) return;
    const key = btn.dataset.eqPreset;
    eqState.enabled = true;
    eqState.preset = key;
    activeCustomEqId = null;
    if (key === 'auto') {
      const cur = state?.currentIndex >= 0 ? state.queue[state.currentIndex] : null;
      resetAiForTrack(cur);
    } else if (key !== 'custom' && EQ_PRESETS[key]) {
      eqState.bands = [...EQ_PRESETS[key].bands];
      applyEqToFilters(false);
    }
    renderEqUi();
    control('eq', { enabled: true, preset: key, bands: eqState.bands });
  });

  let eqSendTimer = null;
  $('eqSlidersGrid').addEventListener('input', (e) => {
    const sl = e.target.closest('[data-eq-band]');
    if (!sl) return;
    const idx = Number(sl.dataset.eqBand);
    eqState.enabled = true;
    eqState.preset = 'custom';
    activeCustomEqId = null;
    eqState.bands[idx] = Number(sl.value);
    applyEqToFilters(true);
    renderEqUi();
    if (eqSendTimer) clearTimeout(eqSendTimer);
    eqSendTimer = setTimeout(() => {
      control('eq', { enabled: true, preset: 'custom', bands: eqState.bands });
    }, 90);
  });

  // ---------- SoundCloud Account Login / Logout ----------
  function openLoginDrawer() {
    openDrawer('drawer-login');
  }

  async function openEmbeddedLoginWindow() {
    toast('Открываю окно входа SoundCloud...');
    try {
      const res = await fetch('/api/sc/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const data = await res.json();
      if (data.ok && data.user) {
        toast(`Добро пожаловать, ${data.user.username}! Загружаю твои треки и реки ☁️`, 'ok');
        if (activeDrawerId === 'drawer-login') closeDrawers();
      } else if (data.opened) {
        toast('Окно входа SoundCloud открыто — после входа оно закроется само', 'ok');
      } else if (data.canceled) {
        toast('Вход отменён');
      } else if (data.error) {
        toast(data.error, 'err');
      }
    } catch (err) {
      toast('Ошибка входа: ' + err.message, 'err');
    }
  }

  async function checkEmbeddedLoginWindow() {
    const btn = $('loginCheckWindowBtn');
    if (btn) btn.disabled = true;
    try {
      const res = await fetch('/api/sc/login/check', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (data.ok && data.user) {
        toast(`Добро пожаловать, ${data.user.username}! ☁️`, 'ok');
        if (activeDrawerId === 'drawer-login') closeDrawers();
      } else {
        toast(data.error || 'Вход ещё не завершён', 'err');
      }
    } catch (err) {
      toast('Ошибка проверки входа: ' + err.message, 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function submitBrowserTokenLogin() {
    const inp = $('loginTokenInput');
    const btn = $('loginTokenSubmitBtn');
    if (!inp) return;
    let tok = (inp.value || '').trim();
    tok = tok.replace(/^oauth_token\s*=\s*/i, '').replace(/^["']|["']$/g, '').trim();
    if (tok.length < 10) {
      toast('Вставь корректный oauth_token из Cookies soundcloud.com', 'err');
      inp.focus();
      return;
    }
    if (btn) btn.disabled = true;
    try {
      const res = await fetch('/api/sc/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ oauthToken: tok }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok && data.user) {
        inp.value = '';
        toast(`Добро пожаловать, ${data.user.username}! Загружаю твои треки и реки ☁️`, 'ok');
        if (activeDrawerId === 'drawer-login') closeDrawers();
      } else {
        toast(data.error || 'Токен недействителен — проверь, что скопировал oauth_token полностью', 'err');
      }
    } catch (err) {
      toast('Ошибка входа по токену: ' + err.message, 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  $('scLoginBtn').addEventListener('click', openLoginDrawer);
  $('heroLoginBtn').addEventListener('click', openLoginDrawer);
  $('loginOpenWindowBtn')?.addEventListener('click', openEmbeddedLoginWindow);
  $('loginCheckWindowBtn')?.addEventListener('click', checkEmbeddedLoginWindow);
  $('loginOpenBrowserBtn')?.addEventListener('click', () => {
    const url = 'https://soundcloud.com/signin';
    if (isTauriApp) {
      fetch('/api/open-external', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      }).catch(() => {});
    } else {
      window.open(url, '_blank', 'noopener');
    }
    toast('Открываю soundcloud.com в твоём браузере 🌐', 'ok');
  });
  $('loginTokenToggleBtn')?.addEventListener('click', () => {
    const inp = $('loginTokenInput');
    if (!inp) return;
    inp.type = inp.type === 'password' ? 'text' : 'password';
  });
  $('loginTokenSubmitBtn')?.addEventListener('click', submitBrowserTokenLogin);
  $('loginTokenInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submitBrowserTokenLogin();
    }
  });
  $('scLogoutBtn').addEventListener('click', async () => {
    if (!confirm('Выйти из аккаунта SoundCloud?')) return;
    await fetch('/api/sc/logout', { method: 'POST' });
    likesTracks = [];
    likedIds.clear();
    feedTracks = [];
    myPlaylists = [];
    currentPlaylist = { title: '', artist: '', artwork: null, tracks: [] };
    $('scUserAvatar').removeAttribute('src');
    updateLikesStatsUi();
    toast('Вышел из аккаунта SoundCloud');
    loadRecs();
  });

  function onAuthStateUpdated() {
    loadRecs();
    if (state?.scUser) {
      if (activeDrawerId === 'drawer-login') closeDrawers();
      if ($('loginTokenInput')) $('loginTokenInput').value = '';
      loadLikes(false);
      loadFeed();
    } else {
      $('likesList').innerHTML = '<div class="empty-state">Войди в SoundCloud, чтобы увидеть все твои любимые треки.</div>';
      $('feedList').innerHTML = '<div class="empty-state">Войди в SoundCloud, чтобы увидеть свою ленту подписок.</div>';
    }
  }

  // ---------- Load Recs ("Мои реки") ----------
  let lastRecShelves = [];
  let lastWaveTracks = [];
  let recsInFlight = false;
  let recsLoadedUserId = undefined;

  async function loadRecs(force = false) {
    const uid = state?.scUser?.id || null;
    if (!force && (recsInFlight || (recsLoadedUserId === uid && lastRecShelves.length))) return;
    recsInFlight = true;
    $('recsContainer').innerHTML = '<div class="empty-state">Загружаю рекомендации SoundCloud...</div>';
    try {
      const res = await fetch('/api/sc/recs');
      const data = await res.json();
      recsLoadedUserId = uid;
      if (Array.isArray(data.playedKeys)) playedSet = new Set(data.playedKeys);

      lastRecShelves = data.shelves || [];
      lastWaveTracks = data.waveTracks || [];
      const trending = data.trending || [];

      let html = '';

      // Personalized shelves (Mixed Selections)
      lastRecShelves.forEach((shelf, sIdx) => {
        html += `
          <div class="section-head">
            <div>
              <h3>${escHtml(shelf.title)}</h3>
              ${shelf.description ? `<div class="sub">${escHtml(shelf.description)}</div>` : ''}
            </div>
          </div>
          <div class="sc-cards-grid">
            ${shelf.items.map((item, iIdx) => `
              <div class="sc-card" data-open-shelf="${sIdx}" data-open-item="${iIdx}">
                <div class="sc-card-art">
                  ${item.artwork ? `<img src="${escHtml(String(item.artwork).replace('-t500x500.', '-t200x200.'))}" loading="lazy" decoding="async" />` : '☁️'}
                  <button class="sc-card-dl" data-dl-shelf="${sIdx}" data-dl-item="${iIdx}" title="Скачать весь микс офлайн">⬇</button>
                  <button class="sc-card-play" data-play-shelf="${sIdx}" data-play-item="${iIdx}" title="Включить микс">▶</button>
                </div>
                <div class="sc-card-title">${escHtml(item.title)}</div>
                <div class="sc-card-sub">${escHtml(item.subtitle || (item.trackCount ? item.trackCount + ' треков' : 'Микс'))}</div>
              </div>
            `).join('')}
          </div>
        `;
      });

      // Personalized Wave based on user's likes
      if (lastWaveTracks.length) {
        html += `
          <div class="section-head">
            <div>
              <h3>🌊 Волна по твоим любимым</h3>
              <div class="sub">Похожие треки, которых ещё нет в твоих лайках</div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button class="btn btn-sc btn-sm" id="playWaveShuffleBtn">🔀 Включить волну</button>
              <button class="btn btn-sm" id="waveDownloadAllBtn" title="Скачать всю волну офлайн">⬇ Скачать всё</button>
            </div>
          </div>
          <div id="waveTracksList" class="sc-track-list"></div>
        `;
      }

      // Fallback trending if not logged in & no shelves
      if (!lastRecShelves.length && !lastWaveTracks.length && trending.length) {
        lastWaveTracks = trending;
        html += `
          <div class="section-head">
            <div><h3>🔥 Популярное сейчас</h3><div class="sub">Войди в аккаунт выше, чтобы увидеть персональные реки</div></div>
            <button class="btn btn-sm" id="waveDownloadAllBtn" title="Скачать подборку офлайн">⬇ Скачать всё</button>
          </div>
          <div id="waveTracksList" class="sc-track-list"></div>
        `;
      }

      $('recsContainer').innerHTML = html || '<div class="empty-state">Нажми «Войти в SoundCloud» или используй поиск сверху!</div>';

      if (lastWaveTracks.length && $('waveTracksList')) {
        renderTrackRows($('waveTracksList'), lastWaveTracks, 'wave');
        wireTrackListClicks($('waveTracksList'), () => lastWaveTracks, 'Волна рекомендаций');
        $('playWaveShuffleBtn')?.addEventListener('click', () => playCollectionSmart(lastWaveTracks, 'Волна по любимым'));
        $('waveDownloadAllBtn')?.addEventListener('click', () => downloadTrackCollection(lastWaveTracks, 'Волна рекомендаций'));
      }
    } catch (err) {
      $('recsContainer').innerHTML = `<div class="empty-state">Не удалось загрузить рекомендации: ${escHtml(err.message)}</div>`;
    } finally {
      recsInFlight = false;
    }
  }

  $('recsContainer').addEventListener('click', async (e) => {
    const dlBtn = e.target.closest('[data-dl-shelf]');
    if (dlBtn) {
      e.stopPropagation();
      const item = lastRecShelves[Number(dlBtn.dataset.dlShelf)]?.items[Number(dlBtn.dataset.dlItem)];
      if (item) await openOrPlayMixItem(item, false, true);
      return;
    }
    const playBtn = e.target.closest('[data-play-shelf]');
    if (playBtn) {
      e.stopPropagation();
      const item = lastRecShelves[Number(playBtn.dataset.playShelf)]?.items[Number(playBtn.dataset.playItem)];
      if (item) await openOrPlayMixItem(item, true);
      return;
    }
    const card = e.target.closest('[data-open-shelf]');
    if (card) {
      const item = lastRecShelves[Number(card.dataset.openShelf)]?.items[Number(card.dataset.openItem)];
      if (item) await openOrPlayMixItem(item, false);
    }
  });

  async function openOrPlayMixItem(item, autoPlay, downloadAll = false) {
    toast(`Загружаю «${item.title}»...`);
    try {
      let tracks = item.tracks || [];
      if (tracks.length < (item.rawTrackIds?.length || 0) || !tracks.length) {
        const res = await fetch('/api/sc/playlist/tracks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: item.id, permalinkUrl: item.permalinkUrl, rawTrackIds: item.rawTrackIds }),
        });
        const data = await res.json();
        if (Array.isArray(data.tracks) && data.tracks.length) tracks = data.tracks;
      }
      if (!tracks.length) return toast('Треки в этом миксе не найдены', 'err');

      if (downloadAll) {
        await downloadTrackCollection(tracks, item.title);
      } else if (autoPlay) {
        await playCollectionSmart(tracks, item.title);
      } else {
        openPlaylistDetail({ title: item.title, artist: item.subtitle || 'SoundCloud', artwork: item.artwork, tracks });
      }
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  function openPlaylistDetail(pl) {
    currentPlaylist = pl;
    $('plTitle').textContent = pl.title;
    $('plSub').textContent = `${pl.artist || 'SoundCloud'} · ${pl.tracks.length} треков`;
    $('plArt').innerHTML = pl.artwork ? `<img src="${escHtml(pl.artwork)}" style="width:100%;height:100%;object-fit:cover;" />` : '📀';
    renderTrackRows($('plTracksList'), pl.tracks, 'playlist');
    showView('playlist');
  }
  wireTrackListClicks($('plTracksList'), () => currentPlaylist.tracks, 'Плейлист');
  $('plPlayAllBtn').addEventListener('click', async () => {
    if (!currentPlaylist.tracks.length) return;
    await fetch('/api/shuffle/play-collection', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tracks: currentPlaylist.tracks, startIndex: 0, title: currentPlaylist.title, smartShuffle: false, forceOrder: true }),
    });
  });
  $('plSmartShuffleBtn').addEventListener('click', () => playCollectionSmart(currentPlaylist.tracks, currentPlaylist.title));
  $('plDownloadAllBtn')?.addEventListener('click', () => downloadTrackCollection(currentPlaylist.tracks, currentPlaylist.title || 'Плейлист'));

  // ---------- Load Likes + Smart Shuffle ----------
  function updateLikesStatsUi() {
    if (!likesTracks.length) {
      $('likesStatsText').textContent = 'Нет загруженных лайков';
      $('likesMeterFill').style.width = '0%';
      $('homeShuffleHint').textContent = '';
      return;
    }
    let played = 0;
    for (const t of likesTracks) if (playedSet.has(trackKey(t))) played++;
    const total = likesTracks.length;
    const rem = total - played;
    likesStats = { total, played, remaining: rem };
    $('likesStatsText').textContent = `Новых (не прослушано): ${rem} из ${total}`;
    $('likesMeterFill').style.width = `${Math.round((played / total) * 100)}%`;
    $('homeShuffleHint').textContent = `В любимых: ${total} треков · Не прослушано: ${rem}`;
  }

  function renderFilteredLikes() {
    const q = $('likesFilterInput').value.trim().toLowerCase();
    const hidePlayed = $('hidePlayedCheck').checked;
    const filtered = likesTracks.filter(t => {
      if (hidePlayed && playedSet.has(trackKey(t))) return false;
      if (!q) return true;
      return (t.title || '').toLowerCase().includes(q) || (t.artist || '').toLowerCase().includes(q);
    });
    renderTrackRows($('likesList'), filtered, 'likes');
  }

  async function loadLikes(force = false, silent = false) {
    if (!state?.scUser) return;
    if (!silent) {
      $('likesList').innerHTML = '<div class="empty-state">Загружаю ВСЕ твои любимые треки из SoundCloud...</div>';
    }
    try {
      const res = await fetch(`/api/sc/likes${force ? '?refresh=1' : ''}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Ошибка загрузки лайков');
      likesTracks = data.tracks || [];
      likedIds = new Set(likesTracks.map(t => String(t.scId)));
      playedSet = new Set(data.playedKeys || []);
      updateLikesStatsUi();
      renderFilteredLikes();
      // Sync ALL hearts in DOM (both liked and newly unliked!) + queue
      document.querySelectorAll('[data-like-scid]').forEach(b => {
        b.classList.toggle('liked', likedIds.has(String(b.dataset.likeScid)));
      });
      if (state?.queue?.length) {
        for (const qt of state.queue) {
          if (qt.scId) qt.liked = likedIds.has(String(qt.scId));
        }
      }
      renderState();
      if (silent) toast('♥ Список любимых синхронизирован с SoundCloud', 'ok');
    } catch (err) {
      if (!silent) $('likesList').innerHTML = `<div class="empty-state">${escHtml(err.message)}</div>`;
    }
  }

  wireTrackListClicks(
    $('likesList'),
    () => {
      const q = $('likesFilterInput').value.trim().toLowerCase();
      const hidePlayed = $('hidePlayedCheck').checked;
      return likesTracks.filter(t => {
        if (hidePlayed && playedSet.has(trackKey(t))) return false;
        if (!q) return true;
        return (t.title || '').toLowerCase().includes(q) || (t.artist || '').toLowerCase().includes(q);
      });
    },
    'Мои любимые',
    (clickedTrack) => {
      // Even when filtering Likes by search box, keep the full Likes pool in queue!
      const hidePlayed = $('hidePlayedCheck').checked;
      const pool = hidePlayed ? likesTracks.filter(t => !playedSet.has(trackKey(t))) : likesTracks;
      const startIndex = Math.max(0, pool.findIndex(t => t.scId === clickedTrack.scId));
      return { tracks: pool, startIndex };
    }
  );

  $('likesFilterInput').addEventListener('input', renderFilteredLikes);
  $('hidePlayedCheck').addEventListener('change', renderFilteredLikes);
  $('refreshLikesBtn').addEventListener('click', () => loadLikes(true));

  async function startSmartShuffleLikes(includePlayed = false) {
    if (!state?.scUser) {
      toast('Сначала войди в аккаунт SoundCloud!', 'err');
      return triggerLogin();
    }
    toast(includePlayed
      ? 'Запускаю умную перемешку ВСЕХ любимых (без повторов)...'
      : 'Запускаю умную перемешку непрослушанных любимых...');
    try {
      const res = await fetch('/api/shuffle/play-likes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ includePlayed }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Ошибка перемешки');
      toast(
        includePlayed
          ? `Умная перемешка ВСЕХ любимых: ${data.queued} треков без повторов 🔀`
          : data.cycleReset
            ? `Новый круг! Перемешано всех любимых: ${data.queued} треков 🔀`
            : `Только новые: ${data.queued} непрослушанных из ${data.total} ✨`,
        'ok'
      );
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function playCollectionSmart(tracks, title, includePlayed = true) {
    if (!tracks?.length) return;
    try {
      const res = await fetch('/api/shuffle/play-collection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tracks, title, smartShuffle: true, includePlayed }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Ошибка');
      toast(`Умная перемешка «${title}»: ${data.queued} треков без повторов 🔀`, 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  let myWaveLoading = false;
  async function startMyWave() {
    if (!state?.scUser) {
      toast('Сначала войди в аккаунт SoundCloud!', 'err');
      return triggerLogin();
    }
    if (myWaveLoading) return;
    closeWavePopover(true);
    myWaveLoading = true;
    const btn = $('homeMyWaveBtn');
    const lbl = $('homeMyWaveLabel');
    if (btn) btn.disabled = true;
    if (lbl) lbl.textContent = '🌊 Собираю волну...';
    try {
      await pendingWavePrefSave;
      const res = await fetch('/api/sc/my-wave', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Не удалось собрать волну');

      // Live-update the bottom "🌊 Волна по твоим любимым" list with the brand-new wave tracks!
      if (Array.isArray(data.tracks) && data.tracks.length) {
        lastWaveTracks = data.tracks;
        const waveEl = $('waveTracksList');
        if (waveEl) {
          renderTrackRows(waveEl, lastWaveTracks, 'wave');
        }
      }

      const artists = (data.seedArtists || []).slice(0, 2).join(', ');
      toast(
        artists
          ? `🌊 Моя волна: ${data.queued} новых треков (в духе ${artists})`
          : `🌊 Моя волна: ${data.queued} свежих треков!`,
        'ok'
      );
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      myWaveLoading = false;
      if (btn) btn.disabled = false;
      if (lbl) lbl.textContent = '🌊 Моя волна';
    }
  }

  $('smartShuffleAllLikesBtn')?.addEventListener('click', () => startSmartShuffleLikes(true));
  $('homeShuffleAllLikesBtn')?.addEventListener('click', () => startSmartShuffleLikes(true));
  $('smartShuffleLikesBtn')?.addEventListener('click', () => startSmartShuffleLikes(false));
  $('homeMyWaveBtn')?.addEventListener('click', startMyWave);
  $('homeRefreshRecsBtn')?.addEventListener('click', () => loadRecs(true));

  // ---------- Mood-Aware Interactive AI DJ (Short 1-line Yes / No Questions) ----------
  let djSession = {
    active: false,
    mode: 'quiz', // 'quiz' | 'tune'
    step: 0,
    answers: { energy: null, hard: null, dark: null, russian: null, mix: null },
    currentEnergy: 0.55,
    currentDark: 0.50,
    currentRussian: null,
    tuneIdx: 0,
    quickSkips: 0,
    lastTunePromptTs: 0,
    activeTuneItem: null,
  };

  function closeDjCard() {
    djSession.active = false;
    $('djCard')?.classList.add('hidden');
  }

  function showDjQuizStep(step) {
    djSession.active = true;
    djSession.mode = 'quiz';
    djSession.step = step;
    const badge = $('djStepBadge');
    const qEl = $('djQuestion');
    if (badge) badge.textContent = `${step + 1}/4`;
    let text = '';
    if (step === 0) text = 'Хочется бодрее?';
    else if (step === 1) text = djSession.answers.energy ? 'Пожёстче (фонк / бас)?' : 'Ночной или грустный вайб?';
    else if (step === 2) text = 'Больше русских треков?';
    else text = 'Мешать с любимыми?';
    if (qEl) qEl.textContent = text;
    $('djCard')?.classList.remove('hidden');
  }

  async function launchDjFromAnswers() {
    closeDjCard();
    const a = djSession.answers;
    const isEnergy = Boolean(a.energy);
    const isHard = isEnergy ? Boolean(a.hard) : false;
    const isDark = !isEnergy ? Boolean(a.dark) : isHard;
    const targetEnergy = isEnergy ? (isHard ? 0.90 : 0.76) : (isDark ? 0.34 : 0.25);
    const targetDark = isDark ? 0.80 : (isEnergy ? 0.42 : 0.44);
    const waveMood = isEnergy ? (isHard ? 'energy' : 'all') : (isDark ? 'night' : 'chill');
    const waveMode = a.mix ? 'mix' : 'discovery';

    djSession.currentEnergy = targetEnergy;
    djSession.currentDark = targetDark;
    djSession.currentRussian = Boolean(a.russian);
    djSession.quickSkips = 0;

    const labelParts = [];
    if (isEnergy) labelParts.push(isHard ? 'жёсткий драйв' : 'бодрый вайб');
    else labelParts.push(isDark ? 'ночной вайб' : 'спокойный чилл');
    if (a.russian) labelParts.push('RU');

    toast(`🎧 ИИ-Диджей собирает сет: ${labelParts.join(' · ')}...`);
    try {
      const res = await fetch('/api/sc/my-wave', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          waveMode,
          waveMood,
          contextTitle: `🎧 ИИ-Диджей (${labelParts.join(' · ')})`,
          djProfile: {
            mood: waveMood,
            targetEnergy,
            targetDark,
            preferRussian: Boolean(a.russian),
            preferHard: isHard,
          },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || 'Не удалось запустить ИИ-Диджея');
      toast(`🎧 ИИ-Диджей готов: ${data.count} треков под настроение!`, 'ok');
    } catch (err) {
      toast(err.message || 'Ошибка ИИ-Диджея', 'err');
    }
  }

  function showLiveDjTunePrompt() {
    if (djSession.active) return;
    const now = Date.now();
    if (now - djSession.lastTunePromptTs < 120000) return;
    const ctxTitle = state?.queueContextTitle || '';
    if (!ctxTitle.startsWith('🌊 Моя волна') && !ctxTitle.startsWith('🎧 ИИ-Диджей')) return;

    const options = [
      djSession.currentEnergy < 0.62
        ? { q: 'Добавить драйва?', yes: { energyDelta: 0.25 }, no: { energyDelta: -0.15 }, okMsg: '⚡ Диджей добавил драйва!' }
        : { q: 'Сделать поспокойнее?', yes: { energyDelta: -0.25 }, no: { energyDelta: 0.12 }, okMsg: '🌙 Диджей сделал поспокойнее!' },
      state?.waveMode === 'discovery'
        ? { q: 'Подмешать твои любимые?', yes: { waveMode: 'mix' }, no: { waveMode: 'discovery' }, okMsg: '♥ Диджей подмешал любимые!' }
        : { q: 'Только новые треки?', yes: { waveMode: 'discovery' }, no: { waveMode: 'mix' }, okMsg: '✨ Диджей переключил на новые!' },
      { q: 'Больше русских треков?', yes: { preferRussian: true }, no: { preferRussian: false }, okMsg: '🇷🇺 Диджей добавил русских треков!' },
      { q: 'Помрачнее / ночной вайб?', yes: { darkDelta: 0.25 }, no: { darkDelta: -0.20 }, okMsg: '🌃 Диджей перешёл на ночной вайб!' },
    ];
    const item = options[djSession.tuneIdx % options.length];
    djSession.tuneIdx++;
    djSession.active = true;
    djSession.mode = 'tune';
    djSession.activeTuneItem = item;
    djSession.lastTunePromptTs = now;
    if ($('djStepBadge')) $('djStepBadge').textContent = 'Настрой';
    if ($('djQuestion')) $('djQuestion').textContent = item.q;
    $('djCard')?.classList.remove('hidden');
  }

  async function handleDjAnswer(isYes) {
    if (!djSession.active) return;
    if (djSession.mode === 'quiz') {
      if (djSession.step === 0) {
        djSession.answers.energy = isYes;
        showDjQuizStep(1);
      } else if (djSession.step === 1) {
        if (djSession.answers.energy) djSession.answers.hard = isYes;
        else djSession.answers.dark = isYes;
        showDjQuizStep(2);
      } else if (djSession.step === 2) {
        djSession.answers.russian = isYes;
        showDjQuizStep(3);
      } else {
        djSession.answers.mix = isYes;
        await launchDjFromAnswers();
      }
      return;
    }

    // Live tune mode
    const item = djSession.activeTuneItem;
    closeDjCard();
    if (!item) return;
    const patch = isYes ? item.yes : item.no;
    if (patch.energyDelta) djSession.currentEnergy = Math.max(0.1, Math.min(0.95, djSession.currentEnergy + patch.energyDelta));
    if (patch.darkDelta) djSession.currentDark = Math.max(0.1, Math.min(0.95, djSession.currentDark + patch.darkDelta));
    if (typeof patch.preferRussian === 'boolean') djSession.currentRussian = patch.preferRussian;
    try {
      await fetch('/api/sc/dj/tune', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      toast(isYes ? item.okMsg : '🎧 Понял, подстроил очередь!', 'ok');
    } catch {}
  }

  $('homeDjBtn')?.addEventListener('click', () => {
    djSession.answers = { energy: null, hard: null, dark: null, russian: null, mix: null };
    showDjQuizStep(0);
  });
  $('djYesBtn')?.addEventListener('click', () => handleDjAnswer(true));
  $('djNoBtn')?.addEventListener('click', () => handleDjAnswer(false));
  $('djCloseBtn')?.addEventListener('click', closeDjCard);

  $('resetHistoryBtn').addEventListener('click', async () => {
    await fetch('/api/shuffle/reset', { method: 'POST' });
    playedSet.clear();
    updateLikesStatsUi();
    renderFilteredLikes();
    toast('История прослушанных сброшена — все любимые снова в перемешке!', 'ok');
  });

  // ---------- Playlists ----------
  let myPlaylists = [];
  async function loadPlaylists() {
    $('playlistsGrid').innerHTML = '<div class="empty-state">Загружаю плейлисты...</div>';
    try {
      const res = await fetch('/api/sc/playlists');
      const data = await res.json();
      myPlaylists = data.playlists || [];
      if (!myPlaylists.length) {
        $('playlistsGrid').innerHTML = '<div class="empty-state">Плейлистов пока нет.</div>';
        return;
      }
      $('playlistsGrid').innerHTML = myPlaylists.map((pl, i) => `
        <div class="sc-card" data-open-pl="${i}">
          <div class="sc-card-art">
            ${pl.artwork ? `<img src="${escHtml(String(pl.artwork).replace('-t500x500.', '-t200x200.'))}" loading="lazy" decoding="async" />` : '📀'}
            <button class="sc-card-dl" data-dl-pl="${i}" title="Скачать весь плейлист офлайн">⬇</button>
            <button class="sc-card-play" data-play-pl="${i}">▶</button>
          </div>
          <div class="sc-card-title">${escHtml(pl.title)}</div>
          <div class="sc-card-sub">${escHtml(pl.artist)} · ${pl.trackCount} трек.</div>
        </div>
      `).join('');
    } catch (err) {
      $('playlistsGrid').innerHTML = `<div class="empty-state">${escHtml(err.message)}</div>`;
    }
  }

  $('playlistsGrid').addEventListener('click', async (e) => {
    const dlBtn = e.target.closest('[data-dl-pl]');
    if (dlBtn) {
      e.stopPropagation();
      const pl = myPlaylists[Number(dlBtn.dataset.dlPl)];
      if (pl) await openOrPlayMixItem(pl, false, true);
      return;
    }
    const playBtn = e.target.closest('[data-play-pl]');
    const card = e.target.closest('[data-open-pl]');
    const idx = Number((playBtn || card)?.dataset.playPl ?? card?.dataset.openPl);
    const pl = myPlaylists[idx];
    if (!pl) return;
    if (playBtn) e.stopPropagation();
    await openOrPlayMixItem(pl, Boolean(playBtn));
  });

  // ---------- Stream / Feed ----------
  async function loadFeed() {
    if (!state?.scUser) return;
    $('feedList').innerHTML = '<div class="empty-state">Загружаю ленту подписок...</div>';
    try {
      const res = await fetch('/api/sc/stream-feed');
      const data = await res.json();
      feedTracks = data.tracks || [];
      if (Array.isArray(data.playedKeys)) playedSet = new Set(data.playedKeys);
      renderTrackRows($('feedList'), feedTracks, 'feed');
    } catch (err) {
      $('feedList').innerHTML = `<div class="empty-state">${escHtml(err.message)}</div>`;
    }
  }
  wireTrackListClicks($('feedList'), () => feedTracks, 'Лента SoundCloud');
  $('feedRefreshBtn').addEventListener('click', loadFeed);
  $('feedShuffleBtn').addEventListener('click', () => playCollectionSmart(feedTracks, 'Лента подписок'));
  $('feedDownloadAllBtn')?.addEventListener('click', () => downloadTrackCollection(feedTracks, 'Лента подписок'));

  // ---------- Listening History (capped to save RAM) ----------
  let recentHistoryTracks = [];
  let recentHistoryMax = 80;
  let lastHistorySeenTrackKey = '';

  function renderRecentHistory() {
    const el = $('historyList');
    const sub = $('historySub');
    if (sub) {
      sub.textContent = recentHistoryTracks.length
        ? `Показано ${recentHistoryTracks.length} из ${recentHistoryMax} макс. — ограничено для экономии ОЗУ`
        : `Недавно игравшие треки (лимит до ${recentHistoryMax} треков для экономии ОЗУ)`;
    }
    if (!el) return;
    if (!recentHistoryTracks.length) {
      el.innerHTML = '<div class="empty-state">История пока пуста — включи любой трек, и он появится здесь.</div>';
      return;
    }
    renderTrackRows(el, recentHistoryTracks, 'history');
  }

  async function loadRecentHistory() {
    try {
      const res = await fetch('/api/history/recent');
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Не удалось загрузить историю');
      recentHistoryMax = Number(data.maxItems) || 80;
      const entries = Array.isArray(data.entries) ? data.entries : [];
      recentHistoryTracks = entries.map(e => e.track).filter(Boolean);
      renderRecentHistory();
    } catch (err) {
      if ($('historyList')) {
        $('historyList').innerHTML = `<div class="empty-state">${escHtml(err.message)}</div>`;
      }
    }
  }

  wireTrackListClicks($('historyList'), () => recentHistoryTracks, 'История прослушивания');
  $('historyShuffleBtn')?.addEventListener('click', () => {
    if (!recentHistoryTracks.length) return toast('История пока пуста', 'err');
    playCollectionSmart(recentHistoryTracks, 'История прослушивания');
  });
  $('historyPlayAllBtn')?.addEventListener('click', async () => {
    if (!recentHistoryTracks.length) return toast('История пока пуста', 'err');
    await fetch('/api/shuffle/play-collection', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tracks: recentHistoryTracks,
        startIndex: 0,
        title: 'История прослушивания',
        smartShuffle: false,
        forceOrder: true,
      }),
    });
  });
  $('historyClearBtn')?.addEventListener('click', async () => {
    if (!recentHistoryTracks.length) return;
    await fetch('/api/history/clear', { method: 'POST' });
    recentHistoryTracks = [];
    renderRecentHistory();
    toast('🕒 История прослушивания очищена', 'ok');
  });

  // ---------- Search & SoundCloud URL ----------
  async function runSearch(raw) {
    const q = (raw ?? $('scSearchInput').value).trim();
    if (!q) return;
    markUnlocked();

    if (/^https?:\/\//i.test(q) && !/soundcloud\.com|on\.soundcloud\.com|soundcloud\.app\.goo\.gl/i.test(q)) {
      toast('Это не ссылка SoundCloud — вставь ссылку вида soundcloud.com или on.soundcloud.com', 'err');
      return;
    }

    if (/soundcloud\.com|on\.soundcloud\.com/i.test(q)) {
      toast('Открываю ссылку SoundCloud...');
      try {
        const res = await fetch('/api/sc/resolve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: q, playNow: true }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Ошибка ссылки');
        toast(`Включено: ${data.title} (${data.count} трек.)`, 'ok');
        $('scSearchInput').value = '';
      } catch (err) {
        toast(err.message, 'err');
      }
      return;
    }

    showView('search');
    $('searchHeading').textContent = `Поиск: «${q}»`;
    $('searchResultsList').innerHTML = '<div class="empty-state">Ищу в SoundCloud...</div>';
    try {
      const res = await fetch(`/api/sc/search?q=${encodeURIComponent(q)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Ошибка поиска');
      searchTracks = data.tracks || [];
      $('searchSub').textContent = `Найдено треков: ${searchTracks.length}`;
      renderTrackRows($('searchResultsList'), searchTracks, 'search');
    } catch (err) {
      $('searchResultsList').innerHTML = `<div class="empty-state">${escHtml(err.message)}</div>`;
    }
  }

  $('scSearchBtn').addEventListener('click', () => runSearch());
  $('scSearchInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') runSearch(); });
  $('scChips').addEventListener('click', (e) => {
    const c = e.target.closest('.chip');
    if (!c) return;
    $('scSearchInput').value = c.dataset.q;
    runSearch(c.dataset.q);
  });
  wireTrackListClicks($('searchResultsList'), () => searchTracks, 'Поиск SoundCloud');
  $('searchShuffleBtn').addEventListener('click', () => playCollectionSmart(searchTracks, 'Поиск SoundCloud'));
  $('searchDownloadAllBtn')?.addEventListener('click', () => downloadTrackCollection(searchTracks, 'Результаты поиска'));

  // ---------- Offline Mode (Download & Play Without Internet) ----------
  function syncOfflineButtonsInDom() {
    document.querySelectorAll('[data-dl-scid]').forEach(btn => {
      const sid = btn.dataset.dlScid;
      const isSaved = offlineIds.has(sid);
      const isBusy = downloadingIds.has(sid);
      btn.classList.toggle('offline-saved', isSaved);
      btn.classList.toggle('offline-busy', isBusy && !isSaved);
      btn.textContent = isBusy ? '⏳' : isSaved ? '✓' : '⬇';
      btn.title = isSaved
        ? 'Сохранено офлайн (нажми чтобы удалить)'
        : 'Скачать офлайн (без интернета)';
    });
    const tabCnt = $('offlineTabCount');
    if (tabCnt) tabCnt.textContent = offlineIds.size ? `(${offlineIds.size})` : '';
    const statsEl = $('offlineStatsText');
    if (statsEl) {
      const mb = (offlineTotalBytes / (1024 * 1024)).toFixed(1);
      statsEl.textContent = offlineTracks.length
        ? `Скачано треков: ${offlineTracks.length} · ${mb} МБ · работают полностью без интернета и VPN`
        : 'Скачано треков: 0 · 0 МБ — нажми «⬇» на любом треке или скачай все любимые сразу.';
    }
  }

  async function loadOfflineList() {
    try {
      const res = await fetch('/api/offline/list');
      const data = await res.json();
      offlineTracks = data.tracks || [];
      offlineIds = new Set((data.ids || []).map(String));
      offlineTotalBytes = Number(data.totalBytes) || 0;
      syncOfflineButtonsInDom();
      const el = $('offlineList');
      if (el) {
        if (!offlineTracks.length) {
          el.innerHTML = '<div class="empty-state">Пока нет скачанных офлайн-треков. Нажми «⬇» рядом с любым треком или кнопку «⬇ Скачать любимые» выше!</div>';
        } else {
          renderTrackRows(el, offlineTracks, 'offline');
        }
      }
    } catch {}
  }

  let offlineReloadTimer = null;
  function scheduleOfflineListReload() {
    if (offlineReloadTimer) clearTimeout(offlineReloadTimer);
    offlineReloadTimer = setTimeout(() => {
      offlineReloadTimer = null;
      loadOfflineList();
    }, 350);
  }

  async function downloadSingleOffline(track, silent = false) {
    const sid = String(track.scId);
    downloadingIds.add(sid);
    syncOfflineButtonsInDom();
    if (!silent) toast(`⬇ Скачиваю офлайн: ${track.title}...`);
    try {
      const res = await fetch('/api/offline/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ track }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Ошибка скачивания');
      offlineIds.add(sid);
      downloadingIds.delete(sid);
      if (Number.isFinite(data.totalBytes)) offlineTotalBytes = data.totalBytes;
      syncOfflineButtonsInDom();
      if (!silent) {
        scheduleOfflineListReload();
        toast(`✓ Сохранено офлайн: ${track.title}`, 'ok');
      }
      return { ok: true };
    } catch (err) {
      downloadingIds.delete(sid);
      syncOfflineButtonsInDom();
      if (!silent) toast(`Не удалось скачать «${track.title}»: ${err.message}`, 'err');
      return { ok: false, error: err.message };
    }
  }

  async function removeOfflineTrack(scId, title = '') {
    try {
      const res = await fetch(`/api/offline/${encodeURIComponent(scId)}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Не удалось удалить');
      offlineIds.delete(String(scId));
      await loadOfflineList();
      toast(`Удалено из офлайн: ${title || scId}`, 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  wireTrackListClicks($('offlineList'), () => offlineTracks, 'Офлайн-треки');

  $('offlinePlayAllBtn')?.addEventListener('click', async () => {
    if (!offlineTracks.length) return toast('Сначала скачай хотя бы 1 трек', 'err');
    await fetch('/api/shuffle/play-collection', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tracks: offlineTracks, startIndex: 0, title: 'Офлайн-треки', smartShuffle: false, forceOrder: true }),
    });
  });

  $('offlineShuffleBtn')?.addEventListener('click', () => {
    if (!offlineTracks.length) return toast('Сначала скачай хотя бы 1 трек', 'err');
    playCollectionSmart(offlineTracks, 'Офлайн-треки');
  });

  function setBatchStatusText(txt) {
    if ($('offlineBatchStatus')) $('offlineBatchStatus').textContent = txt;
    if ($('globalOfflineStatus')) $('globalOfflineStatus').textContent = txt;
  }

  function setBatchBarsVisible(vis) {
    $('offlineBatchBar')?.classList.toggle('hidden', !vis);
    $('globalOfflineBar')?.classList.toggle('hidden', !vis);
  }

  function cancelBatchDownload() {
    if (!batchOfflineRunning) return;
    batchOfflineCancel = true;
    setBatchStatusText('Останавливаю после текущего трека...');
  }

  $('cancelBatchOfflineBtn')?.addEventListener('click', cancelBatchDownload);
  $('globalCancelOfflineBtn')?.addEventListener('click', cancelBatchDownload);

  async function downloadTrackCollection(tracks, label = 'Подборка') {
    if (batchOfflineRunning) {
      toast('Уже идёт скачивание треков — дождись завершения или нажми «Остановить»', 'err');
      return;
    }
    const scOnly = (tracks || []).filter(t => t && t.source === 'soundcloud' && t.scId);
    if (!scOnly.length) {
      toast('Нет SoundCloud-треков для скачивания в этой подборке', 'err');
      return;
    }
    const pending = scOnly.filter(t => !offlineIds.has(String(t.scId)));
    if (!pending.length) {
      toast(`Все треки из «${label}» уже сохранены офлайн! ✓`, 'ok');
      return;
    }

    batchOfflineRunning = true;
    batchOfflineCancel = false;
    setBatchBarsVisible(true);

    let okCnt = 0;
    let skipCnt = 0;
    for (let i = 0; i < pending.length; i++) {
      if (batchOfflineCancel) break;
      const t = pending[i];
      setBatchStatusText(`⬇ «${label}» · ${i + 1} / ${pending.length}: ${t.title} (готово: ${okCnt}, пропущено DRM: ${skipCnt})`);
      const r = await downloadSingleOffline(t, true);
      if (r.ok) okCnt++;
      else skipCnt++;
    }

    batchOfflineRunning = false;
    setBatchBarsVisible(false);
    await loadOfflineList();
    toast(batchOfflineCancel
      ? `Скачивание «${label}» остановлено: сохранено ${okCnt} трек.`
      : `«${label}» скачано офлайн! Сохранено: ${okCnt}${skipCnt ? `, пропущено DRM/недоступных: ${skipCnt}` : ''}`, 'ok');
  }

  async function triggerDownloadAllLikes() {
    if (!state?.scUser) return toast('Сначала войди в аккаунт SoundCloud', 'err');
    if (!likesTracks.length) await loadLikes(false);
    await downloadTrackCollection(likesTracks, 'Мои любимые');
  }

  $('downloadAllLikesBtn')?.addEventListener('click', triggerDownloadAllLikes);
  $('likesDownloadAllBtn')?.addEventListener('click', triggerDownloadAllLikes);

  // ---------- Local / Phone Files ----------
  async function loadLocalFiles() {
    try {
      const res = await fetch('/api/library');
      const data = await res.json();
      localTracks = data.tracks || [];
      renderTrackRows($('localFilesList'), localTracks, 'local');
    } catch {}
  }
  wireTrackListClicks($('localFilesList'), () => localTracks, 'Файлы с телефона');

  async function uploadFiles(files) {
    if (!files?.length) return;
    const fd = new FormData();
    for (const f of files) fd.append('files', f);
    fd.append('playNow', 'true');
    toast(`Загружаю файлов: ${files.length}...`);
    try {
      const res = await fetch('/api/upload', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Ошибка загрузки');
      toast(`Загружено и включено (${data.count})`, 'ok');
      loadLocalFiles();
    } catch (err) {
      toast(err.message, 'err');
    }
  }
  $('dropzone').addEventListener('click', () => $('fileInput').click());
  $('fileInput').addEventListener('change', () => { uploadFiles($('fileInput').files); $('fileInput').value = ''; });
  $('dropzone').addEventListener('dragover', (e) => { e.preventDefault(); $('dropzone').classList.add('drag'); });
  $('dropzone').addEventListener('dragleave', () => $('dropzone').classList.remove('drag'));
  $('dropzone').addEventListener('drop', (e) => { e.preventDefault(); $('dropzone').classList.remove('drag'); uploadFiles(e.dataTransfer.files); });

  // ---------- Bottom Player Bar Controls ----------
  $('playPauseBtn').addEventListener('click', () => { consecutiveSkipCount = 0; control('toggle'); });
  $('prevBtn').addEventListener('click', () => { consecutiveSkipCount = 0; control('prev'); });
  $('nextBtn').addEventListener('click', () => {
    consecutiveSkipCount = 0;
    const ctxTitle = state?.queueContextTitle || '';
    const isWaveOrDj = ctxTitle.startsWith('🌊 Моя волна') || ctxTitle.startsWith('🎧 ИИ-Диджей');
    if (isWaveOrDj && (audioEl.currentTime || 0) < 18) {
      djSession.quickSkips++;
      if (djSession.quickSkips >= 2) {
        djSession.quickSkips = 0;
        setTimeout(showLiveDjTunePrompt, 400);
      }
    } else {
      djSession.quickSkips = 0;
    }
    control('next');
  });
  $('shuffleBtn').addEventListener('click', () => control('shuffle'));
  $('repeatBtn').addEventListener('click', () => control('repeat'));
  $('muteBtn').addEventListener('click', () => control('mute'));
  let volSendTimer = null;
  $('volBar').addEventListener('input', () => {
    const v = Number($('volBar').value);
    if (state) { state.volume = v; state.muted = false; applyVolume(); }
    if (volSendTimer) clearTimeout(volSendTimer);
    volSendTimer = setTimeout(() => control('volume', { volume: v }), 75);
  });

  $('seekBar').addEventListener('input', () => {
    isSeeking = true;
    $('curTime').textContent = fmtTime(Number($('seekBar').value));
  });
  $('seekBar').addEventListener('change', () => {
    isSeeking = false;
    control('seek', { position: Number($('seekBar').value) });
  });

  $('nowLikeBtn').addEventListener('click', async () => {
    const cur = state?.currentIndex >= 0 ? state.queue[state.currentIndex] : null;
    if (!cur || cur.source !== 'soundcloud') return;
    const currentlyLiked = Boolean(cur.liked || likedIds.has(String(cur.scId)));
    const nextLiked = !currentlyLiked;
    try {
      const res = await fetch('/api/sc/like', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          trackId: cur.scId,
          liked: nextLiked,
          permalinkUrl: cur.permalinkUrl || '',
          title: cur.title || '',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.needsOAuth) {
          openOAuthSettings();
          toast(data.error || 'Подключи Официальный API SoundCloud в Настройках ♥', 'err');
          return;
        }
        throw new Error(data.error || 'Ошибка лайка');
      }
      if (data.openedWindow) {
        toast('Открыл трек на SoundCloud — нажми ♥ там и закрой окно, лайк обновится сам!', 'ok');
        return;
      }
      syncLikedHeartsInDom(cur.scId, nextLiked);
      toast(nextLiked ? '♥ Добавлено в любимые!' : 'Убрано из любимых', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  $('queueList').addEventListener('click', (e) => {
    const p = e.target.closest('[data-q-play]');
    if (p) { consecutiveSkipCount = 0; return control('playIndex', { index: Number(p.dataset.qPlay) }); }
    const r = e.target.closest('[data-q-rm]');
    if (r) return control('removeTrack', { index: Number(r.dataset.qRm) });
  });
  $('clearQueueBtn').addEventListener('click', () => control('clearQueue'));

  // Keyboard shortcuts: Space (play/pause), Escape (close drawers), Left/Right (±5s seek)
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape') {
      closeDrawers();
      closeProfileMenu();
      closeTrackContextMenu();
      return;
    }
    const activeTag = document.activeElement?.tagName;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(activeTag)) return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (activeTag === 'BUTTON') document.activeElement.blur();
      control('toggle');
    } else if (e.code === 'ArrowRight') {
      e.preventDefault();
      if (activeTag === 'BUTTON') document.activeElement.blur();
      const curPos = Number($('seekBar').value) || 0;
      const maxDur = Number($('seekBar').max) || 0;
      if (maxDur > 0) control('seek', { position: Math.min(maxDur, curPos + 5) });
    } else if (e.code === 'ArrowLeft') {
      e.preventDefault();
      if (activeTag === 'BUTTON') document.activeElement.blur();
      const curPos = Number($('seekBar').value) || 0;
      control('seek', { position: Math.max(0, curPos - 5) });
    }
  });
  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
      e.preventDefault();
    }
  });

  // Mouse side buttons (Back = button 3 -> Prev track, Forward = button 4 -> Next track)
  function handleMouseNav(e) {
    if (e.button === 3) {
      e.preventDefault();
      e.stopPropagation();
      consecutiveSkipCount = 0;
      control('prev', { fromMediaKey: true });
    } else if (e.button === 4) {
      e.preventDefault();
      e.stopPropagation();
      consecutiveSkipCount = 0;
      control('next', { fromMediaKey: true });
    }
  }
  window.addEventListener('mousedown', (e) => {
    if (e.button === 3 || e.button === 4) e.preventDefault();
  }, true);
  window.addEventListener('mouseup', handleMouseNav, true);
  window.addEventListener('auxclick', (e) => {
    if (e.button === 3 || e.button === 4) e.preventDefault();
  }, true);
  try {
    history.pushState({ sb: 1 }, '', location.href);
    window.addEventListener('popstate', () => {
      history.pushState({ sb: 1 }, '', location.href);
      consecutiveSkipCount = 0;
      control('prev', { fromMediaKey: true });
    });
  } catch {}

  // Windows SMTC / MediaSession (media overlay + hardware media keys)
  let lastMsKey = '';
  function updateMediaSession(track, isPlaying) {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
      const key = track ? `${track.uid}:${track.title}` : 'none';
      if (key !== lastMsKey) {
        lastMsKey = key;
        if (track) {
          navigator.mediaSession.metadata = new MediaMetadata({
            title: track.title || 'SoundBridge',
            artist: track.artist || 'SoundCloud',
            album: 'SoundBridge',
            artwork: track.artwork ? [{ src: track.artwork, sizes: '500x500', type: 'image/jpeg' }] : [],
          });
        } else {
          navigator.mediaSession.metadata = null;
        }
      }
    } catch {}
  }

  if ('mediaSession' in navigator) {
    try {
      navigator.mediaSession.setActionHandler('play', () => control('play', { fromMediaKey: true }));
      navigator.mediaSession.setActionHandler('pause', () => control('pause', { fromMediaKey: true }));
      navigator.mediaSession.setActionHandler('nexttrack', () => control('next', { fromMediaKey: true }));
      navigator.mediaSession.setActionHandler('previoustrack', () => control('prev', { fromMediaKey: true }));
      navigator.mediaSession.setActionHandler('seekto', (details) => {
        if (Number.isFinite(details?.seekTime)) control('seek', { position: details.seekTime });
      });
    } catch {}
  }

  // ---------- Network QR ----------
  let qrMode = 'mobile';
  async function loadServerInfo() {
    try {
      const res = await fetch('/api/info');
      const data = await res.json();
      networks = data.networks || [];
      renderNetworkQr();
    } catch {}
  }
  function renderNetworkQr() {
    if (!networks.length) return;
    $('netTabs').innerHTML = networks.map((n, i) => `
      <button class="net-tab ${i === selectedNetIdx ? 'active' : ''}" data-net="${i}">${escHtml(n.label)}</button>
    `).join('');
    const cur = networks[selectedNetIdx] || networks[0];
    const isMob = qrMode === 'mobile';
    const imgSrc = (isMob && cur.mobileQrDataUrl) ? cur.mobileQrDataUrl : cur.qrDataUrl;
    const urlTxt = (isMob && cur.mobileUrl) ? cur.mobileUrl : cur.remoteUrl;
    $('qrWrap').innerHTML = `<img src="${imgSrc}" alt="QR" />`;
    $('qrUrl').textContent = urlTxt;
    if ($('qrModeHint')) {
      $('qrModeHint').textContent = isMob
        ? 'Звук играет прямо в наушниках телефона (iPhone / Android). В Safari нажми «Поделиться → На экран Домой», в Chrome — «Установить приложение». Для музыки вне дома включи бесплатный Tailscale.'
        : 'Управляй SoundBridge на ПК с телефона, запускай умную перемешку и отправляй MP3/FLAC с телефона в наушники ПК.';
    }
    document.querySelectorAll('#qrModeTabs [data-qrmode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.qrmode === qrMode);
    });
  }
  if ($('qrModeTabs')) {
    $('qrModeTabs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-qrmode]');
      if (!b) return;
      qrMode = b.dataset.qrmode || 'mobile';
      renderNetworkQr();
    });
  }
  $('netTabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-net]');
    if (!b) return;
    selectedNetIdx = Number(b.dataset.net);
    renderNetworkQr();
  });
  $('qrUrl').addEventListener('click', () => {
    navigator.clipboard?.writeText($('qrUrl').textContent).then(() => toast('Ссылка скопирована!', 'ok')).catch(() => {});
  });

  // ---------- Bluetooth A2DP Receiver ----------
  function renderBtState(bt) {
    if (!bt) return;
    const conn = bt.status === 'connected';
    const loading = bt.status === 'connecting';

    $('openBtBtn').classList.toggle('bt-active', conn);
    $('btCard').classList.toggle('connected', conn);
    $('btActiveBanner').classList.toggle('hidden', !conn);

    if (conn) {
      $('btTopDot').className = 'dot blue';
      $('btTopText').textContent = `Bluetooth: ${bt.deviceName || 'Телефон'}`;
      $('btActiveDevice').textContent = `Устройство: ${bt.deviceName || 'Телефон'}`;
      if ($('btMenuBadge')) { $('btMenuBadge').textContent = 'ВКЛ'; $('btMenuBadge').className = 'pm-badge bt-on'; }
    } else if (loading) {
      $('btTopDot').className = 'dot orange';
      $('btTopText').textContent = 'Bluetooth...';
      if ($('btMenuBadge')) { $('btMenuBadge').textContent = '...'; $('btMenuBadge').className = 'pm-badge'; }
    } else {
      $('btTopDot').className = 'dot';
      $('btTopText').textContent = 'Bluetooth';
      if ($('btMenuBadge')) { $('btMenuBadge').textContent = 'Выкл'; $('btMenuBadge').className = 'pm-badge'; }
    }

    if (bt.error) {
      $('btErrorBox').textContent = bt.error;
      $('btErrorBox').classList.remove('hidden');
    } else {
      $('btErrorBox').classList.add('hidden');
    }
    renderBtDevices();
  }

  function renderBtDevices() {
    const el = $('btDevicesList');
    if (!btDevices.length) {
      el.innerHTML = '<div style="font-size:12.5px;color:var(--text-dim);">Сопряжённые телефоны не найдены. Подключи телефон в Параметрах Windows → Bluetooth и нажми ↻.</div>';
      return;
    }
    const curId = state?.bluetooth?.deviceId;
    const status = state?.bluetooth?.status;
    el.innerHTML = btDevices.map((d, i) => {
      const isThis = curId === d.id && status === 'connected';
      const isLoad = curId === d.id && status === 'connecting';
      return `
        <div class="bt-device-row">
          <div style="font-weight:700;font-size:13.5px;">📱 ${escHtml(d.name)}</div>
          ${isThis
            ? '<span style="color:#86efac;font-size:12px;font-weight:700;">Активно</span>'
            : `<button class="btn btn-sm btn-bt" data-bt-idx="${i}" ${isLoad ? 'disabled' : ''}>${isLoad ? 'Подключение...' : 'Слушать'}</button>`}
        </div>
      `;
    }).join('');
  }

  async function loadBtDevices() {
    try {
      const res = await fetch('/api/bt/devices');
      const data = await res.json();
      btDevices = data.devices || [];
      if (data.state) renderBtState(data.state);
      else renderBtDevices();
    } catch {}
  }

  $('btRefreshBtn').addEventListener('click', loadBtDevices);
  $('btDevicesList').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-bt-idx]');
    if (!btn) return;
    const dev = btDevices[Number(btn.dataset.btIdx)];
    if (!dev) return;
    if (state?.isPlaying) control('pause');
    btn.disabled = true;
    btn.textContent = 'Подключение...';
    $('btErrorBox').classList.add('hidden');
    try {
      const res = await fetch('/api/bt/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: dev.id, name: dev.name }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Не удалось подключиться');
      toast(`Bluetooth подключён! Включай музыку на ${dev.name} 🎧`, 'ok');
    } catch (err) {
      toast(err.message, 'err');
      loadBtDevices();
    }
  });
  $('btDisconnectBtn').addEventListener('click', async () => {
    await fetch('/api/bt/disconnect', { method: 'POST' });
    toast('Bluetooth отключён');
  });

  // Boot (lazy: Bluetooth PowerShell worker & QR network info load ONLY when user opens those panels!)
  (async function init() {
    try {
      const hist = await (await fetch('/api/shuffle/history')).json();
      playedSet = new Set(hist.playedKeys || []);
    } catch {}
    await loadOfflineList();
    const meRes = await (await fetch('/api/sc/me')).json().catch(() => ({}));
    if (meRes?.user) {
      if (!state) {
        const stRes = await (await fetch('/api/state')).json().catch(() => null);
        if (stRes) state = stRes;
      }
      if (state) {
        state.scUser = meRes.user;
        renderState();
      }
      loadLikes(false);
    }
    loadRecs();
  })();
})();
