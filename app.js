/* PocketDJ UI */
(function () {
  'use strict';
  const { $, clamp, NS, fmt, toast, setText, setAttr, Fader, Knob, FxPad, sectorPath, setupJog, haptic, holdBtn, keyText,
    buildZoom, drawWave, setupWaveScrub, silentWav, mixFileName, downloadBlob, registerSW } = window.UI;

  let mixer, music, lib, auto, xf, cur = 'A', view = 'A', seg = 'tempo', delMode = false;
  const ui = { A: { hi: 0, mid: 0, low: 0, filter: 0, vol: 0.85 }, B: { hi: 0, mid: 0, low: 0, filter: 0, vol: 0.85 } };
  const zoom = {}; // per-deck high-res peaks
  const PX_PER_SEC = 34;

  // ---------------- wheel segments ----------------
  const SEGS = [
    { id: 'tempo', label: 'Tempo', icon: 'i-tempo', a0: -32, a1: 25 },
    { id: 'loop', label: 'Loop', icon: 'i-loop', a0: 29, a1: 86 },
    { id: 'cues', label: 'Hot cues', icon: 'i-cues', a0: 90, a1: 147 },
    { id: 'fx', label: 'EQ / Filter', icon: 'i-fx', a0: 151, a1: 208 },
    { id: 'effects', label: 'Effects', icon: 'i-wave', a0: 212, a1: 269 },
  ];
  function buildWheel() {
    const g = $('#segments');
    SEGS.forEach(s => {
      const el = document.createElementNS(NS, 'g'); el.classList.add('seg'); el.dataset.seg = s.id;
      const p = document.createElementNS(NS, 'path'); p.classList.add('shape');
      p.setAttribute('d', sectorPath(s.a0, s.a1, 95, 156)); p.setAttribute('stroke-width', '14');
      el.appendChild(p);
      const rim = document.createElementNS(NS, 'path'); rim.classList.add('rim'); rim.setAttribute('d', sectorPath(s.a0, s.a1, 95, 156));
      el.appendChild(rim);
      const mid = (s.a0 + s.a1) / 2 * Math.PI / 180, r = 125;
      const cx = 160 + r * Math.sin(mid), cy = 160 - r * Math.cos(mid);
      const u = document.createElementNS(NS, 'use'); u.setAttribute('href', '#' + s.icon);
      u.setAttribute('x', cx - 10); u.setAttribute('y', cy - 19); u.setAttribute('width', 20); u.setAttribute('height', 20);
      el.appendChild(u);
      const t = document.createElementNS(NS, 'text'); t.setAttribute('x', cx); t.setAttribute('y', cy + 14); t.textContent = s.label;
      el.appendChild(t);
      el.addEventListener('click', () => { seg = s.id; delMode = false; refreshSegs(); buildPanel(); });
      g.appendChild(el);
      s.el = el; s.mid = mid;
    });
    refreshSegs();
  }
  function refreshSegs() {
    SEGS.forEach(s => {
      const on = s.id === seg;
      s.el.classList.toggle('active', on);
      s.el.style.transform = on ? `translate(${7 * Math.sin(s.mid)}px, ${-7 * Math.cos(s.mid)}px)` : '';
    });
  }

  const deck = () => mixer.decks[cur];
  const other = () => mixer.decks[cur === 'A' ? 'B' : 'A'];

  // ---------------- bottom-card panels ----------------
  let tempoFader, fxKnobs = {}, fxPads = [];
  function buildPanel() {
    const p = $('#panel'); p.innerHTML = ''; fxKnobs = {}; tempoFader = null; fxPads = [];
    const dk = deck();
    if (seg === 'tempo') {
      p.innerHTML = '<div class="row"><div id="tf"></div></div><div class="row"><button class="chip sm" id="bendL">◀ SLOW</button><button class="chip sm" id="t0">0%</button><button class="chip sm" id="bendR">FAST ▶</button></div>';
      tempoFader = Fader($('#tf'), { min: -0.16, max: 0.16, value: dk.tempo, center: true, reset: 0, onChange: v => dk.setTempo(v) });
      $('#t0').onclick = () => { dk.setTempo(0); tempoFader.set(0); };
      holdBtn($('#bendL'), () => dk.setBend(-0.04), () => dk.setBend(0));
      holdBtn($('#bendR'), () => dk.setBend(0.04), () => dk.setBend(0));
    } else if (seg === 'loop') {
      const beats = [0.5, 1, 2, 4, 8, 16];
      p.innerHTML = '<div class="row">' + beats.map(b => `<button class="chip lp" data-b="${b}">${b === 0.5 ? '½' : b}</button>`).join('') + '</div>' +
        '<div class="row"><button class="chip sm" id="lpHalf">÷2</button><button class="chip sm" id="lpExit">EXIT LOOP</button><button class="chip sm" id="lpDouble">×2</button></div>';
      p.querySelectorAll('.lp').forEach(b => b.onclick = () => { dk.setLoop(+b.dataset.b); haptic(); });
      $('#lpExit').onclick = () => dk.exitLoop();
      $('#lpHalf').onclick = () => { if (dk.loop && dk.loop.beats > 0.25) dk.setLoop(dk.loop.beats / 2); };
      $('#lpDouble').onclick = () => { if (dk.loop && dk.loop.beats < 32) { const b = dk.loop.beats * 2; dk.loop.beats = -1; dk.setLoop(b); } };
    } else if (seg === 'cues') {
      p.innerHTML = '<div class="row">' + [0, 1, 2, 3].map(i => `<button class="chip hc" data-i="${i}">${i + 1}</button>`).join('') + '<button class="chip sm" id="hcDel">DEL</button></div>' +
        '<div class="cap" style="margin-top:8px">TAP AN EMPTY PAD TO SET A CUE · TAP A SET PAD TO JUMP</div>';
      p.querySelectorAll('.hc').forEach(b => b.onclick = () => { dk.hotCue(+b.dataset.i, delMode); if (delMode) { delMode = false; } haptic(); });
      $('#hcDel').onclick = () => { delMode = !delMode; refreshPanel(); };
    } else if (seg === 'effects') {
      p.innerHTML = '<div class="fx-grid"></div><div class="cap" style="margin-top:8px">TAP TO SWITCH ON · DRAG FOR THE AMOUNT</div>';
      fxPads = DJ.FX.map(f => FxPad(p.firstChild, dk.fx, f));
    } else if (seg === 'fx') {
      p.innerHTML = '<div class="knobs" id="fxk"></div>';
      const k = $('#fxk'), u = ui[cur];
      fxKnobs.hi = Knob(k, { label: 'HI', min: -26, max: 6, value: u.hi, centre: 0, onChange: v => setEQ(cur, 'hi', v) });
      fxKnobs.mid = Knob(k, { label: 'MID', min: -26, max: 6, value: u.mid, centre: 0, onChange: v => setEQ(cur, 'mid', v) });
      fxKnobs.low = Knob(k, { label: 'LOW', min: -26, max: 6, value: u.low, centre: 0, onChange: v => setEQ(cur, 'low', v) });
      fxKnobs.filter = Knob(k, { label: 'FILTER', min: -1, max: 1, value: u.filter, centre: 0, onChange: v => setFilter(cur, v) });
    }
    refreshPanel();
    requestAnimationFrame(sizeWheel);
  }
  function refreshPanel() {
    const dk = deck();
    document.querySelectorAll('#panel .lp').forEach(b => b.classList.toggle('on', !!dk.loop && dk.loop.beats === +b.dataset.b));
    document.querySelectorAll('#panel .hc').forEach(b => { const set = dk.hotCues[+b.dataset.i] != null; b.classList.toggle('set', set && !delMode); b.classList.toggle('warn', set && delMode); });
    const del = $('#hcDel'); if (del) del.classList.toggle('on', delMode);
    if (tempoFader) tempoFader.set(dk.tempo);
  }

  // shared state setters so deck panel and mixer stay in step
  const mixerCtl = { A: {}, B: {} };
  function setEQ(id, band, v) { ui[id][band] = v; mixer.decks[id].setEQ(band, v); }
  function setFilter(id, v) { ui[id].filter = v; mixer.decks[id].setFilter(v); }
  function setVol(id, v) { ui[id].vol = v; mixer.decks[id].setVolume(v); }

  // ---------------- mixer view ----------------
  function buildMixer() {
    ['A', 'B'].forEach(id => {
      const el = document.querySelector(`.ch[data-ch="${id}"]`);
      el.innerHTML = `<div class="ch-head"><i class="dot" data-dot="${id}"></i>DECK ${id}</div><div class="ch-title" data-title="${id}">—</div><div class="knobs k1"></div><div class="knobs k2"></div><div class="fader-box"><div class="vu"><i data-vu="${id}"></i></div><div class="vf"></div></div>`;
      const u = ui[id], c = mixerCtl[id];
      c.hi = Knob(el.querySelector('.k1'), { label: 'HI', min: -26, max: 6, value: u.hi, centre: 0, onChange: v => setEQ(id, 'hi', v) });
      c.mid = Knob(el.querySelector('.k1'), { label: 'MID', min: -26, max: 6, value: u.mid, centre: 0, onChange: v => setEQ(id, 'mid', v) });
      c.low = Knob(el.querySelector('.k2'), { label: 'LOW', min: -26, max: 6, value: u.low, centre: 0, onChange: v => setEQ(id, 'low', v) });
      c.filter = Knob(el.querySelector('.k2'), { label: 'FILT', min: -1, max: 1, value: u.filter, centre: 0, onChange: v => setFilter(id, v) });
      c.vol = Fader(el.querySelector('.vf'), { min: 0, max: 1, value: u.vol, vertical: true, reset: 0.85, onChange: v => setVol(id, v) });
    });
    xf = Fader($('#xfader'), { min: 0, max: 1, value: 0.5, center: true, reset: 0.5, onChange: v => mixer.setCrossfader(v) });
    $('#xfCenter').onclick = () => { xf.set(0.5); mixer.setCrossfader(0.5); };
  }
  function syncMixerCtl() {
    ['A', 'B'].forEach(id => { const c = mixerCtl[id], u = ui[id]; ['hi', 'mid', 'low', 'filter', 'vol'].forEach(k => c[k] && c[k].set(u[k])); });
  }

  // ---------------- view switching ----------------
  function setView(v) {
    view = v;
    document.querySelectorAll('.rb[data-view]').forEach(b => b.classList.toggle('active', b.dataset.view === v));
    const pages = { mixer: $('#mixerView'), music: $('#musicView') }, page = pages[v];
    Object.values(pages).forEach(p => { p.hidden = p !== page; });
    // keep the rail visible in every view by moving it
    const rail = $('#rail');
    rail.classList.toggle('h', !!page);
    (page ? page.querySelector('.mixer-rail') : $('.wheel-wrap')).appendChild(rail);
    $('#deckView').hidden = !!page;
    if (v === 'mixer') syncMixerCtl();
    if (page) return;
    cur = v;
    $('#deckTitle').innerHTML = `Deck <b>${cur}</b>`;
    setText($('#cardDeck'), 'DECK ' + cur);
    updateTrackInfo();
    buildPanel();
    requestAnimationFrame(sizeWave);
  }
  function updateTrackInfo() {
    const dk = deck();
    setText($('#trackName'), dk.title || 'Tap the folder to pick a song');
    ['A', 'B'].forEach(id => { const t = document.querySelector(`[data-title="${id}"]`); if (t) t.textContent = mixer.decks[id].title || '—'; });
  }

  // ---------------- loading ----------------
  const loaded = { A: null, B: null }, loading = {};
  // resolves to true once the song is on the deck
  async function loadSong(song, id) {
    const dk = mixer.decks[id];
    if (loading[id]) { toast(`Deck ${id} is still loading`); return false; }
    if (dk.playing) { toast(`Deck ${id} is playing. Pause it first to load a new song.`); return false; }
    loading[id] = true; let ok = false;
    if (!auto.on) toast('Loading ' + song.title + '…', 6000);
    try {
      const file = await music.file(song);
      zoom[id] = null;
      await dk.load(song, file, song.info);
      zoom[id] = buildZoom(dk.buffer);
      loaded[id] = song; if (!song.info) music.learned(song, dk.info);
      const k = dk.keyLabel(); ok = true;
      if (!auto.on) toast(`Deck ${id}: ` + ([dk.bpm && dk.bpm.toFixed(1) + ' BPM', k && `${k.code} · ${k.name}`].filter(Boolean).join(', ') || 'loaded'));
    } catch (err) { console.error(err); toast(`Couldn't read ${song.title}. Try MP3, M4A or WAV.`); }
    loading[id] = false;
    lib.setLoaded(loaded); updateTrackInfo(); if (cur === id) buildPanel();
    return ok;
  }
  function setupLoading() {
    ['A', 'B'].forEach(id => {
      const dk = mixer.decks[id];
      dk.on('state', () => { if (!$('#deckView').hidden && cur === id) refreshPanel(); });
      dk.fx.onchange = () => { if (cur === id) fxPads.forEach(p => p.draw()); };
    });
    music = new Music({ onError: t => toast(t, 4000) }); window.__music = music;
    let refreshAuto = () => {};
    lib = new PhoneLibrary({ music, onLoad: loadSong, onView: () => refreshAuto() });
    auto = new Automix({ mixer, music, load: loadSong, setXF: v => { xf.set(v); mixer.setCrossfader(v); }, getXF: () => xf.get(),
      onSwap: (from, to) => { if (view === from) setView(to); } }); // stay on the deck that plays
    window.__auto = auto;
    refreshAuto = bindAutomix(auto, () => ({ list: lib.view, song: null }));
    music.init();
  }

  // ---------------- waveform + overview ----------------
  let wctx, ww = 0, wh = 0;
  function sizeWheel() {
    const w = document.querySelector('.wheel-wrap'), svg = $('#wheel');
    if (!w || $('#deckView').hidden) return;
    const r = w.getBoundingClientRect();
    const size = Math.max(160, Math.floor(Math.min(r.width - 56, r.height, 420)));
    if (svg._size !== size) { svg._size = size; svg.style.width = svg.style.height = size + 'px'; }
  }
  function sizeWave() {
    sizeWheel();
    const c = $('#wave'), r = c.getBoundingClientRect(), d = Math.min(2, window.devicePixelRatio || 1);
    ww = Math.round(r.width); wh = Math.round(r.height);
    c.width = ww * d; c.height = wh * d; wctx = c.getContext('2d'); wctx.setTransform(d, 0, 0, d, 0, 0);
  }
  let ovKey = '';
  function drawOverview() {
    const dk = deck(), d = dk.duration || 1, p = dk.position() / d;
    $('#ovFill').style.width = (p * 100) + '%';
    const key = cur + dk.hotCues.join(',') + d;
    if (key !== ovKey) {
      ovKey = key;
      $('#ovMarks').innerHTML = dk.hotCues.map(c => c == null ? '' : `<i class="ov-mark" style="left:${c / d * 100}%"></i>`).join('') + '<i class="ov-head" id="ovHead"></i>';
    }
    const h = document.getElementById('ovHead'); if (h) h.style.left = (p * 100) + '%';
  }

  // ---------------- meters ----------------
  let meterCtx, mHold = 0;
  function drawMeters() {
    const lvl = mixer.level();
    const arc = $('#levelArc'), circ = 100.5, l = clamp(lvl, 0, 1);
    setAttr(arc, 'stroke-dasharray', `${(l * circ).toFixed(1)} ${circ}`);
    if (!$('#mixerView').hidden) {
      const c = $('#meter'); if (!meterCtx) { c.width = 10; c.height = 260; meterCtx = c.getContext('2d'); }
      const g = meterCtx, H = c.height; mHold = Math.max(lvl, mHold * 0.97);
      g.clearRect(0, 0, 10, H);
      for (let y = 0; y < H; y += 6) {
        const frac = 1 - y / H, on = frac <= lvl;
        g.fillStyle = on ? (frac > 0.92 ? '#ff6b5a' : frac > 0.75 ? '#fff' : '#e6f45a') : 'rgba(255,255,255,.08)';
        g.fillRect(0, y, 10, 4);
      }
      ['A', 'B'].forEach(id => { const v = document.querySelector(`[data-vu="${id}"]`); if (v) v.style.height = clamp(mixer.decks[id].level(), 0, 1) * 100 + '%'; });
      ['A', 'B'].forEach(id => { const d = document.querySelector(`[data-dot="${id}"]`); if (d) d.classList.toggle('on', mixer.decks[id].playing); });
    }
  }

  // ---------------- main loop ----------------
  const CIRC = 2 * Math.PI * 79;
  const el = {};
  let waveKey = '';
  function frame() {
    if (!el.jog) { el.jog = $('#jogRot'); el.prog = $('#progressArc'); el.playIcon = $('#playIcon'); el.glow = $('#playGlow'); }
    if (!$('#deckView').hidden) {
      const dk = deck(), pos = dk.position();
      setAttr(el.jog, 'transform', `rotate(${((pos / 1.8 * 360) % 360).toFixed(1)} 160 160)`);
      const pr = dk.duration ? pos / dk.duration : 0;
      setAttr(el.prog, 'stroke-dasharray', `${(pr * CIRC).toFixed(1)} ${CIRC}`);
      setAttr(el.playIcon, 'd', dk.playing ? 'M152 150 h5 v20 h-5 Z M163 150 h5 v20 h-5 Z' : 'M154 149 L170 160 L154 171 Z');
      setAttr(el.glow, 'opacity', dk.playing ? '1' : '0.35');
      setText($('#bpmVal'), dk.effectiveBPM ? dk.effectiveBPM.toFixed(1) : '—');
      const pct = dk.tempo * 100;
      setText($('#tempoText'), (pct >= 0 ? '+' : '') + pct.toFixed(1) + '%');
      setText($('#tempoArrow'), pct < 0 ? '▼' : '▲');
      setText($('#timeText'), fmt(pos) + ' / ' + fmt(dk.duration) + (dk.duration ? '  −' + fmt(dk.duration - pos) : ''));
      const m = mixer.masterDeck(), isM = m === dk;
      setText($('#stateText'), (!dk.buffer ? 'Empty' : dk.playing ? (dk.loop ? 'Looping' : 'Playing') : 'Paused') + (isM && (dk.syncOn || other().syncOn) ? ' · Master' : ''));
      $('#syncBtn').classList.toggle('on', dk.syncOn); $('#keyBtn').classList.toggle('on', dk.keyOn);
      const k = dk.keyLabel();
      setText($('#keyVal'), k ? keyText(k) : '');
      const off = mixer.phaseOffset(dk), pm = $('#phase'), pd = $('#phaseDot');
      pm.classList.toggle('on', off != null && dk.playing);
      const pl = (50 + (off || 0) * 100).toFixed(1) + '%';
      if (pd._l !== pl) { pd._l = pl; pd.style.left = pl; }
      pd.classList.toggle('locked', off != null && Math.abs(off) < 0.03);
      if (tempoFader && (dk.syncOn || auto.on)) tempoFader.set(dk.tempo);
      $('#stateDot').classList.toggle('on', dk.playing);
      const o = other(), oid = cur === 'A' ? 'B' : 'A';
      setText($('#otherDeck'), o.buffer ? `Deck ${oid} · ${o.effectiveBPM ? o.effectiveBPM.toFixed(1) + ' BPM · ' : ''}${o.playing ? 'playing' : 'paused'}${o.syncOn ? ' · sync' : ''}${mixer.masterDeck() === o && (o.syncOn || dk.syncOn) ? ' · master' : ''} · ${fmt(o.duration - o.position())} left` : `Deck ${oid} · empty`);
      // redraw the waveform only when something visible changed
      const wk = cur + pos.toFixed(3) + dk.hotCues.join() + JSON.stringify(dk.loop) + dk.cuePoint + ww + (zoom[cur] ? 1 : 0);
      if (wk !== waveKey) { waveKey = wk; drawWave(wctx, dk, zoom[cur], ww, wh, PX_PER_SEC); drawOverview(); }
    }
    drawMeters();
    if (mixer.recorder) setText($('#recTime'), 'REC ' + fmt((Date.now() - mixer.recStarted) / 1000));
    requestAnimationFrame(frame);
  }

  // ---------------- transport buttons ----------------
  function setupTransport() {
    const cue = $('#cueBtn');
    cue.addEventListener('pointerdown', e => { cue.setPointerCapture(e.pointerId); deck().cueDown(); haptic(); });
    cue.addEventListener('pointerup', () => deck().cueUp());
    cue.addEventListener('pointercancel', () => deck().cueUp());
    $('#syncBtn').onclick = () => {
      const dk = deck();
      if (!dk.bpm) { toast('Load a song on this deck first'); return; }
      mixer.setSync(dk, !dk.syncOn); refreshPanel(); haptic();
      const m = mixer.masterDeck();
      toast(!dk.syncOn ? `Sync off on deck ${dk.id}` : m && m !== dk ? `Deck ${dk.id} follows deck ${m.id} (${m.effectiveBPM.toFixed(1)} BPM)` : `Sync on. Deck ${dk.id} will follow whichever deck is playing first`);
    };
    $('#keyBtn').onclick = () => {
      const dk = deck(); haptic();
      if (!dk.setKey(!dk.keyOn)) { toast("This phone can't change the key. Update its system or browser."); return; }
      const m = mixer.masterDeck(), k = dk.keyLabel();
      toast(!dk.keyOn ? `Key follows the tempo again on deck ${dk.id}` : m && m !== dk && k ? `Deck ${dk.id} moved to ${k.code} · ${k.name}, the key of deck ${m.id}` : `Deck ${dk.id} keeps its key at any tempo`);
    };
    document.querySelectorAll('.rb[data-view]').forEach(b => b.onclick = () => setView(b.dataset.view));
    $('#recBtn').onclick = toggleRec;
  }

  async function toggleRec() {
    const btn = $('#recBtn');
    if (!mixer.recorder) {
      try { mixer.startRecording(); btn.classList.add('recording'); toast('Recording your mix'); }
      catch (e) { toast(e.message); }
      return;
    }
    btn.classList.remove('recording');
    const r = await mixer.stopRecording(); setText($('#recTime'), ''); if (!r) return;
    const name = mixFileName(r.ext);
    const file = new File([r.blob], name, { type: r.blob.type });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'PocketDJ mix' }); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    downloadBlob(r.blob, name);
  }

  // ---------------- keyboard (handy on desktop / with a BT keyboard) ----------------
  function setupKeys() {
    window.addEventListener('keydown', e => {
      if (e.repeat || document.querySelector('dialog[open]')) return;
      const k = e.key.toLowerCase();
      if (k === ' ') { e.preventDefault(); deck().toggle(); }
      else if (k === 'a' || k === 'b') setView(k.toUpperCase());
      else if (k === 'm') setView('mixer');
      else if (k === 'c') deck().cueDown();
      else if (k === 's') $('#syncBtn').click();
      else if ('1234'.includes(k)) deck().hotCue(+k - 1);
    });
    window.addEventListener('keyup', e => { if (e.key.toLowerCase() === 'c') deck().cueUp(); });
  }

  // ---------------- install / service worker ----------------
  let deferredPrompt = null;
  function setupInstall() {
    const hint = $('#installHint');
    const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (!standalone) hint.textContent = ios ? 'To install: tap Share, then "Add to Home Screen".' : 'To install: open the browser menu and choose "Install app" or "Add to Home screen".';
    window.addEventListener('beforeinstallprompt', e => {
      e.preventDefault(); deferredPrompt = e;
      hint.innerHTML = ''; const b = document.createElement('button'); b.className = 'pill'; b.textContent = 'Install PocketDJ';
      b.onclick = async () => { deferredPrompt.prompt(); await deferredPrompt.userChoice; deferredPrompt = null; hint.textContent = ''; };
      hint.appendChild(b);
    });
    registerSW(() => !!mixer);
  }

  // ---------------- boot ----------------
  let a;
  function boot() {
    mixer = new DJ.Mixer();
    window.__mixer = mixer;
    $('#start').hidden = true; $('#app').hidden = false;
    // iOS < 17: a silent <audio> element switches the audio session to "playback" so the ring/silent switch doesn't mute us
    try {
      a = new Audio(URL.createObjectURL(silentWav(2)));
      a.loop = true; a.volume = 0.001; a.setAttribute('playsinline', ''); a.play().catch(() => {});
    } catch (e) {}
    mixer.resume();
    buildWheel(); setupJog($('#wheel'), deck); buildMixer(); setupLoading(); setupTransport(); setupWaveScrub($('#wave'), $('#overview'), deck, () => PX_PER_SEC); setupKeys();
    setView('A');
    sizeWave(); window.addEventListener('resize', sizeWave);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) mixer.resume(); });
    requestAnimationFrame(frame);
  }

  setupInstall();
  $('#startBtn').addEventListener('click', boot, { once: true });
})();
