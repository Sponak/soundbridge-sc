(() => {
  const $ = (id) => document.getElementById(id);
  const vizCanvas = $('wViz');
  const vizCtx = vizCanvas ? vizCanvas.getContext('2d') : null;

  let ws = null;
  let state = null;
  let likedIds = new Set();
  let volTimer = null;
  let isSeeking = false;
  let accentHex = '#ff5500';
  let lastHitRegionsSig = '';

  function reportHitRegions(force = false) {
    const selectors = [
      '#wTrackOpen',
      '#wDragBtn',
      '#wLikeBtn',
      '#wCloseBtn',
      '.w-scrub-wrap',
      '#wPrev',
      '#wPlay',
      '#wNext',
      '#wMute',
      '#wVol',
    ];
    const regions = [];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      regions.push({
        x: Math.round(r.left * 10) / 10,
        y: Math.round(r.top * 10) / 10,
        w: Math.round(r.width * 10) / 10,
        h: Math.round(r.height * 10) / 10,
      });
    }
    const sig = JSON.stringify(regions);
    if (!force && sig === lastHitRegionsSig) return;
    lastHitRegionsSig = sig;
    fetch('/api/widget/hit-regions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ regions }),
    }).catch(() => {});
  }

  function escHtml(s) {
    return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function fmtTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    const s = Math.floor(sec);
    return `${Math.floor(s / 60)}:${(s % 60) < 10 ? '0' : ''}${s % 60}`;
  }

  function applyAccentColor(hex) {
    const clean = String(hex || '').trim().toLowerCase();
    if (!/^#[0-9a-f]{6}$/.test(clean)) return;
    accentHex = clean;
    const r = parseInt(clean.slice(1, 3), 16);
    const g = parseInt(clean.slice(3, 5), 16);
    const b = parseInt(clean.slice(5, 7), 16);
    const toH = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
    const hover = '#' + toH(r + (255 - r) * 0.16) + toH(g + (255 - g) * 0.16) + toH(b + (255 - b) * 0.16);
    const light = '#' + toH(r + (255 - r) * 0.42) + toH(g + (255 - g) * 0.42) + toH(b + (255 - b) * 0.42);
    const root = document.documentElement.style;
    root.setProperty('--sc', clean);
    root.setProperty('--sc-rgb', `${r}, ${g}, ${b}`);
    root.setProperty('--sc-hover', hover);
    root.setProperty('--sc-light', light);
    root.setProperty('--sc-soft', `rgba(${r}, ${g}, ${b}, 0.18)`);
    root.setProperty('--sc-glow', `rgba(${r}, ${g}, ${b}, 0.45)`);
  }

  function drawVizBars(bars) {
    if (!vizCtx || !vizCanvas) return;
    const w = vizCanvas.width;
    const h = vizCanvas.height;
    vizCtx.clearRect(0, 0, w, h);
    if (!Array.isArray(bars) || !bars.length) return;
    const gap = 3;
    const bw = (w - gap * (bars.length - 1)) / bars.length;
    vizCtx.fillStyle = accentHex;
    for (let i = 0; i < bars.length; i++) {
      const val = Math.max(0, Math.min(20, Number(bars[i]) || 0));
      const bh = Math.max(2, (val / 20) * h);
      vizCtx.fillRect(i * (bw + gap), h - bh, bw, bh);
    }
  }

  function sendWs(obj) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
  }
  function control(action, extra = {}) {
    sendWs({ type: 'control', action, ...extra });
  }

  async function refreshLikedSet(force = false) {
    try {
      const r = await fetch(`/api/sc/likes${force ? '?refresh=1' : ''}`);
      if (r.ok) {
        const d = await r.json();
        likedIds = new Set((d.tracks || []).map(t => String(t.scId)));
        if (state?.queue?.length) {
          for (const qt of state.queue) {
            if (qt.scId) qt.liked = likedIds.has(String(qt.scId));
          }
        }
        render();
      }
    } catch {}
  }

  function connectWs() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${proto}//${location.host}/ws`);
    ws.onopen = () => sendWs({ type: 'register', role: 'widget' });
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === 'state') {
        state = msg.state;
        if (state.accentColor) applyAccentColor(state.accentColor);
        if (window.SBi18n && state.language) window.SBi18n.applyLanguage(state.language);
        if (Number.isFinite(Number(state.widgetOpacity))) {
          const op = Math.max(40, Math.min(100, Number(state.widgetOpacity))) / 100;
          document.documentElement.style.setProperty('--w-opacity', String(op));
        }
        const ctOn = state.widgetClickThrough !== false;
        document.querySelector('.widget-card')?.classList.toggle('click-through', ctOn);
        if (msg.event?.kind === 'like_changed' && msg.event.trackId) {
          const idStr = String(msg.event.trackId);
          if (msg.event.liked) likedIds.add(idStr);
          else likedIds.delete(idStr);
        }
        if (msg.event?.kind === 'likes_refresh') {
          if (state.scUser) refreshLikedSet(true);
        }
        if (msg.event?.kind === 'auth') {
          if (state.scUser) refreshLikedSet();
          else likedIds.clear();
        }
        if (msg.event?.kind === 'theme_changed' && msg.event.accentColor) {
          applyAccentColor(msg.event.accentColor);
        }
        render();
      } else if (msg.type === 'meta' && state) {
        state.volume = msg.volume;
        state.muted = msg.muted;
        renderVolume();
      } else if (msg.type === 'progress' && state) {
        state.position = msg.position;
        state.duration = msg.duration;
        state.isPlaying = msg.isPlaying;
        renderProgress();
      } else if (msg.type === 'viz') {
        drawVizBars(state?.isPlaying ? msg.bars : []);
      }
    };
    ws.onclose = () => setTimeout(connectWs, 1200);
  }
  connectWs();
  refreshLikedSet();

  function renderVolume() {
    if (!state) return;
    $('wVol').value = state.volume;
    $('wVolVal').textContent = `${state.volume}%`;
    $('wMute').textContent = state.muted || state.volume === 0 ? '🔇' : state.volume < 45 ? '🔉' : '🔊';
  }

  function renderProgress() {
    if (!state || isSeeking) return;
    const cur = state.currentIndex >= 0 ? state.queue[state.currentIndex] : null;
    const dur = Number(state.duration) > 0
      ? Number(state.duration)
      : ((cur?.durationMs || 0) / 1000);
    const pos = Math.max(0, Number(state.position) || 0);
    $('wCur').textContent = fmtTime(pos);
    $('wDur').textContent = fmtTime(dur);
    $('wSeek').max = dur > 0 ? dur : 100;
    $('wSeek').value = dur > 0 ? Math.min(dur, pos) : 0;
  }

  function render() {
    if (!state) return;
    const cur = state.currentIndex >= 0 ? state.queue[state.currentIndex] : null;
    if (cur) {
      $('wTitle').textContent = cur.title || 'Без названия';
      $('wArtist').textContent = cur.artist || 'SoundCloud';
      $('wArt').innerHTML = cur.artwork
        ? `<img src="${escHtml(cur.artwork)}" alt="" />`
        : (cur.source === 'local' ? '🎧' : '☁️');
      const isLiked = Boolean(cur.liked || (cur.scId && likedIds.has(String(cur.scId))));
      $('wLikeBtn').classList.toggle('liked', isLiked);
      $('wLikeBtn').style.visibility = cur.source === 'soundcloud' ? 'visible' : 'hidden';
    } else {
      $('wTitle').textContent = 'SoundBridge';
      $('wArtist').textContent = 'Выбери трек в приложении';
      $('wArt').innerHTML = '☁️';
      $('wLikeBtn').classList.remove('liked');
      $('wLikeBtn').style.visibility = 'hidden';
    }
    $('wPlay').textContent = state.isPlaying ? '⏸' : '▶';
    if (!state.isPlaying) drawVizBars([]);
    renderVolume();
    renderProgress();
    requestAnimationFrame(() => reportHitRegions(false));
  }

  $('wPrev').addEventListener('click', () => control('prev'));
  $('wPlay').addEventListener('click', () => control('toggle'));
  $('wNext').addEventListener('click', () => control('next'));
  $('wMute').addEventListener('click', () => control('mute'));

  $('wSeek').addEventListener('input', () => {
    isSeeking = true;
    $('wCur').textContent = fmtTime(Number($('wSeek').value));
  });
  $('wSeek').addEventListener('change', () => {
    isSeeking = false;
    control('seek', { position: Number($('wSeek').value) });
  });

  // Click on track artwork/title opens & focuses the main SoundBridge app window
  $('wTrackOpen')?.addEventListener('click', () => {
    fetch('/api/app/focus', { method: 'POST' }).catch(() => {});
  });

  // Dedicated drag grip button (always works even in click-through mode!)
  $('wDragBtn')?.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    fetch('/api/widget/drag', { method: 'POST' }).catch(() => {});
  });

  // Native window dragging support in Tauri v2 (card background when click-through is OFF)
  document.querySelector('.widget-card')?.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (state?.widgetClickThrough !== false) return;
    if (e.target.closest('button, input, a, .track-open')) return;
    fetch('/api/widget/drag', { method: 'POST' }).catch(() => {});
  });

  window.addEventListener('resize', () => reportHitRegions(false));
  window.addEventListener('load', () => setTimeout(() => reportHitRegions(true), 80));
  setTimeout(() => reportHitRegions(true), 120);

  $('wVol').addEventListener('input', () => {
    const v = Number($('wVol').value);
    $('wVolVal').textContent = `${v}%`;
    if (volTimer) clearTimeout(volTimer);
    volTimer = setTimeout(() => control('volume', { volume: v }), 60);
  });

  $('wCloseBtn')?.addEventListener('click', () => {
    fetch('/api/widget/toggle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    }).catch(() => {});
  });

  $('wLikeBtn').addEventListener('click', async () => {
    const cur = state?.currentIndex >= 0 ? state.queue[state.currentIndex] : null;
    if (!cur || cur.source !== 'soundcloud' || !cur.scId) return;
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
      if (!res.ok || data.openedWindow) return;
      cur.liked = nextLiked;
      if (nextLiked) likedIds.add(String(cur.scId));
      else likedIds.delete(String(cur.scId));
      $('wLikeBtn').classList.toggle('liked', nextLiked);
    } catch {}
  });
})();
