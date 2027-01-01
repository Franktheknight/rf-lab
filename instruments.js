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
    case 'am': {                                        // depth = modulation index
      const env = 1 - Scope.depth + Scope.depth * Math.sin(TAU * Scope.mod * t);
      return Scope.amp * Math.max(0.05, env) * Math.sin(x);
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

/* One period (or several) sampled for the spectrum, without persistence drift. */
function sampleWaveform(N) {
  const out = new Float64Array(N);
  // Cover an integer-ish number of carrier cycles; FM/AM sidebands need the mod period too.
  const T = Math.max(1 / Scope.freq, 4 / Scope.mod);
  for (let i = 0; i < N; i++) { const t = i / N * T; out[i] = waveAt(TAU * Scope.freq * t, t); }
  return out;
}

/* DFT magnitudes. Every angle is a multiple of TAU/N, so the trig comes from one table. */
let dftTable = null;
function spectrum(samples, bins) {
  const N = samples.length, mean = samples.reduce((a, b) => a + b, 0) / N;
  if (!dftTable || dftTable.N !== N) {
    dftTable = { N, cos: new Float64Array(N), sin: new Float64Array(N) };
    for (let i = 0; i < N; i++) { dftTable.cos[i] = Math.cos(TAU * i / N); dftTable.sin[i] = Math.sin(TAU * i / N); }
  }
  const { cos, sin } = dftTable, mags = new Float64Array(bins);
  for (let k = 1; k < bins; k++) {
    let re = 0, im = 0;
    for (let n = 0, p = 0; n < N; n++) { const v = samples[n] - mean; re += v * cos[p]; im -= v * sin[p]; p += k; if (p >= N) p -= N; }
    mags[k] = Math.hypot(re, im) / N * 2;
  }
  return mags;
}
window.sampleWaveform = sampleWaveform; window.spectrum = spectrum;

/* ---------- UI ---------- */
function syncScopeUI() {
  $('outFreq2').textContent = (Scope.freq / 1000).toFixed(2) + ' kHz';
  $('oscFreq').textContent = (Scope.freq / 1000).toFixed(2) + ' kHz';
  $('outAmp').textContent = Scope.amp.toFixed(1) + ' V';
  $('oscAmp').textContent = (2 * Scope.amp).toFixed(2) + ' Vpp';
  $('oscRms').textContent = 'RMS ' + (Scope.amp / Math.SQRT2).toFixed(2) + ' V';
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
$('btnRunStop').onclick = e => {
  Scope.running = !Scope.running;
  e.target.textContent = Scope.running ? 'Stop' : 'Run';
  $('oscStatus').textContent = Scope.running ? 'Run' : 'Stop';
  $('oscNote').textContent = Scope.running ? 'Triggered · 50 Ω' : 'Frozen — adjust settings';
};
$('btnAuto').onclick = () => {
  Scope.vdiv = 3; Scope.sdiv = 3; Scope.trig = 0;
  $('vdiv').value = 3; $('sdiv').value = 3; $('trigLevel').value = 0;
  Scope.running = true; $('btnRunStop').textContent = 'Stop';
  syncScopeUI();
};
syncScopeUI();

/* Rendering now happens on the physical 3D screen in main.js (drawScreen), which calls waveAt / spectrum / sampleWaveform. */
