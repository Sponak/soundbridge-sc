(() => {
  const $ = (id) => document.getElementById(id);
  let ws = null;
  let state = null;
  let likedIds = new Set();
  let volTimer = null;

  function escHtml(s) {
    return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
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
        if (msg.event?.kind === 'like_changed' && msg.event.trackId) {
          const idStr = String(msg.event.trackId);
          if (msg.event.liked) likedIds.add(idStr);
          else likedIds.delete(idStr);
        }
        if (msg.event?.kind === 'auth') {
          if (state.scUser) refreshLikedSet();
          else likedIds.clear();
        }
        render();
      } else if (msg.type === 'meta' && state) {
        state.volume = msg.volume;
        state.muted = msg.muted;
        renderVolume();
      } else if (msg.type === 'progress' && state) {
        state.position = msg.position;
        state.duration = msg.duration;
        renderProgress();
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
    if (!state) return;
    const dur = Number(state.duration) || 0;
    const pos = Number(state.position) || 0;
    const pct = dur > 0 ? Math.min(100, Math.max(0, (pos / dur) * 100)) : 0;
    $('wProg').style.width = `${pct}%`;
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
