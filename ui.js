/* PocketDJ shared UI parts, used by the phone layout (app.js) and the desktop layout (pc.js) */
(function () {
  'use strict';
  const $ = s => document.querySelector(s);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const NS = 'http://www.w3.org/2000/svg';
  const fmt = t => { t = Math.max(0, t || 0); const m = Math.floor(t / 60), s = Math.floor(t % 60); return m + ':' + String(s).padStart(2, '0'); };

  function toast(msg, ms) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), ms || 2200);
  }
  function setText(el, v) { if (el._v !== v) { el._v = v; el.textContent = v; } }
  function setAttr(el, a, v) { const k = '_a_' + a; if (el[k] !== v) { el[k] = v; el.setAttribute(a, v); } }

  // mouse wheel over a control: up = +1, down = -1
  function onWheel(el, fn) {
    el.addEventListener('wheel', e => { e.preventDefault(); if (e.deltaY) fn(e.deltaY < 0 ? 1 : -1); }, { passive: false });
  }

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
        cap.style.top = ((1 - n) * 100) + '%';
        if (o.center) { fill.style.bottom = Math.min(n, 0.5) * 100 + '%'; fill.style.height = Math.abs(n - 0.5) * 100 + '%'; }
        else fill.style.height = (n * 100) + '%';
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
      if (now - lastTap < 300 && o.reset != null) { set(o.reset, true); lastTap = 0; startX = e.clientX; startY = e.clientY; startV = value; el._rel = true; return; }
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
    onWheel(el, d => set(value + d * (o.wheel || (o.max - o.min) / 50), true));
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
    // o.centreUp: the neutral value points straight up even when the range is lopsided (EQ: -26..+6 dB)
    const angOf = v => o.centreUp ? (v < centre ? A0 * (centre - v) / (centre - o.min) : A1 * (v - centre) / (o.max - centre))
      : A0 + (v - o.min) / (o.max - o.min) * (A1 - A0);
    function draw() {
      const a = angOf(value), ac = angOf(centre);
      val.setAttribute('d', Math.abs(a - ac) < 0.5 ? '' : arc(Math.min(a, ac), Math.max(a, ac), 20));
      ptr.setAttribute('transform', `rotate(${a} 24 24)`);
    }
    let sy = 0, sv = 0, lastTap = 0;
    wrap.addEventListener('pointerdown', e => {
      wrap.setPointerCapture(e.pointerId); sy = e.clientY; sv = value;
      const now = Date.now(); if (now - lastTap < 300) { set(o.reset != null ? o.reset : centre, true); sv = value; } lastTap = now;
    });
    wrap.addEventListener('pointermove', e => {
      if (!wrap.hasPointerCapture(e.pointerId)) return;
      let v = sv + (sy - e.clientY) / 160 * (o.max - o.min);
      if (Math.abs(v - centre) < (o.max - o.min) * 0.03) v = centre;
      set(v, true);
    });
    onWheel(wrap, d => {
      const v = value + d * (o.max - o.min) / 40;
      set((v - centre) * (value - centre) < 0 ? centre : v, true); // stop at the centre on the way through
    });
    function set(v, fire) { value = clamp(v, o.min, o.max); draw(); if (fire) o.onChange(value); }
    draw();
    return { set, get: () => value };
  }

  // ---------------- effect pad ----------------
  // tap = on/off, drag sideways = amount
  function FxPad(parent, fx, def) {
    const b = document.createElement('button'); b.className = 'chip fxp'; b.title = 'Click to switch on, drag sideways for the amount';
    b.innerHTML = '<i></i><span></span>'; b.lastChild.textContent = def.label; parent.appendChild(b);
    let x0 = 0, a0 = 0, moved = false;
    const st = () => fx.state[def.id];
    const draw = () => { b.firstChild.style.width = st().amount * 100 + '%'; b.classList.toggle('on', st().on); b.setAttribute('aria-pressed', st().on); };
    b.addEventListener('pointerdown', e => { b.setPointerCapture(e.pointerId); x0 = e.clientX; a0 = st().amount; moved = false; });
    b.addEventListener('pointermove', e => {
      if (!b.hasPointerCapture(e.pointerId)) return;
      const d = e.clientX - x0; if (!moved && Math.abs(d) < 6) return;
      moved = true; fx.set(def.id, true, clamp(a0 + d / b.offsetWidth, 0.05, 1));
    });
    b.addEventListener('click', () => { if (!moved) { fx.set(def.id, !st().on); haptic(); } moved = false; });
    onWheel(b, d => fx.set(def.id, st().on, clamp(st().amount + d * 0.05, 0.05, 1)));
    draw();
    return { draw };
  }

  // ---------------- small dialogs ----------------
  // ask({ title, text, input, ok }) -> Promise of the typed text (or true), null when cancelled
  function ask(o) {
    const d = document.createElement('dialog'); d.className = 'help glass ask';
    d.innerHTML = '<form method="dialog"><h2></h2><p></p><input type="text" maxlength="60" autocomplete="off"><div class="ask-btns"><button class="pill sm" value="" type="button">CANCEL</button><button class="pill sm lime" value="ok"></button></div></form>';
    d.querySelector('h2').textContent = o.title;
    const p = d.querySelector('p'), i = d.querySelector('input'), [no, ok] = d.querySelectorAll('button');
    p.textContent = o.text || ''; p.hidden = !o.text; i.hidden = o.input == null; i.value = o.input || ''; ok.textContent = o.ok || 'OK';
    no.onclick = () => d.close('');
    document.body.appendChild(d); d.showModal(); if (!i.hidden) i.select();
    return new Promise(res => d.addEventListener('close', () => { d.remove(); const v = i.hidden ? true : i.value.trim(); res(d.returnValue === 'ok' && v ? v : null); }));
  }
  // menu(title, [{ label, warn, run }])
  function menu(title, items) {
    const d = document.createElement('dialog'); d.className = 'help glass menu'; d.innerHTML = '<h2></h2>'; d.firstChild.textContent = title;
    items.forEach(it => { const b = document.createElement('button'); b.textContent = it.label; if (it.warn) b.className = 'warn'; b.onclick = () => { d.close(); it.run(); }; d.appendChild(b); });
    d.addEventListener('click', e => { if (e.target === d) d.close(); }); d.addEventListener('close', () => d.remove());
    document.body.appendChild(d); d.showModal();
  }
  async function newPlaylist(music, songs) {
    const name = await ask({ title: 'New playlist', input: 'Playlist ' + (music.playlists.length + 1), ok: 'CREATE' }); if (!name) return null;
    const p = music.create(name); if (songs && songs.length) { music.addTo(p.id, songs); toast(`Added to ${name}`); }
    return p;
  }

  // ---------------- wheel geometry ----------------
  function sectorPath(a0, a1, r0, r1) {
    const P = (a, r) => [160 + r * Math.sin(a * Math.PI / 180), 160 - r * Math.cos(a * Math.PI / 180)];
    const i0 = 7 / r0 * 180 / Math.PI, i1 = 7 / r1 * 180 / Math.PI; // inset for rounded stroke
    const [x0, y0] = P(a0 + i1, r1), [x1, y1] = P(a1 - i1, r1), [x2, y2] = P(a1 - i0, r0), [x3, y3] = P(a0 + i0, r0);
    return `M${x0} ${y0} A${r1} ${r1} 0 0 1 ${x1} ${y1} L${x2} ${y2} A${r0} ${r0} 0 0 0 ${x3} ${y3} Z`;
  }

  // ---------------- jog wheel ----------------
  // svg uses a 320x320 viewBox centred on 160,160; deck() returns the deck it controls
  function setupJog(svg, deck) {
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

  // deck.keyLabel() as text, e.g. "8A · Am +2"
  const keyText = k => `${k.code} · ${k.name}${k.shift ? ` ${k.shift > 0 ? '+' : '−'}${Math.abs(k.shift)}` : ''}`;

  function haptic() { if (navigator.vibrate) navigator.vibrate(8); }
  function holdBtn(btn, down, up) {
    btn.addEventListener('pointerdown', e => { btn.setPointerCapture(e.pointerId); down(); });
    btn.addEventListener('pointerup', up); btn.addEventListener('pointercancel', up);
  }

  // ---------------- waveform ----------------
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

  // scrolling waveform of deck `dk` on 2d context `g`; `z` = buildZoom() data, `pps` = pixels per second of track
  function drawWave(g, dk, z, ww, wh, pps) {
    if (!g || !ww) return;
    const pos = dk.position(), mid = ww / 2, base = wh - 14;
    g.clearRect(0, 0, ww, wh);
    if (!isFinite(pos)) return;
    if (!z) {
      g.strokeStyle = 'rgba(255,255,255,.18)'; g.lineWidth = 1.5; g.beginPath();
      for (let x = 0; x <= ww; x += 4) { const y = base - 18 - Math.sin(x / 38) * 10; x ? g.lineTo(x, y) : g.moveTo(x, y); }
      g.stroke(); return;
    }
    const t0 = pos - mid / pps;
    // loop region
    if (dk.loop) {
      const x0 = mid + (dk.loop.start - pos) * pps, x1 = mid + (dk.loop.end - pos) * pps;
      g.fillStyle = 'rgba(230,244,90,.12)'; g.fillRect(x0, 0, x1 - x0, base);
    }
    // build smoothed envelope
    const pts = [];
    for (let x = 0; x <= ww; x += 3) {
      const t = t0 + x / pps, i = Math.floor(t * z.perSec);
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
      const b0 = Math.ceil((t0 - dk.firstBeat) / bl), nB = Math.ceil(ww / pps / bl) + 1;
      for (let b = b0; b < b0 + nB; b++) {
        const t = dk.firstBeat + b * bl, x = mid + (t - pos) * pps; if (!(x <= ww)) break;
        const bar = ((b % 4) + 4) % 4 === 0; g.fillStyle = bar ? 'rgba(255,255,255,.75)' : 'rgba(255,255,255,.25)';
        g.beginPath(); g.arc(x, base + 7, bar ? 2.2 : 1.3, 0, 7); g.fill();
      }
    }
    // hot cues
    g.font = '10px ' + getComputedStyle(document.body).fontFamily; g.textAlign = 'center';
    dk.hotCues.forEach((c, i) => {
      if (c == null) return; const x = mid + (c - pos) * pps; if (x < -10 || x > ww + 10) return;
      g.strokeStyle = 'rgba(255,255,255,.4)'; g.lineWidth = 1; g.beginPath(); g.moveTo(x, 12); g.lineTo(x, base); g.stroke();
      g.fillStyle = '#fff'; g.beginPath(); g.arc(x, 7, 6, 0, 7); g.fill();
      g.fillStyle = '#17130f'; g.fillText(i + 1, x, 10.5);
    });
    // cue point
    const cx = mid + (dk.cuePoint - pos) * pps;
    if (cx > -5 && cx < ww + 5) { g.fillStyle = 'rgba(255,170,90,.9)'; g.beginPath(); g.moveTo(cx - 5, base); g.lineTo(cx + 5, base); g.lineTo(cx, base - 7); g.fill(); }
    // playhead
    g.strokeStyle = '#e6f45a'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(mid, 4); g.lineTo(mid, base); g.stroke();
    const ip = Math.floor(pos * z.perSec), hy = base - 4 - (z.data[ip] || 0) * (base - 10);
    g.fillStyle = '#e6f45a'; g.shadowColor = '#e6f45a'; g.shadowBlur = 10; g.beginPath(); g.arc(mid, hy, 4.5, 0, 7); g.fill(); g.shadowBlur = 0;
  }
  // drag the waveform `c` to scrub, click/drag the overview bar `ov` to jump
  function setupWaveScrub(c, ov, deck, pps) {
    let sx = 0, sp = 0, wasPlaying = false, active = false;
    c.addEventListener('pointerdown', e => { const dk = deck(); if (!dk.buffer) return; active = true; c.setPointerCapture(e.pointerId); sx = e.clientX; sp = dk.position(); wasPlaying = dk.playing; if (wasPlaying) dk.pause(); });
    c.addEventListener('pointermove', e => { if (!active) return; deck().seek(sp - (e.clientX - sx) / pps()); });
    const up = () => { if (!active) return; active = false; if (wasPlaying) deck().play(); };
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    const seekOv = e => { const dk = deck(); if (!dk.buffer) return; const r = ov.getBoundingClientRect(); dk.seek(clamp((e.clientX - r.left) / r.width, 0, 1) * dk.duration); };
    ov.addEventListener('pointerdown', e => { ov.setPointerCapture(e.pointerId); seekOv(e); });
    ov.addEventListener('pointermove', e => { if (ov.hasPointerCapture(e.pointerId)) seekOv(e); });
  }
  // ---------------- keeping audio alive ----------------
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

  function mixFileName(ext) { return `PocketDJ-mix-${new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-')}.${ext}`; }
  function downloadBlob(blob, name) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    toast('Mix saved: ' + name);
  }

  // `started()` tells whether audio is already running, in which case an update must not reload the page
  function registerSW(started) {
    if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js').then(r => r.update()).catch(() => {});
    // a new version took over: reload once so the fresh code runs (only before audio has started)
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !started()) location.reload(); });
  }

  window.UI = { $, clamp, NS, fmt, toast, setText, setAttr, onWheel, Fader, Knob, FxPad, ask, menu, newPlaylist, sectorPath, setupJog, haptic, holdBtn, keyText,
    buildZoom, drawWave, setupWaveScrub, silentWav, mixFileName, downloadBlob, registerSW };
})();
