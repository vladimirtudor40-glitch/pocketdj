/* PocketDJ audio engine: layout-independent.
 * Exposes window.DJ = { Mixer, Deck, detectBPM }.
 */
(function () {
  'use strict';

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  // ---------- BPM detection ----------
  // 1) bass onset envelope over the whole track, 2) coarse tempo by autocorrelation,
  // 3) refine tempo (0.01 BPM) and beat phase by fitting a beat grid to the whole track.
  function onsetEnvelope(buffer, fps) {
    const sr = buffer.sampleRate;
    const ch0 = buffer.getChannelData(0);
    const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
    const len = Math.min(buffer.length, sr * 480);
    const hop = sr / fps;
    const n = Math.floor(len / hop);
    const env = new Float32Array(n);
    // two-pole lowpass ~120 Hz isolates the kick
    const a = Math.exp(-2 * Math.PI * 200 / sr);
    // envelope follower (fast attack, slower release) so low-frequency cycles don't ripple the curve
    const att = 1 - Math.exp(-1 / (0.002 * sr)), rel = Math.exp(-1 / (0.06 * sr));
    let l1 = 0, l2 = 0, fol = 0, idx = 0;
    for (let i = 0; i < n; i++) {
      const end = Math.floor((i + 1) * hop);
      for (; idx < end; idx++) {
        const s = (ch0[idx] + ch1[idx]) * 0.5;
        l1 = a * l1 + (1 - a) * s; l2 = a * l2 + (1 - a) * l1;
        const r = Math.abs(l2);
        fol = r > fol ? fol + (r - fol) * att : fol * rel;
      }
      env[i] = fol;
    }
    const on = new Float32Array(n);
    for (let i = 1; i < n; i++) on[i] = Math.max(0, env[i] - env[i - 1]);
    // remove slow local average so loud sections don't dominate
    const w = Math.round(fps * 0.5), out = new Float32Array(n);
    let acc = 0;
    for (let i = 0; i < n; i++) {
      acc += on[i]; if (i >= w) acc -= on[i - w];
      out[i] = Math.max(0, on[i] - acc / Math.min(i + 1, w));
    }
    return out;
  }

  function gridScore(on, fps, bpm, phaseFrames) {
    const P = 60 * fps / bpm;
    let s = 0;
    for (let t = phaseFrames; t < on.length - 1; t += P) {
      const i = Math.round(t);
      s += Math.max(on[i - 1] || 0, on[i], on[i + 1]);
    }
    return s;
  }

  function bestPhase(on, fps, bpm) {
    const P = 60 * fps / bpm;
    let best = -1, ph = 0;
    for (let f = 0; f < P; f += 0.5) { const s = gridScore(on, fps, bpm, f); if (s > best) { best = s; ph = f; } }
    return { score: best, phase: ph };
  }

  function detectBPM(buffer) {
    const fps = 200;
    const on = onsetEnvelope(buffer, fps);
    const n = on.length;
    if (n < fps * 8) return null;
    // coarse: autocorrelation over up to 90 s from the middle part
    const s0 = Math.floor(Math.min(n * 0.15, fps * 30)), s1 = Math.min(n, s0 + fps * 90);
    const minLag = Math.floor(fps * 60 / 180), maxLag = Math.ceil(fps * 60 / 70);
    let best = 0, bestLag = 0; const sc = [];
    for (let lag = minLag; lag <= maxLag; lag++) {
      let s = 0;
      for (let i = s0; i + lag < s1; i++) s += on[i] * on[i + lag];
      for (let i = s0; i + 2 * lag < s1; i += 2) s += 0.5 * on[i] * on[i + 2 * lag];
      sc[lag] = s; if (s > best) { best = s; bestLag = lag; }
    }
    if (!bestLag) return null;
    let bpm = 60 * fps / bestLag;
    while (bpm < 85) bpm *= 2;
    while (bpm > 175) bpm /= 2;
    // refine: coarse sweep ±2 BPM in 0.05 steps, then ±0.06 in 0.005 steps
    let top = { bpm, score: -1, phase: 0 };
    const sweep = (lo, hi, step) => {
      for (let b = lo; b <= hi + 1e-9; b += step) {
        const r = bestPhase(on, fps, b);
        if (r.score > top.score) top = { bpm: b, score: r.score, phase: r.phase };
      }
    };
    sweep(bpm - 2, bpm + 2, 0.05);
    const c = top.bpm; sweep(c - 0.06, c + 0.06, 0.005);
    bpm = Math.round(top.bpm * 100) / 100;
    const ph = bestPhase(on, fps, bpm).phase;
    const beatLen = 60 / bpm;
    // envelope frame i covers audio up to (i+1)/fps; onset diff lands one frame late
    const firstBeat = ((ph / fps) % beatLen + beatLen) % beatLen;
    return { bpm, firstBeat };
  }

  // ---------- waveform peaks (with low/high energy for colouring) ----------
  function computePeaks(buffer, bins) {
    const ch0 = buffer.getChannelData(0);
    const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
    const step = Math.max(1, Math.floor(buffer.length / bins));
    const peaks = new Float32Array(bins);
    const lows = new Float32Array(bins);
    let lp = 0;
    const a = Math.exp(-2 * Math.PI * 200 / buffer.sampleRate);
    for (let b = 0; b < bins; b++) {
      let mx = 0, le = 0, te = 0;
      const o = b * step;
      for (let j = 0; j < step; j += 4) {
        const s = (ch0[o + j] + ch1[o + j]) * 0.5 || 0;
        lp = a * lp + (1 - a) * s;
        const ab = Math.abs(s);
        if (ab > mx) mx = ab;
        le += lp * lp; te += s * s;
      }
      peaks[b] = mx;
      lows[b] = te > 0 ? clamp(le / te, 0, 1) : 0;
    }
    return { peaks, lows };
  }

  // ---------- Deck ----------
  class Deck {
    constructor(mixer, id) {
      this.mixer = mixer;
      this.id = id;
      const ctx = this.ctx = mixer.ctx;
      this.buffer = null;
      this.source = null;
      this.playing = false;
      this.offset = 0;        // track position (s) at startedAt
      this.startedAt = 0;     // ctx time when (re)based
      this.tempo = 0;         // -0.16..0.16
      this.bend = 0;          // temporary jog bend
      this.syncBend = 0;      // tiny automatic phase correction from auto-sync
      this.syncOn = false;    // sticky SYNC
      this.playSince = 0;     // when play was pressed (decides the master)
      this.cuePoint = 0;
      this.hotCues = [null, null, null, null];
      this.loop = null;       // {start, end, beats}
      this.bpm = null; this.firstBeat = 0;
      this.title = '';
      this.listeners = {};

      // chain: source -> trim -> low -> mid -> hi -> filterLP -> filterHP -> vol -> xfade -> master
      this.trim = ctx.createGain();
      this.low = ctx.createBiquadFilter(); this.low.type = 'lowshelf'; this.low.frequency.value = 250;
      this.mid = ctx.createBiquadFilter(); this.mid.type = 'peaking'; this.mid.frequency.value = 1000; this.mid.Q.value = 0.8;
      this.hi = ctx.createBiquadFilter(); this.hi.type = 'highshelf'; this.hi.frequency.value = 4000;
      this.lpf = ctx.createBiquadFilter(); this.lpf.type = 'lowpass'; this.lpf.frequency.value = 22000; this.lpf.Q.value = 0.9;
      this.hpf = ctx.createBiquadFilter(); this.hpf.type = 'highpass'; this.hpf.frequency.value = 10; this.hpf.Q.value = 0.9;
      this.vol = ctx.createGain(); this.vol.gain.value = 0.85;
      this.xf = ctx.createGain();
      this.analyser = ctx.createAnalyser(); this.analyser.fftSize = 512;
      this.trim.connect(this.low); this.low.connect(this.mid); this.mid.connect(this.hi);
      this.hi.connect(this.lpf); this.lpf.connect(this.hpf); this.hpf.connect(this.vol);
      this.vol.connect(this.xf); this.vol.connect(this.analyser);
      this.xf.connect(mixer.bus);
    }

    on(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }
    emit(ev, d) { (this.listeners[ev] || []).forEach(f => f(d)); }

    get rate() { return 1 + this.tempo; }
    get duration() { return this.buffer ? this.buffer.duration : 0; }
    get effectiveBPM() { return this.bpm ? this.bpm * this.rate : null; }

    async load(file) {
      this.stop();
      this.title = (file.name || 'Track').replace(/\.[^.]+$/, '');
      this.emit('loading', this.title);
      const data = await file.arrayBuffer();
      const buf = await new Promise((res, rej) => {
        const p = this.ctx.decodeAudioData(data, res, rej);
        if (p && p.then) p.then(res, rej);
      });
      this.buffer = buf;
      this.offset = 0; this.cuePoint = 0; this.loop = null;
      this.hotCues = [null, null, null, null];
      this.waveform = computePeaks(buf, 1200);
      const det = detectBPM(buf);
      this.bpm = det ? det.bpm : null;
      this.firstBeat = det ? det.firstBeat : 0;
      // auto-gain: normalise loudness roughly
      const pk = this.waveform.peaks.reduce((m, v) => Math.max(m, v), 0.001);
      this.trim.gain.value = clamp(0.9 / pk, 0.5, 2);
      this.emit('loaded', this);
    }

    position() {
      if (!this.buffer) return 0;
      if (!this.playing) return this.offset;
      let p = this.offset + (this.ctx.currentTime - this.startedAt) * this._speed();
      if (this.loop && p >= this.loop.end) {
        const len = this.loop.end - this.loop.start;
        p = this.loop.start + ((p - this.loop.start) % len);
      }
      return clamp(p, 0, this.duration);
    }

    _speed() { return Math.max(0.05, this.rate + this.bend + this.syncBend); }

    _rebase() { this.offset = this.position(); this.startedAt = this.ctx.currentTime; }

    _startSource(at) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.buffer;
      src.playbackRate.value = this._speed();
      if (this.loop) { src.loop = true; src.loopStart = this.loop.start; src.loopEnd = this.loop.end; }
      src.connect(this.trim);
      src.onended = () => {
        if (this.source === src && this.playing) {
          this.playing = false; this.offset = this.duration; this.source = null;
          this.emit('state');
        }
      };
      src.start(0, clamp(at, 0, Math.max(0, this.duration - 0.001)));
      this.source = src;
      this.offset = at; this.startedAt = this.ctx.currentTime;
    }

    _killSource() {
      if (this.source) {
        const s = this.source; this.source = null;
        try { s.onended = null; s.stop(); } catch (e) {}
        s.disconnect();
      }
    }

    play() {
      if (!this.buffer || this.playing) return;
      this.mixer.resume();
      if (this.offset >= this.duration - 0.01) this.offset = 0;
      this._startSource(this.offset);
      this.playing = true;
      this.playSince = performance.now();
      this.mixer.onPlay(this);
      this.emit('state');
    }

    pause() {
      if (!this.playing) return;
      this.offset = this.position();
      this._killSource();
      this.playing = false;
      this.emit('state');
    }

    toggle() { this.playing ? this.pause() : this.play(); }
    stop() { this._killSource(); this.playing = false; }

    seek(t) {
      if (!this.buffer) return;
      t = clamp(t, 0, this.duration);
      if (this.loop && (t < this.loop.start || t > this.loop.end)) this.loop = null;
      if (this.playing) { this._killSource(); this._startSource(t); }
      else this.offset = t;
      this.emit('state');
    }

    // CUE: when paused, set cue at current point (snapped) and preview while held;
    // when playing, jump back to cue and pause.
    cueDown() {
      if (!this.buffer) return;
      if (this.playing) { this.pause(); this.seek(this.cuePoint); this._cueHeld = false; return; }
      if (Math.abs(this.offset - this.cuePoint) > 0.01) { this.cuePoint = this.offset; }
      this._cueHeld = true; this.play();
    }
    cueUp() {
      if (this._cueHeld) { this._cueHeld = false; this.pause(); this.seek(this.cuePoint); }
    }
    playFromCueLatch() { this._cueHeld = false; } // if play pressed while holding cue, keep playing

    // user tempo moves: on a synced follower this turns sync off (like hardware players)
    setTempo(v, fromSync) {
      if (!fromSync && this.syncOn && this.mixer.masterDeck() && this.mixer.masterDeck() !== this) this.syncOn = false;
      this._rebase();
      this.tempo = clamp(v, fromSync ? -0.5 : -0.16, fromSync ? 0.5 : 0.16);
      this._applyRate();
      this.emit('tempo');
    }

    setBend(b) {
      this._rebase();
      this.bend = b;
      this._applyRate();
    }

    nudge(seconds) { if (this.buffer) this.seek(this.position() + seconds); }

    _applyRate() { if (this.source) this.source.playbackRate.setTargetAtTime(this._speed(), this.ctx.currentTime, 0.005); }
    setSyncBend(b) { if (Math.abs(b - this.syncBend) < 1e-5) return; this._rebase(); this.syncBend = b; this._applyRate(); }

    // beat phase in 0..1 at the current position
    phase() { const b = 60 / this.bpm; return ((((this.position() - this.firstBeat) / b) % 1) + 1) % 1; }

    // tempo ratio to follow a master, folding half/double time to the nearest match
    followTempo(master) {
      let target = master.effectiveBPM;
      const mine = this.bpm;
      while (target / mine > 1.5) target /= 2;
      while (target / mine < 0.67) target *= 2;
      return target / mine - 1;
    }

    sync(other) {
      if (!this.bpm || !other.effectiveBPM) return false;
      this.setTempo(other.effectiveBPM / this.bpm - 1);
      // phase align when both are playing
      if (this.playing && other.playing && other.bpm) {
        const ob = 60 / other.bpm, mb = 60 / this.bpm;
        const otherPhase = (((other.position() - other.firstBeat) % ob) + ob) % ob / ob;
        const myPhase = (((this.position() - this.firstBeat) % mb) + mb) % mb / mb;
        let diff = otherPhase - myPhase;
        if (diff > 0.5) diff -= 1; if (diff < -0.5) diff += 1;
        this.seek(this.position() + diff * mb);
      }
      return true;
    }

    beatLen() { return this.bpm ? 60 / this.bpm : 0.5; }

    snapToBeat(t) {
      if (!this.bpm) return t;
      const b = this.beatLen();
      return this.firstBeat + Math.round((t - this.firstBeat) / b) * b;
    }

    setLoop(beats) {
      if (!this.buffer) return;
      if (this.loop && this.loop.beats === beats) { this.exitLoop(); return; }
      let start = this.loop ? this.loop.start : this.position();
      if (!this.loop && this.bpm) {
        const b = this.beatLen();
        start = this.firstBeat + Math.floor((start - this.firstBeat) / b) * b;
      }
      start = Math.max(0, start);
      const end = Math.min(this.duration, start + beats * this.beatLen());
      this.loop = { start, end, beats };
      const pos = this.position();
      if (this.playing) {
        this._killSource();
        this._startSource(pos >= start && pos < end ? pos : start);
      } else if (pos < start || pos > end) this.offset = start;
      this.emit('state');
    }

    exitLoop() {
      if (!this.loop) return;
      const pos = this.position();
      this.loop = null;
      if (this.playing) { this._killSource(); this._startSource(pos); }
      this.emit('state');
    }

    hotCue(i, del) {
      if (!this.buffer) return;
      if (del) { this.hotCues[i] = null; this.emit('state'); return; }
      if (this.hotCues[i] == null) { this.hotCues[i] = this.snapToBeat(this.position()); this.emit('state'); }
      else { this.seek(this.hotCues[i]); if (!this.playing) this.play(); }
    }

    setEQ(band, db) { this[band].gain.setTargetAtTime(db, this.ctx.currentTime, 0.01); }
    setVolume(v) { this.vol.gain.setTargetAtTime(v * v, this.ctx.currentTime, 0.01); }

    // -1 = full lowpass, 0 = off, +1 = full highpass
    setFilter(v) {
      const t = this.ctx.currentTime;
      if (v < -0.02) {
        const f = 22000 * Math.pow(60 / 22000, -v);
        this.lpf.frequency.setTargetAtTime(f, t, 0.01); this.hpf.frequency.setTargetAtTime(10, t, 0.01);
      } else if (v > 0.02) {
        const f = 10 * Math.pow(8000 / 10, v);
        this.hpf.frequency.setTargetAtTime(f, t, 0.01); this.lpf.frequency.setTargetAtTime(22000, t, 0.01);
      } else {
        this.lpf.frequency.setTargetAtTime(22000, t, 0.01); this.hpf.frequency.setTargetAtTime(10, t, 0.01);
      }
    }

    level() {
      const a = new Float32Array(this.analyser.fftSize);
      this.analyser.getFloatTimeDomainData(a);
      let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i]));
      return m;
    }
  }

  // ---------- Mixer ----------
  class Mixer {
    constructor() {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC({ latencyHint: 'interactive' });
      // iOS 17+: play through the silent switch
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {}
      this.bus = this.ctx.createGain();
      this.limiter = this.ctx.createDynamicsCompressor();
      this.limiter.threshold.value = -3; this.limiter.knee.value = 2;
      this.limiter.ratio.value = 12; this.limiter.attack.value = 0.003; this.limiter.release.value = 0.15;
      this.master = this.ctx.createGain(); this.master.gain.value = 1;
      this.analyser = this.ctx.createAnalyser(); this.analyser.fftSize = 1024;
      this.bus.connect(this.limiter); this.limiter.connect(this.master);
      this.master.connect(this.ctx.destination); this.master.connect(this.analyser);
      this.decks = { A: new Deck(this, 'A'), B: new Deck(this, 'B') };
      this.setCrossfader(0.5);
      this._masterId = null;
      setInterval(() => this.syncTick(), 40);
    }

    // master = the deck that has been playing the longest
    masterDeck() {
      const playing = Object.values(this.decks).filter(d => d.playing && d.bpm);
      if (!playing.length) return null;
      playing.sort((a, b) => a.playSince - b.playSince);
      return playing[0];
    }

    // a synced deck that starts while a master runs snaps straight into phase
    onPlay(deck) {
      const m = this.masterDeck();
      if (deck.syncOn && m && m !== deck && deck.bpm) {
        deck.setTempo(deck.followTempo(m), true);
        this.alignPhase(deck, m);
      }
    }

    // phase offset of a deck against the master, in beats (-0.5..0.5); null if no master
    phaseOffset(deck) {
      const m = this.masterDeck();
      if (!m || m === deck || !deck.bpm || !deck.buffer) return null;
      let diff = deck.phase() - m.phase();
      if (diff > 0.5) diff -= 1; if (diff < -0.5) diff += 1;
      return diff;
    }

    alignPhase(deck, m) {
      let diff = m.phase() - deck.phase();
      if (diff > 0.5) diff -= 1; if (diff < -0.5) diff += 1;
      let t = deck.position() + diff * 60 / deck.bpm;
      if (t < 0) t += 60 / deck.bpm; // right at the start there is nothing before 0:00, so jump forward to the same beat phase
      deck.seek(t);
    }

    setSync(deck, on) {
      deck.syncOn = on;
      const m0 = this.masterDeck();
      if (on && (m0 === deck || !m0)) {
        Object.values(this.decks).forEach(d => { if (d !== deck && d.bpm) { d.syncOn = true; if (m0) { d.setTempo(d.followTempo(m0), true); if (d.playing) this.alignPhase(d, m0); } } });
      }
      if (!on) { deck.setSyncBend(0); return; }
      const m = this.masterDeck();
      if (m && m !== deck && deck.bpm) {
        deck.setTempo(deck.followTempo(m), true);
        if (deck.playing) this.alignPhase(deck, m);
      }
    }

    // runs ~25x/s: followers track the master's tempo and stay on its beat
    syncTick() {
      const m = this.masterDeck();
      this._masterId = m ? m.id : null;
      Object.values(this.decks).forEach(d => {
        if (!d.syncOn || !d.bpm || !m || d === m) { if (d.syncBend) d.setSyncBend(0); return; }
        const t = d.followTempo(m);
        if (Math.abs(t - d.tempo) > 1e-5) d.setTempo(t, true);
        if (!d.playing || d.bend) { d.setSyncBend(0); return; } // hands off while the user jogs
        let diff = m.phase() - d.phase();
        if (diff > 0.5) diff -= 1; if (diff < -0.5) diff += 1;
        if (Math.abs(diff) > 0.2) { this.alignPhase(d, m); d.setSyncBend(0); return; }
        // gentle catch-up: at most 2% speed change, proportional to drift
        d.setSyncBend(Math.abs(diff) < 0.004 ? 0 : clamp(diff * 0.25, -0.02, 0.02));
      });
    }

    resume() { if (this.ctx.state !== 'running') this.ctx.resume(); }

    // equal-power crossfade, x in 0..1
    setCrossfader(x) {
      const t = this.ctx.currentTime;
      this.decks.A.xf.gain.setTargetAtTime(Math.cos(x * Math.PI / 2), t, 0.005);
      this.decks.B.xf.gain.setTargetAtTime(Math.sin(x * Math.PI / 2), t, 0.005);
    }

    setMaster(v) { this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.01); }

    level() {
      const a = new Float32Array(this.analyser.fftSize);
      this.analyser.getFloatTimeDomainData(a);
      let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i]));
      return m;
    }

    // ---- mix recording ----
    startRecording() {
      if (!window.MediaRecorder) throw new Error('Recording is not supported in this browser');
      this.recDest = this.recDest || this.ctx.createMediaStreamDestination();
      this.master.connect(this.recDest);
      const types = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg'];
      const mime = types.find(t => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) || '';
      this.recChunks = [];
      this.recorder = new MediaRecorder(this.recDest.stream, mime ? { mimeType: mime, audioBitsPerSecond: 192000 } : undefined);
      this.recorder.ondataavailable = e => { if (e.data && e.data.size) this.recChunks.push(e.data); };
      this.recorder.start(1000);
      this.recStarted = Date.now();
    }

    stopRecording() {
      return new Promise(res => {
        const r = this.recorder;
        if (!r) return res(null);
        r.onstop = () => {
          const type = r.mimeType || 'audio/webm';
          const blob = new Blob(this.recChunks, { type });
          const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
          try { this.master.disconnect(this.recDest); } catch (e) {}
          this.recorder = null;
          res({ blob, ext });
        };
        r.stop();
      });
    }
  }

  window.DJ = { Mixer, Deck, detectBPM };
})();
