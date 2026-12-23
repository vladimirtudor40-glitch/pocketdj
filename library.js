/* PocketDJ desktop music library: playlists on the left, songs on the right.
 * Folders are remembered between visits where the browser supports it (Chrome, Edge).
 * Exposes window.Library.
 */
(function () {
  'use strict';
  const { $, fmt, toast, ask, menu, newPlaylist } = window.UI;
  const { Keys } = window.DJ;
  const AUDIO = /\.(mp3|m4a|aac|wav|flac|ogg|opus)$/i;
  const val = {
    title: s => s.title, bpm: s => s.info && s.info.bpm, dur: s => s.info ? s.info.dur : s.dur,
    key: s => s.info && s.info.tonic != null ? Keys.number(Keys.scaleOf(s.info)) + (s.info.minor ? 0 : 0.5) : null,
  };

  class Library {
    // o: { music, onLoad(song, deckId or null), onView() }
    constructor(o) {
      Object.assign(this, o);
      this.view = null;                   // playlist id, or null for all songs
      this.shown = []; this.selected = null; this.sel = new Set();
      this.sort = { by: 'title', dir: 1 };
      this.folders = [];
      this.list = $('#libList');
      this._bind();
      this.music.onChange(() => { this.render(); this._readLengths(); });
      this.render();
    }

    _bind() {
      $('#addFiles').onclick = () => $('#filePick').click();
      $('#filePick').onchange = e => { this.addFiles([...e.target.files], true); e.target.value = ''; };
      $('#addFolder').onclick = () => this.pickFolder();
      $('#dirPick').onchange = e => { this.addFiles([...e.target.files], false); e.target.value = ''; };
      $('#libMore').onclick = () => this._more(this.view);
      $('#search').oninput = () => this.render();
      document.querySelectorAll('.lib-head [data-sort]').forEach(b => b.onclick = () => {
        const by = b.dataset.sort;
        this.sort = { by, dir: this.sort.by === by ? -this.sort.dir : 1 };
        this.render();
      });

      const rowSong = e => { const r = e.target.closest('.lib-row'); return r && r._song; };
      this.list.addEventListener('click', e => {
        const s = rowSong(e); if (!s) return;
        const b = e.target.closest('button');
        if (b && b.dataset.load) { this.select(s); this.onLoad(s, b.dataset.load); }
        else if (b) { const songs = this.sel.has(s) ? this._selection() : [s]; this.view ? this.music.removeFrom(this.view, songs) : this._addMenu(songs); }
        else if (e.shiftKey && this.selected) {
          const a = this.shown.indexOf(this.selected), z = this.shown.indexOf(s);
          this.sel = new Set(this.shown.slice(Math.min(a, z), Math.max(a, z) + 1)); this._marks();
        } else if (e.ctrlKey || e.metaKey) { this.sel.has(s) ? this.sel.delete(s) : this.sel.add(s); this.selected = s; this._marks(); }
        else this.select(s);
      });
      this.list.addEventListener('dblclick', e => { const s = rowSong(e); if (s && !e.target.closest('button')) this.onLoad(s, null); });
      this.list.addEventListener('contextmenu', e => {
        const s = rowSong(e); if (!s) return; e.preventDefault();
        if (!this.sel.has(s)) this.select(s);
        const songs = this._selection(), n = songs.length === 1 ? s.title : songs.length + ' songs';
        menu(n, [
          { label: 'Add to playlist…', run: () => this._addMenu(songs) },
          ...(this.view ? [{ label: 'Remove from this playlist', run: () => this.music.removeFrom(this.view, songs) }] : []),
          { label: 'Remove from PocketDJ', warn: true, run: () => this.music.remove(songs) },
        ]);
      });

      // ---- dragging songs: onto a deck (pc.js), onto a playlist, or up and down inside one ----
      this.list.addEventListener('dragstart', e => {
        const s = rowSong(e); if (!s) return;
        if (!this.sel.has(s)) this.select(s);
        this.dragged = s; this.dragSet = this._selection(); e.dataTransfer.effectAllowed = 'copyMove'; e.dataTransfer.setData('text/plain', s.title);
      });
      this.list.addEventListener('dragend', () => { this.dragged = null; this._line(null); });
      const canOrder = () => this.dragged && this.view && this.sort.by === 'order' && this.sort.dir > 0 && !$('#search').value;
      this.list.addEventListener('dragover', e => { if (canOrder()) { e.preventDefault(); this._line(e.target.closest('.lib-row') || this.list); } });
      this.list.addEventListener('dragleave', () => this._line(null));
      this.list.addEventListener('drop', e => {
        if (!canOrder()) return; e.preventDefault(); e.stopPropagation();
        this.music.move(this.view, this.dragSet, rowSong(e)); this.dragged = null; this._line(null);
      });
      const side = $('#lists'), item = e => e.target.closest('[data-list]');
      side.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; b.id === 'newList' ? this._new() : this.show(b.dataset.list || null); });
      side.addEventListener('contextmenu', e => { const b = item(e); if (b) { e.preventDefault(); this._more(b.dataset.list || null); } });
      side.addEventListener('dblclick', e => { const b = item(e); if (b && b.dataset.list) this._rename(b.dataset.list); });
      let over = null; const mark = b => { if (over) over.classList.remove('over'); over = b; if (b) b.classList.add('over'); };
      side.addEventListener('dragover', e => { const b = e.target.closest('button'); if (this.dragged && b && b.dataset.list !== '') { e.preventDefault(); mark(b); } else mark(null); });
      side.addEventListener('dragleave', () => mark(null));
      side.addEventListener('drop', e => {
        const b = e.target.closest('button'); mark(null); if (!this.dragged || !b) return;
        e.preventDefault(); e.stopPropagation(); const songs = this.dragSet; this.dragged = null;
        if (b.id === 'newList') newPlaylist(this.music, songs).then(() => this.render()); else if (b.dataset.list) this._add(b.dataset.list, songs);
      });
    }
    _line(el) { if (this._l === el) return; if (this._l) this._l.classList.remove('drop-at'); this._l = el; if (el) el.classList.add('drop-at'); }

    // ---------- playlists ----------
    show(id) { this.view = id; this.sort = { by: id ? 'order' : 'title', dir: 1 }; this.sel.clear(); this.selected = null; $('#search').value = ''; this.list.scrollTop = 0; this.render(); this.onView(); }
    async _new() { const p = await newPlaylist(this.music); if (p) this.show(p.id); }
    async _rename(id) { const n = await ask({ title: 'Rename playlist', input: this.music.list(id).name, ok: 'RENAME' }); if (n) this.music.rename(id, n); }
    _add(id, songs) { const n = this.music.addTo(id, songs), name = this.music.list(id).name; this._keepLoose(songs); toast(n ? `${n} ${n === 1 ? 'song' : 'songs'} added to ${name}` : `Already in ${name}`); }
    // playlist songs that don't come from a remembered folder need a copy to survive a restart
    _keepLoose(songs) { this.music.keep(songs.filter(s => !s.inFolder)); }
    _addMenu(songs) {
      menu('Add to playlist', [...this.music.playlists.filter(p => p.id !== this.view).map(p => ({ label: p.name, run: () => this._add(p.id, songs) })),
        { label: '+ New playlist', run: async () => { if (await newPlaylist(this.music, songs)) this._keepLoose(songs); } }]);
    }
    _more(id) {
      if (id) {
        const p = this.music.list(id);
        menu(p.name, [{ label: 'Rename', run: () => this._rename(id) },
          { label: 'Delete playlist', warn: true, run: async () => { if (await ask({ title: `Delete ${p.name}?`, text: 'The songs stay in PocketDJ.', ok: 'DELETE' })) { this.music.deleteList(id); if (this.view === id) this.show(null); } } }]);
      } else {
        const left = this.music.songs.filter(s => !s.info).length;
        menu('All songs', [...(left ? [{ label: `Analyse BPM and key (${left})`, run: () => this.music.analyse(this.music.songs) }] : []),
          { label: 'Clear list', warn: true, run: async () => {
            if (!await ask({ title: 'Clear the song list?', text: 'Songs also leave your playlists. The files on this computer stay where they are.', ok: 'CLEAR' })) return;
            this.folders = []; this.music.saveFolders([]); this.sel.clear(); this.selected = null; this.music.remove(this.music.songs.slice());
          } }]);
      }
    }

    // ---------- adding songs ----------
    // new songs also go into the playlist on screen
    async addFiles(files, keep, inFolder) {
      const view = this.view, out = await this.music.addFiles(files, keep);
      if (inFolder) out.forEach(s => { s.inFolder = true; });
      if (view && out.length && this.music.list(view)) { this.music.addTo(view, out); this._keepLoose(out); }
      return out;
    }

    async pickFolder() {
      if (!window.showDirectoryPicker) { $('#dirPick').click(); return; }
      let h;
      try { h = await window.showDirectoryPicker({ id: 'music', startIn: 'music' }); } catch (e) { return; } // cancelled
      await this.addFolder(h);
    }

    async addFolder(handle) {
      let known = false;
      for (const f of this.folders) if (await f.isSameEntry(handle)) known = true;
      if (!known) { this.folders.push(handle); this.music.saveFolders(this.folders); }
      const files = await this._scan(handle); if (files) await this.addFiles(files, false, true);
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
      try { await walk(handle); } catch (e) { toast(`Couldn't open the folder ${handle.name}. Add it again if it was moved.`, 4000); return null; }
      if (!files.length) { toast('No songs found in ' + handle.name); return null; }
      toast(`${files.length} ${files.length === 1 ? 'song' : 'songs'} in ${handle.name}`);
      return files;
    }

    // call from a click: the browser may ask to allow the remembered folders again
    async restore() {
      this.folders = await this.music.loadFolders();
      for (const f of this.folders) {
        try {
          if (await f.requestPermission({ mode: 'read' }) !== 'granted') continue;
          const files = await this._scan(f); if (!files) continue;
          (await this.music.addFiles(files, false)).forEach(s => { s.inFolder = true; });
        } catch (e) { console.warn(e); }
      }
      // playlist songs that were not analysed before the last visit ended
      this.music.playlists.forEach(p => this.music.analyse(this.music.songsIn(p.id)));
    }

    // files and folders dropped from the desktop; must be called directly in the drop event
    async drop(dt) {
      const items = [...dt.items].filter(i => i.kind === 'file');
      if (!items.length || !items[0].getAsFileSystemHandle) return this.addFiles([...dt.files], true);
      const plain = [...dt.files];
      const handles = await Promise.all(items.map(i => i.getAsFileSystemHandle().catch(() => null)));
      const dirs = handles.filter(h => h && h.kind === 'directory');
      const out = dirs.length === items.length ? [] : await this.addFiles(plain.filter(f => !dirs.some(d => d.name === f.name)), true);
      for (const d of dirs) await this.addFolder(d);
      return out;
    }

    // lengths of songs that are not analysed come from the file headers, one at a time so nothing stutters
    async _readLengths() {
      if (this._reading) return; this._reading = true;
      const a = document.createElement('audio'); a.preload = 'metadata';
      for (let s; (s = this.music.songs.find(x => x.dur == null && !x.info && x.file));) {
        const url = URL.createObjectURL(s.file);
        s.dur = await new Promise(res => {
          const t = setTimeout(() => res(0), 4000);
          a.onloadedmetadata = () => { clearTimeout(t); res(isFinite(a.duration) ? a.duration : 0); };
          a.onerror = () => { clearTimeout(t); res(0); };
          a.src = url;
        });
        URL.revokeObjectURL(url);
        if (s.row) this._fill(s);
      }
      a.removeAttribute('src'); this._reading = false;
    }

    // ---------- list ----------
    _selection() { return this.shown.filter(s => this.sel.has(s)); }
    _marks() { this.shown.forEach(s => s.row.classList.toggle('sel', this.sel.has(s))); }
    select(s, scroll) {
      this.selected = s; this.sel = new Set(s ? [s] : []); this._marks();
      if (s && s.row && scroll) s.row.scrollIntoView({ block: 'nearest' });
    }
    move(d) {
      if (!this.shown.length) return;
      const i = this.shown.indexOf(this.selected);
      this.select(this.shown[i < 0 ? 0 : Math.min(this.shown.length - 1, Math.max(0, i + d))], true);
    }
    // which song is on which deck, as { A: song, B: song }
    setLoaded(m) { this.loaded = m; this.shown.forEach(s => this._mark(s)); }
    _mark(s) {
      const l = this.loaded || {};
      s.row.querySelectorAll('[data-load]').forEach(b => b.classList.toggle('on', l[b.dataset.load] === s));
    }

    _row(s) {
      const r = document.createElement('div'); r.className = 'lib-row'; r.draggable = true; r._song = s;
      r.innerHTML = '<span class="l-n"></span><span class="l-title"></span><span></span><span class="l-key"></span><span></span><span class="l-load"><button data-load="A" title="Load on deck A">A</button><button data-load="B" title="Load on deck B">B</button><button class="l-act"></button></span>';
      r.children[1].textContent = s.title;
      return s.row = r;
    }
    _fill(s) {
      const c = s.row.children, i = s.info, wait = { wait: '…', work: 'analysing', bad: 'unreadable' }[s.state], d = val.dur(s);
      c[2].textContent = i && i.bpm ? i.bpm.toFixed(1) : i ? '—' : wait || '—';
      c[3].textContent = i && i.tonic != null ? `${Keys.code(i.tonic, i.minor)} · ${Keys.name(i.tonic, i.minor)}` : '—';
      c[4].textContent = d ? fmt(d) : '—';
      s.row.classList.toggle('gone', !this.music.has(s));
      s.row.title = this.music.has(s) ? '' : 'The file is not here right now. Add its folder again.';
    }

    render() {
      const { music } = this; if (this.view && !music.list(this.view)) this.view = null;
      const songs = music.songsIn(this.view), words = $('#search').value.toLowerCase().split(/\s+/).filter(Boolean), { by, dir } = this.sort;
      const order = new Map(songs.map((s, i) => [s, i]));
      this.shown = songs.filter(s => { const t = s.title.toLowerCase(); return words.every(w => t.includes(w)); });
      this.shown.sort((a, b) => {
        if (by === 'order') return dir * (order.get(a) - order.get(b));
        const byTitle = a.title.localeCompare(b.title, undefined, { numeric: true });
        if (by === 'title') return dir * byTitle;
        const x = val[by](a), y = val[by](b);
        if (!x || !y) return (x ? 0 : 1) - (y ? 0 : 1) || byTitle; // unknown values last
        return dir * (x - y) || byTitle;
      });
      this.list.replaceChildren(...this.shown.map(s => {
        const r = s.row || this._row(s), act = r.querySelector('.l-act');
        r.children[0].textContent = this.view ? order.get(s) + 1 : '';
        act.textContent = this.view ? '×' : '+'; act.title = this.view ? 'Remove from this playlist' : 'Add to a playlist';
        this._fill(s); r.classList.toggle('sel', this.sel.has(s)); this._mark(s);
        return r;
      }));
      document.querySelectorAll('.lib-head [data-sort]').forEach(b => { b.dataset.dir = b.dataset.sort === by ? (dir > 0 ? '↑' : '↓') : ''; });
      const lib = $('#lib'), n = songs.length;
      lib.classList.toggle('empty', !n); lib.classList.toggle('in-list', !!this.view);
      $('#libEmpty').firstChild.textContent = this.view ? 'This playlist is empty' : 'No songs yet';
      $('#libEmpty').lastChild.textContent = this.view ? 'Drop songs or a folder here, or drag songs from All songs onto the playlist name.' : 'Drop songs or a folder here, or drop a song straight onto a deck.';
      $('.lib-head').style.paddingRight = 16 + this.list.offsetWidth - this.list.clientWidth + 'px'; // line up with the rows beside the scrollbar
      const p = music.pending;
      $('#libCount').textContent = p ? `Analysing, ${p} left` : !n ? '' : this.shown.length < n ? `${this.shown.length} of ${n}` : `${n} ${n === 1 ? 'song' : 'songs'}`;

      const side = $('#lists'), top = side.scrollTop;
      const item = (id, name, count) => { const b = document.createElement('button'); b.dataset.list = id || ''; b.classList.toggle('on', id === this.view); b.append(document.createElement('span'), document.createElement('i')); b.firstChild.textContent = name; b.lastChild.textContent = count || ''; return b; };
      const key = JSON.stringify([this.view, music.songs.length, music.playlists.map(x => [x.id, x.name, x.songs.length])]);
      if (key === this._sideKey) return; this._sideKey = key; // rebuilt only on change, so double-clicks work
      const add = document.createElement('button'); add.id = 'newList'; add.textContent = '+ New playlist';
      side.replaceChildren(item(null, 'All songs', music.songs.length), ...music.playlists.map(x => item(x.id, x.name, x.songs.length)), add);
      side.scrollTop = top;
    }
  }

  window.Library = Library;
})();
