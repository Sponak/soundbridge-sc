(() => {
  const $ = (id) => document.getElementById(id);
  const vizCanvas = $('wViz');
  const vizCtx = vizCanvas?.getContext('2d');

  let ws = null;
  let state = null;
  let likedIds = new Set();
  let volTimer = null;
  let isSeeking = false;
  let accentHex = '#ff5500';

  function escHtml(s) {
    return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function fmtTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    const s = Math.floor(sec);
    return `${Math.floor(s / 60)}:${(s % 60) < 10 ? '0' : ''}${s % 60}`;
  }

  function applyAccentColor(hex) {
    if (!/^#[0-9a-fA-F]{6}$/.test(hex || '')) return;
    accentHex = hex.toLowerCase();
    const r = parseInt(accentHex.slice(1, 3), 16);
    const g = parseInt(accentHex.slice(3, 5), 16);
    const b = parseInt(accentHex.slice(5, 7), 16);
    const lr = Math.min(255, Math.round(r + (255 - r) * 0.16));
    const lg = Math.min(255, Math.round(g + (255 - g) * 0.16));
    const lb = Math.min(255, Math.round(b + (255 - b) * 0.16));
    const root = document.documentElement.style;
    root.setProperty('--sc', accentHex);
    root.setProperty('--sc-hover', `rgb(${lr}, ${lg}, ${lb})`);
    root.setProperty('--sc-soft', `rgba(${r}, ${g}, ${b}, 0.18)`);
    root.setProperty('--sc-glow', `rgba(${r}, ${g}, ${b}, 0.45)`);
    root.setProperty('--sc-border', `rgba(${r}, ${g}, ${b}, 0.5)`);
  }

  function drawWidgetViz(bars) {
    if (!vizCanvas || !vizCtx) return;
    const w = vizCanvas.width;
    const h = vizCanvas.height;
    vizCtx.clearRect(0, 0, w, h);
    if (!Array.isArray(bars) || !bars.length || !state?.isPlaying) return;
    const n = bars.length;
    const gap = 2;
    const bw = Math.max(2, (w - gap * (n - 1)) / n);
    vizCtx.fillStyle = accentHex;
    for (let i = 0; i < n; i++) {
      const bh = Math.max(2, ((Number(bars[i]) || 0) / 255) * h);
      vizCtx.fillRect(i * (bw + gap), h - bh, bw, bh);
    }
  }

  function sendWs(obj) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
  }
  function control(action, extra = {}) {
    sendWs({ type: 'control', action, ...extra });
  }

  async function refreshLikedSet() {
    try {
      const r = await fetch('/api/sc/likes');
      if (r.ok) {
        const d = await r.json();
        likedIds = new Set((d.tracks || []).map(t => String(t.scId)));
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
        if (msg.event?.kind === 'like_changed' && msg.event.trackId) {
          const idStr = String(msg.event.trackId);
          if (msg.event.liked) likedIds.add(idStr);
          else likedIds.delete(idStr);
        }
        if (msg.event?.kind === 'auth') {
          if (state.scUser) refreshLikedSet();
          else likedIds.clear();
        }
        if (!state.isPlaying) drawWidgetViz([]);
        render();
      } else if (msg.type === 'meta' && state) {
        state.volume = msg.volume;
        state.muted = msg.muted;
        renderVolume();
      } else if (msg.type === 'progress' && state) {
        state.position = msg.position;
        state.duration = msg.duration;
        renderProgress();
      } else if (msg.type === 'viz') {
        drawWidgetViz(msg.bars);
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
    $('wSeek').max = dur || 100;
    $('wSeek').value = Math.min(dur || 100, pos);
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
    renderVolume();
    renderProgress();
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

  // Native window dragging support in Tauri v2 (mousedown on card background)
  document.querySelector('.widget-card')?.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (e.target.closest('button, input, a')) return;
    fetch('/api/widget/drag', { method: 'POST' }).catch(() => {});
  });

  $('wVol').addEventListener('input', () => {
    const v = Number($('wVol').value);
    $('wVolVal').textContent = `${v}%`;
    if (volTimer) clearTimeout(volTimer);
    volTimer = setTimeout(() => control('volume', { volume: v }), 60);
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
        body: JSON.stringify({ trackId: cur.scId, liked: nextLiked }),
      });
      if (!res.ok) return;
      cur.liked = nextLiked;
      if (nextLiked) likedIds.add(String(cur.scId));
      else likedIds.delete(String(cur.scId));
      $('wLikeBtn').classList.toggle('liked', nextLiked);
    } catch {}
  });
})();
