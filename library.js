/* PocketDJ desktop music library: song list from local files and folders.
 * Folders are remembered between visits where the browser supports it (Chrome, Edge).
 * Exposes window.Library.
 */
(function () {
  'use strict';
  const { $, fmt, toast } = window.UI;
  const AUDIO = /\.(mp3|m4a|aac|wav|flac|ogg|opus)$/i;

  // ---------- small stores: folder handles in IndexedDB, detected BPMs in localStorage ----------
  function idb(mode, fn) {
    return new Promise((res, rej) => {
      const open = indexedDB.open('pocketdj', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('kv');
      open.onerror = () => rej(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction('kv', mode), rq = fn(tx.objectStore('kv'));
        tx.oncomplete = () => { open.result.close(); res(rq.result); };
        tx.onabort = tx.onerror = () => { open.result.close(); rej(tx.error); };
      };
    });
  }
  const loadFolders = () => idb('readonly', s => s.get('folders')).then(v => v || []).catch(() => []);
  const saveFolders = f => idb('readwrite', s => s.put(f, 'folders')).catch(() => {});
  let bpms = {};
  try { bpms = JSON.parse(localStorage.getItem('pocketdj-bpm')) || {}; } catch (e) {}

  class Library {
    // o.onLoad(song, deckId or null) is called when the user asks to put a song on a deck
    constructor(o) {
      this.onLoad = o.onLoad;
      this.songs = []; this.keys = new Set(); this.shown = []; this.selected = null;
      this.sort = { by: 'title', dir: 1 };
      this.folders = [];
      this.list = $('#libList');
      this._bind();
      this.render();
    }

    _bind() {
      $('#addFiles').onclick = () => $('#filePick').click();
      $('#filePick').onchange = e => { this.addFiles([...e.target.files]); e.target.value = ''; };
      $('#addFolder').onclick = () => this.pickFolder();
      $('#dirPick').onchange = e => { this.addFiles([...e.target.files]); e.target.value = ''; };
      $('#libClear').onclick = () => { this.songs = []; this.keys.clear(); this.selected = null; this.folders = []; saveFolders([]); this.render(); };
      $('#search').oninput = () => this.render();
      document.querySelectorAll('.lib-head [data-sort]').forEach(b => b.onclick = () => {
        const by = b.dataset.sort;
        this.sort = { by, dir: this.sort.by === by ? -this.sort.dir : 1 };
        this.render();
      });
      const rowSong = e => { const r = e.target.closest('.lib-row'); return r && r._song; };
      this.list.addEventListener('click', e => {
        const s = rowSong(e); if (!s) return;
        this.select(s);
        const b = e.target.closest('[data-load]'); if (b) this.onLoad(s, b.dataset.load);
      });
      this.list.addEventListener('dblclick', e => { const s = rowSong(e); if (s && !e.target.closest('[data-load]')) this.onLoad(s, null); });
      this.list.addEventListener('dragstart', e => {
        const s = rowSong(e); if (!s) return;
        this.dragged = s; e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', s.title);
      });
      this.list.addEventListener('dragend', () => { this.dragged = null; });
    }

    // ---------- adding songs ----------
    // returns the library entries for the audio files among `files` (existing ones included)
    addFiles(files) {
      const out = [];
      for (const f of files) {
        if (!AUDIO.test(f.name) && !/^audio\//.test(f.type)) continue;
        const key = f.name + '|' + f.size;
        let s = this.keys.has(key) && this.songs.find(x => x.key === key);
        if (!s) {
          s = { key, file: f, title: f.name.replace(/\.[^.]+$/, ''), bpm: bpms[key] || null, dur: null };
          this.songs.push(s); this.keys.add(key);
        }
        out.push(s);
      }
      if (!out.length && files.length) toast('No songs found there. MP3, M4A, WAV, FLAC and OGG work.');
      this.render(); this._readLengths();
      return out;
    }

    async pickFolder() {
      if (!window.showDirectoryPicker) { $('#dirPick').click(); return; }
      let h;
      try { h = await window.showDirectoryPicker({ id: 'music', startIn: 'music' }); } catch (e) { return; } // cancelled
      await this.addFolder(h);
    }

    async addFolder(handle) {
      for (const f of this.folders) if (await f.isSameEntry(handle)) { await this._scan(handle); return; }
      this.folders.push(handle); saveFolders(this.folders);
      await this._scan(handle);
    }

    async _scan(handle) {
      const files = [];
      const walk = async dir => {
        for await (const h of dir.values()) {
          if (h.kind === 'directory') await walk(h);
          else if (AUDIO.test(h.name)) { try { files.push(await h.getFile()); } catch (e) {} }
        }
      };
      toast('Reading ' + handle.name + '…', 8000);
      try { await walk(handle); } catch (e) { toast(`Couldn't open the folder ${handle.name}. Add it again if it was moved.`, 4000); return; }
      if (!files.length) { toast('No songs found in ' + handle.name); return; }
      this.addFiles(files);
      toast(`${files.length} ${files.length === 1 ? 'song' : 'songs'} in ${handle.name}`);
    }

    // call from a click: the browser may ask to allow the remembered folders again
    async restore() {
      this.folders = await loadFolders();
      for (const f of this.folders) {
        try { if (await f.requestPermission({ mode: 'read' }) === 'granted') await this._scan(f); } catch (e) { console.warn(e); }
      }
    }

    // files and folders dropped from the desktop; must be called directly in the drop event
    async drop(dt) {
      const items = [...dt.items].filter(i => i.kind === 'file');
      if (!items.length || !items[0].getAsFileSystemHandle) return this.addFiles([...dt.files]);
      const plain = [...dt.files];
      const handles = await Promise.all(items.map(i => i.getAsFileSystemHandle().catch(() => null)));
      const dirs = handles.filter(h => h && h.kind === 'directory');
      const out = dirs.length === items.length ? [] : this.addFiles(plain.filter(f => !dirs.some(d => d.name === f.name)));
      for (const d of dirs) await this.addFolder(d);
      return out;
    }

    // song lengths come from the file headers, one at a time so nothing stutters
    async _readLengths() {
      if (this._reading) return; this._reading = true;
      const a = document.createElement('audio'); a.preload = 'metadata';
      for (let s; (s = this.songs.find(x => x.dur == null));) {
        const url = URL.createObjectURL(s.file);
        s.dur = await new Promise(res => {
          const t = setTimeout(() => res(0), 4000);
          a.onloadedmetadata = () => { clearTimeout(t); res(isFinite(a.duration) ? a.duration : 0); };
          a.onerror = () => { clearTimeout(t); res(0); };
          a.src = url;
        });
        URL.revokeObjectURL(url);
        if (s.row) s.row.children[2].textContent = s.dur ? fmt(s.dur) : '—';
      }
      a.removeAttribute('src'); this._reading = false;
    }

    // a deck finished loading the song: keep what it found out
    learned(song, deck) {
      song.dur = deck.duration; song.bpm = deck.bpm;
      if (deck.bpm) { bpms[song.key] = deck.bpm; try { localStorage.setItem('pocketdj-bpm', JSON.stringify(bpms)); } catch (e) {} }
      this.render();
    }

    // ---------- list ----------
    select(s, scroll) {
      if (this.selected && this.selected.row) this.selected.row.classList.remove('sel');
      this.selected = s;
      if (s && s.row) { s.row.classList.add('sel'); if (scroll) s.row.scrollIntoView({ block: 'nearest' }); }
    }
    move(d) {
      if (!this.shown.length) return;
      const i = this.shown.indexOf(this.selected);
      this.select(this.shown[i < 0 ? 0 : Math.min(this.shown.length - 1, Math.max(0, i + d))], true);
    }
    // which song is on which deck, as { A: song, B: song }
    setLoaded(m) { this.loaded = m; this.songs.forEach(s => this._mark(s)); }
    _mark(s) {
      if (!s.row) return;
      const l = this.loaded || {};
      s.row.querySelectorAll('[data-load]').forEach(b => b.classList.toggle('on', l[b.dataset.load] === s));
    }

    _row(s) {
      const r = document.createElement('div'); r.className = 'lib-row'; r.draggable = true; r._song = s;
      r.innerHTML = '<span class="l-title"></span><span></span><span></span><span class="l-load"><button data-load="A" title="Load on deck A">A</button><button data-load="B" title="Load on deck B">B</button></span>';
      r.children[0].textContent = s.title;
      return s.row = r;
    }

    render() {
      const words = $('#search').value.toLowerCase().split(/\s+/).filter(Boolean), { by, dir } = this.sort;
      this.shown = this.songs.filter(s => { const t = s.title.toLowerCase(); return words.every(w => t.includes(w)); });
      this.shown.sort((a, b) => {
        const byTitle = a.title.localeCompare(b.title, undefined, { numeric: true });
        if (by === 'title') return dir * byTitle;
        if (!a[by] || !b[by]) return (a[by] ? 0 : 1) - (b[by] ? 0 : 1) || byTitle; // unknown values last
        return dir * (a[by] - b[by]) || byTitle;
      });
      this.list.replaceChildren(...this.shown.map(s => {
        const r = s.row || this._row(s);
        r.children[1].textContent = s.bpm ? s.bpm.toFixed(1) : '—';
        r.children[2].textContent = s.dur ? fmt(s.dur) : '—';
        r.classList.toggle('sel', s === this.selected); this._mark(s);
        return r;
      }));
      document.querySelectorAll('.lib-head [data-sort]').forEach(b => { b.dataset.dir = b.dataset.sort === by ? (dir > 0 ? '↑' : '↓') : ''; });
      const n = this.songs.length;
      $('#lib').classList.toggle('empty', !n);
      $('.lib-head').style.paddingRight = 16 + this.list.offsetWidth - this.list.clientWidth + 'px'; // line up with the rows beside the scrollbar
      $('#libCount').textContent = !n ? '' : this.shown.length < n ? `${this.shown.length} of ${n}` : `${n} ${n === 1 ? 'song' : 'songs'}`;
    }
  }

  window.Library = Library;
})();
