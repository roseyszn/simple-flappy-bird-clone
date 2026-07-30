import { useEffect, useRef, useCallback } from "react"
import { audio } from "./audio"

// ─── Constants ────────────────────────────────────────────────────────────────
const W = 400
const H = 600
const GRAVITY = 0.42
const JUMP_VEL = -8.2
const PIPE_W = 52
const PIPE_GAP_NORMAL = 150
const PIPE_GAP_NARROW = 118
const PIPE_SPEED = 2.4
const PIPE_SPAWN_X = W + PIPE_W
const PIPE_INTERVAL = 1600
const BIRD_X = 80
const BIRD_R = 14
const GROUND_H = 70
const ORB_R = 11
const ZAP_W = 8
const POWERUP_R = 14
const MAX_PARTICLES = 100

// ─── Types ────────────────────────────────────────────────────────────────────
type Phase = "idle" | "playing" | "dead"
type PipeKind = "normal" | "moving" | "narrow" | "moving-narrow"
type PowerKind = "shield" | "slowmo" | "multiplier" | "ghost" | "magnet" | "pulse"

const POWER_DURATION: Record<PowerKind, number> = {
  shield: 99999, // lasts until hit
  slowmo: 5200,
  multiplier: 6000,
  ghost: 3800,
  magnet: 7000,
  pulse: 4000,
}

const POWER_COLOR: Record<PowerKind, string> = {
  shield: "#4fc3f7",
  slowmo: "#ce93d8",
  multiplier: "#ffd54f",
  ghost: "#b2ebf2",
  magnet: "#ff8a65",
  pulse: "#ff4d6d",
}

const POWER_LABEL: Record<PowerKind, string> = {
  shield: "SHIELD",
  slowmo: "SLOW MO",
  multiplier: "SCORE ×2",
  ghost: "GHOST",
  magnet: "MAGNET",
  pulse: "PULSE",
}

interface Bird { y: number; vy: number; angle: number }

interface Pipe {
  x: number; topH: number; baseTopH: number; gap: number
  kind: PipeKind; oscAmp: number; oscSpeed: number; oscPhase: number; scored: boolean
}

interface HazardOrb { x: number; y: number; pulsePhase: number }

interface DroneObstacle {
  x: number
  y: number
  vy: number
  radius: number
  pulsePhase: number
}

interface ZapBolt {
  x: number; y1: number; y2: number; active: boolean
  timer: number; onDur: number; offDur: number; warnPhase: number
}

interface PowerUp { x: number; y: number; kind: PowerKind; pulsePhase: number }

interface ActiveEffect { kind: PowerKind; endsAt: number; startedAt: number }

interface Particle {
  x: number; y: number; vx: number; vy: number
  life: number   // 0..1 remaining
  size: number
  color: string
  text?: string  // optional floating text
}

interface State {
  phase: Phase
  bird: Bird
  pipes: Pipe[]
  hazardOrbs: HazardOrb[]
  drones: DroneObstacle[]
  zaps: ZapBolt[]
  powerUps: PowerUp[]
  activeEffect: ActiveEffect | null
  shieldAlive: boolean
  particles: Particle[]
  score: number
  best: number
  frame: number
  lastPipe: number
  lastHazardOrb: number
  lastDrone: number
  lastPowerUp: number
  bgOffset: number
  groundOffset: number
  ts: number
}

// ─── State factory ────────────────────────────────────────────────────────────
function newBird(): Bird { return { y: H / 2 - 40, vy: 0, angle: 0 } }

function newState(best: number): State {
  return {
    phase: "idle", bird: newBird(),
    pipes: [], hazardOrbs: [], drones: [], zaps: [], powerUps: [],
    activeEffect: null, shieldAlive: false, particles: [],
    score: 0, best, frame: 0,
    lastPipe: 0, lastHazardOrb: 0, lastDrone: 0, lastPowerUp: 0,
    bgOffset: 0, groundOffset: 0, ts: 0,
  }
}

// ─── Spawn helpers ────────────────────────────────────────────────────────────
function pickPipeKind(score: number): PipeKind {
  const r = Math.random()
  if (score >= 12) {
    if (r < 0.3) return "moving-narrow"
    if (r < 0.6) return "moving"
    if (r < 0.8) return "narrow"
    return "normal"
  }
  if (score >= 7) { if (r < 0.35) return "moving"; if (r < 0.6) return "narrow"; return "normal" }
  if (score >= 3) { if (r < 0.4) return "moving"; return "normal" }
  return "normal"
}

function spawnPipe(score: number): Pipe {
  const kind = pickPipeKind(score)
  const gap = kind === "narrow" || kind === "moving-narrow" ? PIPE_GAP_NARROW : PIPE_GAP_NORMAL
  const min = 80, max = H - GROUND_H - gap - 80
  const baseTopH = min + Math.random() * (max - min)
  const moving = kind === "moving" || kind === "moving-narrow"
  return { x: PIPE_SPAWN_X, topH: baseTopH, baseTopH, gap, kind,
    oscAmp: moving ? 40 + Math.random() * 30 : 0,
    oscSpeed: moving ? 0.0008 + Math.random() * 0.0006 : 0,
    oscPhase: Math.random() * Math.PI * 2, scored: false }
}

function spawnInGap(pipes: Pipe[], xOffset: number): { x: number; y: number } | null {
  const upcoming = pipes.filter((p) => p.x > W / 2 + 60)
  if (!upcoming.length) return null
  const p = upcoming[0]
  const margin = 30
  const yMin = p.topH + margin, yMax = p.topH + p.gap - margin
  if (yMax - yMin < 10) return null
  const x = p.x + xOffset + Math.random() * 60
  if (x > W + 60) return null
  return { x, y: yMin + Math.random() * (yMax - yMin) }
}

function spawnHazardOrb(pipes: Pipe[]): HazardOrb | null {
  const pos = spawnInGap(pipes, 110)
  if (!pos) return null
  return { ...pos, pulsePhase: Math.random() * Math.PI * 2 }
}

function spawnDrone(pipes: Pipe[]): DroneObstacle | null {
  const pos = spawnInGap(pipes, 140)
  if (!pos) return null
  return {
    x: pos.x,
    y: pos.y,
    vy: (Math.random() > 0.5 ? 1 : -1) * (0.8 + Math.random() * 1.2),
    radius: 10 + Math.random() * 8,
    pulsePhase: Math.random() * Math.PI * 2,
  }
}

function spawnZap(pipes: Pipe[]): ZapBolt | null {
  const upcoming = pipes.filter((p) => p.x > W / 2)
  if (!upcoming.length) return null
  const p = upcoming[0]
  const x = p.x + PIPE_W / 2 + 60 + Math.random() * 40
  if (x > W + 40) return null
  const y1 = p.topH + 22, y2 = p.topH + p.gap - 22
  if (y2 - y1 < 30) return null
  const onDur = 900 + Math.random() * 600, offDur = 600 + Math.random() * 500
  return { x, y1, y2, active: false, timer: offDur * (0.4 + Math.random() * 0.4), onDur, offDur, warnPhase: 0 }
}

function spawnPowerUp(pipes: Pipe[], existing: PowerUp[]): PowerUp | null {
  const pos = spawnInGap(pipes, 90)
  if (!pos) return null
  // don't stack on existing
  for (const e of existing) if (Math.abs(e.x - pos.x) < 60) return null
  const kinds: PowerKind[] = ["shield", "slowmo", "multiplier", "ghost", "magnet", "pulse"]
  const kind = kinds[Math.floor(Math.random() * kinds.length)]
  return { ...pos, kind, pulsePhase: Math.random() * Math.PI * 2 }
}

function spawnBurst(particles: Particle[], x: number, y: number, color: string, count: number) {
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2 + Math.random() * 0.4
    const speed = 1.5 + Math.random() * 3
    particles.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
      life: 1, size: 3 + Math.random() * 4, color })
    if (particles.length > MAX_PARTICLES) particles.shift()
  }
}

function spawnFloatText(particles: Particle[], x: number, y: number, text: string, color: string) {
  particles.push({ x, y, vx: (Math.random() - 0.5) * 0.6, vy: -2.2,
    life: 1, size: 0, color, text })
  if (particles.length > MAX_PARTICLES) particles.shift()
}

// ─── City background data (computed once at module load) ──────────────────────
function hash(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453
  return x - Math.floor(x)
}

const NEON_PALETTE = ["#00e5ff", "#e040fb", "#69ff47", "#ff6d00", "#ff4081", "#40c4ff", "#ffea00"]

interface CityBuilding { w: number; h: number }
interface CityLayerDef { buildings: CityBuilding[]; tileW: number; speed: number }

const CITY_LAYERS: CityLayerDef[] = (() => {
  const make = (count: number, minW: number, maxW: number, minH: number, maxH: number, seed: number, speed: number): CityLayerDef => {
    const buildings: CityBuilding[] = Array.from({ length: count }, (_, i) => ({
      w: minW + hash(seed + i * 7) * (maxW - minW),
      h: minH + hash(seed + i * 13 + 1) * (maxH - minH),
    }))
    return { buildings, tileW: buildings.reduce((s, b) => s + b.w, 0), speed }
  }
  return [
    make(26, 14, 42, 55, 130, 11,  0.07),  // far — very slow
    make(20, 24, 60, 90, 210, 300, 0.21),  // mid
    make(14, 36, 90, 140, 300, 700, 0.48), // near — fastest
  ]
})()

interface StarDef { x: number; y: number; r: number; phase: number }
const STARS: StarDef[] = Array.from({ length: 72 }, (_, i) => ({
  x: hash(i * 17 + 1) * W,
  y: hash(i * 31 + 2) * (H * 0.52),
  r: 0.4 + hash(i * 53 + 3) * 1.7,
  phase: hash(i * 71 + 4) * Math.PI * 2,
}))

function drawWindows(ctx: CanvasRenderingContext2D, bx: number, by: number, bw: number, bh: number, seed: number, layerIdx: number) {
  const ww = layerIdx === 2 ? 4 : 3
  const wh = layerIdx === 2 ? 4 : 3
  const gx = layerIdx === 2 ? 7 : 5
  const gy = layerIdx === 2 ? 7 : 5
  const cols = Math.floor((bw - gx) / (ww + gx))
  const rows = Math.floor((bh - gy * 2) / (wh + gy))
  if (cols < 1 || rows < 1) return
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (hash(seed * 31 + r * 7 + c * 13) > (layerIdx === 0 ? 0.74 : 0.52)) continue
      const wx = bx + gx + c * (ww + gx)
      const wy = by + gy * 2 + r * (wh + gy)
      if (wx + ww > bx + bw - 2) continue
      if (layerIdx === 0) {
        ctx.fillStyle = "rgba(255,240,180,0.18)"
        ctx.fillRect(wx, wy, ww, wh)
      } else if (layerIdx === 1) {
        const warm = hash(seed * 41 + r * 11 + c * 17) > 0.65
        ctx.fillStyle = warm ? "rgba(255,230,140,0.28)" : "rgba(0,200,255,0.32)"
        ctx.fillRect(wx, wy, ww, wh)
      } else {
        const nc = NEON_PALETTE[Math.floor(hash(seed * 53 + r * 17 + c * 23) * NEON_PALETTE.length)]
        ctx.save()
        ctx.shadowColor = nc; ctx.shadowBlur = 5
        ctx.fillStyle = nc + "88"
        ctx.fillRect(wx, wy, ww, wh)
        ctx.restore()
      }
    }
  }
}

function drawCityLayer(ctx: CanvasRenderingContext2D, bgOffset: number, layerIdx: number, groundY: number) {
  const layer = CITY_LAYERS[layerIdx]
  const scroll = (bgOffset * layer.speed) % layer.tileW

  let x = -scroll
  // ensure we start before the left edge
  while (x > 0) x -= layer.tileW
  let bi = 0

  while (x < W + 100) {
    const b = layer.buildings[bi % layer.buildings.length]
    const bx = Math.floor(x), by = groundY - b.h, bw = Math.ceil(b.w), bh = b.h

    if (layerIdx === 0) {
      // far: dark flat silhouette, dim windows
      ctx.fillStyle = "#0b0d1e"
      ctx.fillRect(bx, by, bw, bh)
      drawWindows(ctx, bx, by, bw, bh, bi + 10, 0)
    } else if (layerIdx === 1) {
      // mid: gradient body + neon roof line + windows
      const grad = ctx.createLinearGradient(bx, by, bx, by + bh)
      grad.addColorStop(0, "#0e1230"); grad.addColorStop(1, "#070a18")
      ctx.fillStyle = grad; ctx.fillRect(bx, by, bw, bh)
      ctx.fillStyle = "rgba(0,0,0,0.3)"; ctx.fillRect(bx, by, 2, bh) // left shadow
      drawWindows(ctx, bx, by, bw, bh, bi + 200, 1)
      // roof neon strip
      const nc = NEON_PALETTE[bi % NEON_PALETTE.length]
      ctx.save()
      ctx.shadowColor = nc; ctx.shadowBlur = 10
      ctx.strokeStyle = nc; ctx.lineWidth = 1.5
      ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(bx + bw, by); ctx.stroke()
      // antenna
      if (hash(bi * 37) > 0.55) {
        ctx.strokeStyle = "rgba(255,80,80,0.8)"; ctx.lineWidth = 1
        ctx.beginPath(); ctx.moveTo(bx + bw * 0.6, by); ctx.lineTo(bx + bw * 0.6, by - 12); ctx.stroke()
        ctx.fillStyle = `rgba(255,60,60,${0.5 + 0.5 * Math.sin(bgOffset * 0.05 + bi)})`
        ctx.beginPath(); ctx.arc(bx + bw * 0.6, by - 13, 2, 0, Math.PI * 2); ctx.fill()
      }
      ctx.restore()
    } else {
      // near: full detail — gradient, windows, neon sign, edge line
      const grad = ctx.createLinearGradient(bx, by, bx, by + bh)
      grad.addColorStop(0, "#101638"); grad.addColorStop(1, "#060919")
      ctx.fillStyle = grad; ctx.fillRect(bx, by, bw, bh)
      ctx.fillStyle = "rgba(0,0,0,0.45)"; ctx.fillRect(bx, by, 3, bh)
      ctx.fillStyle = "rgba(255,255,255,0.03)"; ctx.fillRect(bx + bw - 3, by, 3, bh)
      drawWindows(ctx, bx, by, bw, bh, bi + 700, 2)
      // neon sign panel
      const nc = NEON_PALETTE[bi % NEON_PALETTE.length]
      const sw = bw * 0.6, sh = 10
      const sx = bx + (bw - sw) / 2, sy = by + 18
      ctx.save()
      ctx.shadowColor = nc; ctx.shadowBlur = 18
      ctx.fillStyle = nc + "22"; ctx.fillRect(sx, sy, sw, sh)
      ctx.strokeStyle = nc; ctx.lineWidth = 1.5; ctx.strokeRect(sx, sy, sw, sh)
      // horizontal neon edge lines on facade
      ctx.shadowBlur = 6
      ctx.strokeStyle = nc + "55"; ctx.lineWidth = 1
      for (let fy = by + Math.floor(bh / 4); fy < groundY - 5; fy += Math.floor(bh / 4)) {
        ctx.beginPath(); ctx.moveTo(bx, fy); ctx.lineTo(bx + bw, fy); ctx.stroke()
      }
      ctx.restore()
    }

    x += b.w
    bi++
    if (bi >= layer.buildings.length) bi = 0
  }
}

// ─── Drawing utilities ────────────────────────────────────────────────────────
function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + r)
  ctx.lineTo(x + w, y + h - r)
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
  ctx.lineTo(x + r, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - r)
  ctx.lineTo(x, y + r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.closePath()
}

// ─── World drawing ────────────────────────────────────────────────────────────
function drawBackground(ctx: CanvasRenderingContext2D, bgOffset: number, tint?: string, ts = 0) {
  const groundY = H - GROUND_H

  // Night sky gradient
  const sky = ctx.createLinearGradient(0, 0, 0, groundY)
  sky.addColorStop(0, "#020510")
  sky.addColorStop(0.55, "#050d28")
  sky.addColorStop(1, "#0c1a48")
  ctx.fillStyle = sky
  ctx.fillRect(0, 0, W, groundY)

  // Stars — twinkle via ts
  for (const s of STARS) {
    const alpha = 0.3 + 0.65 * Math.pow(Math.sin(ts * 0.00085 + s.phase) * 0.5 + 0.5, 2)
    ctx.fillStyle = `rgba(200,220,255,${alpha.toFixed(2)})`
    ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2); ctx.fill()
  }

  // Moon — fixed upper-right with soft halo
  const mx = W * 0.8, my = 56, mr = 20
  ctx.save()
  // halo
  const halo = ctx.createRadialGradient(mx, my, mr * 0.8, mx, my, mr * 3)
  halo.addColorStop(0, "rgba(160,210,255,0.18)"); halo.addColorStop(1, "rgba(160,210,255,0)")
  ctx.fillStyle = halo; ctx.beginPath(); ctx.arc(mx, my, mr * 3, 0, Math.PI * 2); ctx.fill()
  // disc
  ctx.shadowColor = "rgba(160,210,255,0.5)"; ctx.shadowBlur = 28
  const moonG = ctx.createRadialGradient(mx - 6, my - 5, 2, mx, my, mr)
  moonG.addColorStop(0, "#e8f4ff"); moonG.addColorStop(0.65, "#aacce8"); moonG.addColorStop(1, "#5080b0")
  ctx.fillStyle = moonG; ctx.beginPath(); ctx.arc(mx, my, mr, 0, Math.PI * 2); ctx.fill()
  ctx.restore()

  // City layers: far → mid → near (parallax)
  for (let li = 0; li < 3; li++) drawCityLayer(ctx, bgOffset, li, groundY)

  // Horizon atmosphere — city light bloom at ground line
  const atm = ctx.createLinearGradient(0, groundY - 50, 0, groundY)
  atm.addColorStop(0, "rgba(0,60,180,0)")
  atm.addColorStop(0.5, "rgba(0,100,220,0.08)")
  atm.addColorStop(1, "rgba(20,140,255,0.22)")
  ctx.fillStyle = atm; ctx.fillRect(0, groundY - 50, W, 50)

  // Screen tint for active effects
  if (tint) { ctx.fillStyle = tint; ctx.fillRect(0, 0, W, groundY) }
}

function drawGround(ctx: CanvasRenderingContext2D, groundOffset: number) {
  const gy = H - GROUND_H

  // Asphalt base
  const road = ctx.createLinearGradient(0, gy, 0, H)
  road.addColorStop(0, "#060c18"); road.addColorStop(1, "#020408")
  ctx.fillStyle = road; ctx.fillRect(0, gy, W, GROUND_H)

  // Neon edge glow line at road top
  ctx.save()
  ctx.shadowColor = "#00e5ff"; ctx.shadowBlur = 18
  ctx.fillStyle = "rgba(0,229,255,0.7)"; ctx.fillRect(0, gy, W, 2)
  ctx.fillStyle = "rgba(0,229,255,0.15)"; ctx.fillRect(0, gy + 2, W, 8)
  ctx.restore()

  // Center dashed lane markings (scrolling cyan)
  const dashW = 26, gapW = 20, cycle = dashW + gapW
  const laneY = gy + GROUND_H / 2 - 1.5
  ctx.save()
  ctx.shadowColor = "#00e5ff"; ctx.shadowBlur = 7
  ctx.fillStyle = "rgba(0,229,255,0.55)"
  for (let i = -1; i < W / cycle + 2; i++) {
    const dx = ((i * cycle - groundOffset * 1.6) % (W + cycle + gapW)) - cycle
    ctx.fillRect(dx, laneY, dashW, 3)
  }
  ctx.restore()

  // Subtle road surface reflection strips (magenta + cyan)
  const refColors = ["rgba(0,229,255,0.06)", "rgba(224,64,251,0.05)"]
  for (let ri = 0; ri < 2; ri++) {
    const refW = 60 + ri * 40
    const rx = ((ri * 130 - groundOffset * 0.4) % (W + refW + 80)) - refW
    const refG = ctx.createLinearGradient(rx, gy, rx + refW, gy)
    refG.addColorStop(0, "transparent"); refG.addColorStop(0.5, refColors[ri]); refG.addColorStop(1, "transparent")
    ctx.fillStyle = refG; ctx.fillRect(rx, gy + 10, refW, GROUND_H - 10)
  }
}

function drawPipe(ctx: CanvasRenderingContext2D, pipe: Pipe, ghostActive: boolean) {
  const { x, topH, gap, kind } = pipe
  const capH = 22, capW = PIPE_W + 10
  const isMoving = kind === "moving" || kind === "moving-narrow"
  const isNarrow = kind === "narrow" || kind === "moving-narrow"
  const c0 = isMoving ? "#2a9e8a" : "#3a9e3a"
  const c1 = isMoving ? "#3dcfb8" : "#5cc45c"
  const c2 = isMoving ? "#1a7a6a" : "#2a7a2a"

  ctx.save()
  if (ghostActive) ctx.globalAlpha = 0.45

  const tg = ctx.createLinearGradient(x, 0, x + PIPE_W, 0)
  tg.addColorStop(0, c0); tg.addColorStop(0.4, c1); tg.addColorStop(1, c2)
  const tcg = ctx.createLinearGradient(x - 5, 0, x - 5 + capW, 0)
  tcg.addColorStop(0, c0); tcg.addColorStop(0.4, c1); tcg.addColorStop(1, c2)

  ctx.fillStyle = tg; ctx.fillRect(x, 0, PIPE_W, topH)
  ctx.fillStyle = tcg; ctx.fillRect(x - 5, topH - capH, capW, capH)
  ctx.fillStyle = "rgba(255,255,255,0.12)"; ctx.fillRect(x - 5 + 4, topH - capH + 3, 8, capH - 6)

  const botY = topH + gap, botH = H - GROUND_H - botY
  ctx.fillStyle = tg; ctx.fillRect(x, botY, PIPE_W, botH)
  ctx.fillStyle = tcg; ctx.fillRect(x - 5, botY, capW, capH)
  ctx.fillStyle = "rgba(255,255,255,0.12)"; ctx.fillRect(x - 5 + 4, botY + 3, 8, capH - 6)
  ctx.fillStyle = "rgba(0,0,0,0.15)"
  ctx.fillRect(x + PIPE_W - 6, 0, 6, topH); ctx.fillRect(x + PIPE_W - 6, botY, 6, botH)

  if (isNarrow) {
    ctx.fillStyle = "rgba(255,220,0,0.28)"
    ctx.fillRect(x + 2, topH - capH, PIPE_W - 4, 4)
    ctx.fillRect(x + 2, botY + capH - 4, PIPE_W - 4, 4)
  }
  if (isMoving) {
    ctx.fillStyle = "rgba(255,255,255,0.55)"
    const ax = x + PIPE_W / 2
    ctx.beginPath(); ctx.moveTo(ax - 6, topH - capH + 6); ctx.lineTo(ax + 6, topH - capH + 6); ctx.lineTo(ax, topH - 5); ctx.closePath(); ctx.fill()
    ctx.beginPath(); ctx.moveTo(ax - 6, botY + capH - 6); ctx.lineTo(ax + 6, botY + capH - 6); ctx.lineTo(ax, botY + 5); ctx.closePath(); ctx.fill()
  }
  ctx.restore()
}

function drawHazardOrb(ctx: CanvasRenderingContext2D, orb: HazardOrb, ts: number) {
  const { x, y } = orb
  const pulse = 0.7 + 0.3 * Math.sin(ts * 0.005 + orb.pulsePhase)
  ctx.save()
  ctx.shadowColor = `rgba(255,60,60,${0.7 * pulse})`
  ctx.shadowBlur = 18 * pulse
  const spikes = 8
  ctx.fillStyle = `rgba(220,50,50,${0.85 * pulse})`
  ctx.beginPath()
  for (let i = 0; i < spikes * 2; i++) {
    const angle = (i * Math.PI) / spikes
    const r = i % 2 === 0 ? ORB_R + 6 : ORB_R - 2
    i === 0 ? ctx.moveTo(x + Math.cos(angle) * r, y + Math.sin(angle) * r)
            : ctx.lineTo(x + Math.cos(angle) * r, y + Math.sin(angle) * r)
  }
  ctx.closePath(); ctx.fill()
  const cg = ctx.createRadialGradient(x - 3, y - 3, 1, x, y, ORB_R)
  cg.addColorStop(0, "#ff9999"); cg.addColorStop(0.5, "#e03030"); cg.addColorStop(1, "#7a0000")
  ctx.fillStyle = cg; ctx.beginPath(); ctx.arc(x, y, ORB_R, 0, Math.PI * 2); ctx.fill()
  ctx.fillStyle = "rgba(255,255,255,0.35)"; ctx.beginPath(); ctx.arc(x - 3, y - 3, 4, 0, Math.PI * 2); ctx.fill()
  ctx.restore()
}

function drawDrone(ctx: CanvasRenderingContext2D, drone: DroneObstacle, ts: number) {
  const pulse = 0.75 + 0.25 * Math.sin(ts * 0.008 + drone.pulsePhase)
  ctx.save()
  ctx.shadowColor = `rgba(0,229,255,${0.7 * pulse})`
  ctx.shadowBlur = 18
  ctx.strokeStyle = `rgba(0,229,255,${0.85 * pulse})`
  ctx.lineWidth = 2
  ctx.beginPath(); ctx.arc(drone.x, drone.y, drone.radius, 0, Math.PI * 2); ctx.stroke()
  ctx.beginPath(); ctx.moveTo(drone.x - drone.radius, drone.y); ctx.lineTo(drone.x + drone.radius, drone.y); ctx.moveTo(drone.x, drone.y - drone.radius); ctx.lineTo(drone.x, drone.y + drone.radius); ctx.stroke()
  ctx.fillStyle = `rgba(255,255,255,${0.35 + 0.25 * pulse})`
  ctx.beginPath(); ctx.arc(drone.x, drone.y, drone.radius * 0.35, 0, Math.PI * 2); ctx.fill()
  ctx.restore()
}

function drawZap(ctx: CanvasRenderingContext2D, zap: ZapBolt, ts: number) {
  const { x, y1, y2, active, warnPhase } = zap
  if (!active && warnPhase <= 0) return
  if (!active && warnPhase > 0) {
    const alpha = warnPhase * (0.5 + 0.5 * Math.sin(ts * 0.03))
    ctx.save(); ctx.strokeStyle = `rgba(255,230,0,${alpha})`; ctx.lineWidth = 2
    ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.moveTo(x, y1); ctx.lineTo(x, y2); ctx.stroke()
    ctx.setLineDash([]); ctx.restore(); return
  }
  const flicker = 0.7 + 0.3 * Math.sin(ts * 0.08)
  ctx.save()
  ctx.shadowColor = `rgba(180,120,255,${flicker})`; ctx.shadowBlur = 20
  ctx.strokeStyle = `rgba(200,160,255,${0.4 * flicker})`; ctx.lineWidth = ZAP_W + 8; ctx.lineCap = "round"
  ctx.beginPath(); ctx.moveTo(x, y1); ctx.lineTo(x, y2); ctx.stroke()
  ctx.strokeStyle = `rgba(255,255,255,${0.95 * flicker})`; ctx.lineWidth = ZAP_W * 0.6
  ctx.beginPath(); ctx.moveTo(x, y1)
  for (let i = 1; i < 8; i++) { const t = i / 8; ctx.lineTo(x + (Math.random() - 0.5) * 10, y1 + (y2 - y1) * t) }
  ctx.lineTo(x, y2); ctx.stroke()
  ctx.strokeStyle = `rgba(230,200,255,${flicker})`; ctx.lineWidth = 2
  ctx.beginPath(); ctx.moveTo(x, y1); ctx.lineTo(x, y2); ctx.stroke()
  for (const ey of [y1, y2]) { ctx.fillStyle = `rgba(255,255,200,${flicker})`; ctx.beginPath(); ctx.arc(x, ey, 5, 0, Math.PI * 2); ctx.fill() }
  ctx.restore()
}

function drawPowerUp(ctx: CanvasRenderingContext2D, pu: PowerUp, ts: number) {
  const { x, y, kind, pulsePhase } = pu
  const t = ts * 0.003 + pulsePhase
  const pulse = 0.75 + 0.25 * Math.sin(t * 1.8)
  const color = POWER_COLOR[kind]
  const bob = Math.sin(t) * 3

  ctx.save()
  ctx.shadowColor = color; ctx.shadowBlur = 20 * pulse

  // outer ring
  ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.globalAlpha = 0.6 * pulse
  ctx.beginPath(); ctx.arc(x, y + bob, POWERUP_R + 5, 0, Math.PI * 2); ctx.stroke()
  ctx.globalAlpha = 1

  // body hexagon
  ctx.fillStyle = "rgba(10,18,40,0.82)"
  ctx.beginPath()
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 - Math.PI / 6
    i === 0 ? ctx.moveTo(x + Math.cos(a) * POWERUP_R, y + bob + Math.sin(a) * POWERUP_R)
            : ctx.lineTo(x + Math.cos(a) * POWERUP_R, y + bob + Math.sin(a) * POWERUP_R)
  }
  ctx.closePath(); ctx.fill()

  // hex border
  const grad = ctx.createLinearGradient(x - POWERUP_R, y + bob - POWERUP_R, x + POWERUP_R, y + bob + POWERUP_R)
  grad.addColorStop(0, color); grad.addColorStop(1, "rgba(255,255,255,0.3)")
  ctx.strokeStyle = grad; ctx.lineWidth = 2
  ctx.beginPath()
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 - Math.PI / 6
    i === 0 ? ctx.moveTo(x + Math.cos(a) * POWERUP_R, y + bob + Math.sin(a) * POWERUP_R)
            : ctx.lineTo(x + Math.cos(a) * POWERUP_R, y + bob + Math.sin(a) * POWERUP_R)
  }
  ctx.closePath(); ctx.stroke()

  // icon
  ctx.textAlign = "center"; ctx.textBaseline = "middle"
  ctx.font = "bold 13px system-ui, sans-serif"; ctx.fillStyle = color
  // Draw a simple shape per kind instead of emoji for consistency
  const ic = x, iy = y + bob
  ctx.fillStyle = color
  if (kind === "shield") {
    ctx.beginPath(); ctx.moveTo(ic, iy - 7); ctx.lineTo(ic + 6, iy - 3); ctx.lineTo(ic + 6, iy + 2)
    ctx.quadraticCurveTo(ic + 6, iy + 7, ic, iy + 9)
    ctx.quadraticCurveTo(ic - 6, iy + 7, ic - 6, iy + 2)
    ctx.lineTo(ic - 6, iy - 3); ctx.closePath(); ctx.fill()
  } else if (kind === "slowmo") {
    ctx.strokeStyle = color; ctx.lineWidth = 2
    ctx.beginPath(); ctx.arc(ic, iy, 6, 0, Math.PI * 2); ctx.stroke()
    ctx.beginPath(); ctx.moveTo(ic, iy); ctx.lineTo(ic, iy - 5); ctx.stroke()
    ctx.beginPath(); ctx.moveTo(ic, iy); ctx.lineTo(ic + 3.5, iy + 2); ctx.stroke()
  } else if (kind === "multiplier") {
    ctx.beginPath()
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 - Math.PI / 2
      const ro = i % 2 === 0 ? 7 : 3.5
      i === 0 ? ctx.moveTo(ic + Math.cos(a) * ro, iy + Math.sin(a) * ro)
              : ctx.lineTo(ic + Math.cos(a) * ro, iy + Math.sin(a) * ro)
    }
    ctx.closePath(); ctx.fill()
  } else if (kind === "magnet") {
    ctx.beginPath(); ctx.arc(ic, iy, 5.5, 0, Math.PI * 2); ctx.fill()
    ctx.beginPath(); ctx.moveTo(ic - 5, iy); ctx.lineTo(ic + 5, iy); ctx.moveTo(ic, iy - 5); ctx.lineTo(ic, iy + 5); ctx.stroke()
  } else if (kind === "pulse") {
    ctx.beginPath(); ctx.arc(ic, iy, 5.5, 0, Math.PI * 2); ctx.fill()
    ctx.beginPath(); ctx.moveTo(ic - 4, iy - 4); ctx.lineTo(ic + 4, iy + 4); ctx.moveTo(ic + 4, iy - 4); ctx.lineTo(ic - 4, iy + 4); ctx.stroke()
  } else {
    // ghost
    ctx.beginPath(); ctx.arc(ic, iy - 2, 5.5, Math.PI, 0)
    ctx.lineTo(ic + 5.5, iy + 5); ctx.lineTo(ic + 3, iy + 3); ctx.lineTo(ic, iy + 5)
    ctx.lineTo(ic - 3, iy + 3); ctx.lineTo(ic - 5.5, iy + 5); ctx.closePath(); ctx.fill()
  }

  ctx.restore()
}

function drawBird(ctx: CanvasRenderingContext2D, bird: Bird, effect: ActiveEffect | null, shieldAlive: boolean, ts: number) {
  const isGhost = effect?.kind === "ghost"
  const isShield = effect?.kind === "shield" && shieldAlive
  const isMult = effect?.kind === "multiplier"
  const isSlowmo = effect?.kind === "slowmo"

  ctx.save()
  ctx.translate(BIRD_X, bird.y)
  ctx.rotate(bird.angle)

  if (isGhost) ctx.globalAlpha = 0.55

  // ghost trail rings
  if (isGhost) {
    for (let i = 1; i <= 3; i++) {
      ctx.save(); ctx.globalAlpha = 0.12 * (4 - i)
      ctx.strokeStyle = "#b2ebf2"; ctx.lineWidth = 2
      ctx.beginPath(); ctx.arc(-i * 8, 0, BIRD_R, 0, Math.PI * 2); ctx.stroke()
      ctx.restore()
    }
  }

  // multiplier golden sparkle aura
  if (isMult) {
    const aura = ctx.createRadialGradient(0, 0, BIRD_R, 0, 0, BIRD_R + 12)
    aura.addColorStop(0, "rgba(255,215,0,0.35)"); aura.addColorStop(1, "rgba(255,215,0,0)")
    ctx.fillStyle = aura; ctx.beginPath(); ctx.arc(0, 0, BIRD_R + 12, 0, Math.PI * 2); ctx.fill()
  }

  // slowmo ripple rings
  if (isSlowmo) {
    const phase = (ts * 0.003) % 1
    for (let i = 0; i < 2; i++) {
      const p = (phase + i * 0.5) % 1
      ctx.save(); ctx.globalAlpha = (1 - p) * 0.4
      ctx.strokeStyle = "#ce93d8"; ctx.lineWidth = 2
      ctx.beginPath(); ctx.arc(0, 0, BIRD_R + p * 18, 0, Math.PI * 2); ctx.stroke()
      ctx.restore()
    }
  }

  // shadow
  ctx.globalAlpha = isGhost ? 0.25 : 1
  ctx.fillStyle = "rgba(0,0,0,0.12)"
  ctx.beginPath(); ctx.ellipse(2, BIRD_R + 4, BIRD_R - 2, 5, 0, 0, Math.PI * 2); ctx.fill()
  ctx.globalAlpha = isGhost ? 0.6 : 1

  // body
  const bg = ctx.createRadialGradient(-4, -4, 2, 0, 0, BIRD_R)
  if (isGhost) {
    bg.addColorStop(0, "#e0f7fa"); bg.addColorStop(0.6, "#80deea"); bg.addColorStop(1, "#26c6da")
  } else {
    bg.addColorStop(0, "#ffe94d"); bg.addColorStop(0.6, "#f5c200"); bg.addColorStop(1, "#c98f00")
  }
  ctx.fillStyle = bg; ctx.beginPath(); ctx.arc(0, 0, BIRD_R, 0, Math.PI * 2); ctx.fill()

  // wing / belly
  ctx.fillStyle = isGhost ? "#4dd0e1" : "#e8b000"
  ctx.beginPath(); ctx.ellipse(-2, 3, 9, 5, -0.4, 0, Math.PI * 2); ctx.fill()
  ctx.fillStyle = isGhost ? "#e0f7fa" : "#fff9c4"
  ctx.beginPath(); ctx.ellipse(3, 3, 7, 6, 0.3, 0, Math.PI * 2); ctx.fill()

  // eye
  ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(6, -4, 5, 0, Math.PI * 2); ctx.fill()
  ctx.fillStyle = "#1a1a2e"; ctx.beginPath(); ctx.arc(7, -4, 3, 0, Math.PI * 2); ctx.fill()
  ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(8, -5.5, 1.2, 0, Math.PI * 2); ctx.fill()

  // beak
  ctx.fillStyle = isGhost ? "#80deea" : "#ff8c00"
  ctx.beginPath(); ctx.moveTo(10, -1); ctx.lineTo(18, 1); ctx.lineTo(10, 3); ctx.closePath(); ctx.fill()

  ctx.globalAlpha = 1

  // shield ring (drawn after bird body)
  if (isShield) {
    const rot = ts * 0.003
    ctx.save()
    ctx.shadowColor = "#4fc3f7"; ctx.shadowBlur = 16
    for (let arc = 0; arc < 3; arc++) {
      const a0 = rot + arc * (Math.PI * 2 / 3)
      ctx.strokeStyle = `rgba(79,195,247,${0.7 - arc * 0.15})`
      ctx.lineWidth = 2.5
      ctx.beginPath(); ctx.arc(0, 0, BIRD_R + 9, a0, a0 + Math.PI * 0.55); ctx.stroke()
    }
    ctx.restore()
  }

  ctx.restore()
}

// ─── HUD ──────────────────────────────────────────────────────────────────────
function drawScorePill(ctx: CanvasRenderingContext2D, score: number, effect: ActiveEffect | null, ts: number) {
  const isMult = effect?.kind === "multiplier"
  const label = String(score)
  const cx = W / 2, cy = 52
  const pillW = Math.max(72, label.length * 28 + 36), pillH = 48
  const px = cx - pillW / 2, py = cy - pillH / 2

  // multiplier pulse scale
  const scale = isMult ? 1 + 0.06 * Math.sin(ts * 0.012) : 1
  ctx.save()
  ctx.translate(cx, cy); ctx.scale(scale, scale); ctx.translate(-cx, -cy)

  ctx.save()
  ctx.shadowColor = isMult ? "rgba(255,213,79,0.5)" : "rgba(0,0,0,0.35)"
  ctx.shadowBlur = isMult ? 20 : 12; ctx.shadowOffsetY = 4
  const bg = ctx.createLinearGradient(px, py, px, py + pillH)
  if (isMult) { bg.addColorStop(0, "#ffca28"); bg.addColorStop(1, "#f57f17") }
  else { bg.addColorStop(0, "#1ac8f5"); bg.addColorStop(1, "#0a8fc4") }
  ctx.fillStyle = bg; roundRect(ctx, px, py, pillW, pillH, pillH / 2); ctx.fill()
  ctx.restore()

  const hl = ctx.createLinearGradient(px, py, px, py + pillH * 0.55)
  hl.addColorStop(0, "rgba(255,255,255,0.32)"); hl.addColorStop(1, "rgba(255,255,255,0)")
  ctx.fillStyle = hl; roundRect(ctx, px + 2, py + 2, pillW - 4, pillH * 0.55, (pillH * 0.55) / 2); ctx.fill()
  ctx.strokeStyle = "rgba(255,255,255,0.55)"; ctx.lineWidth = 1.5
  roundRect(ctx, px, py, pillW, pillH, pillH / 2); ctx.stroke()

  ctx.textAlign = "center"; ctx.textBaseline = "middle"
  ctx.font = "bold 30px system-ui, sans-serif"
  ctx.strokeStyle = isMult ? "#7a3800" : "#c97b00"; ctx.lineWidth = 4; ctx.lineJoin = "round"
  ctx.strokeText(label, cx, cy + 1)
  ctx.fillStyle = isMult ? "#fff9c4" : "#ffe94d"
  ctx.fillText(label, cx, cy + 1)
  ctx.restore()
}

function drawEffectBar(ctx: CanvasRenderingContext2D, effect: ActiveEffect, ts: number) {
  if (effect.kind === "shield") return // shield has no duration bar
  const remaining = Math.max(0, effect.endsAt - ts)
  const total = POWER_DURATION[effect.kind]
  const frac = remaining / total
  const color = POWER_COLOR[effect.kind]
  const label = POWER_LABEL[effect.kind]

  const bw = 140, bh = 20
  const bx = W / 2 - bw / 2, by = 84

  ctx.save()
  // background track
  ctx.fillStyle = "rgba(0,0,0,0.4)"
  roundRect(ctx, bx, by, bw, bh, bh / 2); ctx.fill()
  // fill
  if (frac > 0) {
    ctx.shadowColor = color; ctx.shadowBlur = 8
    const fillG = ctx.createLinearGradient(bx, by, bx + bw, by)
    fillG.addColorStop(0, color)
    fillG.addColorStop(1, "rgba(255,255,255,0.6)")
    ctx.fillStyle = fillG
    roundRect(ctx, bx, by, bw * frac, bh, bh / 2); ctx.fill()
  }
  // border
  ctx.strokeStyle = "rgba(255,255,255,0.3)"; ctx.lineWidth = 1
  roundRect(ctx, bx, by, bw, bh, bh / 2); ctx.stroke()

  // label inside bar
  ctx.textAlign = "center"; ctx.textBaseline = "middle"
  ctx.font = "bold 10px system-ui, sans-serif"
  ctx.fillStyle = frac > 0.35 ? "#fff" : color
  ctx.fillText(label, W / 2, by + bh / 2 + 1)
  ctx.restore()
}

function drawParticleLayer(ctx: CanvasRenderingContext2D, particles: Particle[]) {
  for (const p of particles) {
    ctx.save(); ctx.globalAlpha = p.life
    if (p.text) {
      ctx.font = "bold 18px system-ui, sans-serif"; ctx.textAlign = "center"
      ctx.textBaseline = "middle"; ctx.strokeStyle = "rgba(0,0,0,0.5)"
      ctx.lineWidth = 3; ctx.lineJoin = "round"; ctx.strokeText(p.text, p.x, p.y)
      ctx.fillStyle = p.color; ctx.fillText(p.text, p.x, p.y)
    } else {
      ctx.fillStyle = p.color; ctx.shadowColor = p.color; ctx.shadowBlur = 6
      ctx.beginPath(); ctx.arc(p.x, p.y, p.size * p.life, 0, Math.PI * 2); ctx.fill()
    }
    ctx.restore()
  }
}

function drawHUD(ctx: CanvasRenderingContext2D, score: number, best: number, phase: Phase, effect: ActiveEffect | null, ts: number) {
  if (phase === "playing") {
    drawScorePill(ctx, score, effect, ts)
    if (effect) drawEffectBar(ctx, effect, ts)
  }

  if (phase === "idle") {
    ctx.save(); ctx.textAlign = "center"
    ctx.font = "bold 56px system-ui, sans-serif"
    ctx.strokeStyle = "#7a4800"; ctx.lineWidth = 7; ctx.lineJoin = "round"
    ctx.strokeText("FLAPPY", W / 2, H / 2 - 68)
    const tg = ctx.createLinearGradient(0, H / 2 - 100, 0, H / 2 - 42)
    tg.addColorStop(0, "#fff176"); tg.addColorStop(1, "#f5c200")
    ctx.fillStyle = tg; ctx.fillText("FLAPPY", W / 2, H / 2 - 68)
    const subPW = 230, subPH = 34, subPX = W / 2 - 115, subPY = H / 2 - 38
    ctx.shadowColor = "rgba(0,0,0,0.3)"; ctx.shadowBlur = 8; ctx.shadowOffsetY = 3
    const subBg = ctx.createLinearGradient(subPX, subPY, subPX, subPY + subPH)
    subBg.addColorStop(0, "#ff9f1c"); subBg.addColorStop(1, "#e07000")
    ctx.fillStyle = subBg; roundRect(ctx, subPX, subPY, subPW, subPH, subPH / 2); ctx.fill()
    ctx.shadowColor = "transparent"; ctx.strokeStyle = "rgba(255,255,255,0.4)"; ctx.lineWidth = 1.5
    roundRect(ctx, subPX, subPY, subPW, subPH, subPH / 2); ctx.stroke()
    ctx.font = "bold 14px system-ui, sans-serif"; ctx.textBaseline = "middle"; ctx.fillStyle = "#fff"
    ctx.fillText("tap or space to start", W / 2, subPY + subPH / 2 + 1)

    const hintBoxX = W / 2 - 112
    const hintBoxY = subPY + subPH / 2 + 28
    const hintBoxW = 224
    const hintBoxH = 64
    ctx.save()
    ctx.fillStyle = "rgba(3, 10, 24, 0.72)"
    roundRect(ctx, hintBoxX, hintBoxY, hintBoxW, hintBoxH, 12)
    ctx.fill()
    ctx.strokeStyle = "rgba(255,255,255,0.18)"
    ctx.lineWidth = 1
    roundRect(ctx, hintBoxX, hintBoxY, hintBoxW, hintBoxH, 12)
    ctx.stroke()
    ctx.restore()

    ctx.font = "bold 10px system-ui, sans-serif"
    ctx.textAlign = "center"
    ctx.textBaseline = "middle"
    ctx.fillStyle = "rgba(255,255,255,0.95)"
    ctx.fillText("flap through neon gaps", W / 2, hintBoxY + 20)
    ctx.fillText("dodge orbs and zaps", W / 2, hintBoxY + 38)
    ctx.fillText("grab power-ups for boosts", W / 2, hintBoxY + 56)
    ctx.restore()
  }

  if (phase === "dead") {
    ctx.fillStyle = "rgba(10,20,50,0.55)"; ctx.fillRect(0, 0, W, H)
    drawScorePill(ctx, score, null, ts)
    const pw = 270, ph = 210, px = (W - pw) / 2, py = H / 2 - ph / 2 - 10
    ctx.save()
    ctx.shadowColor = "rgba(0,0,0,0.5)"; ctx.shadowBlur = 30; ctx.shadowOffsetY = 8
    const panelBg = ctx.createLinearGradient(px, py, px, py + ph)
    panelBg.addColorStop(0, "#0e3a5e"); panelBg.addColorStop(1, "#081e33")
    ctx.fillStyle = panelBg; roundRect(ctx, px, py, pw, ph, 18); ctx.fill()
    ctx.restore()
    const border = ctx.createLinearGradient(px, py, px, py + ph)
    border.addColorStop(0, "#f5c200"); border.addColorStop(1, "#c97b00")
    ctx.strokeStyle = border; ctx.lineWidth = 2.5; roundRect(ctx, px, py, pw, ph, 18); ctx.stroke()
    ctx.fillStyle = "rgba(255,255,255,0.04)"; roundRect(ctx, px + 3, py + 3, pw - 6, ph * 0.4, 15); ctx.fill()
    ctx.save(); ctx.textAlign = "center"
    ctx.font = "bold 30px system-ui, sans-serif"; ctx.strokeStyle = "#7a0000"; ctx.lineWidth = 5; ctx.lineJoin = "round"
    ctx.strokeText("GAME OVER", W / 2, py + 46)
    const goGrad = ctx.createLinearGradient(0, py + 16, 0, py + 50)
    goGrad.addColorStop(0, "#ff6b6b"); goGrad.addColorStop(1, "#e03030")
    ctx.fillStyle = goGrad; ctx.fillText("GAME OVER", W / 2, py + 46)
    ctx.strokeStyle = "rgba(255,255,255,0.12)"; ctx.lineWidth = 1
    ctx.beginPath(); ctx.moveTo(px + 24, py + 62); ctx.lineTo(px + pw - 24, py + 62); ctx.stroke()
    ctx.textBaseline = "middle"
    const badgeY = py + 95
    ;[{ label: "SCORE", value: String(score), x: W / 2 - 62 }, { label: "BEST", value: String(best), x: W / 2 + 62 }]
      .forEach(({ label, value, x }) => {
        const bbg = ctx.createLinearGradient(x - 44, badgeY - 28, x - 44, badgeY + 28)
        bbg.addColorStop(0, "rgba(255,255,255,0.1)"); bbg.addColorStop(1, "rgba(255,255,255,0.04)")
        ctx.fillStyle = bbg; roundRect(ctx, x - 44, badgeY - 28, 88, 56, 10); ctx.fill()
        ctx.strokeStyle = "rgba(255,255,255,0.14)"; ctx.lineWidth = 1
        roundRect(ctx, x - 44, badgeY - 28, 88, 56, 10); ctx.stroke()
        ctx.font = "bold 10px system-ui, sans-serif"; ctx.fillStyle = "#7eb8d4"; ctx.fillText(label, x, badgeY - 12)
        ctx.font = "bold 24px system-ui, sans-serif"; ctx.strokeStyle = "#00060f"; ctx.lineWidth = 3
        ctx.strokeText(value, x, badgeY + 14); ctx.fillStyle = "#ffe94d"; ctx.fillText(value, x, badgeY + 14)
      })
    const btnY = py + ph - 40, btnW = 180, btnH = 38, btnX = W / 2 - btnW / 2
    ctx.save(); ctx.shadowColor = "rgba(255,159,28,0.4)"; ctx.shadowBlur = 14
    const btnBg = ctx.createLinearGradient(btnX, btnY, btnX, btnY + btnH)
    btnBg.addColorStop(0, "#ff9f1c"); btnBg.addColorStop(1, "#e07000")
    ctx.fillStyle = btnBg; roundRect(ctx, btnX, btnY, btnW, btnH, btnH / 2); ctx.fill(); ctx.restore()
    ctx.strokeStyle = "rgba(255,255,255,0.35)"; ctx.lineWidth = 1.5
    roundRect(ctx, btnX, btnY, btnW, btnH, btnH / 2); ctx.stroke()
    ctx.font = "bold 15px system-ui, sans-serif"; ctx.textBaseline = "middle"; ctx.fillStyle = "#fff"
    ctx.fillText("tap or space to retry", W / 2, btnY + btnH / 2 + 1)
    ctx.restore()
  }
}

// ─── Collision ────────────────────────────────────────────────────────────────
function checkCollision(bird: Bird, pipes: Pipe[], hazardOrbs: HazardOrb[], drones: DroneObstacle[], zaps: ZapBolt[], ghostActive: boolean): boolean {
  const bx = BIRD_X, by = bird.y, r = BIRD_R - 3
  if (by - r <= 0 || by + r >= H - GROUND_H) return true
  if (ghostActive) return false // ghost skips all obstacle collision
  for (const p of pipes) {
    if (bx + r > p.x + 4 && bx - r < p.x + PIPE_W - 4) {
      if (by - r < p.topH || by + r > p.topH + p.gap) return true
    }
  }
  for (const o of hazardOrbs) {
    const dx = bx - o.x, dy = by - o.y
    if (dx * dx + dy * dy < (r + ORB_R) * (r + ORB_R)) return true
  }
  for (const d of drones) {
    const dx = bx - d.x, dy = by - d.y
    if (dx * dx + dy * dy < (r + d.radius) * (r + d.radius)) return true
  }
  for (const z of zaps) {
    if (!z.active) continue
    if (Math.abs(bx - z.x) < ZAP_W / 2 + r && by + r > z.y1 && by - r < z.y2) return true
  }
  return false
}

// ─── Main component ───────────────────────────────────────────────────────────
export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const stateRef = useRef<State>(newState(0))
  const rafRef = useRef<number>(0)
  const lastTimeRef = useRef<number>(0)

  const jump = useCallback(() => {
    const s = stateRef.current
    if (s.phase === "idle") {
      audio.init()
      audio.startMusic()
      s.phase = "playing"
      s.bird.vy = JUMP_VEL
      s.lastPipe = performance.now()
      audio.playFlap()
      return
    }
    if (s.phase === "playing") {
      s.bird.vy = JUMP_VEL
      audio.playFlap()
      return
    }
    if (s.phase === "dead") {
      // single tap restarts immediately
      audio.init()
      const best = s.best
      stateRef.current = newState(best)
      stateRef.current.phase = "playing"
      stateRef.current.bird.vy = JUMP_VEL
      stateRef.current.lastPipe = performance.now()
      audio.startMusic()
      audio.playFlap()
    }
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current!
    const ctx = canvas.getContext("2d", { alpha: false })!
    canvas.addEventListener("pointerdown", jump)
    window.addEventListener("keydown", (e) => { if (e.code === "Space" || e.code === "ArrowUp") { e.preventDefault(); jump() } })

    function tick(ts: number) {
      const dt = Math.min(ts - lastTimeRef.current, 50)
      lastTimeRef.current = ts
      const s = stateRef.current
      // guard stale hot-reload refs
      if (!Array.isArray(s.pipes)) s.pipes = []
      if (!Array.isArray(s.hazardOrbs)) s.hazardOrbs = []
      if (!Array.isArray(s.zaps)) s.zaps = []
      if (!Array.isArray(s.powerUps)) s.powerUps = []
      if (!Array.isArray(s.particles)) s.particles = []
      s.ts = ts

      if (s.phase === "playing") {
        const effectKind = s.activeEffect?.kind ?? null
        const ghostActive = effectKind === "ghost"
        const slowActive = effectKind === "slowmo"
        const speedMult = slowActive ? 0.52 : 1
        const pipeSpeed = PIPE_SPEED * speedMult
        const scoreIncrement = effectKind === "multiplier" ? 2 : 1

        // bird physics
        s.bird.vy += GRAVITY * speedMult
        s.bird.y += s.bird.vy
        s.bird.angle = Math.max(-0.45, Math.min(Math.PI / 2, s.bird.vy * 0.065))

        // pipes
        if (ts - s.lastPipe > PIPE_INTERVAL) { s.pipes.push(spawnPipe(s.score)); s.lastPipe = ts }
        for (const p of s.pipes) {
          p.x -= pipeSpeed
          if (p.oscAmp > 0) p.topH = p.baseTopH + Math.sin(ts * p.oscSpeed + p.oscPhase) * p.oscAmp
        }
        for (const p of s.pipes) {
          if (!p.scored && p.x + PIPE_W < BIRD_X) {
            p.scored = true; s.score += scoreIncrement
            if (s.score > s.best) s.best = s.score
            audio.playScore()
            if (effectKind === "multiplier") spawnFloatText(s.particles, BIRD_X + 24, s.bird.y - 20, "×2", "#ffd54f")
          }
        }
        s.pipes = s.pipes.filter((p) => p.x > -PIPE_W - 20)

        // hazard orbs
        if (s.score >= 5 && ts - s.lastHazardOrb > 3500) {
          const o = spawnHazardOrb(s.pipes); if (o) s.hazardOrbs.push(o); s.lastHazardOrb = ts
        }
        for (const o of s.hazardOrbs) o.x -= pipeSpeed
        s.hazardOrbs = s.hazardOrbs.filter((o) => o.x > -30)

        // drones
        if (s.score >= 6 && ts - s.lastDrone > 4800) {
          const d = spawnDrone(s.pipes); if (d) s.drones.push(d); s.lastDrone = ts
        }
        for (const d of s.drones) {
          d.x -= pipeSpeed
          d.y += d.vy
          if (d.y < 24 || d.y > H - GROUND_H - 24) d.vy *= -1
        }
        s.drones = s.drones.filter((d) => d.x > -30)

        // zaps
        if (s.score >= 8 && s.zaps.length === 0 && s.pipes.length >= 2) {
          const z = spawnZap(s.pipes); if (z) s.zaps.push(z)
        }
        for (const z of s.zaps) {
          z.x -= pipeSpeed; z.timer -= dt
          if (z.timer <= 0) { z.active = !z.active; z.timer = z.active ? z.onDur : z.offDur; z.warnPhase = 0 }
          if (!z.active) z.warnPhase = Math.max(0, 1 - z.timer / (z.offDur * 0.4))
        }
        s.zaps = s.zaps.filter((z) => z.x > -30)

        // power-ups spawn (score 2+, every ~5s)
        if (s.score >= 2 && ts - s.lastPowerUp > 5000) {
          const pu = spawnPowerUp(s.pipes, s.powerUps)
          if (pu) s.powerUps.push(pu); s.lastPowerUp = ts
        }
        for (const pu of s.powerUps) pu.x -= pipeSpeed
        // collect
        s.powerUps = s.powerUps.filter((pu) => {
          const dx = BIRD_X - pu.x, dy = s.bird.y - pu.y
          if (dx * dx + dy * dy < (BIRD_R + POWERUP_R + 4) ** 2) {
            // activate effect
            s.activeEffect = { kind: pu.kind, endsAt: ts + POWER_DURATION[pu.kind], startedAt: ts }
            s.shieldAlive = pu.kind === "shield"
            if (pu.kind === "pulse") {
              s.hazardOrbs = []
              s.zaps = []
              s.drones = []
            }
            // pickup burst
            spawnBurst(s.particles, pu.x, pu.y, POWER_COLOR[pu.kind], 18)
            spawnFloatText(s.particles, pu.x, pu.y - 16, POWER_LABEL[pu.kind], POWER_COLOR[pu.kind])
            audio.playPowerUp()
            return false
          }
          return pu.x > -30
        })

        // expire effect
        if (s.activeEffect && ts >= s.activeEffect.endsAt) {
          spawnBurst(s.particles, BIRD_X, s.bird.y, POWER_COLOR[s.activeEffect.kind], 10)
          s.activeEffect = null; s.shieldAlive = false
        }

        // magnet effect
        if (s.activeEffect?.kind === "magnet") {
          for (const o of s.hazardOrbs) {
            const dx = BIRD_X - o.x
            const dy = s.bird.y - o.y
            o.x += dx * 0.03
            o.y += dy * 0.03
          }
          for (const d of s.drones) {
            const dx = BIRD_X - d.x
            const dy = s.bird.y - d.y
            d.x += dx * 0.03
            d.y += dy * 0.03
          }
          for (const z of s.zaps) {
            const dx = BIRD_X - z.x
            const dy = s.bird.y - (z.y1 + z.y2) / 2
            z.x += dx * 0.02
          }
        }

        // update particles
        for (const p of s.particles) {
          p.x += p.vx; p.y += p.vy; p.vy += 0.06
          p.life -= p.text ? 0.018 : 0.03
        }
        s.particles = s.particles.filter((p) => p.life > 0)

        // scroll bg
        s.bgOffset += pipeSpeed * 0.5
        s.groundOffset = (s.groundOffset + pipeSpeed) % 72

        // collision
        if (checkCollision(s.bird, s.pipes, s.hazardOrbs, s.drones, s.zaps, ghostActive)) {
          if (s.activeEffect?.kind === "shield" && s.shieldAlive) {
            // shield absorbs hit
            s.shieldAlive = false
            spawnBurst(s.particles, BIRD_X, s.bird.y, "#4fc3f7", 20)
            spawnFloatText(s.particles, BIRD_X, s.bird.y - 22, "BLOCKED!", "#4fc3f7")
            s.activeEffect = null
          } else {
            s.phase = "dead"; s.activeEffect = null; s.shieldAlive = false
            audio.playDeath()
            audio.stopMusic()
          }
        }
      } else if (s.phase === "idle") {
        s.bird.y = H / 2 - 40 + Math.sin(ts * 0.003) * 8
        s.bgOffset += 0.4; s.groundOffset = (s.groundOffset + 0.6) % 72
      }

      // ── Draw ──
      const ef = s.activeEffect
      const bgTint = ef?.kind === "slowmo" ? "rgba(130,0,180,0.08)"
                   : ef?.kind === "ghost"  ? "rgba(0,188,212,0.07)"
                   : undefined
      drawBackground(ctx, s.bgOffset, bgTint, ts)
      for (const p of s.pipes) drawPipe(ctx, p, ef?.kind === "ghost")
      for (const z of s.zaps) drawZap(ctx, z, ts)
      for (const d of s.drones) drawDrone(ctx, d, ts)
      for (const o of s.hazardOrbs) drawHazardOrb(ctx, o, ts)
      for (const pu of s.powerUps) drawPowerUp(ctx, pu, ts)
      drawParticleLayer(ctx, s.particles)
      drawGround(ctx, s.groundOffset)
      drawBird(ctx, s.bird, ef, s.shieldAlive, ts)
      drawHUD(ctx, s.score, s.best, s.phase, ef, ts)

      s.frame++
      rafRef.current = requestAnimationFrame(tick)
    }

    rafRef.current = requestAnimationFrame((ts) => { lastTimeRef.current = ts; tick(ts) })
    return () => { cancelAnimationFrame(rafRef.current) }
  }, [jump])

  return (
    <div style={{
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      width: "100vw",
      height: "100vh",
      overflow: "hidden",
      background: "#02030e",
      padding: 16,
      boxSizing: "border-box",
      position: "relative",
    }}>
      <div style={{
        position: "relative",
        width: `${W}px`,
        height: `${H}px`,
        maxWidth: "calc(100vw - 32px)",
        maxHeight: "calc(100vh - 32px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}>
        <canvas ref={canvasRef} width={W} height={H}
          style={{
            display: "block",
            width: "100%",
            height: "100%",
            borderRadius: 12,
            boxShadow: "0 24px 80px rgba(0,0,0,0.7)",
            cursor: "pointer",
            touchAction: "none",
            userSelect: "none",
            objectFit: "contain",
          }} />
      </div>
    </div>
  )
}
