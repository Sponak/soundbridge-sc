const fs = require('fs');
const path = require('path');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DATA_DIR = process.env.SOUNDBRIDGE_DATA_DIR || path.join(__dirname, '..', 'data');
const AUTH_FILE = path.join(DATA_DIR, 'auth.json');
fs.mkdirSync(DATA_DIR, { recursive: true });

let cachedClientId = null;
let clientIdFetchedAt = 0;
const CLIENT_ID_TTL_MS = 1000 * 60 * 60 * 4;

let authToken = null;
let cachedUser = null;
let cachedLikes = { fetchedAt: 0, tracks: [] };

// Load persisted SoundCloud OAuth token & cached user on boot
(function loadAuth() {
  try {
    if (fs.existsSync(AUTH_FILE)) {
      const data = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8'));
      if (data?.oauthToken) authToken = data.oauthToken;
      if (data?.user) cachedUser = data.user;
    }
  } catch {}
})();

function persistAuthFile() {
  try {
    if (authToken) {
      fs.writeFileSync(
        AUTH_FILE,
        JSON.stringify({ oauthToken: authToken, user: cachedUser, savedAt: Date.now() }, null, 2),
        'utf8'
      );
    } else if (fs.existsSync(AUTH_FILE)) {
      fs.unlinkSync(AUTH_FILE);
    }
  } catch {}
}

function saveAuth(token, user = null) {
  authToken = token || null;
  if (!authToken) {
    cachedUser = null;
    cachedLikes = { fetchedAt: 0, tracks: [] };
  } else if (user) {
    cachedUser = user;
  }
  persistAuthFile();
}

function getCachedUser() {
  return authToken ? cachedUser : null;
}

function hasAuth() {
  return Boolean(authToken);
}

async function getClientId(forceRefresh = false) {
  if (!forceRefresh && cachedClientId && (Date.now() - clientIdFetchedAt) < CLIENT_ID_TTL_MS) {
    return cachedClientId;
  }

  const res = await fetch('https://soundcloud.com', { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`SoundCloud homepage returned ${res.status}`);
  const html = await res.text();

  const scriptUrls = [...html.matchAll(/https:\/\/a-v2\.sndcdn\.com\/assets\/[0-9a-zA-Z-]+\.js/g)]
    .map(m => m[0]);

  for (const url of scriptUrls.slice(-10).reverse()) {
    try {
      const js = await (await fetch(url, { headers: { 'User-Agent': UA } })).text();
      const match = js.match(/client_id[:=]["']([a-zA-Z0-9]{32})["']/);
      if (match) {
        cachedClientId = match[1];
        clientIdFetchedAt = Date.now();
        return cachedClientId;
      }
    } catch {}
  }
  throw new Error('Could not extract SoundCloud client_id');
}

async function scApiFetch(urlStr, { retry = true, method = 'GET', useAuth = true, body = null } = {}) {
  const cid = await getClientId(!retry);
  const sep = urlStr.includes('?') ? '&' : '?';
  const fullUrl = urlStr.includes('client_id=') ? urlStr : `${urlStr}${sep}client_id=${encodeURIComponent(cid)}`;

  const headers = {
    'User-Agent': UA,
    'Accept': 'application/json, text/javascript, */*; q=0.01',
  };
  if (useAuth && authToken) {
    headers['Authorization'] = `OAuth ${authToken}`;
  }
  if (body) headers['Content-Type'] = 'application/json';

  const res = await fetch(fullUrl, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });

  if (res.status === 401 && useAuth && authToken) {
    // Token expired or invalid
    if (retry) {
      // Retry refreshing client_id first just in case
      return scApiFetch(urlStr, { retry: false, method, useAuth, body });
    }
    throw new Error('UNAUTHORIZED_SC_TOKEN');
  }

  if ((res.status === 401 || res.status === 403) && retry) {
    return scApiFetch(urlStr, { retry: false, method, useAuth, body });
  }
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`SoundCloud API ${res.status}: ${txt.slice(0, 160)}`);
  }
  if (res.status === 204) return { ok: true };
  const text = await res.text();
  if (!text) return { ok: true };
  return JSON.parse(text);
}

function upgradeArtwork(url) {
  if (!url) return null;
  return url.replace('-large.', '-t500x500.').replace('-t300x300.', '-t500x500.');
}

function normalizeTrack(t, liked = false) {
  if (!t || !t.id) return null;
  const artwork = upgradeArtwork(t.artwork_url || t.user?.avatar_url);
  return {
    uid: `sc-${t.id}`,
    source: 'soundcloud',
    scId: String(t.id),
    title: t.title || 'Без названия',
    artist: t.user?.username || 'SoundCloud',
    artistAvatar: upgradeArtwork(t.user?.avatar_url),
    durationMs: t.duration || 0,
    artwork,
    permalinkUrl: t.permalink_url || '',
    playbackCount: t.playback_count || 0,
    likesCount: t.likes_count || 0,
    genre: t.genre || '',
    waveformUrl: t.waveform_url || '',
    liked: Boolean(liked),
    monetization: t.monetization_model || null,
    policy: t.policy || null,
  };
}

// ---------- Account / OAuth Endpoints ----------

async function getMe(force = false) {
  if (!authToken) return null;
  if (!force && cachedUser) return cachedUser;
  try {
    const u = await scApiFetch('https://api-v2.soundcloud.com/me', { useAuth: true });
    cachedUser = {
      id: u.id,
      username: u.username || u.full_name || 'SoundCloud User',
      fullName: u.full_name || '',
      avatar: upgradeArtwork(u.avatar_url),
      permalinkUrl: u.permalink_url || '',
      likesCount: u.likes_count || 0,
      trackCount: u.track_count || 0,
      playlistCount: u.playlist_count || 0,
      followersCount: u.followers_count || 0,
    };
    persistAuthFile();
    return cachedUser;
  } catch (err) {
    // Keep cachedUser on transient network/startup hiccups so app never silently logs out
    if (cachedUser) return cachedUser;
    return null;
  }
}

async function getMyLikes(force = false, maxTracks = 5000) {
  const me = await getMe();
  if (!me) throw new Error('Войди в аккаунт SoundCloud, чтобы загрузить любимые треки');

  if (!force && cachedLikes.tracks.length && cachedLikes.complete && (Date.now() - cachedLikes.fetchedAt) < 1000 * 60 * 5) {
    return cachedLikes.tracks;
  }

  const all = [];
  const seenIds = new Set();
  let nextUrl = `https://api-v2.soundcloud.com/users/${me.id}/track_likes?limit=200&linked_partitioning=1`;
  let pages = 0;

  while (nextUrl && all.length < maxTracks && pages < 30) {
    pages++;
    const data = await scApiFetch(nextUrl, { useAuth: true });
    const items = data.collection || [];
    for (const item of items) {
      const trackObj = item.track || item;
      const norm = normalizeTrack(trackObj, true);
      if (norm && !seenIds.has(norm.scId)) {
        seenIds.add(norm.scId);
        all.push(norm);
      }
    }
    nextUrl = data.next_href || null;
  }

  // Only populate the shared cache when we fetched the full likes collection
  if (!nextUrl || maxTracks >= 1500) {
    cachedLikes = { fetchedAt: Date.now(), tracks: all, complete: !nextUrl };
  }
  return all;
}

async function getMyPlaylists() {
  const me = await getMe();
  if (!me) return [];
  const results = [];
  const seen = new Set();

  const endpoints = [
    `https://api-v2.soundcloud.com/users/${me.id}/playlists_without_albums?limit=50`,
    `https://api-v2.soundcloud.com/users/${me.id}/playlist_likes?limit=50`,
  ];

  for (const ep of endpoints) {
    try {
      const data = await scApiFetch(ep, { useAuth: true });
      for (const item of data.collection || []) {
        const pl = item.playlist || item;
        if (!pl || !pl.id || seen.has(String(pl.id))) continue;
        seen.add(String(pl.id));
        const firstTrackArt = pl.tracks?.[0]?.artwork_url;
        results.push({
          id: String(pl.id),
          title: pl.title || 'Плейлист',
          artist: pl.user?.username || me.username,
          artwork: upgradeArtwork(pl.artwork_url || firstTrackArt || pl.user?.avatar_url),
          trackCount: pl.track_count || pl.tracks?.length || 0,
          permalinkUrl: pl.permalink_url || '',
          isSystem: false,
        });
      }
    } catch {}
  }
  return results;
}

async function getPlaylistTracks(playlistId, permalinkUrl = '') {
  let pl;
  if (permalinkUrl) {
    pl = await scApiFetch(`https://api-v2.soundcloud.com/resolve?url=${encodeURIComponent(permalinkUrl)}`, { useAuth: true });
  } else {
    pl = await scApiFetch(`https://api-v2.soundcloud.com/playlists/${encodeURIComponent(playlistId)}`, { useAuth: true });
  }

  const rawTracks = pl.tracks || [];
  const complete = [];
  const missingIds = [];
  for (const item of rawTracks) {
    if (item.title && item.media) complete.push(item);
    else if (item.id) missingIds.push(item.id);
  }
  if (missingIds.length) {
    const fetched = await fetchTracksByIds(missingIds.slice(0, 120));
    complete.push(...fetched);
  }
  const byId = new Map(complete.map(t => [String(t.id), t]));
  const ordered = rawTracks
    .map(item => byId.get(String(item.id)))
    .filter(Boolean)
    .map(t => normalizeTrack(t))
    .filter(Boolean);

  return {
    id: String(pl.id || playlistId),
    title: pl.title || 'Плейлист',
    artist: pl.user?.username || 'SoundCloud',
    artwork: upgradeArtwork(pl.artwork_url || ordered[0]?.artwork),
    tracks: ordered,
  };
}

async function getMyStream() {
  if (!authToken) return [];
  const data = await scApiFetch('https://api-v2.soundcloud.com/stream?limit=40&linked_partitioning=1', { useAuth: true });
  const tracks = [];
  const seen = new Set();
  for (const item of data.collection || []) {
    const t = item.track;
    if (!t || !t.id || seen.has(String(t.id))) continue;
    seen.add(String(t.id));
    const norm = normalizeTrack(t);
    if (norm) {
      norm.streamType = item.type || 'track';
      norm.repostedBy = item.type?.includes('repost') ? (item.user?.username || null) : null;
      tracks.push(norm);
    }
  }
  return tracks;
}

async function getRelatedTracks(trackId, limit = 25) {
  const data = await scApiFetch(`https://api-v2.soundcloud.com/tracks/${encodeURIComponent(trackId)}/related?limit=${limit}`, { useAuth: true });
  return (data.collection || []).map(t => normalizeTrack(t)).filter(Boolean);
}

async function getRecommendations() {
  const shelves = [];

  // 1. SoundCloud Mixed Selections ("Для тебя", Daily Drops, Mixes, Charts)
  try {
    const data = await scApiFetch('https://api-v2.soundcloud.com/mixed-selections?variant_ids=&limit=20', { useAuth: true });
    for (const sel of data.collection || []) {
      const items = [];
      const seenItemKeys = new Set();
      for (const pl of sel.items?.collection || []) {
        if (!pl) continue;
        const dedupeKey = String(pl.urn || pl.id || pl.permalink_url || pl.title || '');
        if (dedupeKey && seenItemKeys.has(dedupeKey)) continue;
        if (dedupeKey) seenItemKeys.add(dedupeKey);
        const firstArt = pl.tracks?.[0]?.artwork_url;
        const embeddedTracks = (pl.tracks || []).filter(t => t && t.title && t.media).map(t => normalizeTrack(t)).filter(Boolean);
        items.push({
          id: String(pl.id || pl.urn || Math.random()),
          urn: pl.urn || '',
          title: pl.title || pl.short_title || 'Микс',
          subtitle: pl.description || pl.user?.username || 'Персональный микс',
          artwork: upgradeArtwork(pl.artwork_url || pl.calculated_artwork_url || firstArt || pl.user?.avatar_url),
          permalinkUrl: pl.permalink_url || '',
          trackCount: pl.track_count || pl.tracks?.length || 0,
          tracks: embeddedTracks,
          rawTrackIds: (pl.tracks || []).map(t => t?.id).filter(Boolean),
        });
      }
      if (items.length) {
        shelves.push({
          title: sel.title || 'Рекомендации SoundCloud',
          description: sel.description || '',
          items: items.slice(0, 12),
        });
      }
    }
  } catch (err) {
    console.warn('[SC] mixed-selections error:', err.message);
  }

  // 2. If logged in, build a personalized "Волна по твоим любимым" track shelf using /related
  let waveTracks = [];
  if (authToken) {
    try {
      const likes = await getMyLikes(false);
      const seeds = likes.slice(0, 3);
      const seen = new Set(likes.map(l => l.scId));
      for (const seed of seeds) {
        const rel = await getRelatedTracks(seed.scId, 12);
        for (const t of rel) {
          if (!seen.has(t.scId)) {
            seen.add(t.scId);
            waveTracks.push(t);
          }
        }
      }
    } catch {}
  }

  // 3. Fallback trending tracks if mixed-selections returned empty (e.g. unauthenticated)
  let trending = [];
  if (!shelves.length && !waveTracks.length) {
    try {
      trending = await searchTracks('trending electronic phonk 2026', 18);
    } catch {}
  }

  return { shelves, waveTracks: waveTracks.slice(0, 30), trending };
}

async function toggleLike(trackId, shouldLike) {
  const me = await getMe();
  if (!me) throw new Error('Сначала войди в аккаунт SoundCloud');
  await scApiFetch(
    `https://api-v2.soundcloud.com/users/${me.id}/track_likes/${encodeURIComponent(trackId)}`,
    { method: shouldLike ? 'PUT' : 'DELETE', useAuth: true }
  );
  // Invalidate likes cache so next open reflects change
  cachedLikes.fetchedAt = 0;
  return { ok: true, liked: Boolean(shouldLike) };
}

// ---------- Search & Resolve & Stream ----------

async function searchTracks(query, limit = 20) {
  const q = String(query || '').trim();
  if (!q) return [];
  const data = await scApiFetch(
    `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(q)}&limit=${Math.min(limit, 30)}`
  );
  return (data.collection || []).map(t => normalizeTrack(t)).filter(Boolean);
}

async function expandShortUrl(rawUrl) {
  let clean = rawUrl.trim();
  if (!/^https?:\/\//i.test(clean)) clean = 'https://' + clean;
  let parsed;
  try {
    parsed = new URL(clean);
  } catch {
    throw new Error('INVALID_SC_URL: Некорректная ссылка SoundCloud');
  }
  const host = parsed.hostname.toLowerCase();
  const isSc = host === 'soundcloud.com' || host.endsWith('.soundcloud.com') || host === 'soundcloud.app.goo.gl';
  if (!isSc) {
    throw new Error('INVALID_SC_URL: Это не ссылка SoundCloud');
  }

  if (host === 'on.soundcloud.com' || host === 'soundcloud.app.goo.gl') {
    const res = await fetch(clean, {
      method: 'GET',
      redirect: 'follow',
      headers: { 'User-Agent': UA }
    });
    if (res.url && res.url.includes('soundcloud.com')) {
      const u = new URL(res.url);
      if (u.hostname.toLowerCase() === 'm.soundcloud.com') u.hostname = 'soundcloud.com';
      u.search = '';
      return u.toString();
    }
  }
  if (host === 'm.soundcloud.com') parsed.hostname = 'soundcloud.com';
  const secretToken = parsed.searchParams.get('secret_token');
  parsed.search = secretToken ? `?secret_token=${encodeURIComponent(secretToken)}` : '';
  return parsed.toString();
}

async function fetchTracksByIds(ids) {
  if (!ids.length) return [];
  const results = [];
  for (let i = 0; i < ids.length; i += 40) {
    const chunk = ids.slice(i, i + 40);
    const data = await scApiFetch(`https://api-v2.soundcloud.com/tracks?ids=${chunk.join(',')}`);
    if (Array.isArray(data)) results.push(...data);
  }
  return results;
}

async function resolveUrl(rawUrl) {
  const expanded = await expandShortUrl(rawUrl);
  const data = await scApiFetch(`https://api-v2.soundcloud.com/resolve?url=${encodeURIComponent(expanded)}`);

  if (data.kind === 'track') {
    const track = normalizeTrack(data);
    return { kind: 'track', title: track.title, tracks: track ? [track] : [] };
  }

  if (data.kind === 'playlist' || data.kind === 'system-playlist') {
    const rawTracks = data.tracks || [];
    const complete = [];
    const missingIds = [];
    for (const item of rawTracks) {
      if (item.title && item.media) complete.push(item);
      else if (item.id) missingIds.push(item.id);
    }
    if (missingIds.length) {
      const fetched = await fetchTracksByIds(missingIds.slice(0, 120));
      complete.push(...fetched);
    }
    const byId = new Map(complete.map(t => [String(t.id), t]));
    const ordered = rawTracks
      .map(item => byId.get(String(item.id)))
      .filter(Boolean)
      .map(t => normalizeTrack(t))
      .filter(Boolean);

    return {
      kind: 'playlist',
      title: data.title || 'Плейлист SoundCloud',
      tracks: ordered,
    };
  }

  if (data.kind === 'user') {
    const userTracks = await scApiFetch(`https://api-v2.soundcloud.com/users/${data.id}/tracks?limit=30`);
    const tracks = (userTracks.collection || []).map(t => normalizeTrack(t)).filter(Boolean);
    return {
      kind: 'user',
      title: data.username || 'Исполнитель SoundCloud',
      tracks,
    };
  }

  throw new Error(`Неподдерживаемый тип ссылки SoundCloud: ${data.kind || 'unknown'}`);
}

async function getTrackStream(scId) {
  const track = await scApiFetch(`https://api-v2.soundcloud.com/tracks/${encodeURIComponent(scId)}`);

  // Detect geo-blocked or author-blocked tracks right away so player skips cleanly instead of stalling
  if (track.policy === 'BLOCK') {
    return {
      blocked: true,
      drmOnly: false,
      url: null,
      protocol: 'blocked',
      reason: 'Трек недоступен в SoundCloud (геоблок или ограничен автором)',
      durationMs: track.duration || 0,
      permalinkUrl: track.permalink_url || '',
    };
  }

  const transcodings = track?.media?.transcodings || [];
  if (!transcodings.length) {
    return {
      blocked: !track.streamable,
      drmOnly: Boolean(track.streamable),
      url: null,
      protocol: track.streamable ? 'widget' : 'blocked',
      reason: 'У трека нет доступного аудиопотока',
      durationMs: track.duration || 0,
      permalinkUrl: track.permalink_url || '',
    };
  }

  // Strictly exclude DRM-encrypted streams (cbc-encrypted-hls / ctr-encrypted-hls) that browsers cannot decrypt
  const playable = transcodings.filter(t => {
    const proto = String(t.format?.protocol || '').toLowerCase();
    return proto === 'progressive' || proto === 'hls';
  });

  if (!playable.length) {
    return {
      blocked: false,
      drmOnly: true,
      url: null,
      protocol: 'widget',
      durationMs: track.duration || 0,
      permalinkUrl: track.permalink_url || '',
    };
  }

  const scored = [...playable].sort((a, b) => {
    const score = (t) => {
      let s = 0;
      if (t.snipped) s -= 60;
      if (t.format?.protocol === 'progressive') s += 45;
      if (t.format?.mime_type?.includes('audio/mpeg') && !t.format?.mime_type?.includes('mpegurl')) s += 30;
      if (t.format?.mime_type?.includes('audio/mp4')) s += 25;
      if (t.format?.mime_type?.includes('mpegurl')) s -= 20;
      if (t.preset?.includes('aac_160') || t.preset?.includes('mp3')) s += 10;
      return s;
    };
    return score(b) - score(a);
  });

  const cid = await getClientId();
  const auth = track.track_authorization ? `&track_authorization=${encodeURIComponent(track.track_authorization)}` : '';
  const headers = { 'User-Agent': UA };
  if (authToken) headers['Authorization'] = `OAuth ${authToken}`;

  for (const t of scored) {
    try {
      const sep = t.url.includes('?') ? '&' : '?';
      const r = await fetch(`${t.url}${sep}client_id=${encodeURIComponent(cid)}${auth}`, { headers });
      if (!r.ok) continue;
      const d = await r.json();
      if (d && d.url) {
        return {
          drmOnly: false,
          url: d.url,
          protocol: t.format?.protocol || 'hls',
          mimeType: t.format?.mime_type || 'audio/mpeg',
          snipped: Boolean(t.snipped),
          durationMs: track.duration || 0,
          permalinkUrl: track.permalink_url || '',
        };
      }
    } catch {}
  }

  return {
    drmOnly: true,
    url: null,
    protocol: 'widget',
    durationMs: track.duration || 0,
    permalinkUrl: track.permalink_url || '',
  };
}

function isAllowedProxyUrl(targetUrl) {
  try {
    const u = new URL(targetUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const h = u.hostname.toLowerCase();
    return (
      h.endsWith('.soundcloud.com') ||
      h.endsWith('.soundcloud.cloud') ||
      h.endsWith('.sndcdn.com') ||
      h.endsWith('.akamaized.net') ||
      h.endsWith('.cloudfront.net') ||
      h === 'soundcloud.com'
    );
  } catch {
    return false;
  }
}

function rewriteM3u8(m3u8Text, baseUrl) {
  const lines = m3u8Text.split(/\r?\n/);
  return lines.map(line => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.startsWith('#')) {
      return line.replace(/URI="([^"]+)"/g, (match, uri) => {
        try {
          const abs = new URL(uri, baseUrl).toString();
          return `URI="/api/sc/proxy?url=${encodeURIComponent(abs)}"`;
        } catch {
          return match;
        }
      });
    }
    try {
      const abs = new URL(trimmed, baseUrl).toString();
      return `/api/sc/proxy?url=${encodeURIComponent(abs)}`;
    } catch {
      return line;
    }
  }).join('\n');
}

module.exports = {
  getClientId,
  hasAuth,
  getCachedUser,
  saveAuth,
  normalizeTrack,
  getMe,
  getMyLikes,
  getMyPlaylists,
  getPlaylistTracks,
  getMyStream,
  getRelatedTracks,
  getRecommendations,
  toggleLike,
  searchTracks,
  fetchTracksByIds,
  resolveUrl,
  getTrackStream,
  isAllowedProxyUrl,
  rewriteM3u8,
  UA,
};
