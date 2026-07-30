// ─── Web Audio synthesizer — Flappy City ─────────────────────────────────────
// All sounds are synthesized via Web Audio API (no asset files needed).

const BPM   = 138
const STEP  = 60 / BPM / 4   // 16th-note duration ≈ 0.1087 s
const STEPS = 32              // 2-bar loop

// ─── Note frequencies (Hz) ───────────────────────────────────────────────────
const D2 =  73.42, A2 = 110.00, C3 = 130.81, D3 = 146.83
const F3 = 174.61, G3 = 196.00, A3 = 220.00, C4 = 261.63
const D4 = 293.66, F4 = 349.23, A4 = 440.00

// ─── Music patterns (null = rest) ────────────────────────────────────────────
const BASS_PAT: (number | null)[] = [
  D2,   null, null, null,  D2,   null, A2,   null,
  C3,   null, A2,   null,  A2,   null, null, null,
  A2,   null, null, null,  C3,   null, A2,   null,
  D3,   null, A2,   null,  D2,   null, A2,   null,
]

const ARP_PAT: (number | null)[] = [
  D4, A3, F3, C4,  D4, A3, G3, A3,
  F4, C4, A3, F3,  G3, A3, C4, D4,
  D4, A3, F3, C4,  F4, C4, A3, G3,
  A4, F4, C4, A3,  G3, A3, D4, A3,
]

const KICKS = new Set([0, 8, 16, 24])
const HATS  = new Set([4, 12, 20, 28])
const OHATS = new Set([6, 14, 22, 30])

// ─── Shared noise buffer (created once, reused for hat/death) ────────────────
let _noise: AudioBuffer | null = null
function getNoise(ctx: AudioContext): AudioBuffer {
  if (_noise) return _noise
  const n = Math.floor(ctx.sampleRate * 0.5)
  _noise = ctx.createBuffer(1, n, ctx.sampleRate)
  const d = _noise.getChannelData(0)
  for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1
  return _noise
}

// ─── Instrument synthesis functions ──────────────────────────────────────────
function synthKick(ctx: AudioContext, out: AudioNode, t: number) {
  // Sine sweep: 110 → 38 Hz — punchy low-end kick
  const osc = ctx.createOscillator()
  const g   = ctx.createGain()
  osc.type = "sine"
  osc.frequency.setValueAtTime(110, t)
  osc.frequency.exponentialRampToValueAtTime(38, t + 0.22)
  g.gain.setValueAtTime(1.5, t)
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.28)
  osc.connect(g); g.connect(out)
  osc.start(t); osc.stop(t + 0.3)
  // transient click
  const sq  = ctx.createOscillator()
  const sg  = ctx.createGain()
  sq.type = "square"; sq.frequency.value = 180
  sg.gain.setValueAtTime(0.4, t)
  sg.gain.exponentialRampToValueAtTime(0.001, t + 0.016)
  sq.connect(sg); sg.connect(out)
  sq.start(t); sq.stop(t + 0.02)
}

function synthHat(ctx: AudioContext, out: AudioNode, t: number, open: boolean) {
  const src = ctx.createBufferSource()
  src.buffer = getNoise(ctx)
  const hp  = ctx.createBiquadFilter()
  hp.type = "highpass"; hp.frequency.value = 9000
  const g   = ctx.createGain()
  const dur = open ? 0.1 : 0.038
  g.gain.setValueAtTime(0.2, t)
  g.gain.exponentialRampToValueAtTime(0.001, t + dur)
  src.connect(hp); hp.connect(g); g.connect(out)
  src.start(t); src.stop(t + dur + 0.01)
}

function synthBass(ctx: AudioContext, out: AudioNode, freq: number, t: number) {
  // Two detuned sawtooths through a resonant lowpass — classic analog bass
  const o1  = ctx.createOscillator()
  const o2  = ctx.createOscillator()
  const flt = ctx.createBiquadFilter()
  const g   = ctx.createGain()
  o1.type = "sawtooth"; o1.frequency.value = freq
  o2.type = "sawtooth"; o2.frequency.value = freq * 1.0035
  flt.type = "lowpass"; flt.frequency.value = 800; flt.Q.value = 3.5
  g.gain.setValueAtTime(0.5, t)
  g.gain.exponentialRampToValueAtTime(0.32, t + STEP * 1.5)
  g.gain.exponentialRampToValueAtTime(0.001, t + STEP * 3.8)
  o1.connect(flt); o2.connect(flt); flt.connect(g); g.connect(out)
  o1.start(t); o2.start(t)
  o1.stop(t + STEP * 4); o2.stop(t + STEP * 4)
}

function synthArp(ctx: AudioContext, out: AudioNode, freq: number, t: number) {
  // Square wave with short decay — chiptune lead
  const osc = ctx.createOscillator()
  const g   = ctx.createGain()
  osc.type = "square"; osc.frequency.value = freq
  g.gain.setValueAtTime(0.09, t)
  g.gain.exponentialRampToValueAtTime(0.001, t + STEP * 1.6)
  osc.connect(g); g.connect(out)
  osc.start(t); osc.stop(t + STEP * 1.8)
}

// ─── AudioManager ─────────────────────────────────────────────────────────────
export class AudioManager {
  private ctx:     AudioContext | null = null
  private music:   GainNode     | null = null
  private sfx:     GainNode     | null = null
  private step     = 0
  private nextTime = 0
  private timerId  = 0
  private running  = false

  init() {
    if (this.ctx) {
      if (this.ctx.state === "suspended") this.ctx.resume()
      return
    }
    const ctx  = new AudioContext()
    // Limiter to prevent clipping
    const comp = ctx.createDynamicsCompressor()
    comp.threshold.value = -3
    comp.knee.value = 4
    comp.ratio.value = 8
    comp.attack.value = 0.003
    comp.release.value = 0.12
    comp.connect(ctx.destination)

    const master = ctx.createGain()
    master.gain.value = 0.88
    master.connect(comp)

    const music  = ctx.createGain()
    music.gain.value = 0.3
    music.connect(master)

    const sfx    = ctx.createGain()
    sfx.gain.value = 1.0
    sfx.connect(master)

    this.ctx   = ctx
    this.music = music
    this.sfx   = sfx
  }

  startMusic() {
    if (!this.ctx || this.running) return
    this.running  = true
    this.step     = 0
    this.nextTime = this.ctx.currentTime + 0.08
    this._pump()
  }

  stopMusic() {
    this.running = false
    clearTimeout(this.timerId)
  }

  private _pump() {
    const ctx = this.ctx!
    const out = this.music!
    while (this.nextTime < ctx.currentTime + 0.15) {
      const s = this.step, t = this.nextTime
      if (KICKS.has(s))  synthKick(ctx, out, t)
      if (HATS.has(s))   synthHat(ctx, out, t, false)
      if (OHATS.has(s))  synthHat(ctx, out, t, true)
      const b = BASS_PAT[s]; if (b !== null) synthBass(ctx, out, b, t)
      const a = ARP_PAT[s];  if (a !== null) synthArp(ctx, out, a, t)
      this.step     = (s + 1) % STEPS
      this.nextTime += STEP
    }
    if (this.running) this.timerId = window.setTimeout(() => this._pump(), 35)
  }

  // ─── SFX ──────────────────────────────────────────────────────────────────

  playFlap() {
    if (!this.ctx) return
    const ctx = this.ctx, out = this.sfx!, t = ctx.currentTime
    // Short descending square pulse — electronic "whoosh"
    const osc = ctx.createOscillator()
    const g   = ctx.createGain()
    osc.type = "square"
    osc.frequency.setValueAtTime(900, t)
    osc.frequency.exponentialRampToValueAtTime(580, t + 0.07)
    g.gain.setValueAtTime(0.16, t)
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.09)
    osc.connect(g); g.connect(out)
    osc.start(t); osc.stop(t + 0.1)
  }

  playScore() {
    if (!this.ctx) return
    const ctx = this.ctx, out = this.sfx!, t = ctx.currentTime
    // Two-note ascending chime: C6 → E6
    const notes: [number, number][] = [[1046.5, 0], [1318.5, 0.1]]
    for (const [freq, delay] of notes) {
      const osc = ctx.createOscillator()
      const g   = ctx.createGain()
      osc.type = "sine"; osc.frequency.value = freq
      g.gain.setValueAtTime(0.001, t + delay)
      g.gain.linearRampToValueAtTime(0.3, t + delay + 0.012)
      g.gain.exponentialRampToValueAtTime(0.001, t + delay + 0.24)
      osc.connect(g); g.connect(out)
      osc.start(t + delay); osc.stop(t + delay + 0.28)
    }
  }

  playDeath() {
    if (!this.ctx) return
    const ctx = this.ctx, out = this.sfx!, t = ctx.currentTime
    // Three detuned sawtooths cascading down — glitchy crash
    const detunes = [0, 6, -6]
    for (const det of detunes) {
      const osc = ctx.createOscillator()
      const g   = ctx.createGain()
      osc.type = "sawtooth"
      osc.frequency.setValueAtTime(380 + det, t)
      osc.frequency.exponentialRampToValueAtTime(48, t + 0.7)
      g.gain.setValueAtTime(0.4, t)
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.7)
      osc.connect(g); g.connect(out)
      osc.start(t); osc.stop(t + 0.75)
    }
    // Low noise thud
    const src  = ctx.createBufferSource()
    src.buffer = getNoise(ctx)
    const lp   = ctx.createBiquadFilter()
    lp.type = "lowpass"; lp.frequency.value = 350
    const ng   = ctx.createGain()
    ng.gain.setValueAtTime(0.75, t)
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.22)
    src.connect(lp); lp.connect(ng); ng.connect(out)
    src.start(t); src.stop(t + 0.25)
  }

  playPowerUp() {
    if (!this.ctx) return
    const ctx = this.ctx, out = this.sfx!, t = ctx.currentTime
    // Ascending arpeggio sweep — sparkly collect sound
    const freqs = [523.25, 659.26, 783.99, 1046.5]
    freqs.forEach((freq, i) => {
      const osc = ctx.createOscillator()
      const g   = ctx.createGain()
      osc.type = "triangle"; osc.frequency.value = freq
      const dt = i * 0.055
      g.gain.setValueAtTime(0.001, t + dt)
      g.gain.linearRampToValueAtTime(0.22, t + dt + 0.015)
      g.gain.exponentialRampToValueAtTime(0.001, t + dt + 0.18)
      osc.connect(g); g.connect(out)
      osc.start(t + dt); osc.stop(t + dt + 0.2)
    })
  }
}

export const audio = new AudioManager()
