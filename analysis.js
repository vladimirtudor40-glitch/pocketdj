/* PocketDJ song analysis: tempo, beat grid, bar start, musical key, loudness, where the music starts and ends.
 * Runs as a Web Worker ({ id, data: mono Float32Array, sr } in, { id, info } out);
 * loaded in a page it only exposes window.Analysis.
 */
(function () {
  'use strict';

  // ---------- BPM detection ----------
  // 1) bass onset envelope over the whole track, 2) coarse tempo by autocorrelation,
  // 3) refine tempo (0.01 BPM) and beat phase by fitting a beat grid to the whole track.
  function onsetEnvelope(x, sr, fps) {
    const len = Math.min(x.length, sr * 480);
    const hop = sr / fps;
    const n = Math.floor(len / hop);
    const env = new Float32Array(n);
    // two-pole lowpass isolates the kick
    const a = Math.exp(-2 * Math.PI * 200 / sr);
    // envelope follower (fast attack, slower release) so low-frequency cycles don't ripple the curve
    const att = 1 - Math.exp(-1 / (0.002 * sr)), rel = Math.exp(-1 / (0.06 * sr));
    let l1 = 0, l2 = 0, fol = 0, idx = 0;
    for (let i = 0; i < n; i++) {
      const end = Math.floor((i + 1) * hop);
      for (; idx < end; idx++) {
        l1 = a * l1 + (1 - a) * x[idx]; l2 = a * l2 + (1 - a) * l1;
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

  function detectBPM(x, sr) {
    const fps = 200;
    const on = onsetEnvelope(x, sr, fps);
    const n = on.length;
    if (n < fps * 8) return null;
    // coarse: autocorrelation over up to 90 s from the middle part
    const s0 = Math.floor(Math.min(n * 0.15, fps * 30)), s1 = Math.min(n, s0 + fps * 90);
    const minLag = Math.floor(fps * 60 / 180), maxLag = Math.ceil(fps * 60 / 70);
    let best = 0, bestLag = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let s = 0;
      for (let i = s0; i + lag < s1; i++) s += on[i] * on[i + lag];
      for (let i = s0; i + 2 * lag < s1; i += 2) s += 0.5 * on[i] * on[i + 2 * lag];
      if (s > best) { best = s; bestLag = lag; }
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

  // ---------- spectrum helpers ----------
  function makeFFT(n) {
    const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2), rev = new Uint32Array(n);
    for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = Math.sin(2 * Math.PI * i / n); }
    for (let i = 1; i < n; i++) rev[i] = (rev[i >> 1] >> 1) | (i & 1 ? n >> 1 : 0);
    return (re, im) => {
      for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
      for (let s = 2; s <= n; s <<= 1) {
        const h = s >> 1, st = n / s;
        for (let i = 0; i < n; i += s) for (let k = 0, w = 0; k < h; k++, w += st) {
          const a = i + k, b = a + h, xr = re[b] * cos[w] + im[b] * sin[w], xi = im[b] * cos[w] - re[b] * sin[w];
          re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        }
      }
    };
  }

  // lowpass + keep every f-th sample
  function decimate(x, f) {
    if (f <= 1) return x;
    const half = 8 * f, h = new Float64Array(2 * half + 1);
    let sum = 0;
    for (let i = -half; i <= half; i++) {
      const t = i * 0.85 / f, s = i ? Math.sin(Math.PI * t) / (Math.PI * t) : 1;
      sum += h[i + half] = s * (0.5 + 0.5 * Math.cos(Math.PI * i / (half + 1)));
    }
    const out = new Float32Array(Math.floor(x.length / f));
    for (let i = 0; i < out.length; i++) {
      const c = i * f, a = Math.max(-half, -c), b = Math.min(half, x.length - 1 - c);
      let s = 0; for (let j = a; j <= b; j++) s += x[c + j] * h[j + half];
      out[i] = s / sum;
    }
    return out;
  }

  // spectral peaks as (pitch in semitones from A4, weight)
  function makePeakPicker(sr, n) {
    const fft = makeFFT(n), re = new Float64Array(n), im = new Float64Array(n), mag = new Float64Array(n / 2);
    const win = new Float64Array(n); for (let i = 0; i < n; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n);
    return (x, at, lo, hi, cb) => {
      let e = 0;
      for (let i = 0; i < n; i++) { const v = x[at + i] || 0; re[i] = v * win[i]; im[i] = 0; e += v * v; }
      if (e < 1e-6 * n) return;
      fft(re, im);
      const k0 = Math.max(3, Math.floor(lo * n / sr)), k1 = Math.min(n / 2 - 3, Math.ceil(hi * n / sr));
      let mx = 0;
      for (let k = k0 - 3; k <= k1 + 2; k++) { mag[k] = Math.hypot(re[k], im[k]); if (mag[k] > mx) mx = mag[k]; }
      for (let k = k0; k <= k1; k++) {
        const m = mag[k];
        if (m < mx * 0.02 || m <= mag[k - 1] || m < mag[k + 1]) continue;
        // a tone stands clear of its surroundings, a drum hit does not
        if (m < 2.2 * (mag[k - 3] + mag[k + 3]) / 2) continue;
        const a = Math.log(mag[k - 1] + 1e-12), b = Math.log(m), c = Math.log(mag[k + 1] + 1e-12);
        const f = (k + 0.5 * (a - c) / (a - 2 * b + c)) * sr / n;
        cb(12 * Math.log2(f / 440), Math.sqrt(m / mx));
      }
    };
  }

  // ---------- key ----------
  // key profiles for major and minor, starting at the tonic (after Sha'ath, tuned on popular and dance music)
  const MAJ = [7.239, 3.504, 3.584, 2.845, 5.819, 4.559, 2.448, 6.995, 3.391, 4.556, 4.074, 4.459];
  const MIN = [7.003, 3.144, 4.359, 5.404, 3.672, 4.089, 3.907, 6.200, 3.634, 2.872, 5.355, 3.832];
  const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
  function corr(a, b) {
    const ma = mean(a), mb = mean(b); let ab = 0, aa = 0, bb = 0;
    for (let i = 0; i < a.length; i++) { const p = a[i] - ma, q = b[i] - mb; ab += p * q; aa += p * p; bb += q * q; }
    return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
  }

  // -> { tonic: 0..11 (C = 0), minor, tune: how far the recording is from A = 440 Hz, in semitones } or null
  function detectKey(x, sr) {
    const n = 8192, pick = makePeakPicker(sr, n), P = [], W = [];
    const hop = Math.max(n, Math.floor(x.length / 900));
    for (let at = 0; at + n <= x.length; at += hop) pick(x, at, 80, 1800, (p, w) => { P.push(p); W.push(w); });
    if (P.length < 20) return null;
    let c = 0, s = 0;
    for (let i = 0; i < P.length; i++) { const a = 2 * Math.PI * P[i]; c += W[i] * Math.cos(a); s += W[i] * Math.sin(a); }
    const tune = Math.atan2(s, c) / (2 * Math.PI);
    const chroma = new Array(12).fill(0);
    for (let i = 0; i < P.length; i++) {
      const p = P[i] - tune, r = Math.round(p), d = Math.abs(p - r);
      chroma[(((r + 9) % 12) + 12) % 12] += W[i] * Math.max(0, 1 - 2 * d);
    }
    let best = { score: -2 };
    for (let t = 0; t < 12; t++) {
      const rot = chroma.map((_, i) => chroma[(i + t) % 12]);
      [MAJ, MIN].forEach((prof, minor) => { const score = corr(rot, prof); if (score > best.score) best = { score, tonic: t, minor: !!minor }; });
    }
    return best.score > 0.2 ? { tonic: best.tonic, minor: best.minor, tune } : null;
  }

  // which beat of four starts the bar: chords and bass notes tend to change there
  function detectBar(x, sr, bpm, firstBeat) {
    const n = 4096, pick = makePeakPicker(sr, n), bl = 60 / bpm, score = [0, 0, 0, 0];
    const total = Math.floor((x.length / sr - firstBeat) / bl), from = Math.max(0, Math.floor((total - 400) / 2) & ~3);
    let prev = null;
    for (let b = from; b < Math.min(total, from + 400); b++) {
      const c = new Array(12).fill(0);
      pick(x, Math.floor((firstBeat + b * bl) * sr), 50, 1200, (p, w) => { c[((Math.round(p) % 12) + 12) % 12] += w; });
      if (prev) {
        let ab = 0, aa = 0, bb = 0; for (let i = 0; i < 12; i++) { ab += c[i] * prev[i]; aa += c[i] * c[i]; bb += prev[i] * prev[i]; }
        if (aa && bb) score[b % 4] += 1 - ab / Math.sqrt(aa * bb);
      }
      prev = c;
    }
    const top = score.indexOf(Math.max(...score));
    return score[top] > 1.15 * mean(score) ? top : 0;
  }

  // ---------- loudness, first and last loud moment ----------
  function levels(x, sr) {
    const blk = Math.round(sr * 0.1), n = Math.max(1, Math.floor(x.length / blk)), rms = new Float32Array(n);
    let peak = 0;
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let j = i * blk, e = Math.min(x.length, j + blk); j < e; j++) { const v = x[j]; s += v * v; if (v > peak) peak = v; else if (-v > peak) peak = -v; }
      rms[i] = Math.sqrt(s / blk);
    }
    const sorted = Float32Array.from(rms).sort(), loud = sorted[Math.floor(n * 0.9)] || 0;
    let a = 0, b = n - 1;
    while (a < n - 1 && rms[a] < loud * 0.08) a++;
    while (b > a && rms[b] < loud * 0.25) b--;
    return { peak, loud, start: a * 0.1, end: Math.min(x.length / sr, (b + 1) * 0.1) };
  }

  const VERSION = 1; // raise it when results change, so saved songs are analysed again
  function analyse(x, sr) {
    const lv = levels(x, sr), info = { v: VERSION, dur: x.length / sr, bpm: null, firstBeat: 0, tonic: null, minor: false, ...lv };
    if (lv.loud < 1e-4) return info;
    const f = Math.max(1, Math.round(sr / 11025)), low = decimate(x, f);
    const beat = detectBPM(x, sr), key = detectKey(low, sr / f);
    if (beat) { info.bpm = beat.bpm; info.firstBeat = beat.firstBeat + detectBar(low, sr / f, beat.bpm, beat.firstBeat) * 60 / beat.bpm; }
    if (key) { info.tonic = key.tonic; info.minor = key.minor; }
    return info;
  }

  if (typeof window === 'undefined' && typeof self !== 'undefined') {
    self.onmessage = e => {
      const { id, data, sr } = e.data;
      try { self.postMessage({ id, info: analyse(data, sr) }); } catch (err) { self.postMessage({ id, error: String(err) }); }
    };
  } else if (typeof window !== 'undefined') window.Analysis = { VERSION };
  if (typeof module !== 'undefined') module.exports = { analyse };
})();
