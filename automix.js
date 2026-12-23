/* PocketDJ automix: plays a playlist by itself, blending on the beat and, if wanted, all in one key.
 * Exposes window.Automix (the logic) and window.bindAutomix (its controls, same ids in both layouts).
 */
(function () {
  'use strict';
  const { $, clamp, fmt, toast, setText } = window.UI;
  const { Keys } = window.DJ;
  const MAX_STRETCH = 0.12;  // songs further apart in tempo than this are not beat-matched
  const ECHO_BEATS = 8;      // length of the echo change used for those
  const GLIDE_BEATS = 32;    // after a blend the new song returns to its own tempo over this long

  class Automix {
    // o: { mixer, music, load(song, deckId) -> Promise<bool>, setXF(x), getXF(), onChange() }
    constructor(o) {
      Object.assign(this, o);
      this.on = false; this.next = null; this.fade = null;
      this.opts = { sameKey: true, scale: 'auto', smart: false, beats: 32 };
      try { Object.assign(this.opts, JSON.parse(localStorage.getItem('pocketdj-automix'))); } catch (e) {}
      this.mixer.ticks.unshift(() => this.on && this.tick());
    }
    set(k, v) {
      this.opts[k] = v;
      try { localStorage.setItem('pocketdj-automix', JSON.stringify(this.opts)); } catch (e) {}
      if (this.on) { if (k === 'sameKey' || k === 'scale') this._applyKey(); if (k === 'smart' && !this.fade) this._dropNext(); }
      this.onChange();
    }
    get cur() { return this.mixer.decks[this.curId]; }
    get other() { return this.mixer.decks[this.curId === 'A' ? 'B' : 'A']; }
    songs() { return this.music.songsIn(this.list).filter(s => this.music.has(s) && s.state !== 'bad'); }
    // the scale everything is moved to
    mixScale(list) {
      if (this.opts.scale !== 'auto') return +this.opts.scale;
      return Keys.best(this.music.songsIn(list).map(s => Keys.scaleOf(s.info)).filter(v => v != null));
    }
    _applyKey() {
      const { mixer } = this;
      if (this.opts.sameKey && this.mixer.decks.A.pitch) {
        mixer.mixKey = this.mixScale(this.list);
        Object.values(mixer.decks).forEach(d => { if (!d.keyOn) d.setKey(true); });
      } else { mixer.mixKey = null; }
      mixer.keyTick();
    }

    // play playlist `list` (null = all songs), from `first` or its beginning; a deck that already plays goes on
    async start(list, first) {
      if (this.on) return;
      this.list = list;
      const playing = this.mixer.masterDeck() || Object.values(this.mixer.decks).find(d => d.playing);
      if (!this.songs().length) { toast(list ? 'Add songs to this playlist first' : 'Add songs first'); return; }
      await this.mixer.ready;
      this.on = true; this.played = new Set(); this.next = this.fade = this.glide = null; this.ended = false;
      this.curId = playing ? playing.id : 'A';
      this._applyKey(); this.onChange();
      if (!playing) {
        const all = this.songs(), song = first && all.includes(first) ? first : all[0];
        this.busy = true;
        const ok = await this.load(song, this.curId);
        this.busy = false;
        if (!this.on) return;
        this.played.add(song);
        if (!ok) { if (this.songs().some(s => !this.played.has(s))) { this.on = false; return this.start(list, this.songs().find(s => s !== song)); } this.stop(); return; }
        this._applyKey();
        const d = this.cur; d.syncOn = false; d.seek(this._in(d)); d.play();
      } else if (playing.song) this.played.add(playing.song);
      this.xfFrom = this.getXF(); this.xfAt = performance.now();
      if (navigator.wakeLock) navigator.wakeLock.request('screen').then(l => { this.on ? this.lock = l : l.release(); }).catch(() => {});
      this.onChange();
    }
    stop() {
      this.on = false;
      Object.values(this.mixer.decks).forEach(d => this._neutral(d));
      if (this.echo) this._echo(false);
      this.mixer.mixKey = null; this.next = this.fade = this.glide = null;
      if (this.lock) { this.lock.release().catch(() => {}); this.lock = null; }
      this.onChange();
    }
    _neutral(d) {
      const t = this.mixer.ctx.currentTime;
      d.autoLow.gain.setTargetAtTime(0, t, 0.03); d.autoGain.gain.setTargetAtTime(1, t, 0.03);
    }
    _echo(on) {
      const f = this.cur.fx;
      if (on) { this.echo = { fx: f, was: { ...f.state.echo } }; f.set('echo', true, 0.8); }
      else { const e = this.echo; this.echo = null; e.fx.set('echo', e.was.on, e.was.amount); }
    }

    // ---------- choosing what comes next ----------
    _cost(s) {
      const a = this.cur.song && this.cur.song.info, b = s.info; if (!b) return 1000;
      let c = 0;
      if (a && a.bpm && b.bpm) c += Math.abs(Math.log2(1 + this._stretch(b.bpm))) * 100;
      const ka = this.cur.scale, kb = Keys.scaleOf(b);
      if (ka != null && kb != null) c += this.mixer.mixKey != null ? Math.abs(Keys.shift(kb, this.mixer.mixKey)) : 3 * Keys.distance(Math.round(ka + this.cur.detune), kb);
      return c;
    }
    // tempo change a song of this bpm needs to follow the current deck
    _stretch(bpm) {
      const t = this.cur.effectiveBPM; if (!t || !bpm) return 9;
      let r = t / bpm; while (r > 1.42) r /= 2; while (r < 0.71) r *= 2;
      return r - 1;
    }
    _pick() {
      const all = this.songs(), left = all.filter(s => !this.played.has(s) && s !== this.cur.song);
      if (!left.length) return null;
      if (this.opts.smart) return left.reduce((a, b) => this._cost(b) < this._cost(a) ? b : a);
      const at = all.indexOf(this.cur.song);
      return left.find(s => all.indexOf(s) > at) || left[0];
    }
    _dropNext() { this.next = null; this.ended = false; }
    async _prepare() {
      const o = this.other; if (this.busy || o.playing) return; // the user is using that deck
      const song = this._pick();
      if (!song) { this.ended = true; this.onChange(); return; }
      this.busy = true;
      const ok = o.song === song && o.buffer ? true : await this.load(song, o.id);
      this.busy = false;
      if (!this.on) return;
      if (!ok) { this.played.add(song); return; }
      this.next = song; this._plan = null; this.onChange();
    }

    // ---------- where to mix ----------
    _bar(d, t, up) { // nearest bar line at or before / after t
      if (!d.bpm) return t;
      const b = 4 * d.beatLen(), n = (t - d.firstBeat) / b;
      return d.firstBeat + (up ? Math.ceil(n - 0.02) : Math.floor(n + 0.02)) * b;
    }
    _in(d) { return clamp(this._bar(d, d.info.start, true), 0, d.duration); }
    // when to leave the current song, and how
    plan(now) {
      const d = this.cur, o = this.other, pos = d.position(), end = d.info.end;
      const match = !!(d.bpm && o.bpm) && Math.abs(this._stretch(o.bpm)) <= MAX_STRETCH;
      const b = d.beatLen();
      // never more than a third of either song
      let beats = match ? this.opts.beats : ECHO_BEATS;
      while (match && beats > 8 && (beats * b > end / 3 || beats * o.beatLen() > o.duration / 3)) beats /= 2;
      const lead = pos + 0.45 * d._speed();
      let from = this._bar(d, end - beats * b);
      if (now || from < lead) from = this._bar(d, lead, true);
      if (from + beats * b > d.duration) beats = Math.max(1, Math.floor((d.duration - from) / b)); // started late: finish in time
      return { now, match, beats, from, to: from + beats * b };
    }
    mixNow() {
      if (!this.on || this.fade) return;
      if (!this.next || this.busy) { toast(this.ended ? 'No more songs in this playlist' : 'The next song is still loading'); return; }
      if (!this.cur.playing) { toast('Press play first'); return; }
      this._plan = this.plan(true); this.onChange();
    }

    // ---------- running, ~25x/s ----------
    tick() {
      const d = this.cur, o = this.other, t = this.mixer.ctx.currentTime;
      if (this.fade) return this._fadeTick();
      // bring the crossfader to the playing side
      const side = this.curId === 'A' ? 0 : 1;
      if (this.xfAt) {
        const p = clamp((performance.now() - this.xfAt) / 800, 0, 1);
        this.setXF(this.xfFrom + (side - this.xfFrom) * p); if (p === 1) this.xfAt = 0;
      }
      if (this.glide) this._glideTick();
      if (this.busy) return;
      if (this.next && o.song !== this.next && o.song) { this.next = o.song; this._plan = null; this.onChange(); } // another song was put on the deck by hand
      if (!this.next && !this.ended) { this._prepare(); return; }
      const done = d.buffer && !d.playing && d.position() >= d.duration - 0.05;
      if (done) {
        if (this.next) { // nothing left to blend with
          o.syncOn = false; o.seek(this._in(o)); this._swap(); this.xfFrom = this.getXF(); this.xfAt = performance.now(); this.cur.play();
        } else { toast('Automix finished the playlist', 4000); this.stop(); }
        return;
      }
      if (!this.next || !d.playing) return;
      const pos = d.position();
      // keep the plan fresh (seeks, tempo and length changes) until shortly before it starts
      if (!this._plan || pos > this._plan.from + 0.2 || (!this._plan.now && this._plan.from - pos > 3)) this._plan = this.plan(false);
      const wait = (this._plan.from - d._raw()) / d._speed();
      if (d.loop && this._plan.from >= d.loop.end) return; // a loop holds the mix until it is released
      if (wait > 0.35) return;
      // go
      const f = this.fade = this._plan, at = t + Math.max(0.02, wait);
      f.start = this._in(o); f.xf = this.getXF(); this.glide = null;
      if (f.match) {
        o.autoLow.gain.setValueAtTime(-24, t); f.low = false;
        o.syncOn = true; o.setTempo(o.followTempo(d), true);
        o.playAt(f.start, at);
      } else { o.syncOn = false; o.setTempo(0, true); this._echo(true); }
      this.onChange();
    }

    _fadeTick() {
      const f = this.fade, d = this.cur, o = this.other, t = this.mixer.ctx.currentTime, to = this.curId === 'A' ? 1 : 0;
      let p = (d.position() - f.from) / (f.to - f.from);
      if (!d.playing && d.position() >= d.duration - 0.05) p = 1;
      p = clamp(p, 0, 1);
      if (f.match) {
        if (!o.playing && d.playing && p < 1) { this.fade = null; this._neutral(o); this._dropNext(); this.onChange(); return; } // incoming song stopped by hand
        this.setXF(f.xf + (to - f.xf) * p);
        if (p >= 0.5 && !f.low) { // swap the bass half way, on the beat
          f.low = true;
          d.autoLow.gain.setTargetAtTime(-24, t, 0.06); o.autoLow.gain.setTargetAtTime(0, t, 0.06);
        }
      } else {
        // echo out for half the time (4 beats), then the new song drops in while the repeats fade
        const half = (f.from + f.to) / 2;
        if (!f.dropped && (p >= 1 || (half - d._raw()) / d._speed() < 0.3)) {
          f.dropped = true;
          const at = t + Math.max(0.02, (half - d._raw()) / d._speed());
          d.autoGain.gain.setTargetAtTime(0, at, 0.01); o.playAt(f.start, at);
        }
        const mid = 0.5;
        this.setXF(p < 0.45 ? f.xf : p < 0.5 ? f.xf + (mid - f.xf) * (p - 0.45) / 0.05 : mid + (to - mid) * (p - 0.5) * 2);
      }
      if (p < 1) return;
      this.setXF(to);
      d.pause(); d.syncOn = false; if (this.echo) this._echo(false);
      this._neutral(d); this._neutral(o);
      if (f.match) this.glide = { at: o.position(), from: o.tempo, last: o.tempo };
      this._swap();
    }
    _swap() {
      const was = this.curId;
      this.curId = this.other.id; this.cur.syncOn = false; this.cur.setSyncBend(0);
      if (this.cur.song) this.played.add(this.cur.song);
      this.next = this.fade = this._plan = null; this.ended = false;
      if (this.onSwap) this.onSwap(was, this.curId);
      this.onChange();
    }
    _glideTick() {
      const g = this.glide, d = this.cur;
      if (Math.abs(d.tempo - g.last) > 1e-6) { this.glide = null; return; } // tempo moved by hand
      const p = clamp((d.position() - g.at) / (GLIDE_BEATS * d.beatLen()), 0, 1);
      d.setTempo(g.from * (1 - p), true); g.last = d.tempo;
      if (p === 1) this.glide = null;
    }

    status() {
      if (!this.on) return '';
      const d = this.cur;
      if (this.fade) return `Mixing in ${this.other.title}`;
      if (this.busy) return 'Loading the next song';
      if (!this.next) return this.ended ? 'Last song' : '';
      if (!d.playing) return `Paused. Next: ${this.next.title}`;
      if (!this._plan) return `Next: ${this.next.title}`;
      return `Next in ${fmt((this._plan.from - d.position()) / d.rate)}: ${this.next.title}`;
    }
  }

  // ---------- controls ----------
  // current() -> { list, song } the playlist on screen and the selected song
  function bindAutomix(auto, current) {
    const sel = $('#amScale'), len = $('#amLen');
    const name = s => `${Keys.number(s)} · ${Keys.name(s + 9, true)} / ${Keys.name(s, false)}`;
    const all = [...Array(12).keys()].sort((a, b) => Keys.number(a) - Keys.number(b));
    sel.innerHTML = '<option value="auto"></option>' + all.map(s => `<option value="${s}">${name(s)}</option>`).join('');
    len.innerHTML = [16, 32, 64].map(b => `<option value="${b}">${b / 4}-bar blend</option>`).join('');
    $('#amBtn').onclick = () => { if (auto.on) { auto.stop(); toast('Automix off. The song keeps playing.'); } else { const c = current(); auto.start(c.list, c.song); } };
    $('#amNow').onclick = () => auto.mixNow();
    $('#amKey').onclick = () => auto.set('sameKey', !auto.opts.sameKey);
    $('#amSmart').onclick = () => auto.set('smart', !auto.opts.smart);
    sel.onchange = () => { auto.set('scale', sel.value); sel.blur(); };
    len.onchange = () => { auto.set('beats', +len.value); len.blur(); };
    const refresh = () => {
      const o = auto.opts, best = Keys.best(auto.music.songsIn(auto.on ? auto.list : current().list).map(s => Keys.scaleOf(s.info)).filter(v => v != null));
      $('#amBtn').classList.toggle('on', auto.on); $('#amNow').hidden = !auto.on;
      $('#amKey').classList.toggle('on', o.sameKey); $('#amSmart').classList.toggle('on', o.smart);
      sel.options[0].textContent = best == null ? 'Best key' : `Best: ${name(best)}`;
      sel.value = String(o.scale); sel.disabled = !o.sameKey; len.value = String(o.beats);
    };
    auto.onChange = refresh;
    auto.music.onChange(refresh); refresh();
    setInterval(() => setText($('#amStatus'), auto.status()), 200);
    return refresh;
  }

  window.Automix = Automix; window.bindAutomix = bindAutomix;
})();
