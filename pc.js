/* PocketDJ desktop layout: both decks, the mixer and the library on one screen */
(function () {
  'use strict';
  const { $, clamp, NS, fmt, toast, setText, setAttr, Fader, Knob, FxPad, sectorPath, setupJog, holdBtn, keyText,
    buildZoom, drawWave, setupWaveScrub, mixFileName, downloadBlob, registerSW } = window.UI;
  const IDS = ['A', 'B'];
  const PX_PER_SEC = 90;   // waveform pixels per second you hear, so beats of synced decks line up
  const CIRC = 2 * Math.PI * 79;
  const LOOPS = [0.5, 1, 2, 4, 8, 16];

  let mixer, music, lib, auto, xf;
  const D = { A: {}, B: {} }; // per deck: elements, controls, zoom data, loaded song, loading flag
  const loaded = { A: null, B: null };

  // ---------------- waveforms on top ----------------
  function buildWaves() {
    IDS.forEach(id => {
      const lane = document.createElement('div'); lane.className = 'lane';
      lane.innerHTML = `<span class="lane-id">${id}</span><div class="lane-w"><canvas class="wave"></canvas><div class="overview"><div class="ov-fill"></div><div class="ov-marks"></div><i class="ov-head"></i></div></div>`;
      $('#waves').appendChild(lane);
      const d = D[id];
      d.canvas = lane.querySelector('canvas'); d.ov = lane.querySelector('.overview');
      d.ovFill = lane.querySelector('.ov-fill'); d.ovMarks = lane.querySelector('.ov-marks'); d.ovHead = lane.querySelector('.ov-head');
      setupWaveScrub(d.canvas, d.ov, () => mixer.decks[id], () => pps(id));
    });
  }
  const pps = id => PX_PER_SEC / mixer.decks[id].rate;
  function sizeWaves() {
    const r = Math.min(2, window.devicePixelRatio || 1);
    IDS.forEach(id => {
      const d = D[id], b = d.canvas.getBoundingClientRect();
      d.ww = Math.round(b.width); d.wh = Math.round(b.height);
      d.canvas.width = d.ww * r; d.canvas.height = d.wh * r;
      d.g = d.canvas.getContext('2d'); d.g.setTransform(r, 0, 0, r, 0, 0); d.waveKey = '';
    });
  }

  // ---------------- decks ----------------
  function buildDeck(id) {
    const root = document.querySelector(`.deck[data-deck="${id}"]`), d = D[id], dk = mixer.decks[id];
    root.innerHTML = `
      <div class="d-tempo"><span>+</span><div class="tf" title="Tempo"></div><span>−</span></div>
      <svg class="wheel" viewBox="0 0 320 320">
        <g class="segs"></g>
        <circle cx="160" cy="160" r="74" fill="url(#platter)" stroke="rgba(255,255,255,.1)"/>
        <circle cx="160" cy="160" r="62" fill="none" stroke="rgba(255,255,255,.05)"/>
        <circle cx="160" cy="160" r="50" fill="none" stroke="rgba(255,255,255,.04)"/>
        <g class="jogRot"><line x1="160" y1="92" x2="160" y2="106" stroke="#e6f45a" stroke-width="3" stroke-linecap="round"/></g>
        <circle class="prog" cx="160" cy="160" r="79" fill="none" stroke="#e6f45a" stroke-opacity=".8" stroke-width="2" stroke-linecap="round" transform="rotate(-90 160 160)"/>
        <circle class="glow-c" cx="160" cy="160" r="44" fill="url(#limeGlow)"/>
        <g class="play-btn"><circle cx="160" cy="160" r="26" fill="#e6f45a"/><path class="playIcon" fill="#17130f"/></g>
      </svg>
      <div class="d-info">
        <div class="label"><b>${id}</b><i class="dot"></i><span class="d-state"></span></div>
        <div class="d-title">Drop a song here</div>
        <div class="big"><span class="d-bpm">—</span><small>bpm</small></div>
        <div class="sub"><span class="d-tempo-t"></span><span class="d-time"></span></div>
        <div class="d-row"><span class="d-key" title="Key you hear"></span><div class="phase" title="Beat position against the master deck"><i class="ph-c"></i><i class="ph-d"></i></div></div>
        <div class="d-btns"><button class="pill sm b-cue">CUE</button><button class="pill sm b-sync">SYNC</button><button class="pill sm b-key" title="Keep the key when the tempo changes, and match it to the other deck">KEY</button><button class="pill sm b-slow" title="Hold to slow down">◀ SLOW</button><button class="pill sm b-fast" title="Hold to speed up">FAST ▶</button></div>
      </div>
      <div class="d-loops"><span class="cap-label">LOOP</span>${LOOPS.map(b => `<button class="chip lp" data-b="${b}">${b === 0.5 ? '½' : b}</button>`).join('')}<button class="chip b-half">÷2</button><button class="chip b-dbl">×2</button></div>
      <div class="d-fx"><span class="cap-label">FX</span></div>`;
    const q = s => root.querySelector(s);
    Object.assign(d, { root, jog: q('.jogRot'), prog: q('.prog'), glow: q('.glow-c'), icon: q('.playIcon'), dot: q('.dot'), state: q('.d-state'), title: q('.d-title'),
      bpm: q('.d-bpm'), tempoT: q('.d-tempo-t'), time: q('.d-time'), phase: q('.phase'), phDot: q('.ph-d'), sync: q('.b-sync'), key: q('.b-key'), keyT: q('.d-key'), loops: [...root.querySelectorAll('.lp')] });

    d.tempo = Fader(q('.tf'), { min: -0.16, max: 0.16, value: 0, vertical: true, center: true, reset: 0, wheel: 0.001, onChange: v => dk.setTempo(v) });
    setupJog(q('.wheel'), () => dk);
    holdBtn(q('.b-cue'), () => cueDown(id), () => dk.cueUp());
    holdBtn(q('.b-slow'), () => dk.setBend(-0.04), () => dk.setBend(0));
    holdBtn(q('.b-fast'), () => dk.setBend(0.04), () => dk.setBend(0));
    d.sync.onclick = () => toggleSync(id);
    d.key.onclick = () => toggleKey(id);
    const pads = DJ.FX.map(f => FxPad(q('.d-fx'), dk.fx, f));
    dk.fx.onchange = () => pads.forEach(p => p.draw());
    d.loops.forEach(b => b.onclick = () => dk.setLoop(+b.dataset.b));
    q('.b-half').onclick = () => scaleLoop(id, 0.5);
    q('.b-dbl').onclick = () => scaleLoop(id, 2);

    // hot cues are the four segments around the platter
    d.segs = [0, 1, 2, 3].map(i => {
      const a0 = -88 + i * 90, a1 = a0 + 86, m = (a0 + a1) / 2 * Math.PI / 180;
      const g = document.createElementNS(NS, 'g'); g.classList.add('seg');
      const p = document.createElementNS(NS, 'path'); p.classList.add('shape'); p.setAttribute('d', sectorPath(a0, a1, 95, 152)); p.setAttribute('stroke-width', '14');
      const cx = 160 + 124 * Math.sin(m), cy = 160 - 124 * Math.cos(m);
      const n = document.createElementNS(NS, 'text'); n.setAttribute('class', 'hc-n'); n.setAttribute('x', cx); n.setAttribute('y', cy + 3); n.textContent = i + 1;
      const t = document.createElementNS(NS, 'text'); t.setAttribute('x', cx); t.setAttribute('y', cy + 20);
      g.append(p, n, t); q('.segs').appendChild(g);
      g.addEventListener('click', e => dk.hotCue(i, e.shiftKey));
      g.addEventListener('contextmenu', e => { e.preventDefault(); dk.hotCue(i, true); });
      return { g, t };
    });
    dk.on('state', () => refreshDeck(id));
    refreshDeck(id);
  }

  // things that change only on user actions
  function refreshDeck(id) {
    const d = D[id], dk = mixer.decks[id];
    d.loops.forEach(b => b.classList.toggle('on', !!dk.loop && dk.loop.beats === +b.dataset.b));
    d.segs.forEach((s, i) => { const c = dk.hotCues[i]; s.g.classList.toggle('active', c != null); s.t.textContent = c != null ? fmt(c) : 'Set cue'; });
    const dur = dk.duration || 1;
    d.ovMarks.innerHTML = dk.hotCues.map(c => c == null ? '' : `<i class="ov-mark" style="left:${c / dur * 100}%"></i>`).join('');
  }

  // ---------------- deck actions ----------------
  function togglePlay(id) {
    const dk = mixer.decks[id];
    if (D[id].loading) return;
    if (!dk.buffer) { toast(`Load a song on deck ${id} first`); return; }
    if (dk._cueHeld) dk.playFromCueLatch(); else dk.toggle(); // play while holding cue keeps it running
  }
  function cueDown(id) { if (!D[id].loading) mixer.decks[id].cueDown(); }
  function scaleLoop(id, f) {
    const dk = mixer.decks[id]; if (!dk.loop) return;
    const b = dk.loop.beats * f; if (b >= 0.25 && b <= 32) dk.setLoop(b);
  }
  function toggleSync(id) {
    const dk = mixer.decks[id];
    if (!dk.bpm) { toast('Load a song on this deck first'); return; }
    mixer.setSync(dk, !dk.syncOn);
    const m = mixer.masterDeck();
    toast(!dk.syncOn ? `Sync off on deck ${id}` : m && m !== dk ? `Deck ${id} follows deck ${m.id} (${m.effectiveBPM.toFixed(1)} BPM)` : `Sync on. Deck ${id} will follow whichever deck is playing first`);
  }

  function toggleKey(id) {
    const dk = mixer.decks[id];
    if (!dk.setKey(!dk.keyOn)) { toast("This browser can't change the key. Use an up-to-date Chrome, Edge or Safari."); return; }
    const m = mixer.masterDeck(), k = dk.keyLabel();
    toast(!dk.keyOn ? `Key follows the tempo again on deck ${id}` : m && m !== dk && k ? `Deck ${id} moved to ${k.code} · ${k.name}, the key of deck ${m.id}` : `Deck ${id} keeps its key at any tempo`);
  }

  // resolves to true once the song is on the deck
  async function loadSong(song, id) {
    if (!id) id = IDS.find(i => !mixer.decks[i].buffer && !D[i].loading) || IDS.find(i => !mixer.decks[i].playing && !D[i].loading);
    if (!id) { toast('Both decks are playing. Pause one to load a new song.'); return; }
    const d = D[id], dk = mixer.decks[id];
    if (d.loading) { toast(`Deck ${id} is still loading`); return; }
    if (dk.playing) { toast(`Deck ${id} is playing. Pause it first to load a new song.`); return; }
    d.loading = true; d.root.classList.add('loading'); setText(d.title, song.title);
    let ok = false;
    try {
      const file = await music.file(song).catch(() => { throw new Error('missing'); });
      await dk.load(song, file, song.info);
      d.zoom = buildZoom(dk.buffer); d.waveKey = '';
      loaded[id] = song; if (!song.info) music.learned(song, dk.info); ok = true;
      if (dk.syncOn && !dk.bpm) dk.syncOn = false;
    } catch (err) {
      console.error(err); toast(err.message === 'missing' ? `${song.title} is not here right now. Add its folder again.` : `Couldn't read ${song.title}. Try MP3, M4A or WAV.`, 4000);
    }
    d.loading = false; d.root.classList.remove('loading');
    setText(d.title, loaded[id] ? loaded[id].title : 'Drop a song here');
    if (loaded[id]) dk.title = loaded[id].title;
    lib.setLoaded(loaded); refreshDeck(id);
    return ok;
  }

  // ---------------- mixer ----------------
  function buildMixer() {
    IDS.forEach(id => {
      const el = document.querySelector(`.mch[data-ch="${id}"]`), dk = mixer.decks[id];
      el.innerHTML = '<div class="m-knobs"></div><div class="vu"><i></i></div><div class="vf" title="Volume"></div>';
      const k = el.querySelector('.m-knobs');
      const eq = (label, band) => Knob(k, { label, min: -26, max: 6, value: 0, centre: 0, centreUp: true, onChange: v => dk.setEQ(band, v) });
      eq('HI', 'hi'); eq('MID', 'mid'); eq('LOW', 'low');
      Knob(k, { label: 'FILTER', min: -1, max: 1, value: 0, centre: 0, onChange: v => dk.setFilter(v) });
      Fader(el.querySelector('.vf'), { min: 0, max: 1, value: 0.85, vertical: true, reset: 0.85, onChange: v => dk.setVolume(v) });
      D[id].vu = el.querySelector('.vu i');
    });
    xf = Fader($('#xfader'), { min: 0, max: 1, value: 0.5, center: true, reset: 0.5, onChange: v => mixer.setCrossfader(v) });
    Fader($('#masterVol'), { min: 0, max: 1, value: 1, reset: 1, onChange: v => mixer.setMaster(v * v) });
  }

  // ---------------- main loop ----------------
  function frameDeck(id) {
    const d = D[id], dk = mixer.decks[id], pos = dk.position(), dur = dk.duration, m = mixer.masterDeck();
    setAttr(d.jog, 'transform', `rotate(${((pos / 1.8 * 360) % 360).toFixed(1)} 160 160)`);
    setAttr(d.prog, 'stroke-dasharray', `${((dur ? pos / dur : 0) * CIRC).toFixed(1)} ${CIRC}`);
    setAttr(d.icon, 'd', dk.playing ? 'M152 150 h5 v20 h-5 Z M163 150 h5 v20 h-5 Z' : 'M154 149 L170 160 L154 171 Z');
    setAttr(d.glow, 'opacity', dk.playing ? '1' : '0.35');
    const synced = mixer.decks.A.syncOn || mixer.decks.B.syncOn;
    setText(d.state, d.loading ? 'Loading' : !dk.buffer ? 'Empty' : (dk.playing ? (dk.loop ? 'Looping' : 'Playing') : 'Paused') + (m === dk && synced ? ' · Master' : ''));
    setText(d.bpm, dk.effectiveBPM && !d.loading ? dk.effectiveBPM.toFixed(1) : '—');
    const pct = dk.tempo * 100;
    setText(d.tempoT, (pct < 0 ? '−' : '+') + Math.abs(pct).toFixed(1) + '%');
    setText(d.time, `${fmt(pos)} / ${fmt(dur)}`);
    d.dot.classList.toggle('on', dk.playing);
    d.sync.classList.toggle('on', dk.syncOn); d.key.classList.toggle('on', dk.keyOn);
    const k = d.loading ? null : dk.keyLabel();
    setText(d.keyT, k ? keyText(k) : 'No key');
    if (d.tempoV !== dk.tempo) { d.tempoV = dk.tempo; d.tempo.set(dk.tempo); }
    const off = mixer.phaseOffset(dk);
    d.phase.classList.toggle('on', off != null && dk.playing);
    const pl = (50 + (off || 0) * 100).toFixed(1) + '%';
    if (d.pl !== pl) { d.pl = pl; d.phDot.style.left = pl; }
    d.phDot.classList.toggle('locked', off != null && Math.abs(off) < 0.03);
    const key = [pos.toFixed(3), dk.tempo.toFixed(4), dk.hotCues.join(), JSON.stringify(dk.loop), dk.cuePoint].join('|');
    if (key !== d.waveKey) {
      d.waveKey = key; drawWave(d.g, dk, d.zoom, d.ww, d.wh, pps(id));
      const p = (dur ? pos / dur * 100 : 0) + '%'; d.ovFill.style.width = p; d.ovHead.style.left = p;
    }
    d.vu.style.height = clamp(dk.level(), 0, 1) * 100 + '%';
  }
  let meterCtx;
  function frame() {
    IDS.forEach(frameDeck);
    const g = meterCtx || (meterCtx = $('#meter').getContext('2d')), lvl = mixer.level();
    g.clearRect(0, 0, 120, 8);
    for (let x = 0; x < 120; x += 6) {
      const f = x / 120;
      g.fillStyle = f < lvl ? (f > 0.92 ? '#ff6b5a' : f > 0.75 ? '#fff' : '#e6f45a') : 'rgba(255,255,255,.12)'; g.fillRect(x, 0, 4, 8);
    }
    if (mixer.recorder) setText($('#recTime'), fmt((Date.now() - mixer.recStarted) / 1000));
    requestAnimationFrame(frame);
  }

  // ---------------- recording ----------------
  async function toggleRec() {
    const btn = $('#recBtn');
    if (!mixer.recorder) {
      try { mixer.startRecording(); btn.classList.add('recording'); btn.textContent = 'STOP'; toast('Recording your mix'); } catch (e) { toast(e.message); }
      return;
    }
    btn.classList.remove('recording'); btn.textContent = 'RECORD';
    const r = await mixer.stopRecording(); setText($('#recTime'), '');
    if (r) downloadBlob(r.blob, mixFileName(r.ext));
  }

  // ---------------- drag and drop ----------------
  function setupDrop() {
    const target = e => e.target.closest && e.target.closest('.deck');
    let over = null;
    const mark = el => { if (over !== el) { if (over) over.classList.remove('over'); over = el; if (el) el.classList.add('over'); } };
    window.addEventListener('dragover', e => {
      const file = [...e.dataTransfer.types].includes('Files');
      if (!file && !lib.dragged) return;
      e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
      mark(target(e) || (file ? $('#lib') : null));
    });
    window.addEventListener('dragleave', e => { if (!e.relatedTarget) mark(null); });
    window.addEventListener('dragend', () => mark(null));
    window.addEventListener('drop', async e => {
      const el = target(e), id = el && el.dataset.deck, own = lib.dragged; mark(null);
      if (own) { e.preventDefault(); lib.dragged = null; if (id) loadSong(own, id); return; }
      if (![...e.dataTransfer.types].includes('Files')) return;
      e.preventDefault();
      const added = await lib.drop(e.dataTransfer);
      if (id && added && added.length) loadSong(added[0], id);
    });
  }

  // ---------------- keyboard ----------------
  // physical keys (e.code), so the layout of the keyboard's language doesn't matter
  const DECK_KEYS = {
    A: { play: 'KeyW', cue: 'KeyQ', sync: 'KeyE', key: 'KeyT', slow: 'KeyA', fast: 'KeyD', loop: 'KeyS', half: 'KeyZ', dbl: 'KeyX', hot: ['Digit1', 'Digit2', 'Digit3', 'Digit4'] },
    B: { play: 'KeyO', cue: 'KeyI', sync: 'KeyP', key: 'KeyU', slow: 'KeyJ', fast: 'KeyL', loop: 'KeyK', half: 'KeyN', dbl: 'KeyM', hot: ['Digit7', 'Digit8', 'Digit9', 'Digit0'] },
  };
  function setupKeys() {
    const press = {}, held = {}; // held: key code -> what to do on release
    IDS.forEach(id => {
      const k = DECK_KEYS[id], dk = mixer.decks[id];
      const bend = v => () => { dk.setBend(v); return () => dk.setBend(0); };
      press[k.play] = () => togglePlay(id);
      press[k.cue] = () => { cueDown(id); return () => dk.cueUp(); };
      press[k.sync] = () => toggleSync(id); press[k.key] = () => toggleKey(id);
      press[k.slow] = bend(-0.04); press[k.fast] = bend(0.04);
      press[k.loop] = () => { dk.loop ? dk.exitLoop() : dk.setLoop(4); };
      press[k.half] = () => scaleLoop(id, 0.5); press[k.dbl] = () => scaleLoop(id, 2);
      k.hot.forEach((c, i) => { press[c] = e => { if (!D[id].loading) dk.hotCue(i, e.shiftKey); }; });
    });
    const fade = d => { xf.set(xf.get() + d, true); };
    const pick = id => { if (lib.selected) loadSong(lib.selected, id); else toast('Pick a song from the list first'); };
    press.KeyC = () => xf.set(0.5, true);
    press.KeyR = toggleRec;
    press.KeyG = () => auto.on ? auto.mixNow() : toast('Turn automix on first');
    press.KeyF = () => $('#search').focus();
    const repeat = {
      ArrowLeft: e => e.shiftKey ? !e.repeat && pick('A') : fade(-0.04), ArrowRight: e => e.shiftKey ? !e.repeat && pick('B') : fade(0.04),
      ArrowUp: () => lib.move(-1), ArrowDown: () => lib.move(1),
    };
    window.addEventListener('keydown', e => {
      if (e.ctrlKey || e.altKey || e.metaKey || document.querySelector('dialog[open]') || e.target.tagName === 'SELECT') return;
      if (e.target === $('#search')) {
        if (e.code === 'Escape') { e.target.value = ''; lib.render(); e.target.blur(); }
        else if (e.code === 'Enter' || e.code === 'ArrowDown') { e.preventDefault(); e.target.blur(); lib.select(lib.shown[0] || null, true); }
        return;
      }
      if (repeat[e.code]) { e.preventDefault(); repeat[e.code](e); return; }
      if (e.code === 'Enter' && !e.target.closest('button, a')) { if (!e.repeat) pick(null); return; }
      if (!press[e.code]) return;
      e.preventDefault(); if (e.repeat) return;
      const up = press[e.code](e); if (typeof up === 'function') held[e.code] = up;
    });
    const release = c => { if (held[c]) { held[c](); delete held[c]; } };
    window.addEventListener('keyup', e => release(e.code));
    window.addEventListener('blur', () => Object.keys(held).forEach(release)); // alt-tab while holding a key
    // a clicked button must not keep the focus, or Enter would press it again
    document.addEventListener('click', e => { const b = e.target.closest('button'); if (b && e.detail) b.blur(); });
  }

  // ---------------- install ----------------
  function setupInstall() {
    const hint = $('#installHint');
    if (!window.matchMedia('(display-mode: standalone)').matches) hint.textContent = 'To install it as an app, open this page in Chrome or Edge.';
    window.addEventListener('beforeinstallprompt', e => {
      e.preventDefault(); hint.innerHTML = '';
      const b = document.createElement('button'); b.className = 'pill sm'; b.textContent = 'INSTALL ON THIS COMPUTER';
      b.onclick = () => { e.prompt(); hint.textContent = ''; };
      hint.appendChild(b);
    });
    registerSW(() => !!mixer);
  }

  function boot() {
    mixer = new DJ.Mixer(); window.__mixer = mixer;
    $('#start').hidden = true; $('#app').hidden = false;
    mixer.resume();
    buildWaves(); IDS.forEach(buildDeck); buildMixer();
    music = new Music({ onError: t => toast(t, 4000) }); window.__music = music;
    let refreshAuto = () => {};
    lib = new Library({ music, onLoad: loadSong, onView: () => refreshAuto() });
    auto = new Automix({ mixer, music, load: loadSong, setXF: v => xf.set(v, true), getXF: () => xf.get() }); window.__auto = auto;
    refreshAuto = bindAutomix(auto, () => ({ list: lib.view, song: lib.selected }));
    setupDrop(); setupKeys();
    $('#recBtn').onclick = toggleRec;
    $('#helpBtn').onclick = () => $('#help').showModal();
    $('#help').addEventListener('close', () => $('#helpBtn').blur());
    sizeWaves(); new ResizeObserver(sizeWaves).observe($('#waves'));
    window.addEventListener('beforeunload', e => { if (mixer.recorder || IDS.some(i => mixer.decks[i].playing)) e.preventDefault(); });
    requestAnimationFrame(frame);
    music.init().then(() => lib.restore());
  }

  setupInstall();
  $('#startBtn').addEventListener('click', boot, { once: true });
})();
