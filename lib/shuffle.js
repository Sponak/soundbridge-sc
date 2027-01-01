const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.SOUNDBRIDGE_DATA_DIR || path.join(__dirname, '..', 'data');
const HISTORY_FILE = path.join(DATA_DIR, 'played-history.json');

fs.mkdirSync(DATA_DIR, { recursive: true });

class SmartShuffleManager {
  constructor() {
    // Map of canonical track key (e.g. "sc:12345" or "local:foo.mp3") -> timestamp ms
    this.played = new Map();
    this._load();
  }

  _load() {
    try {
      if (fs.existsSync(HISTORY_FILE)) {
        const raw = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
        if (raw && typeof raw.played === 'object') {
          for (const [k, v] of Object.entries(raw.played)) {
            this.played.set(k, Number(v) || Date.now());
          }
        }
      }
    } catch {}
  }

  _save() {
    try {
      const obj = {};
      for (const [k, v] of this.played.entries()) obj[k] = v;
      fs.writeFileSync(HISTORY_FILE, JSON.stringify({ played: obj }, null, 2), 'utf8');
    } catch {}
  }

  getTrackKey(track) {
    if (!track) return null;
    if (track.source === 'soundcloud' && track.scId) return `sc:${track.scId}`;
    if (track.source === 'local' && track.filename) return `local:${track.filename}`;
    return track.uid || null;
  }

  markPlayed(track) {
    const key = this.getTrackKey(track);
    if (!key) return false;
    const isNew = !this.played.has(key);
    this.played.set(key, Date.now());
    this._save();
    return isNew;
  }

  isPlayed(track) {
    const key = this.getTrackKey(track);
    return key ? this.played.has(key) : false;
  }

  unmarkTrack(key) {
    if (this.played.delete(key)) this._save();
  }

  resetAll() {
    this.played.clear();
    this._save();
  }

  resetForTracks(tracks) {
    let changed = false;
    for (const t of tracks || []) {
      const k = this.getTrackKey(t);
      if (k && this.played.delete(k)) changed = true;
    }
    if (changed) this._save();
  }

  getPlayedKeys() {
    return Array.from(this.played.keys());
  }

  // True Fisher-Yates shuffle (uniform, zero bias)
  fisherYates(arr) {
    const out = [...arr];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  /**
   * Builds a strictly no-repeat shuffled list from a collection (e.g. ALL Liked tracks).
   * Tracks already in played history are EXCLUDED until every single track has been played!
   * If all tracks in the collection have already been played, automatically resets history
   * for this collection and starts a brand new cycle.
   */
  buildSmartShuffleQueue(tracks) {
    if (!Array.isArray(tracks) || !tracks.length) {
      return { tracks: [], unplayedCount: 0, totalCount: 0, cycleReset: false };
    }

    // Deduplicate by canonical track key
    const seen = new Set();
    const unique = [];
    for (const t of tracks) {
      const k = this.getTrackKey(t);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      unique.push(t);
    }

    let unplayed = unique.filter(t => !this.isPlayed(t));
    let cycleReset = false;

    if (!unplayed.length) {
      // Every single liked track has been heard — start a clean new cycle!
      this.resetForTracks(unique);
      unplayed = unique;
      cycleReset = true;
    }

    return {
      tracks: this.fisherYates(unplayed),
      unplayedCount: unplayed.length,
      totalCount: unique.length,
      cycleReset,
    };
  }

  /**
   * Picks the next unplayed index in an existing queue when Shuffle is ON.
   * Never picks an already-played track if any unplayed track remains in the queue!
   */
  pickNextUnplayedIndex(queue, currentIndex) {
    if (!queue.length) return -1;
    const unplayedIndices = [];
    for (let i = 0; i < queue.length; i++) {
      if (i === currentIndex) continue;
      if (!this.isPlayed(queue[i])) unplayedIndices.push(i);
    }
    if (unplayedIndices.length) {
      return unplayedIndices[Math.floor(Math.random() * unplayedIndices.length)];
    }
    return -1; // All tracks in queue have been heard!
  }

  getStatsForTracks(tracks) {
    if (!Array.isArray(tracks) || !tracks.length) {
      return { total: 0, played: 0, remaining: 0 };
    }
    let played = 0;
    for (const t of tracks) {
      if (this.isPlayed(t)) played++;
    }
    return { total: tracks.length, played, remaining: tracks.length - played };
  }
}

module.exports = new SmartShuffleManager();
