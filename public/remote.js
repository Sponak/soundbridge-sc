(() => {
  const $ = (id) => document.getElementById(id);
  let ws = null;
  let state = null;
  let isSeeking = false;
  let scTracks = [];
  let libTracks = [];
  let btDevices = [];
  let lastRQueueSig = '';
  let lastRQueueIdx = -1;

  function toast(msg, kind = '') {
    const box = $('toasts');
    while (box.children.length >= 2) box.firstChild.remove();
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => el.remove(), 3000);
  }

  function fmtTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    const s = Math.floor(sec);
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${r < 10 ? '0' : ''}${r}`;
  }

  function escHtml(str) {
    return String(str || '').replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function sendWs(obj) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
  }
  function control(action, extra = {}) {
    sendWs({ type: 'control', action, ...extra });
  }

  function connectWs() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${proto}//${location.host}/ws`);

    ws.onopen = () => {
      sendWs({ type: 'register', role: 'remote' });
    };
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === 'state') {
        state = msg.state;
        render();
      } else if (msg.type === 'meta' && state) {
        state.volume = msg.volume;
        state.muted = msg.muted;
        if (msg.eq) state.eq = msg.eq;
        $('rVol').value = state.volume;
        $('rVolVal').textContent = `${state.volume}%`;
        $('rMute').textContent = state.muted || state.volume === 0 ? '🔇' : '🔊';
        if (state.eq) {
          document.querySelectorAll('[data-req]').forEach(c => {
            const active = c.dataset.req === 'flat'
              ? !state.eq.enabled
              : (state.eq.enabled && state.eq.preset === c.dataset.req);
            c.style.borderColor = active ? 'var(--sc)' : '';
            c.style.color = active ? '#fff' : '';
            c.style.background = active ? 'var(--sc-soft)' : '';
          });
        }
      } else if (msg.type === 'progress' && state) {
        state.position = msg.position;
        state.duration = msg.duration;
        state.isPlaying = msg.isPlaying;
        renderProgress();
      }
    };
    ws.onclose = () => {
      $('pcStatusText').textContent = 'Переподключение...';
      $('pcStatusDot').className = 'dot';
      setTimeout(connectWs, 1500);
    };
  }
  connectWs();

  function renderProgress() {
    if (!state || isSeeking) return;
    $('rCur').textContent = fmtTime(state.position);
    $('rDur').textContent = fmtTime(state.duration);
    $('rSeek').max = state.duration || 100;
    $('rSeek').value = state.position || 0;
    $('rPlay').textContent = state.isPlaying ? '⏸' : '▶';
  }

  function applyRemoteAccent(hex) {
    const clean = String(hex || '').trim().toLowerCase();
    if (!/^#[0-9a-f]{6}$/.test(clean)) return;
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
    root.setProperty('--sc-soft', `rgba(${r}, ${g}, ${b}, 0.16)`);
    root.setProperty('--sc-glow', `rgba(${r}, ${g}, ${b}, 0.36)`);
  }

  function render() {
    if (!state) return;
    if (state.accentColor) applyRemoteAccent(state.accentColor);
    if (window.SBi18n && state.language) window.SBi18n.applyLanguage(state.language);

    const btConn = state.bluetooth?.status === 'connected';
    if (btConn) {
      $('pcStatusText').textContent = `Bluetooth: ${state.bluetooth.deviceName || 'Телефон'} → ПК`;
      $('pcStatusDot').className = 'dot blue';
    } else if (state.pcConnected) {
      $('pcStatusText').textContent = state.pcAudioUnlocked ? 'ПК готов · звук в наушниках' : 'ПК открыт · нажми звук на ПК';
      $('pcStatusDot').className = 'dot green';
    } else {
      $('pcStatusText').textContent = 'Плеер на ПК не открыт';
      $('pcStatusDot').className = 'dot orange';
    }

    if (!state.pcConnected && !btConn) {
      $('pcWarn').classList.remove('hidden');
      const p = location.port || '3456';
      $('pcWarnText').textContent = `Открой SoundBridge на ПК (http://localhost:${p}), чтобы звук шёл в наушники.`;
    } else if (state.pcConnected && !state.pcAudioUnlocked && state.isPlaying) {
      $('pcWarn').classList.remove('hidden');
      $('pcWarnText').textContent = 'Нажми 1 раз кнопку «Включить звук» на экране ПК (ограничение браузера).';
    } else {
      $('pcWarn').classList.add('hidden');
    }

    const cur = state.currentIndex >= 0 ? state.queue[state.currentIndex] : null;
    if (btConn && !state.isPlaying) {
      $('rBadge').textContent = '🔵 Bluetooth → Наушники ПК';
      $('rBadge').className = 'source-badge bt';
      $('rTitle').textContent = state.bluetooth.deviceName || 'Телефон подключён';
      $('rArtist').textContent = 'Включай SoundCloud прямо на телефоне!';
      $('rCover').innerHTML = '📱';
    } else if (cur) {
      $('rBadge').textContent = cur.source === 'soundcloud' ? '☁️ SoundCloud → ПК' : '📂 Файл → ПК';
      $('rBadge').className = cur.source === 'local' ? 'source-badge local' : 'source-badge';
      $('rTitle').textContent = cur.title;
      $('rArtist').textContent = cur.artist;
      $('rCover').innerHTML = cur.artwork ? `<img src="${escHtml(cur.artwork)}" />` : (cur.source === 'local' ? '🎧' : '☁️');
    } else {
      $('rBadge').textContent = 'Наушники ПК';
      $('rBadge').className = 'source-badge';
      $('rTitle').textContent = 'Ничего не играет';
      $('rArtist').textContent = 'Выбери трек в SoundCloud или Файлах';
      $('rCover').innerHTML = '🎵';
    }

    renderProgress();
    $('rShuffle').classList.toggle('active', Boolean(state.shuffle));
    $('rRepeat').classList.toggle('active', state.repeat !== 'off');
    $('rRepeat').textContent = state.repeat === 'one' ? '🔂' : '🔁';
    $('rVol').value = state.volume;
    $('rVolVal').textContent = `${state.volume}%`;
    $('rMute').textContent = state.muted || state.volume === 0 ? '🔇' : '🔊';
    if (state.eq) {
      document.querySelectorAll('[data-req]').forEach(c => {
        const active = c.dataset.req === 'flat'
          ? !state.eq.enabled
          : (state.eq.enabled && state.eq.preset === c.dataset.req);
        c.style.borderColor = active ? 'var(--sc)' : '';
        c.style.color = active ? '#fff' : '';
        c.style.background = active ? 'var(--sc-soft)' : '';
      });
    }

    // Queue (O(1) active switch — never rebuilds 466 DOM nodes on every track change!)
    $('rQueueCount').textContent = `(${state.queue.length})`;
    const qEl = $('rQueueList');
    if (!state.queue.length) {
      lastRQueueSig = '';
      lastRQueueIdx = -1;
      qEl.innerHTML = '<div class="empty-state">Очередь пуста</div>';
    } else {
      const sig = `${state.queue.length}:${state.queue.map(t => t.uid).join('|')}`;
      if (sig !== lastRQueueSig) {
        lastRQueueSig = sig;
        lastRQueueIdx = state.currentIndex;
        qEl.innerHTML = state.queue.map((t, i) => `
          <div class="track-item ${i === state.currentIndex ? 'active' : ''}" data-rq-row="${i}" ${i === state.currentIndex ? 'id="rActiveQueueRow"' : ''}>
            <div class="item-art">${t.artwork ? `<img src="${escHtml(t.artwork)}" loading="lazy" />` : '🎵'}</div>
            <div class="item-info" data-q-play="${i}">
              <div class="item-title">${i === state.currentIndex ? '▶ ' : `${i + 1}. `}${escHtml(t.title)}</div>
              <div class="item-sub">${escHtml(t.artist)}</div>
            </div>
            <button class="btn btn-sm" data-q-rm="${i}">✕</button>
          </div>
        `).join('');
      } else if (state.currentIndex !== lastRQueueIdx) {
        const oldRow = qEl.querySelector('.track-item.active');
        if (oldRow) {
          const oi = Number(oldRow.dataset.rqRow);
          oldRow.classList.remove('active');
          oldRow.removeAttribute('id');
          const ot = oldRow.querySelector('.item-title');
          if (ot && state.queue[oi]) ot.textContent = `${oi + 1}. ${state.queue[oi].title}`;
        }
        const newRow = qEl.querySelector(`[data-rq-row="${state.currentIndex}"]`);
        if (newRow) {
          newRow.classList.add('active');
          newRow.id = 'rActiveQueueRow';
          const nt = newRow.querySelector('.item-title');
          if (nt && state.queue[state.currentIndex]) nt.textContent = `▶ ${state.queue[state.currentIndex].title}`;
        }
        lastRQueueIdx = state.currentIndex;
      }
    }

    renderBt();
  }

  // Bottom nav
  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.nav-item').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.remote-section').forEach(s => s.classList.remove('active'));
      btn.classList.add('active');
      $(`sec-${btn.dataset.sec}`).classList.add('active');
      if (btn.dataset.sec === 'files') loadLib();
      if (btn.dataset.sec === 'bt') loadBt();
      if (btn.dataset.sec === 'queue') setTimeout(() => $('rActiveQueueRow')?.scrollIntoView({ block: 'center' }), 30);
    });
  });

  // Player controls
  $('rPlay').addEventListener('click', () => control('toggle'));
  $('rPrev').addEventListener('click', () => control('prev'));
  $('rNext').addEventListener('click', () => control('next'));
  $('rShuffle').addEventListener('click', () => control('shuffle'));
  $('rRepeat').addEventListener('click', () => control('repeat'));
  $('rMute').addEventListener('click', () => control('mute'));
  let rVolTimer = null;
  $('rVol').addEventListener('input', () => {
    const v = Number($('rVol').value);
    $('rVolVal').textContent = `${v}%`;
    if (rVolTimer) clearTimeout(rVolTimer);
    rVolTimer = setTimeout(() => control('volume', { volume: v }), 75);
  });
  $('rEqChips')?.addEventListener('click', (e) => {
    const c = e.target.closest('[data-req]');
    if (!c) return;
    const preset = c.dataset.req;
    control('eq', { enabled: preset !== 'flat', preset });
    toast(`EQ: ${c.textContent}`, 'ok');
  });
  $('rSeek').addEventListener('input', () => {
    isSeeking = true;
    $('rCur').textContent = fmtTime(Number($('rSeek').value));
  });
  $('rSeek').addEventListener('change', () => {
    isSeeking = false;
    control('seek', { position: Number($('rSeek').value) });
  });

  $('rQueueList').addEventListener('click', (e) => {
    const p = e.target.closest('[data-q-play]');
    if (p) return control('playIndex', { index: Number(p.dataset.qPlay) });
    const r = e.target.closest('[data-q-rm]');
    if (r) return control('removeTrack', { index: Number(r.dataset.qRm) });
  });
  $('rClearQueue').addEventListener('click', () => control('clearQueue'));

  // SoundCloud Link & Search & Smart Shuffle Likes
  async function remoteSmartShuffle(includePlayed, btn) {
    btn.disabled = true;
    toast(includePlayed ? 'Перемешиваю ВСЕ любимые...' : 'Перемешиваю новые любимые...');
    try {
      const res = await fetch('/api/shuffle/play-likes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ includePlayed }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Сначала войди в SoundCloud на ПК');
      toast(`В очереди: ${data.queued} из ${data.total} без повторов 🔀`, 'ok');
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      btn.disabled = false;
    }
  }
  $('rSmartShuffleAllBtn')?.addEventListener('click', () => remoteSmartShuffle(true, $('rSmartShuffleAllBtn')));
  $('rSmartShuffleLikesBtn')?.addEventListener('click', () => remoteSmartShuffle(false, $('rSmartShuffleLikesBtn')));

  async function playScLink() {
    const url = $('rLinkInput').value.trim();
    if (!url) return;
    $('rLinkPlayBtn').disabled = true;
    toast('Загружаю ссылку SoundCloud...');
    try {
      const res = await fetch('/api/sc/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, playNow: true }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Не удалось открыть ссылку');
      $('rLinkInput').value = '';
      toast(`Играет на ПК: ${data.title}`, 'ok');
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      $('rLinkPlayBtn').disabled = false;
    }
  }
  $('rLinkPlayBtn').addEventListener('click', playScLink);
  $('rLinkInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') playScLink(); });

  async function searchSc(raw) {
    const q = (raw ?? $('rSearchInput').value).trim();
    if (!q) return;
    $('rSearchBtn').disabled = true;
    $('rScResults').innerHTML = '<div class="empty-state">Ищу в SoundCloud...</div>';
    try {
      const res = await fetch(`/api/sc/search?q=${encodeURIComponent(q)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Ошибка поиска');
      scTracks = data.tracks || [];
      $('rScResults').innerHTML = !scTracks.length
        ? '<div class="empty-state">Ничего не найдено</div>'
        : scTracks.map((t, i) => `
          <div class="track-item">
            <div class="item-art">${t.artwork ? `<img src="${escHtml(t.artwork)}" />` : '☁️'}</div>
            <div class="item-info" data-sc-p="${i}">
              <div class="item-title">${escHtml(t.title)}</div>
              <div class="item-sub">${escHtml(t.artist)} · ${fmtTime((t.durationMs || 0) / 1000)}</div>
            </div>
            <div class="item-actions">
              <button class="btn btn-sm btn-sc" data-sc-p="${i}">▶</button>
              <button class="btn btn-sm" data-sc-a="${i}">+</button>
            </div>
          </div>
        `).join('');
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      $('rSearchBtn').disabled = false;
    }
  }
  $('rSearchBtn').addEventListener('click', () => searchSc());
  $('rSearchInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') searchSc(); });
  $('rChips').addEventListener('click', (e) => {
    const c = e.target.closest('.chip');
    if (!c) return;
    $('rSearchInput').value = c.dataset.q;
    searchSc(c.dataset.q);
  });
  $('rScResults').addEventListener('click', (e) => {
    const p = e.target.closest('[data-sc-p]');
    if (p) {
      const t = scTracks[Number(p.dataset.scP)];
      if (t) { control('addTrack', { track: t, playNow: true }); toast(`Играет на ПК: ${t.title}`, 'ok'); }
      return;
    }
    const a = e.target.closest('[data-sc-a]');
    if (a) {
      const t = scTracks[Number(a.dataset.scA)];
      if (t) { control('addTrack', { track: t, playNow: false }); toast(`В очереди: ${t.title}`, 'ok'); }
    }
  });

  // Phone files upload
  $('rPickFileBtn').addEventListener('click', () => $('rFileInput').click());
  $('rFileInput').addEventListener('change', async () => {
    const files = $('rFileInput').files;
    if (!files?.length) return;
    const fd = new FormData();
    for (const f of files) fd.append('files', f);
    fd.append('playNow', 'true');
    $('rUploadStatus').textContent = `Отправляю на ПК (${files.length})...`;
    try {
      const res = await fetch('/api/upload', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Ошибка загрузки');
      $('rUploadStatus').textContent = `Готово! Играет в наушниках ПК 🎧`;
      toast(`Загружено на ПК (${data.count})`, 'ok');
      loadLib();
    } catch (err) {
      $('rUploadStatus').textContent = '';
      toast(err.message, 'err');
    } finally {
      $('rFileInput').value = '';
    }
  });

  async function loadLib() {
    try {
      const res = await fetch('/api/library');
      const data = await res.json();
      libTracks = data.tracks || [];
      $('rLibList').innerHTML = !libTracks.length
        ? '<div class="empty-state">Пока нет загруженных файлов</div>'
        : libTracks.map((t, i) => `
          <div class="track-item">
            <div class="item-art">🎵</div>
            <div class="item-info" data-lp="${i}">
              <div class="item-title">${escHtml(t.title)}</div>
              <div class="item-sub">${escHtml(t.artist)}</div>
            </div>
            <button class="btn btn-sm btn-sc" data-lp="${i}">▶</button>
          </div>
        `).join('');
    } catch {}
  }
  $('rLibList').addEventListener('click', (e) => {
    const p = e.target.closest('[data-lp]');
    if (!p) return;
    const t = libTracks[Number(p.dataset.lp)];
    if (t) { control('addTrack', { track: t, playNow: true }); toast(`Играет на ПК: ${t.title}`, 'ok'); }
  });

  // Bluetooth control from Phone Remote
  async function loadBt() {
    try {
      const res = await fetch('/api/bt/devices');
      const data = await res.json();
      btDevices = data.devices || [];
      renderBt();
    } catch {}
  }

  function renderBt() {
    const bt = state?.bluetooth;
    const conn = bt?.status === 'connected';
    $('rBtCard').classList.toggle('connected', conn);
    $('rBtActive').classList.toggle('hidden', !conn);
    if (conn) $('rBtActiveName').textContent = `Устройство: ${bt.deviceName || 'Телефон'}`;

    const curId = bt?.deviceId;
    const status = bt?.status;
    $('rBtList').innerHTML = !btDevices.length
      ? '<div style="font-size:12.5px;color:var(--text-dim);">Нажми ↻ чтобы найти сопряжённые устройства на ПК.</div>'
      : btDevices.map((d, i) => {
        const isThis = curId === d.id && status === 'connected';
        const isLoad = curId === d.id && status === 'connecting';
        return `
          <div class="bt-device-row">
            <div class="bt-device-name">📱 ${escHtml(d.name)}</div>
            ${isThis
              ? '<span style="color:#86efac;font-size:12px;font-weight:700;">Активно</span>'
              : `<button class="btn btn-sm btn-bt" data-rbt="${i}" ${isLoad ? 'disabled' : ''}>${isLoad ? 'Подключение...' : 'Подключить'}</button>`}
          </div>
        `;
      }).join('');
  }

  $('rBtRefresh').addEventListener('click', loadBt);
  $('rBtList').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-rbt]');
    if (!b) return;
    const dev = btDevices[Number(b.dataset.rbt)];
    if (!dev) return;
    b.disabled = true;
    b.textContent = '...';
    try {
      const res = await fetch('/api/bt/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: dev.id, name: dev.name }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Ошибка Bluetooth');
      toast('Подключено! Включай SoundCloud на телефоне 🎧', 'ok');
    } catch (err) {
      toast(err.message, 'err');
      loadBt();
    }
  });
  $('rBtDisconnect').addEventListener('click', async () => {
    await fetch('/api/bt/disconnect', { method: 'POST' });
    toast('Bluetooth отключён');
  });

  loadBt();
})();
