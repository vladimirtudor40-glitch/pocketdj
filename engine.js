/* PocketDJ audio engine: layout-independent.
 * Exposes window.DJ = { Mixer, Deck, Keys, FX, analyseBuffer }.
 */
(function () {
  'use strict';

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  // ---------- song analysis (analysis.js in a worker, so nothing stutters) ----------
  let worker, jobId = 0; const jobs = {};
  function analyseBuffer(buffer) {
    // mono, and about 22 kHz: enough for tempo and key
    const l = buffer.getChannelData(0), r = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : l;
    const f = buffer.sampleRate >= 40000 ? 2 : 1, data = new Float32Array(Math.floor(buffer.length / f));
    if (f === 2) for (let i = 0, j = 0; i < data.length; i++, j += 2) data[i] = (l[j] + r[j] + l[j + 1] + r[j + 1]) * 0.25;
    else for (let i = 0; i < data.length; i++) data[i] = (l[i] + r[i]) * 0.5;
    if (!worker) {
      worker = new Worker('analysis.js');
      worker.onmessage = e => { const j = jobs[e.data.id]; delete jobs[e.data.id]; if (j) e.data.info ? j.res(e.data.info) : j.rej(new Error(e.data.error)); };
      worker.onerror = () => { Object.keys(jobs).forEach(k => { jobs[k].rej(new Error('analysis failed')); delete jobs[k]; }); worker = null; };
    }
    return new Promise((res, rej) => { jobs[++jobId] = { res, rej }; worker.postMessage({ id: jobId, data, sr: buffer.sampleRate / f }, [data.buffer]); });
  }

  // ---------- keys ----------
  // A scale is the pitch class of its major tonic (C = 0), so A minor and C major are the same scale and mix cleanly.
  const NOTES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  const mod12 = v => ((v % 12) + 12) % 12;
  const Keys = {
    scaleOf: i => i && i.tonic != null ? mod12(i.tonic + (i.minor ? 3 : 0)) : null,
    number: scale => (7 * scale + 7) % 12 + 1,                 // Camelot wheel number
    code: (tonic, minor) => Keys.number(mod12(tonic + (minor ? 3 : 0))) + (minor ? 'A' : 'B'),
    name: (tonic, minor) => NOTES[mod12(tonic)] + (minor ? 'm' : ''),
    // smallest move from one scale to another, in semitones (-6..6)
    shift: (from, to) => { const d = mod12(to - from); return d > 6 ? d - 12 : d; },
    // steps around the circle of fifths: 0 same scale, 1 mixes well
    distance: (a, b) => { const f = mod12(7 * (a - b)); return Math.min(f, 12 - f); },
    // the scale that needs the least shifting over all songs
    best(scales) {
      let top = null, min = Infinity;
      for (let t = 0; t < 12; t++) { const c = scales.reduce((s, v) => s + Keys.shift(v, t) ** 2, 0); if (c < min) { min = c; top = t; } }
      return scales.length ? top : null;
    },
  };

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

  // ---------- effects ----------
  // Four per deck, each with an on/off switch and an amount 0..1. Echo and reverb tails ring out after switching off.
  const FX = [
    { id: 'echo', label: 'ECHO', amount: 0.55 }, { id: 'reverb', label: 'REVERB', amount: 0.5 },
    { id: 'flanger', label: 'FLANGER', amount: 0.7 }, { id: 'gate', label: 'GATE', amount: 1 },
  ];
  class Effects {
    constructor(ctx, mixer) {
      this.ctx = ctx;
      this.state = {}; FX.forEach(f => { this.state[f.id] = { on: false, amount: f.amount }; });
      const gain = v => { const g = ctx.createGain(); g.gain.value = v; return g; };
      this.input = gain(1); this.output = gain(1);
      // flanger: a copy with a slowly moving short delay
      const pre = gain(1), fl = ctx.createDelay(0.05), depth = gain(0.0026);
      fl.delayTime.value = 0.0032;
      this.flWet = gain(0); this.lfo = ctx.createOscillator(); this.lfo.frequency.value = 0.25;
      this.lfo.connect(depth); depth.connect(fl.delayTime); this.lfo.start();
      this.flDry = gain(1);
      this.input.connect(this.flDry); this.flDry.connect(pre); this.input.connect(fl); fl.connect(this.flWet); this.flWet.connect(pre);
      this.dry = gain(1); pre.connect(this.dry); this.dry.connect(this.output);
      // echo: half a beat, thinner with every repeat
      this.echoSend = gain(0); this.delay = ctx.createDelay(2); this.delay.delayTime.value = 0.25; this.fb = gain(0.5);
      const hp = ctx.createBiquadFilter(), lp = ctx.createBiquadFilter();
      hp.type = 'highpass'; hp.frequency.value = 220; lp.type = 'lowpass'; lp.frequency.value = 5500;
      pre.connect(this.echoSend); this.echoSend.connect(this.delay); this.delay.connect(hp); hp.connect(lp); lp.connect(this.output);
      lp.connect(this.fb); this.fb.connect(this.delay);
      // reverb: only connected while needed, it is the most work
      this.revSend = gain(0); pre.connect(this.revSend);
      this.conv = ctx.createConvolver(); this.conv.buffer = mixer.impulse(); this.revOn = false;
    }
    attachGate(from) {
      this.gate = new AudioWorkletNode(this.ctx, 'pd-gate', { outputChannelCount: [2] });
      from.connect(this.gate); this.gate.connect(this.input);
    }
    set(id, on, amount) {
      const s = this.state[id]; s.on = on; if (amount != null) s.amount = amount;
      const a = on ? s.amount : 0, t = this.ctx.currentTime, to = (p, v) => p.setTargetAtTime(v, t, 0.015);
      if (id === 'echo') { to(this.echoSend.gain, a ? 0.35 + 0.55 * a : 0); if (on) to(this.fb.gain, 0.3 + 0.5 * a); }
      else if (id === 'flanger') { to(this.flWet.gain, a * 0.75); to(this.flDry.gain, 1 - 0.3 * a); }
      else if (id === 'gate') { if (this.gate) to(this.gate.parameters.get('depth'), a); }
      else {
        clearTimeout(this.revOff);
        if (on && !this.revOn) { this.revSend.connect(this.conv); this.conv.connect(this.output); this.revOn = true; }
        if (!on && this.revOn) this.revOff = setTimeout(() => { this.revSend.disconnect(this.conv); this.conv.disconnect(this.output); this.revOn = false; }, 3500);
        to(this.revSend.gain, a * 1.2); to(this.dry.gain, 1 - 0.4 * a);
      }
      if (this.onchange) this.onchange(id);
    }
    // follow the deck's beat: t0 = context time of a beat, beat = its length in seconds
    beat(t0, beat) {
      if (Math.abs(beat - (this._b || 0)) > 0.0005) {
        const t = this.ctx.currentTime; this._b = beat;
        this.delay.delayTime.setTargetAtTime(beat / 2, t, 0.05); this.lfo.frequency.setTargetAtTime(1 / (beat * 8), t, 0.05);
      }
      if (this.gate && this.state.gate.on) this.gate.port.postMessage({ t0, period: beat / 4 });
    }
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
      this.info = null;       // analysis of the loaded song
      this.keyOn = false;     // sticky KEY: pitch independent of tempo, matched to the mix
      this.keyShift = 0;      // semitones added while keyOn
      this.wet = false;       // playing through the pitch shifter
      this.title = '';
      this.listeners = {};

      // chain: source -> (pitch shifter) -> trim -> low -> mid -> hi -> filterLP -> filterHP
      //        -> autoLow -> autoGain (automix) -> vol -> gate -> effects -> xfade -> master
      this.trim = ctx.createGain();
      this.low = ctx.createBiquadFilter(); this.low.type = 'lowshelf'; this.low.frequency.value = 250;
      this.mid = ctx.createBiquadFilter(); this.mid.type = 'peaking'; this.mid.frequency.value = 1000; this.mid.Q.value = 0.8;
      this.hi = ctx.createBiquadFilter(); this.hi.type = 'highshelf'; this.hi.frequency.value = 4000;
      this.lpf = ctx.createBiquadFilter(); this.lpf.type = 'lowpass'; this.lpf.frequency.value = 22000; this.lpf.Q.value = 0.9;
      this.hpf = ctx.createBiquadFilter(); this.hpf.type = 'highpass'; this.hpf.frequency.value = 10; this.hpf.Q.value = 0.9;
      this.autoLow = ctx.createBiquadFilter(); this.autoLow.type = 'lowshelf'; this.autoLow.frequency.value = 200;
      this.autoGain = ctx.createGain();
      this.vol = ctx.createGain(); this.vol.gain.value = 0.85;
      this.fx = new Effects(ctx, mixer);
      this.xf = ctx.createGain();
      this.analyser = ctx.createAnalyser(); this.analyser.fftSize = 512;
      this.trim.connect(this.low); this.low.connect(this.mid); this.mid.connect(this.hi);
      this.hi.connect(this.lpf); this.lpf.connect(this.hpf); this.hpf.connect(this.autoLow);
      this.autoLow.connect(this.autoGain); this.autoGain.connect(this.vol); this.vol.connect(this.fx.input);
      this.fx.output.connect(this.xf); this.fx.output.connect(this.analyser);
      this.xf.connect(mixer.bus);
    }

    // the audio-thread processors have loaded
    attachWorklets() {
      this.pitch = new AudioWorkletNode(this.ctx, 'pd-pitch', { numberOfInputs: 1, outputChannelCount: [2],
        processorOptions: { size: this.mixer.pitchSize, offset: this.id === 'A' ? 0 : 0.5 } });
      this.pitch.connect(this.trim);
      this.vol.disconnect(this.fx.input);
      this.fx.attachGate(this.vol);
    }

    on(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }
    emit(ev, d) { (this.listeners[ev] || []).forEach(f => f(d)); }

    get rate() { return 1 + this.tempo; }
    get duration() { return this.buffer ? this.buffer.duration : 0; }
    get effectiveBPM() { return this.bpm ? this.bpm * this.rate : null; }

    // song: anything with a title; file: Blob; info: saved analysis, or null to analyse now
    async load(song, file, info) {
      this.stop();
      this.title = song.title;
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
      if (!info) info = await analyseBuffer(buf);
      this.info = info; this.song = song;
      this.bpm = info.bpm; this.firstBeat = info.firstBeat;
      this.keyShift = 0;
      // auto-gain: songs come out about equally loud, without clipping quiet ones
      this.trim.gain.value = clamp(Math.min(0.2 / (info.loud || 0.2), 1 / (info.peak || 1)), 0.4, 2);
      this.mixer.keyTick();
      this.emit('loaded', this);
    }

    // Song position you hear now. The pitch shifter delays the sound by mixer.pitchDelay,
    // so with it on the source runs that much ahead of this.
    _raw() {
      if (!this.playing) return this.offset;
      let p = this.offset + (this.ctx.currentTime - this.startedAt) * this._speed();
      if (this.loop && p >= this.loop.end) p = this._wrap(p);
      return p;
    }
    _wrap(p) { const l = this.loop; return l && p >= l.end ? l.start + (p - l.start) % (l.end - l.start) : p; }
    position() { return this.buffer ? clamp(this._raw(), 0, this.duration) : 0; }

    _speed() { return Math.max(0.05, this.rate + this.bend + this.syncBend); }
    _delay() { return this.wet ? this.mixer.pitchDelay : 0; }

    _rebase() { this.offset = this._raw(); this.startedAt = this.ctx.currentTime; }

    // start the source at song position `at`, now or at context time `when`
    _startSource(at, when) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.buffer;
      src.playbackRate.value = this._speed();
      if (this.loop) { src.loop = true; src.loopStart = this.loop.start; src.loopEnd = this.loop.end; }
      src.connect(this.wet ? this.pitch : this.trim);
      const done = () => {
        if (this.source !== src || !this.playing) return;
        this.playing = false; this.offset = this.duration; this.source = null;
        this.emit('state');
      };
      src.onended = () => this.wet ? setTimeout(done, this._delay() * 1000) : done();
      src.start(when || 0, clamp(at, 0, Math.max(0, this.duration - 0.001)));
      this.source = src;
      this._applyRatio();
    }
    // continue so that position t is heard right now
    _startAt(t) {
      this._startSource(this._wrap(t + this._delay() * this._speed()));
      this.offset = t; this.startedAt = this.ctx.currentTime;
    }

    _killSource() {
      [this.source, this._old].forEach(s => {
        if (!s) return;
        try { s.onended = null; s.stop(); } catch (e) {}
        s.disconnect();
      });
      this.source = this._old = null;
    }

    // move between the direct path and the pitch shifter without a gap
    _setWet(on) {
      if (on === this.wet) return;
      if (!this.playing) { this.wet = on; return; }
      const p = this._raw(), v = this._speed(), now = this.ctx.currentTime, L = this.mixer.pitchDelay, old = this.source;
      this.wet = on; this.source = null;
      if (old) old.onended = null;
      if (on) {
        // the direct sound covers until the shifter speaks
        this._startSource(this._wrap(p + L * v));
        if (old) { old.stop(now + L); this._old = old; }
      } else {
        // the shifter plays out what it holds, then the direct sound takes over
        if (old) { old.stop(); old.disconnect(); }
        this._startSource(this._wrap(p + L * v), now + L);
      }
      this.offset = p; this.startedAt = now;
    }

    play() {
      if (!this.buffer || this.playing) return;
      this.mixer.resume();
      if (this.offset >= this.duration - 0.01) this.offset = 0;
      this._startSource(this.offset);
      this.offset -= this._delay() * this._speed(); this.startedAt = this.ctx.currentTime;
      this.playing = true;
      this.playSince = performance.now();
      this.mixer.onPlay(this);
      this.emit('state');
    }

    // be heard from song position `at` at context time `when` (needs some lead time)
    playAt(at, when) {
      if (!this.buffer || this.playing) return;
      const now = this.ctx.currentTime, begin = Math.max(now, when - this._delay());
      this._startSource(at, begin);
      this.offset = at - (begin + this._delay() - now) * this._speed(); this.startedAt = now;
      this.playing = true;
      this.playSince = performance.now();
      this.emit('state');
    }

    pause() {
      if (!this.playing) return;
      this.offset = this.position();
      this._killSource();
      if (this.pitch) this.pitch.port.postMessage('flush');
      this.playing = false;
      this.emit('state');
    }

    toggle() { this.playing ? this.pause() : this.play(); }
    stop() { this._killSource(); if (this.pitch) this.pitch.port.postMessage('flush'); this.playing = false; }

    seek(t) {
      if (!this.buffer) return;
      t = clamp(t, 0, this.duration);
      if (this.loop && (t < this.loop.start || t > this.loop.end)) this.loop = null;
      if (this.playing) { this._killSource(); this._startAt(t); }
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

    _applyRate() { if (this.source) this.source.playbackRate.setTargetAtTime(this._speed(), this.ctx.currentTime, 0.005); this._applyRatio(); }
    // undo the pitch change that comes with the speed, then add the key shift
    _applyRatio() { if (this.wet) this.pitch.parameters.get('ratio').setTargetAtTime(clamp(Math.pow(2, this.keyShift / 12) / this._speed(), 0.4, 2.5), this.ctx.currentTime, 0.003); }

    // ---- key ----
    get scale() { return Keys.scaleOf(this.info); }
    // how far the sound is from the recording, in semitones
    get detune() { return this.keyOn ? this.keyShift : 12 * Math.log2(this.rate); }
    setKey(on) {
      if (on && !this.pitch) return false;
      this.keyOn = on; this.keyShift = 0;
      this.mixer.keyTick();
      this._setWet(on); this._applyRatio();
      this.emit('state');
      return true;
    }
    setKeyShift(v) { if (Math.abs(v - this.keyShift) < 0.005) return; this.keyShift = v; this._applyRatio(); }
    // key you hear, e.g. { code: '8A', name: 'Am', shift: 2 }
    keyLabel() {
      const i = this.info; if (!i || i.tonic == null) return null;
      const shift = this.keyOn ? Math.round(this.keyShift) : 0, t = i.tonic + shift;
      return { code: Keys.code(t, i.minor), name: Keys.name(t, i.minor), shift };
    }
    setSyncBend(b) { if (Math.abs(b - this.syncBend) < 1e-5) return; this._rebase(); this.syncBend = b; this._applyRate(); }

    // beat phase in 0..1 at the current position
    phase() { const b = 60 / this.bpm; return ((((this._raw() - this.firstBeat) / b) % 1) + 1) % 1; }

    // tempo ratio to follow a master, folding half/double time to the nearest match
    followTempo(master) {
      let target = master.effectiveBPM;
      const mine = this.bpm;
      while (target / mine > 1.5) target /= 2;
      while (target / mine < 0.67) target *= 2;
      return target / mine - 1;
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
        this._startAt(pos >= start && pos < end ? pos : start);
      } else if (pos < start || pos > end) this.offset = start;
      this.emit('state');
    }

    exitLoop() {
      if (!this.loop) return;
      const pos = this.position();
      this.loop = null;
      if (this.playing) { this._killSource(); this._startAt(pos); }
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
      this.mixKey = null;     // scale every KEY deck is moved to; null = follow the master deck
      this.pitchSize = this.ctx.sampleRate > 60000 ? 8192 : 4096;
      this.pitchDelay = (this.pitchSize - 128) / this.ctx.sampleRate;
      this.decks = { A: new Deck(this, 'A'), B: new Deck(this, 'B') };
      this.setCrossfader(0.5);
      this._masterId = null;
      this.ticks = [() => this.syncTick(), () => this.keyTick(), () => this.fxTick()];
      setInterval(() => this.ticks.forEach(f => f()), 40);
      // resolves to false where the browser has no AudioWorklet: KEY and GATE are then unavailable
      this.ready = (this.ctx.audioWorklet ? this.ctx.audioWorklet.addModule('worklet.js') : Promise.reject(new Error('no AudioWorklet')))
        .then(() => { Object.values(this.decks).forEach(d => d.attachWorklets()); return true; }).catch(e => { console.warn(e); return false; });
    }

    // 2.4 s of fading noise, brighter at the start, shared by both decks
    impulse() {
      if (this._ir) return this._ir;
      const sr = this.ctx.sampleRate, n = Math.floor(sr * 2.4), b = this.ctx.createBuffer(2, n, sr);
      for (let c = 0; c < 2; c++) {
        const d = b.getChannelData(c); let l = 0;
        for (let i = Math.floor(sr * 0.012); i < n; i++) { const t = i / n; l += ((Math.random() * 2 - 1) - l) * (0.7 - 0.55 * t); d[i] = l * Math.pow(1 - t, 2) * Math.exp(-3.5 * t); }
      }
      return this._ir = b;
    }

    // KEY decks: move to the mix key, or into the scale the master deck is heard in
    keyTick() {
      if (!this.decks) return;
      const m = this.masterDeck();
      Object.values(this.decks).forEach(d => {
        if (!d.keyOn || d.scale == null) return;
        let to = null;
        if (this.mixKey != null) to = this.mixKey;
        else if (m && m !== d && m.scale != null) to = m.scale + m.detune;
        if (to == null) return; // the master keeps the key it has
        const s = Keys.shift(d.scale, to);
        if (Math.abs(s - d.keyShift) > 11.5) return; // a tritone away: up or down is the same, don't flip
        d.setKeyShift(s);
      });
    }

    fxTick() {
      const now = this.ctx.currentTime;
      Object.values(this.decks).forEach(d => {
        const b = d.bpm && d.buffer ? d.beatLen() / d.rate : 0.5;
        d.fx.beat(d.bpm && d.buffer ? now - d.phase() * b : 0, b);
      });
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
      let t = deck._raw() + diff * 60 / deck.bpm;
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

  window.DJ = { Mixer, Deck, Keys, FX, analyseBuffer };
})();
