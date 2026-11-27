// Procedural WebAudio stand-ins for the bible's cue list (section 8), so the
// slice has sound with no asset files. Buses: world, voice, horror.
export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.started = false;
  }

  // Must be called from a user gesture (browser autoplay rules).
  start() {
    if (this.started) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    this.started = true;
    this.master = ctx.createGain();
    this.master.gain.value = 0.7;
    this.master.connect(ctx.destination);
    this.bus = {};
    for (const b of ['world', 'voice', 'horror']) {
      this.bus[b] = ctx.createGain();
      this.bus[b].connect(this.master);
    }
    this.noise = this._noiseBuffer();

    // Engine rumble: 25-40 Hz sub layer.
    this.rumble = this._osc('sine', 32, 0, this.bus.world);
    // Air-leak hiss: band-passed noise, volume = leak rate.
    this.hiss = this._noiseLoop(3200, 0, this.bus.world);
    // Key drone: detuned brass resonance, volume = proximity.
    this.drone = [this._osc('sawtooth', 55, 0, this.bus.horror, 380), this._osc('sawtooth', 55.8, 0, this.bus.horror, 380)];
    // Static bed for radio/blackbox.
    this.static = this._noiseLoop(1800, 0, this.bus.voice);
    this.heartBpm = 0;
    this.nextBeat = 0;
  }

  _noiseBuffer() {
    const len = this.ctx.sampleRate * 2;
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  _osc(type, freq, gain, out, lowpass = 0) {
    const o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.value = freq;
    const g = this.ctx.createGain();
    g.gain.value = gain;
    if (lowpass) {
      const f = this.ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = lowpass;
      o.connect(f).connect(g);
    } else o.connect(g);
    g.connect(out);
    o.start();
    return { o, g };
  }

  _noiseLoop(bandHz, gain, out) {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = bandHz;
    f.Q.value = 0.8;
    const g = this.ctx.createGain();
    g.gain.value = gain;
    src.connect(f).connect(g).connect(out);
    src.start();
    return { src, f, g };
  }

  _ramp(param, value, t = 0.15) {
    if (!this.ctx) return;
    param.setTargetAtTime(value, this.ctx.currentTime, t);
  }

  setRumble(v) {
    if (this.ctx) this._ramp(this.rumble.g.gain, v * 0.9);
  }

  setHiss(v) {
    if (this.ctx) this._ramp(this.hiss.g.gain, v * 0.25);
  }

  setStatic(v) {
    if (this.ctx) this._ramp(this.static.g.gain, v * 0.18);
  }

  setKeyProximity(p) {
    if (!this.ctx) return;
    for (const d of this.drone) this._ramp(d.g.gain, p * 0.12);
  }

  // Stress snapshot: duck world up to 9 dB, lift horror.
  setStress(stress, bpm) {
    if (!this.ctx) return;
    const duck = Math.pow(10, (-9 * (stress / 100)) / 20);
    this._ramp(this.bus.world.gain, duck, 0.4);
    this._ramp(this.bus.horror.gain, 0.6 + stress / 100, 0.4);
    this.heartBpm = bpm;
  }

  burst({ freq = 1200, dur = 0.12, gain = 0.5, bus = 'world', q = 0.7 } = {}) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = freq;
    f.Q.value = q;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(f).connect(g).connect(this.bus[bus]);
    src.start(t);
    src.stop(t + dur + 0.05);
  }

  tone({ freq = 440, to = null, dur = 0.5, gain = 0.2, type = 'sine', bus = 'world' } = {}) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(this.bus[bus]);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  gunshot(eva = false) {
    this.burst({ freq: eva ? 180 : 900, dur: eva ? 0.09 : 0.22, gain: eva ? 0.25 : 0.9, q: 0.4 });
  }
  squelch() {
    this.tone({ freq: 1200, dur: 0.18, gain: 0.08, type: 'square', bus: 'voice' });
  }
  beamWhine() {
    this.tone({ freq: 2000, to: 6000, dur: 0.8, gain: 0.08, type: 'sawtooth', bus: 'horror' });
  }
  sting() {
    this.tone({ freq: 98, dur: 2.5, gain: 0.25, type: 'triangle', bus: 'horror' });
  }
  pianoNote() {
    this.tone({ freq: 261.6, dur: 6, gain: 0.25, type: 'triangle', bus: 'voice' });
  }
  click() {
    this.burst({ freq: 3000, dur: 0.03, gain: 0.3 });
  }

  // Tonal shift at "2 HOURS LATER..": tape-stop then room tone.
  tapeStop() {
    this.tone({ freq: 220, to: 30, dur: 3, gain: 0.25, type: 'sawtooth', bus: 'world' });
  }

  update() {
    if (!this.ctx || !this.heartBpm) return;
    const t = this.ctx.currentTime;
    if (t >= this.nextBeat) {
      this.tone({ freq: 55, to: 40, dur: 0.12, gain: 0.5, bus: 'horror' });
      setTimeout(() => this.tone({ freq: 50, to: 38, dur: 0.1, gain: 0.35, bus: 'horror' }), 180);
      this.nextBeat = t + 60 / this.heartBpm;
    }
  }
}
