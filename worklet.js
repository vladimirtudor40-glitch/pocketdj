/* PocketDJ audio-thread processors.
 * pd-pitch: changes pitch without changing speed (phase vocoder that moves whole spectral peaks,
 *           Laroche & Dolson 1999, with phases reset on drum hits so kicks stay tight).
 *           Constant delay of size - 128 samples.
 * pd-gate:  chops the sound in time with the beat.
 */
const RISE = 1.5; // energy growth between frames that counts as part of a hit

class Pitch extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [{ name: 'ratio', defaultValue: 1, minValue: 0.4, maxValue: 2.5, automationRate: 'k-rate' }]; }

  constructor(o) {
    super();
    const N = this.N = o.processorOptions.size, H = this.H = N / 8;
    this.inp = [new Float32Array(N), new Float32Array(N)];
    this.out = [new Float32Array(N), new Float32Array(N)];
    this.w = 0;                                       // ring position, shared by input and output
    this.count = o.processorOptions.offset * H; // the decks do their heavy step in different blocks
    this.win = new Float64Array(N); for (let i = 0; i < N; i++) this.win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
    this.re = new Float64Array(N); this.im = new Float64Array(N);
    const M = this.M = N / 2 + 1;
    this.lr = new Float64Array(M); this.li = new Float64Array(M); this.rr = new Float64Array(M); this.ri = new Float64Array(M);
    this.mag = new Float64Array(M); this.old = new Float64Array(M); // energy per bin, this frame and the last
    this.th = new Float64Array(M); this.th2 = new Float64Array(M); // phase rotation carried by each input bin
    this.peaks = new Int32Array(M);
    this.cos = new Float64Array(N / 2); this.sin = new Float64Array(N / 2); this.rev = new Uint32Array(N);
    for (let i = 0; i < N / 2; i++) { this.cos[i] = Math.cos(2 * Math.PI * i / N); this.sin[i] = Math.sin(2 * Math.PI * i / N); }
    for (let i = 1; i < N; i++) this.rev[i] = (this.rev[i >> 1] >> 1) | (i & 1 ? N >> 1 : 0);
    this.quiet = 1e9;                                 // samples since the last sound
    this.hp = 0; this.avg = 0; this.hits = [];        // drum-hit detector; hits = samples since each one
    this.port.onmessage = () => this.flush();
  }

  flush() {
    this.inp.forEach(a => a.fill(0)); this.out.forEach(a => a.fill(0));
    this.th.fill(0); this.old.fill(0); this.hits.length = 0; this.avg = 0; this.quiet = 1e9;
  }

  fft(re, im) {
    const n = this.N, { cos, sin, rev } = this;
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let s = 2; s <= n; s <<= 1) {
      const h = s >> 1, st = n / s;
      for (let i = 0; i < n; i += s) for (let k = 0, w = 0; k < h; k++, w += st) {
        const a = i + k, b = a + h, xr = re[b] * cos[w] + im[b] * sin[w], xi = im[b] * cos[w] - re[b] * sin[w];
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
      }
    }
  }

  frame(ratio) {
    const { N, H, M, win, re, im, lr, li, rr, ri, mag, w } = this, mask = N - 1, half = N / 2;
    // window, time zero in the middle of the frame, left and right packed into one complex FFT
    const [il, ir] = this.inp;
    for (let i = 0; i < N; i++) { const s = (w + i) & mask, d = (i + half) & mask; re[d] = il[s] * win[i]; im[d] = ir[s] * win[i]; }
    if (Math.abs(ratio - 1) > 5e-5) {
      this.fft(re, im);
      for (let k = 0; k < M; k++) {
        const j = (N - k) & mask;
        lr[k] = (re[k] + re[j]) / 2; li[k] = (im[k] - im[j]) / 2; rr[k] = (im[k] + im[j]) / 2; ri[k] = (re[j] - re[k]) / 2;
        mag[k] = lr[k] * lr[k] + li[k] * li[k] + rr[k] * rr[k] + ri[k] * ri[k];
      }
      // a drum hit is entering the frame (its distance from the middle is `ahead`): whatever it makes louder
      // gets phases that line up at the hit itself, everything else keeps running
      let ahead = -1;
      if (this.hits.length) { const age = this.hits[this.hits.length - 1]; if (age <= half) ahead = half - age; else if (age > N) this.hits.length = 0; }
      let np = 0; const pk = this.peaks;
      for (let k = 1; k < M - 2; k++) {
        const m = mag[k];
        if (m > mag[k - 1] && m >= mag[k + 1] && (k < 2 || m > mag[k - 2]) && m >= mag[k + 2]) pk[np++] = k;
      }
      re.fill(0); im.fill(0);
      const { th, th2, old } = this, TAU = 2 * Math.PI;
      let from = 0;
      for (let p = 0; p < np; p++) {
        const k = pk[p];
        // region of influence: up to the quietest bin before the next peak
        let to = M - 1;
        if (p + 1 < np) { let lo = Infinity; for (let j = k + 1; j < pk[p + 1]; j++) if (mag[j] < lo) { lo = mag[j]; to = j; } }
        const a = Math.log(mag[k - 1] + 1e-30), b = Math.log(mag[k] + 1e-30), c = Math.log(mag[k + 1] + 1e-30), den = a - 2 * b + c;
        const shift = (k + (den < 0 ? 0.5 * (a - c) / den : 0)) * (ratio - 1), d = Math.round(shift);
        const rising = ahead >= 0 && mag[k] > RISE * Math.max(old[k - 1], old[k], old[k + 1]);
        let t = rising ? -TAU * shift * ahead / N : th[k] + TAU * shift * H / N;
        t -= TAU * Math.floor(t / TAU);
        const cr = Math.cos(t), ci = Math.sin(t);
        for (let j = from; j <= to; j++) {
          th2[j] = t;
          const q = j + d; if (q < 1 || q >= half) continue;
          const Lr = lr[j] * cr - li[j] * ci, Li = lr[j] * ci + li[j] * cr, Rr = rr[j] * cr - ri[j] * ci, Ri = rr[j] * ci + ri[j] * cr;
          // left + i * right, and its mirrored half; swapped re/im turns the forward FFT into the inverse
          re[q] += Lr - Ri; im[q] += Li + Rr;
          re[N - q] += Lr + Ri; im[N - q] += Rr - Li;
        }
        from = to + 1;
      }
      this.th = th2; this.th2 = th; this.old = mag; this.mag = old;
      this.fft(im, re);
      for (let i = 0; i < N; i++) { re[i] /= N; im[i] /= N; }
    } else { this.th.fill(0); this.old.fill(0); }
    const [ol, or] = this.out;
    for (let i = 0; i < N; i++) { const s = (w + i) & mask, d = (i + half) & mask, g = win[i] / 3; ol[s] += re[d] * g; or[s] += im[d] * g; }
  }

  process(inputs, outputs, params) {
    const input = inputs[0], o = outputs[0], n = o[0].length, mask = this.N - 1, w = this.w;
    const L = input[0], R = input[1] || L, [il, ir] = this.inp, [ol, or] = this.out;
    let e = 0, hf = 0;
    for (let i = 0; i < n; i++) {
      const s = (w + i) & mask, l = L ? L[i] : 0, r = L ? R[i] : 0, m = l + r, d = m - this.hp; this.hp = m;
      il[s] = l; ir[s] = r; e += m * m; hf += d * d;
    }
    this.w = (w + n) & mask;
    this.quiet = L && (e > 0 || hf > 0) ? 0 : this.quiet + n;
    for (let i = 0; i < this.hits.length; i++) this.hits[i] += n;
    if (hf > 6 * this.avg + 1e-3 && !(this.hits.length && this.hits[this.hits.length - 1] < this.N / 2)) this.hits.push(n);
    this.avg += (hf - this.avg) * 0.08;
    this.count += n;
    if (this.count >= this.H) { this.count -= this.H; if (this.quiet < 2 * this.N) this.frame(params.ratio[0]); }
    const r = this.w;
    for (let i = 0; i < n; i++) { const s = (r + i) & mask; o[0][i] = ol[s]; if (o[1]) o[1][i] = or[s]; ol[s] = or[s] = 0; }
    return true;
  }
}
registerProcessor('pd-pitch', Pitch);

class Gate extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [{ name: 'depth', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' }]; }
  constructor() {
    super();
    this.t0 = 0; this.period = 0.125; this.g = 1; this.k = 1 - Math.exp(-1 / (0.002 * sampleRate));
    this.port.onmessage = e => { this.t0 = e.data.t0; this.period = e.data.period; };
  }
  process(inputs, outputs, params) {
    const i = inputs[0], o = outputs[0], low = 1 - params.depth[0];
    if (!i.length) return true;
    let p = ((currentTime - this.t0) / this.period) % 1; if (p < 0) p += 1;
    const dp = 1 / (this.period * sampleRate);
    for (let s = 0; s < o[0].length; s++) {
      this.g += ((p < 0.5 ? 1 : low) - this.g) * this.k;
      for (let c = 0; c < o.length; c++) o[c][s] = (i[c] || i[0])[s] * this.g;
      p += dp; if (p >= 1) p -= 1;
    }
    return true;
  }
}
registerProcessor('pd-gate', Gate);
