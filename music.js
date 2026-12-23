/* PocketDJ songs and playlists, shared by both layouts.
 * Keeps song copies, analysis results and playlists in IndexedDB, and analyses songs one by one in the background.
 * Exposes window.Music.
 */
(function () {
  'use strict';
  const AUDIO = /\.(mp3|m4a|aac|wav|flac|ogg|opus)$/i;

  // ---------- storage: kv (folders, playlists), songs (title, analysis), files (song copies) ----------
  let dbp;
  function db() {
    return dbp || (dbp = new Promise((res, rej) => {
      const o = indexedDB.open('pocketdj', 2);
      o.onupgradeneeded = () => ['kv', 'songs', 'files'].forEach(n => { if (!o.result.objectStoreNames.contains(n)) o.result.createObjectStore(n); });
      o.onsuccess = () => { o.result.onversionchange = () => { o.result.close(); dbp = null; }; o.result.onclose = () => { dbp = null; }; res(o.result); };
      o.onerror = () => { dbp = null; rej(o.error); };
    }));
  }
  async function tx(store, mode, fn) {
    const t = (await db()).transaction(store, mode), rq = fn(t.objectStore(store));
    return new Promise((res, rej) => { t.oncomplete = () => res(rq && rq.result); t.onabort = t.onerror = () => rej(t.error || new Error('storage')); });
  }

  class Music {
    // onError(text) shows a problem to the user
    constructor(o) {
      this.onError = o.onError;
      this.songs = [];            // in the library
      this.known = new Map();     // every song by key, also playlist songs whose file is not here right now
      this.playlists = [];        // { id, name, songs: [key] }
      this.queue = []; this.listeners = [];
    }
    onChange(fn) { this.listeners.push(fn); }
    changed() { if (!this._t) this._t = requestAnimationFrame(() => { this._t = 0; this.listeners.forEach(f => f()); }); }

    async init() {
      try {
        const [keys, metas, lists] = await Promise.all([tx('songs', 'readonly', s => s.getAllKeys()), tx('songs', 'readonly', s => s.getAll()), tx('kv', 'readonly', s => s.get('playlists'))]);
        keys.forEach((key, i) => {
          const s = this._song(key, metas[i].title); s.info = this._valid(metas[i].info); s.stored = !!metas[i].stored;
          if (s.stored) this._list(s);
        });
        this.playlists = lists || [];
      } catch (e) { console.warn(e); this.onError('This browser does not let PocketDJ save songs. They stay until you close it.'); }
      this.analyse(this.songs.filter(s => !s.info));
      this.changed();
    }
    _valid(info) { return info && info.v === window.Analysis.VERSION ? info : null; }
    _song(key, title) {
      let s = this.known.get(key);
      if (!s) this.known.set(key, s = { key, title, info: null, file: null, stored: false, listed: false, state: '' });
      return s;
    }
    _list(s) { if (!s.listed) { s.listed = true; this.songs.push(s); } }
    _saveSong(s) { return tx('songs', 'readwrite', st => st.put({ title: s.title, info: s.info, stored: s.stored }, s.key)).catch(e => console.warn(e)); }
    _savePlaylists() { tx('kv', 'readwrite', s => s.put(this.playlists, 'playlists')).catch(e => console.warn(e)); this.changed(); }
    loadFolders() { return tx('kv', 'readonly', s => s.get('folders')).then(v => v || []).catch(() => []); }
    saveFolders(f) { return tx('kv', 'readwrite', s => s.put(f, 'folders')).catch(() => {}); }

    // ---------- songs ----------
    has(s) { return !!(s.file || s.stored); }
    async file(s) {
      if (s.file) return s.file;
      const f = s.stored && await tx('files', 'readonly', st => st.get(s.key));
      if (!f) throw new Error('missing file');
      return f;
    }
    // Adds audio files and returns their songs. keep: store a copy, for files the app can't open again by itself.
    async addFiles(files, keep) {
      const out = [];
      for (const f of files) {
        if (!AUDIO.test(f.name) && !/^audio\//.test(f.type)) continue;
        const s = this._song(f.name + '|' + f.size, f.name.replace(/\.[^.]+$/, ''));
        if (!s.stored) s.file = f;
        this._list(s); if (!out.includes(s)) out.push(s);
      }
      if (!out.length && files.length) this.onError('No songs found there. MP3, M4A, WAV, FLAC and OGG work.');
      this.changed();
      if (keep) { this.keep(out); this.analyse(out); }
      return out;
    }
    // store copies, one at a time
    keep(songs) {
      this._keeping = (this._keeping || Promise.resolve()).then(async () => {
        if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
        for (const s of songs) {
          if (s.stored || !s.file) continue;
          try { await tx('files', 'readwrite', st => st.put(s.file, s.key)); s.stored = true; s.file = null; await this._saveSong(s); }
          catch (e) { console.warn(e); this.onError('Not enough space to save every song. The rest stay until you close PocketDJ.'); return; }
          if (!s.listed) this._drop(s); // removed while it was being saved
        }
      });
      return this._keeping;
    }
    _drop(s) {
      s.stored = false; s.file = null; this.known.delete(s.key);
      tx('files', 'readwrite', st => st.delete(s.key)).catch(() => {}); tx('songs', 'readwrite', st => st.delete(s.key)).catch(() => {});
    }
    // forget songs everywhere, playlists included
    remove(songs) {
      const keys = new Set(songs.map(s => s.key));
      songs.forEach(s => { s.listed = false; this._drop(s); });
      this.songs = this.songs.filter(s => !keys.has(s.key));
      this.queue = this.queue.filter(s => !keys.has(s.key));
      this.playlists.forEach(p => { p.songs = p.songs.filter(k => !keys.has(k)); });
      this._savePlaylists();
    }

    // ---------- playlists ----------
    list(id) { return this.playlists.find(p => p.id === id) || null; }
    // songs of a playlist, or of the whole library for null
    songsIn(id) { const p = id && this.list(id); return p ? p.songs.map(k => this.known.get(k)).filter(Boolean) : this.songs; }
    create(name) { const p = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name, songs: [] }; this.playlists.push(p); this._savePlaylists(); return p; }
    rename(id, name) { this.list(id).name = name; this._savePlaylists(); }
    deleteList(id) { this.playlists = this.playlists.filter(p => p.id !== id); this._savePlaylists(); }
    // returns how many were new in it
    addTo(id, songs) {
      const p = this.list(id), add = songs.filter(s => !p.songs.includes(s.key));
      p.songs.push(...add.map(s => s.key)); this._savePlaylists();
      add.forEach(s => this._saveSong(s)); this.analyse(add, true);
      return add.length;
    }
    removeFrom(id, songs) { const p = this.list(id), k = songs.map(s => s.key); p.songs = p.songs.filter(x => !k.includes(x)); this._savePlaylists(); }
    // put songs in front of song `before` (null = at the end)
    move(id, songs, before) {
      const p = this.list(id), k = songs.map(s => s.key); if (before && k.includes(before.key)) return;
      const rest = p.songs.filter(x => !k.includes(x)), at = before ? rest.indexOf(before.key) : rest.length;
      rest.splice(at, 0, ...p.songs.filter(x => k.includes(x))); p.songs = rest; this._savePlaylists();
    }

    // ---------- analysis ----------
    analyse(songs, first) {
      const add = songs.filter(s => !s.info && s.state !== 'work' && this.has(s));
      if (!add.length) return;
      add.forEach(s => { s.state = 'wait'; });
      const rest = this.queue.filter(s => !add.includes(s));
      this.queue = first ? [...add, ...rest] : [...rest, ...add];
      this.changed(); this._work();
    }
    async _work() {
      if (this._busy) return; this._busy = true;
      for (let s; (s = this.queue.shift());) {
        if (s.info) { s.state = ''; continue; }
        s.state = 'work'; this.changed();
        try {
          const data = await (await this.file(s)).arrayBuffer();
          // decoding at half the usual rate halves time and memory; very old browsers only take the full rate
          const OC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
          let oc; try { oc = new OC(1, 1, 22050); } catch (e) { oc = new OC(1, 1, 44100); }
          const buf = await new Promise((res, rej) => { const p = oc.decodeAudioData(data, res, rej); if (p && p.then) p.then(res, rej); });
          this.learned(s, await window.DJ.analyseBuffer(buf));
        } catch (e) { console.warn(s.title, e); s.state = 'bad'; }
        this.changed();
      }
      this._busy = false;
    }
    learned(s, info) { s.info = info; s.state = ''; if (s.listed) this._saveSong(s); this.changed(); }
    get pending() { return this.queue.length + (this._busy ? 1 : 0); }
  }

  window.Music = Music;
})();
