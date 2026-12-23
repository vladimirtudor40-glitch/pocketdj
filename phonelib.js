/* PocketDJ phone music view: playlists as tabs, songs with BPM and key, a menu per song.
 * Exposes window.PhoneLibrary.
 */
(function () {
  'use strict';
  const { $, fmt, toast, ask, menu, newPlaylist } = window.UI;
  const { Keys } = window.DJ;

  class PhoneLibrary {
    // o: { music, onLoad(song, deckId), onView() }
    constructor(o) {
      Object.assign(this, o);
      this.view = null; this.rows = new Map();
      $('#addSongs').onclick = () => $('#filePick').click();
      $('#filePick').onchange = async e => {
        const files = [...e.target.files]; e.target.value = ''; if (!files.length) return;
        const view = this.view, out = await this.music.addFiles(files, true);
        if (view && this.music.list(view)) this.music.addTo(view, out);
        if (out.length) toast(`${out.length} ${out.length === 1 ? 'song' : 'songs'} added`);
      };
      $('#lists').addEventListener('click', e => {
        const b = e.target.closest('button'); if (!b) return;
        if (b.id === 'newList') newPlaylist(this.music).then(p => p && this.show(p.id));
        else if (b.dataset.list === (this.view || '') && this.view) this._listMenu(this.view);
        else this.show(b.dataset.list || null);
      });
      $('#songList').addEventListener('click', e => {
        const r = e.target.closest('.song'), b = e.target.closest('button'); if (!r || !b) return;
        if (b.dataset.load) this.onLoad(r._song, b.dataset.load); else this._songMenu(r._song);
      });
      this.music.onChange(() => this.render()); this.render();
    }
    show(id) { this.view = id; $('#songList').scrollTop = 0; this.render(); this.onView(); }
    setLoaded(m) { this.loaded = m; this.render(); }

    _listMenu(id) {
      const p = this.music.list(id);
      menu(p.name, [
        { label: 'Rename', run: async () => { const n = await ask({ title: 'Rename playlist', input: p.name, ok: 'RENAME' }); if (n) this.music.rename(id, n); } },
        { label: 'Delete playlist', warn: true, run: async () => { if (await ask({ title: `Delete ${p.name}?`, text: 'The songs stay in All songs.', ok: 'DELETE' })) { this.music.deleteList(id); this.show(null); } } }]);
    }
    _songMenu(s) {
      const { music, view } = this, songs = music.songsIn(view), at = songs.indexOf(s);
      const items = music.playlists.filter(p => !p.songs.includes(s.key)).map(p => ({ label: `Add to ${p.name}`, run: () => { music.addTo(p.id, [s]); toast(`Added to ${p.name}`); } }));
      items.push({ label: 'Add to a new playlist', run: () => newPlaylist(music, [s]) });
      if (view) {
        if (at > 0) items.unshift({ label: 'Move up', run: () => music.move(view, [s], songs[at - 1]) });
        if (at < songs.length - 1) items.splice(at > 0 ? 1 : 0, 0, { label: 'Move down', run: () => music.move(view, [s], songs[at + 2] || null) });
        items.push({ label: 'Remove from this playlist', run: () => music.removeFrom(view, [s]) });
      }
      items.push({ label: 'Delete from PocketDJ', warn: true, run: async () => { if (await ask({ title: 'Delete this song?', text: `${s.title} also leaves your playlists. The original file stays on your phone.`, ok: 'DELETE' })) music.remove([s]); } });
      menu(s.title, items);
    }

    render() {
      const { music } = this; if (this.view && !music.list(this.view)) this.view = null;
      const songs = music.songsIn(this.view), l = this.loaded || {};
      const tab = (id, name) => { const b = document.createElement('button'); b.className = 'pill sm'; b.dataset.list = id || ''; b.textContent = name; b.classList.toggle('on', id === this.view); return b; };
      const add = tab('', '+ NEW'); add.id = 'newList'; add.classList.remove('on');
      const lists = $('#lists'), x = lists.scrollLeft;
      lists.replaceChildren(tab(null, 'All songs'), ...music.playlists.map(p => tab(p.id, p.name)), add); lists.scrollLeft = x;
      $('#songList').replaceChildren(...songs.map(s => {
        let r = this.rows.get(s.key);
        if (!r) {
          r = document.createElement('div'); r.className = 'song'; this.rows.set(s.key, r);
          r.innerHTML = '<div class="s-t"><b></b><span></span></div><button data-load="A" aria-label="Load on deck A">A</button><button data-load="B" aria-label="Load on deck B">B</button><button class="s-m" aria-label="More">•••</button>';
          r.querySelector('b').textContent = s.title;
        }
        r._song = s; const i = s.info;
        r.querySelector('span').textContent = i ? [i.tonic != null && `${Keys.code(i.tonic, i.minor)} · ${Keys.name(i.tonic, i.minor)}`, i.bpm && i.bpm.toFixed(1) + ' BPM', fmt(i.dur)].filter(Boolean).join('   ')
          : { work: 'Analysing…', bad: "Couldn't read this file" }[s.state] || 'Waiting for analysis';
        r.querySelectorAll('[data-load]').forEach(b => b.classList.toggle('on', l[b.dataset.load] === s));
        return r;
      }));
      const p = music.pending, n = songs.length;
      $('#songEmpty').hidden = !!n;
      $('#songEmpty').textContent = this.view ? 'This playlist is empty. Add songs from your phone, or use ••• next to a song in All songs.' : 'Add songs from your phone. They stay in PocketDJ, so you only pick them once.';
      $('#songCount').textContent = p ? `Analysing BPM and key, ${p} left` : n ? `${n} ${n === 1 ? 'song' : 'songs'}` : 'Songs and playlists';
    }
  }
  window.PhoneLibrary = PhoneLibrary;
})();
