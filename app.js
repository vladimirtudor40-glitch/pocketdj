/* PocketDJ UI */
(function () {
  'use strict';
  const $ = s => document.querySelector(s);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const NS = 'http://www.w3.org/2000/svg';
  const fmt = t => { t = Math.max(0, t || 0); const m = Math.floor(t / 60), s = Math.floor(t % 60); return m + ':' + String(s).padStart(2, '0'); };

  let mixer, cur = 'A', view = 'A', seg = 'tempo', delMode = false;
  const ui = { A: { hi: 0, mid: 0, low: 0, filter: 0, vol: 0.85 }, B: { hi: 0, mid: 0, low: 0, filter: 0, vol: 0.85 } };
  const zoom = {}; // per-deck high-res peaks
  const PX_PER_SEC = 34;

  function toast(msg, ms) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), ms || 2200);
  }
  function setText(el, v) { if (el._v !== v) { el._v = v; el.textContent = v; } }
  function setAttr(el, a, v) { const k = '_a_' + a; if (el[k] !== v) { el[k] = v; el.setAttribute(a, v); } }

  // ---------------- generic fader ----------------
  function Fader(el, o) {
    el.classList.add('fader', o.vertical ? 'v' : 'h');
    el.innerHTML = '<div class="track"></div><div class="fill"></div>' + (o.center ? '<div class="tick"></div>' : '') + '<div class="cap"></div>';
    const fill = el.querySelector('.fill'), cap = el.querySelector('.cap');
    let value = o.value;
    const norm = v => (v - o.min) / (o.max - o.min);
    function draw() {
      const n = norm(value);
      if (o.vertical) {
        cap.style.top = ((1 - n) * 100) + '%'; fill.style.height = (n * 100) + '%';
      } else {
        cap.style.left = (n * 100) + '%';
        if (o.center) { const c = norm((o.min + o.max) / 2); fill.style.left = Math.min(n, c) * 100 + '%'; fill.style.width = Math.abs(n - c) * 100 + '%'; }
        else { fill.style.left = 0; fill.style.width = n * 100 + '%'; }
      }
    }
    function fromEvent(e) {
      const r = el.getBoundingClientRect();
      let n = o.vertical ? 1 - (e.clientY - r.top) / r.height : (e.clientX - r.left) / r.width;
      n = clamp(n, 0, 1);
      let v = o.min + n * (o.max - o.min);
      if (o.center && Math.abs(n - 0.5) < 0.025) v = (o.min + o.max) / 2; // centre detent
      return v;
    }
    let startY = 0, startX = 0, startV = 0, lastTap = 0;
    el.addEventListener('pointerdown', e => {
      el.setPointerCapture(e.pointerId);
      const now = Date.now();
      if (now - lastTap < 300 && o.reset != null) { set(o.reset, true); lastTap = 0; return; }
      lastTap = now;
      // relative drag if grabbing the cap, absolute jump otherwise
      const onCap = e.target === cap;
      startX = e.clientX; startY = e.clientY; startV = value;
      el._rel = onCap;
      if (!onCap) set(fromEvent(e), true);
    });
    el.addEventListener('pointermove', e => {
      if (!el.hasPointerCapture(e.pointerId)) return;
      if (el._rel) {
        const r = el.getBoundingClientRect();
        const d = o.vertical ? -(e.clientY - startY) / r.height : (e.clientX - startX) / r.width;
        let v = clamp(startV + d * (o.max - o.min), o.min, o.max);
        if (o.center && Math.abs(v - (o.min + o.max) / 2) < (o.max - o.min) * 0.02) v = (o.min + o.max) / 2;
        set(v, true);
      } else set(fromEvent(e), true);
    });
    function set(v, fire) { value = clamp(v, o.min, o.max); draw(); if (fire && o.onChange) o.onChange(value); }
    draw();
    return { set, get: () => value, el };
  }

  // ---------------- rotary knob ----------------
  function Knob(parent, o) {
    const wrap = document.createElement('div'); wrap.className = 'knob' + (o.small ? ' small' : '');
    const A0 = -135, A1 = 135;
    const arc = (a0, a1, r) => {
      const p = a => [24 + r * Math.sin(a * Math.PI / 180), 24 - r * Math.cos(a * Math.PI / 180)];
      const [x0, y0] = p(a0), [x1, y1] = p(a1);
      return `M${x0} ${y0} A${r} ${r} 0 ${Math.abs(a1 - a0) > 180 ? 1 : 0} ${a1 > a0 ? 1 : 0} ${x1} ${y1}`;
    };
    wrap.innerHTML = `<svg viewBox="0 0 48 48"><path class="k-bg" d="${arc(A0, A1, 20)}"/><path class="k-val"/><circle class="k-body" cx="24" cy="24" r="14"/><line class="k-ptr" x1="24" y1="24" x2="24" y2="13"/></svg><span>${o.label}</span>`;
    parent.appendChild(wrap);
    const val = wrap.querySelector('.k-val'), ptr = wrap.querySelector('.k-ptr');
    let value = o.value;
    const centre = o.centre != null ? o.centre : o.min;
    const angOf = v => A0 + (v - o.min) / (o.max - o.min) * (A1 - A0);
    function draw() {
      const a = angOf(value), ac = angOf(centre);
      val.setAttribute('d', Math.abs(a - ac) < 0.5 ? '' : arc(Math.min(a, ac), Math.max(a, ac), 20));
      ptr.setAttribute('transform', `rotate(${a} 24 24)`);
    }
    let sy = 0, sv = 0, lastTap = 0;
    wrap.addEventListener('pointerdown', e => {
      wrap.setPointerCapture(e.pointerId); sy = e.clientY; sv = value;
      const now = Date.now(); if (now - lastTap < 300) { set(o.reset != null ? o.reset : centre, true); } lastTap = now;
    });
    wrap.addEventListener('pointermove', e => {
      if (!wrap.hasPointerCapture(e.pointerId)) return;
      let v = sv + (sy - e.clientY) / 160 * (o.max - o.min);
      if (Math.abs(v - centre) < (o.max - o.min) * 0.03) v = centre;
      set(v, true);
    });
    function set(v, fire) { value = clamp(v, o.min, o.max); draw(); if (fire) o.onChange(value); }
    draw();
    return { set, get: () => value };
  }

  // ---------------- wheel segments ----------------
  const SEGS = [
    { id: 'tempo', label: 'Tempo', icon: 'i-tempo', a0: -32, a1: 40 },
    { id: 'loop', label: 'Loop', icon: 'i-loop', a0: 44, a1: 116 },
    { id: 'cues', label: 'Hot cues', icon: 'i-cues', a0: 120, a1: 192 },
    { id: 'fx', label: 'EQ / Filter', icon: 'i-fx', a0: 196, a1: 268 },
  ];
  function sectorPath(a0, a1, r0, r1) {
    const P = (a, r) => [160 + r * Math.sin(a * Math.PI / 180), 160 - r * Math.cos(a * Math.PI / 180)];
    const i0 = 7 / r0 * 180 / Math.PI, i1 = 7 / r1 * 180 / Math.PI; // inset for rounded stroke
    const [x0, y0] = P(a0 + i1, r1), [x1, y1] = P(a1 - i1, r1), [x2, y2] = P(a1 - i0, r0), [x3, y3] = P(a0 + i0, r0);
    return `M${x0} ${y0} A${r1} ${r1} 0 0 1 ${x1} ${y1} L${x2} ${y2} A${r0} ${r0} 0 0 0 ${x3} ${y3} Z`;
  }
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

  // ---------------- jog wheel ----------------
  function setupJog() {
    const svg = $('#wheel');
    let jogging = false, lastA = 0, lastT = 0, decay;
    const toLocal = e => { const r = svg.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * 320, (e.clientY - r.top) / r.height * 320]; };
    svg.addEventListener('pointerdown', e => {
      const [x, y] = toLocal(e); const d = Math.hypot(x - 160, y - 160);
      if (d <= 28) { e.preventDefault(); deck().toggle(); haptic(); return; }
      if (d > 84) return;
      const dk = deck(); if (!dk.buffer) return;
      jogging = true; svg.setPointerCapture(e.pointerId);
      lastA = Math.atan2(y - 160, x - 160); lastT = performance.now();
    });
    svg.addEventListener('pointermove', e => {
      if (!jogging) return;
      const [x, y] = toLocal(e); const a = Math.atan2(y - 160, x - 160);
      let da = a - lastA; if (da > Math.PI) da -= 2 * Math.PI; if (da < -Math.PI) da += 2 * Math.PI;
      const now = performance.now(), dt = Math.max(8, now - lastT) / 1000;
      lastA = a; lastT = now;
      const dk = deck();
      const revSec = 1.8; // seconds of audio per platter revolution
      if (dk.playing) {
        const bend = clamp((da / (2 * Math.PI)) * revSec / dt * 0.35, -0.9, 0.9);
        dk.setBend(bend);
        clearTimeout(decay); decay = setTimeout(() => dk.setBend(0), 90);
      } else {
        dk.seek(dk.position() + da / (2 * Math.PI) * revSec);
      }
    });
    const end = () => { if (jogging) { jogging = false; clearTimeout(decay); deck().setBend(0); } };
    svg.addEventListener('pointerup', end); svg.addEventListener('pointercancel', end);
  }

  const deck = () => mixer.decks[cur];
  const other = () => mixer.decks[cur === 'A' ? 'B' : 'A'];
  function haptic() { if (navigator.vibrate) navigator.vibrate(8); }

  // ---------------- bottom-card panels ----------------
  let tempoFader, fxKnobs = {};
  function holdBtn(btn, down, up) {
    btn.addEventListener('pointerdown', e => { btn.setPointerCapture(e.pointerId); down(); });
    btn.addEventListener('pointerup', up); btn.addEventListener('pointercancel', up);
  }
  function buildPanel() {
    const p = $('#panel'); p.innerHTML = ''; fxKnobs = {}; tempoFader = null;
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
    const xf = Fader($('#xfader'), { min: 0, max: 1, value: 0.5, center: true, reset: 0.5, onChange: v => mixer.setCrossfader(v) });
    $('#xfCenter').onclick = () => { xf.set(0.5); mixer.setCrossfader(0.5); };
  }
  function syncMixerCtl() {
    ['A', 'B'].forEach(id => { const c = mixerCtl[id], u = ui[id]; ['hi', 'mid', 'low', 'filter', 'vol'].forEach(k => c[k] && c[k].set(u[k])); });
  }

  // ---------------- view switching ----------------
  function setView(v) {
    view = v;
    document.querySelectorAll('.rb[data-view]').forEach(b => b.classList.toggle('active', b.dataset.view === v));
    const isMixer = v === 'mixer';
    $('#mixerView').hidden = !isMixer;
    $('#deckView').classList.toggle('mixer-mode', isMixer);
    // keep the rail visible in mixer view by moving it
    const rail = $('#rail');
    rail.classList.toggle('h', isMixer);
    (isMixer ? $('#mixerRail') : $('.wheel-wrap')).appendChild(rail);
    $('#deckView').hidden = isMixer;
    if (isMixer) { syncMixerCtl(); return; }
    cur = v;
    $('#deckTitle').innerHTML = `Deck <b>${cur}</b>`;
    setText($('#cardDeck'), 'DECK ' + cur);
    updateTrackInfo();
    buildPanel();
    requestAnimationFrame(sizeWave);
  }
  function updateTrackInfo() {
    const dk = deck();
    setText($('#trackName'), dk.title || 'Tap the folder to load a song');
    ['A', 'B'].forEach(id => { const t = document.querySelector(`[data-title="${id}"]`); if (t) t.textContent = mixer.decks[id].title || '—'; });
  }

  // ---------------- loading ----------------
  function setupLoading() {
    ['A', 'B'].forEach(id => {
      const inp = $('#file' + id), dk = mixer.decks[id];
      inp.addEventListener('change', async () => {
        const f = inp.files && inp.files[0]; inp.value = '';
        if (!f) return;
        if (dk.playing && !confirmLoad(id)) return;
        toast('Loading ' + f.name + '…', 6000);
        try {
          await dk.load(f);
          zoom[id] = buildZoom(dk.buffer);
          toast(dk.bpm ? `Deck ${id}: ${dk.bpm.toFixed(1)} BPM` : `Deck ${id} loaded`);
        } catch (err) { console.error(err); toast("Couldn't read that file. Try MP3, M4A or WAV."); }
        updateTrackInfo(); buildPanel();
      });
      dk.on('state', () => { if (!$('#deckView').hidden && cur === id) refreshPanel(); });
    });
    $('#loadBtn').onclick = () => $('#file' + cur).click();
  }
  function confirmLoad(id) { toast(`Deck ${id} is playing. Pause it first to load a new song.`); return false; }

  function buildZoom(buf) {
    const perSec = 100, n = Math.ceil(buf.duration * perSec);
    const ch0 = buf.getChannelData(0), ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : ch0;
    const step = buf.sampleRate / perSec, out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let m = 0; const o = Math.floor(i * step), e = Math.min(buf.length, Math.floor((i + 1) * step));
      for (let j = o; j < e; j += 3) { const s = Math.abs(ch0[j] + ch1[j]) * 0.5; if (s > m) m = s; }
      out[i] = m;
    }
    let pk = 0.001; for (let i = 0; i < n; i++) if (out[i] > pk) pk = out[i];
    for (let i = 0; i < n; i++) out[i] /= pk;
    return { data: out, perSec };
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
  function drawWave() {
    if (!wctx || !ww) return;
    const g = wctx, dk = deck(), z = zoom[cur], pos = dk.position(), mid = ww / 2, base = wh - 14;
    g.clearRect(0, 0, ww, wh);
    if (!isFinite(pos)) return;
    if (!z) {
      g.strokeStyle = 'rgba(255,255,255,.18)'; g.lineWidth = 1.5; g.beginPath();
      for (let x = 0; x <= ww; x += 4) { const y = base - 18 - Math.sin(x / 38) * 10; x ? g.lineTo(x, y) : g.moveTo(x, y); }
      g.stroke(); return;
    }
    const t0 = pos - mid / PX_PER_SEC;
    // loop region
    if (dk.loop) {
      const x0 = mid + (dk.loop.start - pos) * PX_PER_SEC, x1 = mid + (dk.loop.end - pos) * PX_PER_SEC;
      g.fillStyle = 'rgba(230,244,90,.12)'; g.fillRect(x0, 0, x1 - x0, base);
    }
    // build smoothed envelope
    const pts = [];
    for (let x = 0; x <= ww; x += 3) {
      const t = t0 + x / PX_PER_SEC, i = Math.floor(t * z.perSec);
      let v = 0; for (let k = -2; k <= 2; k++) { const s = z.data[i + k]; if (s > v) v = s; }
      pts.push([x, base - 4 - v * (base - 10)]);
    }
    const fillPath = () => { g.beginPath(); g.moveTo(0, base); pts.forEach(([x, y]) => g.lineTo(x, y)); g.lineTo(ww, base); g.closePath(); };
    const grad = g.createLinearGradient(0, 0, 0, base);
    grad.addColorStop(0, 'rgba(255,245,230,.38)'); grad.addColorStop(1, 'rgba(255,245,230,.02)');
    fillPath(); g.fillStyle = grad; g.fill();
    // played part dimmer line, upcoming brighter
    g.lineWidth = 1.4; g.lineJoin = 'round';
    g.save(); g.beginPath(); g.rect(0, 0, mid, wh); g.clip();
    g.beginPath(); pts.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.strokeStyle = 'rgba(255,255,255,.35)'; g.stroke(); g.restore();
    g.save(); g.beginPath(); g.rect(mid, 0, ww, wh); g.clip();
    g.beginPath(); pts.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.strokeStyle = 'rgba(255,255,255,.9)'; g.stroke(); g.restore();
    // beat grid dots on baseline
    if (dk.bpm) {
      const bl = 60 / dk.bpm;
      const b0 = Math.ceil((t0 - dk.firstBeat) / bl), nB = Math.ceil(ww / PX_PER_SEC / bl) + 1;
      for (let b = b0; b < b0 + nB; b++) {
        const t = dk.firstBeat + b * bl, x = mid + (t - pos) * PX_PER_SEC; if (!(x <= ww)) break;
        const bar = ((b % 4) + 4) % 4 === 0; g.fillStyle = bar ? 'rgba(255,255,255,.75)' : 'rgba(255,255,255,.25)';
        g.beginPath(); g.arc(x, base + 7, bar ? 2.2 : 1.3, 0, 7); g.fill();
      }
    }
    // hot cues
    g.font = '10px ' + getComputedStyle(document.body).fontFamily; g.textAlign = 'center';
    dk.hotCues.forEach((c, i) => {
      if (c == null) return; const x = mid + (c - pos) * PX_PER_SEC; if (x < -10 || x > ww + 10) return;
      g.strokeStyle = 'rgba(255,255,255,.4)'; g.lineWidth = 1; g.beginPath(); g.moveTo(x, 12); g.lineTo(x, base); g.stroke();
      g.fillStyle = '#fff'; g.beginPath(); g.arc(x, 7, 6, 0, 7); g.fill();
      g.fillStyle = '#17130f'; g.fillText(i + 1, x, 10.5);
    });
    // cue point
    const cx = mid + (dk.cuePoint - pos) * PX_PER_SEC;
    if (cx > -5 && cx < ww + 5) { g.fillStyle = 'rgba(255,170,90,.9)'; g.beginPath(); g.moveTo(cx - 5, base); g.lineTo(cx + 5, base); g.lineTo(cx, base - 7); g.fill(); }
    // playhead
    g.strokeStyle = '#e6f45a'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(mid, 4); g.lineTo(mid, base); g.stroke();
    const ip = Math.floor(pos * z.perSec), hy = base - 4 - (z.data[ip] || 0) * (base - 10);
    g.fillStyle = '#e6f45a'; g.shadowColor = '#e6f45a'; g.shadowBlur = 10; g.beginPath(); g.arc(mid, hy, 4.5, 0, 7); g.fill(); g.shadowBlur = 0;
  }
  function setupWaveScrub() {
    const c = $('#wave'); let sx = 0, sp = 0, wasPlaying = false, active = false;
    c.addEventListener('pointerdown', e => { const dk = deck(); if (!dk.buffer) return; active = true; c.setPointerCapture(e.pointerId); sx = e.clientX; sp = dk.position(); wasPlaying = dk.playing; if (wasPlaying) dk.pause(); });
    c.addEventListener('pointermove', e => { if (!active) return; deck().seek(sp - (e.clientX - sx) / PX_PER_SEC); });
    const up = () => { if (!active) return; active = false; if (wasPlaying) deck().play(); };
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    const ov = $('#overview');
    const seekOv = e => { const dk = deck(); if (!dk.buffer) return; const r = ov.getBoundingClientRect(); dk.seek(clamp((e.clientX - r.left) / r.width, 0, 1) * dk.duration); };
    ov.addEventListener('pointerdown', e => { ov.setPointerCapture(e.pointerId); seekOv(e); });
    ov.addEventListener('pointermove', e => { if (ov.hasPointerCapture(e.pointerId)) seekOv(e); });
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
      $('#syncBtn').classList.toggle('on', dk.syncOn);
      const off = mixer.phaseOffset(dk), pm = $('#phase'), pd = $('#phaseDot');
      pm.classList.toggle('on', off != null && dk.playing);
      const pl = (50 + (off || 0) * 100).toFixed(1) + '%';
      if (pd._l !== pl) { pd._l = pl; pd.style.left = pl; }
      pd.classList.toggle('locked', off != null && Math.abs(off) < 0.03);
      if (tempoFader && dk.syncOn) tempoFader.set(dk.tempo);
      $('#stateDot').classList.toggle('on', dk.playing);
      const o = other(), oid = cur === 'A' ? 'B' : 'A';
      setText($('#otherDeck'), o.buffer ? `Deck ${oid} · ${o.effectiveBPM ? o.effectiveBPM.toFixed(1) + ' BPM · ' : ''}${o.playing ? 'playing' : 'paused'}${o.syncOn ? ' · sync' : ''}${mixer.masterDeck() === o && (o.syncOn || dk.syncOn) ? ' · master' : ''} · ${fmt(o.duration - o.position())} left` : `Deck ${oid} · empty`);
      // redraw the waveform only when something visible changed
      const wk = cur + pos.toFixed(3) + dk.hotCues.join() + JSON.stringify(dk.loop) + dk.cuePoint + ww + (zoom[cur] ? 1 : 0);
      if (wk !== waveKey) { waveKey = wk; drawWave(); drawOverview(); }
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
    btn.classList.remove('recording'); setText($('#recTime'), '');
    const r = await mixer.stopRecording(); if (!r) return;
    const name = `PocketDJ-mix-${new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-')}.${r.ext}`;
    const file = new File([r.blob], name, { type: r.blob.type });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'PocketDJ mix' }); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    const a = document.createElement('a'); a.href = URL.createObjectURL(r.blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    toast('Mix saved: ' + name);
  }

  // ---------------- keyboard (handy on desktop / with a BT keyboard) ----------------
  function setupKeys() {
    window.addEventListener('keydown', e => {
      if (e.repeat) return;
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
    if ('serviceWorker' in navigator && location.protocol !== 'file:') {
      const hadController = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.register('sw.js').then(r => r.update()).catch(() => {});
      // a new version took over: reload once so the fresh code runs (only before audio has started)
      navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !mixer) location.reload(); });
    }
  }

  // ---------------- boot ----------------
  // a real (non-empty) silent WAV; an empty one with loop=true spins the media element in a tight loop
  function silentWav(sec) {
    const sr = 8000, n = sr * sec, buf = new ArrayBuffer(44 + n), v = new DataView(buf);
    const w = (o, str) => { for (let i = 0; i < str.length; i++) v.setUint8(o + i, str.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + n, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true); v.setUint32(28, sr, true);
    v.setUint16(32, 1, true); v.setUint16(34, 8, true); w(36, 'data'); v.setUint32(40, n, true);
    for (let i = 0; i < n; i++) v.setUint8(44 + i, 128);
    return new Blob([buf], { type: 'audio/wav' });
  }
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
    buildWheel(); setupJog(); buildMixer(); setupLoading(); setupTransport(); setupWaveScrub(); setupKeys();
    setView('A');
    sizeWave(); window.addEventListener('resize', sizeWave);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) mixer.resume(); });
    requestAnimationFrame(frame);
  }

  setupInstall();
  $('#startBtn').addEventListener('click', boot, { once: true });
})();
