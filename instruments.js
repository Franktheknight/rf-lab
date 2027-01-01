/* Oscilloscope: time-domain + spectrum (FFT). Shared model used by the 3D scope screen. */
const $ = id => document.getElementById(id);
const TAU = Math.PI * 2;

/* Visible (lab) carrier: 100 Hz–5 kHz so modulation sidebands are resolvable. */
const Scope = {
  type: 'sine', freq: 1000, amp: 1, mod: 120, depth: 0.5, duty: 0.5,
  vdiv: 3, sdiv: 3, trig: 0, running: true, phase: 0, grid: true, persist: true,
};
window.Scope = Scope;

const VDIV = [0.1, 0.2, 0.5, 1.0, 2.0];            // V/div
const SDIV = [0.05, 0.1, 0.2, 0.5, 1.0];           // ms/div
const spanMs = () => SDIV[Scope.sdiv - 1] * 10;    // 10 divisions
const spanSec = () => spanMs() / 1000;

/* Sample the waveform at phase x (radians of carrier) and absolute time t (s). */
function waveAt(x, t) {
  const m = TAU * Scope.freq * t;                       // carrier phase
  switch (Scope.type) {
    case 'square': {
      const p = ((x / TAU) % 1 + 1) % 1;               // 0..1 within one cycle
      return p < Scope.duty ? Scope.amp : -Scope.amp;
    }
    case 'am': {                                        // depth = modulation index; the peak stays at amp
      const env = (1 + Scope.depth * Math.sin(TAU * Scope.mod * t)) / (1 + Scope.depth);
      return Scope.amp * env * Math.sin(x);
    }
    case 'fm': {                                        // depth = deviation / mod freq (β)
      const beta = Scope.depth * 4;                    // 0..4 rad
      return Scope.amp * Math.sin(m + beta * Math.sin(TAU * Scope.mod * t));
    }
    default: return Scope.amp * Math.sin(x);
  }
}
window.waveAt = waveAt;
window.VDIV = VDIV; window.SDIV = SDIV; window.spanSec = spanSec; window.spanMs = spanMs;

/* Spectrum of the current waveform at `points` evenly spaced frequencies from f0 to f1 (Hz).
   AM and FM zoom in around the carrier so the sidebands stay visible; sine and square run from 0 to 6x the carrier. */
function spectrum(points) {
  const { type, freq, mod } = Scope, modulated = type === 'am' || type === 'fm';
  const half = mod * (type === 'am' ? 4 : 7);
  const f0 = modulated ? Math.max(0, freq - half) : 0, f1 = modulated ? freq + half : freq * 6;
  const T = modulated ? 8 / mod : 12 / freq;             // long enough to separate neighbouring lines
  const N = Math.max(1024, Math.ceil(T * f1 * 2.5));     // comfortably above twice the top frequency
  const win = new Float64Array(N), v = new Float64Array(N);
  let sw = 0, sv = 0;
  for (let i = 0; i < N; i++) {
    const t = i / N * T; win[i] = 0.5 - 0.5 * Math.cos(TAU * i / N); v[i] = waveAt(TAU * freq * t, t);
    sw += win[i]; sv += win[i] * v[i];
  }
  for (let i = 0; i < N; i++) v[i] = (v[i] - sv / sw) * win[i]; // remove DC, then window
  const mags = new Float64Array(points);
  for (let k = 0; k < points; k++) {
    const w = TAU * (f0 + (f1 - f0) * k / (points - 1)) * T / N, cw = Math.cos(w), sn = Math.sin(w);
    let c = 1, s = 0, re = 0, im = 0;
    for (let i = 0; i < N; i++) { re += v[i] * c; im -= v[i] * s; const q = c * cw - s * sn; s = s * cw + c * sn; c = q; }
    mags[k] = Math.hypot(re, im) / sw * 2;
  }
  return { f0, f1, mags };
}
window.spectrum = spectrum;

/* True RMS for each waveform. */
function rmsVolts() {
  const { type, amp, depth } = Scope;
  if (type === 'square') return amp;
  if (type === 'am') return amp / (1 + depth) * Math.sqrt((1 + depth * depth / 2) / 2);
  return amp / Math.SQRT2;
}

/* ---------- UI ---------- */
function syncScopeUI() {
  $('outFreq2').textContent = (Scope.freq / 1000).toFixed(2) + ' kHz';
  $('oscFreq').textContent = (Scope.freq / 1000).toFixed(2) + ' kHz';
  $('outAmp').textContent = Scope.amp.toFixed(1) + ' V';
  $('oscAmp').textContent = (2 * Scope.amp).toFixed(2) + ' Vpp';
  $('oscRms').textContent = 'RMS ' + rmsVolts().toFixed(2) + ' V';
  $('outMod').textContent = Scope.mod + ' Hz';
  $('outDepth').textContent = Math.round(Scope.depth * 100) + '%';
  $('outDuty').textContent = Math.round(Scope.duty * 100) + '%';
  $('outVdiv').textContent = VDIV[Scope.vdiv - 1] + ' V/div';
  $('outSdiv').textContent = SDIV[Scope.sdiv - 1] + ' ms/div';
  $('outTrig').textContent = Scope.trig.toFixed(1) + ' V';
  $('lblDuty').style.opacity = Scope.type === 'square' ? '1' : '.45';
  $('lblDepth').style.opacity = (Scope.type === 'am' || Scope.type === 'fm') ? '1' : '.45';
}
$('waveType').onchange = e => { Scope.type = e.target.value; syncScopeUI(); };
$('carrier').oninput = e => { Scope.freq = +e.target.value; syncScopeUI(); };
$('amp').oninput = e => { Scope.amp = +e.target.value; syncScopeUI(); };
$('modRate').oninput = e => { Scope.mod = +e.target.value; syncScopeUI(); };
$('depth').oninput = e => { Scope.depth = +e.target.value / 100; syncScopeUI(); };
$('duty').oninput = e => { Scope.duty = +e.target.value / 100; syncScopeUI(); };
$('vdiv').oninput = e => { Scope.vdiv = +e.target.value; syncScopeUI(); };
$('sdiv').oninput = e => { Scope.sdiv = +e.target.value; syncScopeUI(); };
$('trigLevel').oninput = e => { Scope.trig = +e.target.value; syncScopeUI(); };
$('oscGrid').onchange = e => Scope.grid = e.target.checked;
$('oscPersist').onchange = e => Scope.persist = e.target.checked;
function setRunning(on) {
  Scope.running = on;
  $('btnRunStop').textContent = Scope.running ? 'Stop' : 'Run';
  $('oscStatus').textContent = Scope.running ? 'Run' : 'Stop';
  $('oscNote').textContent = Scope.running ? 'Triggered · 50 Ω' : 'Frozen — adjust settings';
}
$('btnRunStop').onclick = () => setRunning(!Scope.running);
$('btnAuto').onclick = () => {
  // Largest trace that fits in 4 divisions either side; at least 3 cycles, or one full modulation period.
  const { type, amp, freq, mod } = Scope, pick = (list, ok) => { const i = list.findIndex(ok); return i < 0 ? list.length : i + 1; };
  const need = 1000 * (type === 'am' || type === 'fm' ? Math.max(3 / freq, 1 / mod) : 3 / freq);
  Scope.vdiv = pick(VDIV, v => amp <= v * 4); Scope.sdiv = pick(SDIV, s => s * 10 >= need); Scope.trig = 0;
  for (const [id, v] of [['vdiv', Scope.vdiv], ['sdiv', Scope.sdiv], ['trigLevel', 0]]) { $(id).value = v; $(id).dispatchEvent(new Event('input', { bubbles: true })); }
  setRunning(true);
  syncScopeUI();
};
syncScopeUI();

/* Rendering now happens on the physical 3D screen in main.js (drawScreen), which calls waveAt and spectrum. */
