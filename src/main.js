// main.js — 起動、単一の store と dispatch、UI 結線、window.__app（testHooks）の公開。
import { PRESET_NAMES, presetPolygon, distort, polygonArea, pointInPolygon, validatePolygon, centroid } from './shape.js'
import { buildProblem, matrixInfo } from './grid.js'
import { solveEigen } from './solver.js'
import { createSolverClient } from './worker.js'
import { MATERIALS, HAMMERS, SYNTH_RATE, sampleMode, cellSupport, modeAmplitudes, decayTimes, synthesize, spectralCentroid, hammerFrequency, clampVelocity, velocityGain, nyquistLimit } from './synth.js'
import { createAudio } from './audio.js'
import { createView, marchingZero, drawSpectrum } from './view.js'
import { createModeList } from './modelist.js'
import { createInput } from './input.js'
import { createDeviationHistory } from './history.js'
import { motionState as computeMotionState, motionField as computeMotionField } from './motion.js'
import { createTestHooks } from './hooks.js'

// 連続体の正方形プリセット（一辺 0.8）の基本音が 220Hz になる定数
const LAMBDA_SQUARE = (2 * Math.PI * Math.PI) / 0.64
const C_MEMBRANE = 220 / Math.sqrt(LAMBDA_SQUARE)
const C_PLATE = 220 / LAMBDA_SQUARE
const MIN_INTERIOR = 12
const FRAME = 1 / 60
const RIPPLE_FRAMES = 120
/** 打点の相対変位 |φ_k(p)|/max|φ_k| がこれ未満なら「節線上」 */
const NODAL_REL = 0.03

// ---------------------------------------------------------------- store
const S = {
  ready: false,
  error: null,
  model: 'membrane',
  N: 50,
  modeCount: 16,
  material: 'wood',
  hammer: 'soft',
  pitch: 1,
  seed: 1,
  selectedMode: 0,
  tool: 'strike',
  presetName: 'square',
  distortion: 0,
  basePolygon: null,
  polygon: null,
  area: 0,
  problem: null, // { grid, csr, polygon, model, k, N, version }
  version: 0,
  solution: null, // { id, lambdas, residuals, vectors, grid, polygon, model, steps, ms, dims, version, via }
  autoToken: 0,
  autoPending: false,
  explicitPending: 0,
  lastStrike: null, // { x, y, modeAmps, taus, frame }
  animFrames: 0,
  strikeFrame: null,
  drawPath: null,
  hover: null,
  cursor: null, // キーボードカーソル [x,y]
  message: null,
}
let solutionCounter = 0
let dirty = { frame: true, panel: true, list: true }
/** 比較モード：歪みを変えて解き直すたびに同じ点を自動で叩く。 */
const replay = { on: false, pending: false, timer: 0, lastAt: -1e9 }
/** 歪みスライダーの入力は rAF ごとに最後の値だけ反映する。 */
let pendingDistortion = null
const modeCache = new Map()

function statusOf() {
  if (S.error && !S.solution) return 'error'
  if (S.autoPending || S.explicitPending > 0) return 'solving'
  if (S.solution) return 'ready'
  return S.error ? 'error' : 'idle'
}

function invalidate(what = {}) {
  dirty.frame = true
  if (what.panel !== false) dirty.panel = true
  if (what.list) dirty.list = true
}

// ---------------------------------------------------------------- 問題の構築と解析
/**
 * 格子と行列は形と N だけで決まるので、モデル・モード数だけを変えたときは組み直さずに使い回す
 * （同じ csr を Worker にも同じ key で送り、帯 Cholesky の分解も使い回せるようにする）。
 */
let gridCache = { polygon: null, N: 0, grid: null, csr: null, key: 0 }
let csrKeyCounter = 0
function makeProblem(polygon, N, model, k, base = S.basePolygon, distortion = S.distortion) {
  if (!(gridCache.polygon === polygon && gridCache.N === N && gridCache.grid)) {
    const { grid, csr } = buildProblem(polygon, N)
    gridCache = { polygon, N, grid, csr, key: ++csrKeyCounter }
  }
  const { grid, csr, key } = gridCache
  return { grid, csr, csrKey: key, polygon, model, k, N, base, distortion, version: ++S.version }
}

/** 主スレッドでの同期解析用：行列ごとの帯 Cholesky 分解の入れ物。 */
const cholCache = new WeakMap()
function cacheFor(csr) {
  let c = cholCache.get(csr)
  if (!c) { c = {}; cholCache.set(csr, c) }
  return c
}

/** 歪みの履歴（d ごとの倍音比と整数倍音からのずれ。history.js） */
const devHistory = createDeviationHistory()

function solveOpts(problem) {
  return { k: problem.k, plate: problem.model === 'plate', seed: S.seed, block: 4, maxDim: 240, tol: 1e-10 }
}

function freqsOf(sol) {
  if (!sol) return []
  const c = (sol.model === 'plate' ? C_PLATE : C_MEMBRANE) * S.pitch
  return sol.lambdas.map((l) => c * Math.sqrt(l))
}

function applySolution(res, problem, via) {
  const n = res.n
  const k = res.lambdas.length
  const vectors = []
  for (let t = 0; t < k; t++) vectors.push(res.vectors.subarray(t * n, (t + 1) * n))
  S.solution = {
    id: ++solutionCounter,
    lambdas: Array.from(res.lambdas),
    residuals: Array.from(res.residuals),
    vectors,
    grid: problem.grid,
    polygon: problem.polygon,
    model: problem.model,
    steps: res.steps,
    ms: res.ms,
    dims: res.dims,
    converged: res.converged,
    version: problem.version,
    via,
  }
  modeCache.clear()
  try { devHistory.record(problem, S.solution.lambdas) } catch (e) { /* 表示用の履歴なので失敗しても続ける */ }
  if (S.selectedMode > k - 1) S.selectedMode = Math.max(0, k - 1)
  S.error = null
  refreshLastStrike()
  dirty.probe = true
  invalidate({ list: true })
  if (replay.pending) { replay.pending = false; scheduleReplay() }
}

function summary() {
  const sol = S.solution
  return {
    eigenvalues: sol.lambdas.slice(),
    frequencies: freqsOf(sol),
    residuals: sol.residuals.slice(),
    steps: sol.steps,
    ms: sol.ms,
  }
}

function solveSync() {
  const problem = S.problem
  const res = solveEigen(problem.csr, solveOpts(problem), cacheFor(problem.csr))
  // 同じ問題に対する自動解析は不要になる（Worker で走っていれば止める）
  S.autoToken++
  S.autoPending = false
  hookStale = false
  client.cancelReplaceable()
  applySolution(res, problem, 'sync')
  markReady()
  return summary()
}

/**
 * testHooks の setModel・setResolution・setModeCount のあと、まだ解が届いていなければ true。
 * getState などの読み出しの前に settleHooks() が同期で解き直すので、フックから見た状態は
 * N・モデル・k と固有値が常にそろう（UI の操作は Worker のまま、そのあいだ status は 'solving'）。
 */
let hookStale = false
function markHookChange() {
  if (S.problem && (!S.solution || S.solution.version !== S.problem.version)) hookStale = true
}
function settleHooks() {
  if (!hookStale) return
  hookStale = false
  if (!S.problem || (S.solution && S.solution.version === S.problem.version && !S.autoPending)) return
  try { solveSync() } catch (e) {
    S.autoToken++
    S.autoPending = false
    S.error = String((e && e.message) || e)
  }
}

function scheduleSolve() {
  const problem = S.problem
  const token = ++S.autoToken
  S.autoPending = true
  invalidate()
  client.submit(problem.csr, solveOpts(problem), { replaceable: true, key: problem.csrKey }).then((res) => {
    if (res && res.superseded) return
    if (token !== S.autoToken) return
    S.autoPending = false
    if (problem.version === S.problem.version) applySolution(res, problem, client.mode)
    markReady()
    invalidate()
  }, (err) => {
    if (token !== S.autoToken) return
    S.autoPending = false
    // Worker で失敗したら同期で解き直す
    try { solveSync() } catch (e) { S.error = String((e && e.message) || e) }
    markReady()
    invalidate()
  })
}

function requestSolve() {
  const problem = S.problem
  S.explicitPending++
  // この解析が今の問題の解を届けるので、読み出しの前に同期で解き直す必要はない
  hookStale = false
  invalidate()
  return client.submit(problem.csr, solveOpts(problem), { key: problem.csrKey }).then((res) => {
    S.explicitPending--
    if (problem.version === S.problem.version) applySolution(res, problem, client.mode)
    markReady()
    invalidate()
    const freqC = (problem.model === 'plate' ? C_PLATE : C_MEMBRANE) * S.pitch
    return {
      eigenvalues: Array.from(res.lambdas),
      frequencies: Array.from(res.lambdas, (l) => freqC * Math.sqrt(l)),
      residuals: Array.from(res.residuals),
      steps: res.steps,
      ms: res.ms,
    }
  }, (err) => {
    S.explicitPending--
    invalidate()
    throw err
  })
}

let readyResolve
const readyPromise = new Promise((r) => { readyResolve = r })
function markReady() {
  if (S.ready || !S.solution) return
  S.ready = true
  app.ready = true
  readyResolve()
}

/** 形・格子・モデル・モード数を変えたあと問題を組み直す。sync=true なら同期で解く。 */
function rebuild({ sync = false } = {}) {
  S.problem = makeProblem(S.polygon, S.N, S.model, S.modeCount)
  S.area = polygonArea(S.polygon)
  invalidate()
  if (sync) return solveSync()
  scheduleSolve()
  return null
}

/** 多角形を試しに適用する。内部節点が少なすぎる・解けない場合は元に戻して error を返す。 */
function tryApplyPolygon(polygon, { sync, preset = null, distortion = 0 }) {
  const prev = { basePolygon: S.basePolygon, polygon: S.polygon, presetName: S.presetName, distortion: S.distortion, problem: S.problem, area: S.area }
  const finalPolygon = distortion > 0 ? distort(polygon, distortion) : polygon
  let problem
  try {
    problem = makeProblem(finalPolygon, S.N, S.model, S.modeCount, polygon, distortion)
  } catch (e) {
    return { ok: false, error: 'degenerate' }
  }
  if (problem.grid.n < MIN_INTERIOR) return { ok: false, error: 'too_small' }
  S.basePolygon = polygon
  S.polygon = finalPolygon
  S.presetName = preset
  S.distortion = distortion
  S.problem = problem
  S.area = polygonArea(S.polygon)
  if (sync) {
    try { solveSync() } catch (e) {
      Object.assign(S, prev)
      return { ok: false, error: 'degenerate' }
    }
  } else scheduleSolve()
  invalidate({ list: true })
  return { ok: true, interior: problem.grid.n, vertexCount: S.polygon.length, area: S.area }
}

// ---------------------------------------------------------------- モード形状
function modeValues(k) {
  const sol = S.solution
  if (!sol || k < 0 || k >= sol.vectors.length) return null
  const key = sol.id + ':' + k
  if (modeCache.has(key)) return modeCache.get(key)
  const { index, N } = sol.grid
  const M = N + 1
  const out = new Float64Array(M * M)
  const v = sol.vectors[k]
  for (let s = 0; s < M * M; s++) out[s] = index[s] >= 0 ? v[index[s]] : NaN
  modeCache.set(key, out)
  return out
}

function nodalSegments(k) {
  const vals = modeValues(k)
  if (!vals) return []
  const key = 'nodal:' + S.solution.id + ':' + k
  if (modeCache.has(key)) return modeCache.get(key)
  // 輪郭をまたぐセルにも線を延ばし、輪郭で切り取る（節線が縁まで届く）
  const segs = marchingZero(vals, S.solution.grid.N, S.solution.polygon)
  modeCache.set(key, segs)
  return segs
}

// ---------------------------------------------------------------- 打撃と合成
/** 多角形の内側（偶奇規則）。解析対象かどうかは問わない。 */
function insidePolygon(x, y) {
  const sol = S.solution
  const poly = sol ? sol.polygon : S.polygon
  if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return false
  return !!poly && pointInPolygon(x, y, poly)
}

/**
 * 叩ける点か：多角形の内側で、しかも双線形補間に使う節点のどれかが未知数（解析した領域）であること。
 * 星の先端の細い所・捨てた連結成分・自己交差でできた小さな領域は、内側でも「形の外」と同じに扱う。
 */
function insideShape(x, y) {
  if (!insidePolygon(x, y)) return false
  const sol = S.solution
  if (!sol) return true
  return cellSupport(sol.grid.index, sol.grid.N, x, y) > 0
}

/**
 * 打点 (x,y) でのモードの応答（合成はしない）：φ_k(p)、その形の中での相対値 φ_k(p)/max|φ_k|、
 * ハンマー（f_h = f_1·factor）を通した振幅 a_k = φ_k(p)·exp(−(f_k/f_h)²)、減衰時間 τ_k。
 * 何も鳴らない点（max|a_k| が 0・非有限）は null。
 */
function strikeModel(x, y) {
  const sol = S.solution
  if (!sol || !Number.isFinite(x) || !Number.isFinite(y) || !insideShape(x, y)) return null
  const { index, N } = sol.grid
  const freqs = freqsOf(sol)
  const phis = sol.vectors.map((v) => sampleMode(v, index, N, x, y))
  const phiRel = phis.map((p, k) => { const m = modeMaxAbs(k); return m > 0 ? p / m : 0 })
  const fh = hammerFrequency(freqs[0], S.hammer)
  const amps = modeAmplitudes(phis, freqs, fh)
  let amax = 0
  for (const a of amps) {
    if (!Number.isFinite(a)) return null
    if (Math.abs(a) > amax) amax = Math.abs(a)
  }
  if (!(amax > 0)) return null
  const taus = decayTimes(freqs, S.material)
  return { x, y, phis, phiRel, amps, taus, freqs, fh }
}

function computeStrike(x, y, opts = {}) {
  x = Number(x); y = Number(y)
  const m = strikeModel(x, y)
  if (!m) return null
  const dur = opts.duration == null ? 1.5 : Number(opts.duration)
  const duration = Number.isFinite(dur) ? Math.max(0.01, Math.min(10, dur)) : 1.5
  const syn = synthesize({ amps: m.amps, freqs: m.freqs, taus: m.taus, sampleRate: SYNTH_RATE, duration })
  if (!syn) return null
  const velocity = opts.velocity == null ? 1 : clampVelocity(opts.velocity)
  return { ...m, syn, velocity, centroid: spectralCentroid(m.amps, m.freqs) }
}

/** lastStrike に入れる記録（表示・アニメーション用）。 */
function strikeRecord(m, frame) {
  return { x: m.x, y: m.y, modeAmps: m.amps.slice(), phiRel: m.phiRel.slice(), taus: m.taus.slice(), freqs: m.freqs.slice(), material: S.material, frame, solId: S.solution.id, u0: null }
}

function strikeSummary(r) {
  return {
    sampleRate: r.syn.sampleRate,
    length: r.syn.length,
    peak: r.syn.peak,
    rms: r.syn.rms,
    modeAmps: r.amps.slice(),
    envelope: r.syn.envelope.slice(),
    centroid: r.centroid,
  }
}

function renderStrike(x, y, opts) {
  const r = computeStrike(x, y, opts || {})
  return r ? strikeSummary(r) : null
}

function strike(x, y, opts) {
  const r = computeStrike(x, y, opts || {})
  if (!r) return null
  audio.play(r.syn.samples, r.syn.sampleRate, velocityGain(r.velocity))
  S.lastStrike = strikeRecord(r, S.animFrames)
  S.strikeFrame = S.animFrames
  invalidate({ list: false })
  dirty.probe = true
  return strikeSummary(r)
}

/**
 * 解き直したあと、前回の打点を新しいモードで取り直す（モード数が同じでも古い振幅は使わない）。
 * 打点が新しい形の外になったら打撃の記録と波紋を消す。
 */
function refreshLastStrike() {
  const ls = S.lastStrike
  if (!ls || !S.solution || ls.solId === S.solution.id) return
  const m = strikeModel(ls.x, ls.y)
  if (!m) {
    S.lastStrike = null
    S.strikeFrame = null
    return
  }
  // 時刻（波紋・振動の経過）は保ったまま、振幅・減衰・周波数を新しい解のものにする
  const rec = strikeRecord(m, ls.frame)
  rec.material = ls.material
  S.lastStrike = rec
}

function rippleAlpha() {
  if (S.strikeFrame == null) return 0
  const age = S.animFrames - S.strikeFrame
  return age >= RIPPLE_FRAMES ? 0 : 1 - age / RIPPLE_FRAMES
}

function stepFrame() {
  S.animFrames++
  if (S.strikeFrame != null && S.animFrames - S.strikeFrame <= RIPPLE_FRAMES + 1) dirty.frame = true
}

// ---------------------------------------------------------------- 設定の dispatch
function dispatch(action) {
  switch (action.type) {
    case 'preset': {
      const name = action.name
      if (!PRESET_NAMES.includes(name)) return { ok: false, error: 'degenerate' }
      const d = clamp(Number(action.d) || 0, 0, 1)
      replay.pending = false
      return tryApplyPolygon(presetPolygon(name), { sync: !!action.sync, preset: name, distortion: d })
    }
    case 'distortion': {
      const d = clamp(Number(action.d) || 0, 0, 1)
      if (!S.basePolygon) return null
      if (d === S.distortion && S.solution && S.problem && S.solution.version === S.problem.version) return null
      const r = tryApplyPolygon(S.basePolygon, { sync: false, preset: S.presetName, distortion: d })
      if (!r.ok) showMessage('この歪みでは形が小さすぎます')
      else if (replay.on) replay.pending = true
      return r
    }
    case 'model': {
      if (action.model !== 'membrane' && action.model !== 'plate') return null
      if (S.model === action.model && S.solution && S.solution.model === action.model && !S.autoPending) return null
      S.model = action.model
      return rebuild()
    }
    case 'resolution': {
      // 範囲外は端に寄せる（0 や負の数も 32 へ）。数でないものは無視する
      const rawN = Number(action.N)
      if (!Number.isFinite(rawN)) return null
      const N = clamp(Math.round(rawN), 32, 80)
      if (N === S.N && upToDate()) return null
      S.N = N
      return rebuild()
    }
    case 'modeCount': {
      const rawK = Number(action.k)
      if (!Number.isFinite(rawK)) return null
      const k = clamp(Math.round(rawK), 1, 32)
      if (k === S.modeCount && upToDate()) return null
      S.modeCount = k
      // 選択は新しいモード数の範囲へ（解が届く前から modeCount−1 まで選べる）
      if (S.selectedMode > k - 1) S.selectedMode = k - 1
      return rebuild()
    }
    case 'material':
      if (MATERIALS[action.material]) { S.material = action.material; invalidate() }
      return null
    case 'hammer':
      if (HAMMERS[action.hammer]) { S.hammer = action.hammer; invalidate() }
      return null
    case 'pitch': {
      const r = Number(action.r)
      if (Number.isFinite(r) && r > 0) { S.pitch = clamp(r, 1 / 64, 64); invalidate({ list: true }) }
      return null
    }
    case 'select': {
      const count = modeCountAvailable()
      const k = clamp(Math.round(Number(action.k) || 0), 0, Math.max(0, count - 1))
      if (k !== S.selectedMode) { S.selectedMode = k; invalidate() }
      return null
    }
    case 'tool':
      S.tool = action.tool === 'draw' ? 'draw' : 'strike'
      if (S.tool === 'strike' && input.keyDrawing) input.cancelDraw()
      invalidate()
      return null
    default:
      return null
  }
}

function clamp(v, a, b) { return v < a ? a : v > b ? b : v }

/** 今の形・格子・モデル・モード数の解がそろっていて、解析待ちが無い。 */
function upToDate() {
  return !!(S.problem && S.solution && S.solution.version === S.problem.version && !S.autoPending && S.explicitPending === 0)
}

/**
 * 選べるモードの数：要求したモード数 modeCount で決める（解が届く前でも modeCount−1 まで選べる）。
 * まだ解の無いモードは、描画側が「解析中」の空表示にする。
 * 例外は、今の問題の解がそろっていて、内部節点が少なくて modeCount 個も無い場合だけ（その解のモード数）。
 */
function modeCountAvailable() {
  const sol = S.solution
  if (sol && S.problem && sol.version === S.problem.version && sol.vectors.length < S.modeCount) return Math.max(1, sol.vectors.length)
  return Math.max(1, S.modeCount)
}

/** 選択中のモードの解がまだ届いていない（モード数を増やした直後など）。 */
function selectedPending() {
  return !S.solution || S.selectedMode >= S.solution.vectors.length
}

/** 比較モードの自動打撃（続けて解き直されても 140ms に1回まで。最後の形は必ず鳴らす）。 */
function scheduleReplay() {
  clearTimeout(replay.timer)
  const wait = Math.max(0, 140 - (performance.now() - replay.lastAt))
  replay.timer = setTimeout(() => {
    replay.lastAt = performance.now()
    const p = S.lastStrike ? [S.lastStrike.x, S.lastStrike.y] : keyboardStrikePoint()
    if (p && insideShape(p[0], p[1])) strike(p[0], p[1])
  }, wait)
}

// ---------------------------------------------------------------- DOM
const $ = (id) => document.getElementById(id)
const canvas = $('view')
const view = createView(canvas)
const audio = createAudio(() => invalidate())
const client = createSolverClient()
let simulating = false

const ERROR_TEXT = {
  open: '経路が閉じていません。始点の近くまで戻って離してください',
  degenerate: '形になっていません（点が少なすぎる・一直線）',
  too_small: '形が小さすぎます',
  parse: 'JSON として読めません',
  format: '形式が違います（version:1 と polygon が必要）',
}
let messageTimer = 0
function showMessage(text, kind = 'error') {
  const el = $('message')
  el.textContent = text
  el.className = 'toast show' + (kind === 'info' ? ' info' : '')
  clearTimeout(messageTimer)
  messageTimer = setTimeout(() => { el.className = 'toast' + (kind === 'info' ? ' info' : '') }, 2600)
}

const input = createInput({
  canvas,
  view,
  handlers: {
    getTool: () => S.tool,
    isInside: (x, y) => !!S.solution && insideShape(x, y),
    onGesture: () => audio.resume(),
    onStrike: (x, y) => { strike(x, y) },
    onHover: (pt) => { S.hover = pt; dirty.probe = true },
    onDrawProgress: (path) => { S.drawPath = path ? path.slice() : null; dirty.frame = true },
    onDrawEnd: (res) => {
      if (!res.ok) {
        showMessage(ERROR_TEXT[res.error] || '形を読み込めません')
        return { ok: false, error: res.error }
      }
      const r = tryApplyPolygon(res.polygon, { sync: simulating, preset: null, distortion: 0 })
      if (!r.ok) { showMessage(ERROR_TEXT[r.error] || '形を読み込めません'); return r }
      if (!simulating && S.tool === 'draw') dispatch({ type: 'tool', tool: 'strike' })
      return r
    },
    onPointer: () => { if (S.cursor) { S.cursor = null; dirty.frame = true; dirty.probe = true } },
    onKey: (key, e) => {
      const count = modeCountAvailable()
      const arrow = ARROWS[key]
      if (arrow && e && e.shiftKey) { moveCursor(arrow[0], arrow[1]); return true }
      switch (key) {
        case 'ArrowRight': case 'ArrowDown':
          dispatch({ type: 'select', k: Math.min(count - 1, S.selectedMode + 1) }); return true
        case 'ArrowLeft': case 'ArrowUp':
          dispatch({ type: 'select', k: Math.max(0, S.selectedMode - 1) }); return true
        case 'Home': dispatch({ type: 'select', k: 0 }); return true
        case 'End': dispatch({ type: 'select', k: count - 1 }); return true
        case 'Backspace':
          if (S.tool === 'draw' && input.keyDrawing) input.keyUndo()
          return true
        case 'p': case 'P':
          dispatch({ type: 'model', model: S.model === 'membrane' ? 'plate' : 'membrane' }); return true
        case 'd': case 'D':
          dispatch({ type: 'tool', tool: S.tool === 'draw' ? 'strike' : 'draw' }); return true
        case 'm': case 'M': {
          const ks = Object.keys(MATERIALS)
          dispatch({ type: 'material', material: ks[(ks.indexOf(S.material) + 1) % ks.length] }); return true
        }
        case 'h': case 'H':
          dispatch({ type: 'hammer', hammer: S.hammer === 'soft' ? 'hard' : 'soft' }); return true
        case 'c': case 'C': toggleReplay(); return true
        case '[': dispatch({ type: 'distortion', d: S.distortion - 0.05 }); return true
        case ']': dispatch({ type: 'distortion', d: S.distortion + 0.05 }); return true
        case ' ': case 'Enter': {
          if (S.tool === 'draw') {
            // キーボード描画：Space で頂点を置き、Enter で閉じる
            if (key === 'Enter') {
              if (input.keyDrawing) input.keyClose()
              else showMessage('Shift+矢印でカーソルを動かし、Space で頂点を置いてください', 'info')
              return true
            }
            if (!S.cursor) S.cursor = initialCursor()
            const n = input.keyVertex(S.cursor)
            if (n === 1) showMessage('頂点を置きました。Shift+矢印→Space で続け、Enter で閉じます', 'info')
            return true
          }
          if (S.cursor) {
            if (!strike(S.cursor[0], S.cursor[1])) {
              showMessage(insidePolygon(S.cursor[0], S.cursor[1]) ? 'ここは格子点が無い細い所（解析対象外）なので鳴りません' : 'カーソルが形の外です')
            }
            return true
          }
          const p = keyboardStrikePoint()
          if (p) strike(p[0], p[1])
          return true
        }
        case 'Escape':
          input.cancelDraw()
          if (S.cursor) { S.cursor = null; dirty.probe = true }
          dispatch({ type: 'tool', tool: 'strike' })
          return true
        default:
          if (key >= '1' && key <= '5') { dispatch({ type: 'preset', name: PRESET_NAMES[Number(key) - 1], d: S.distortion }); return true }
          return false
      }
    },
  },
})

const ARROWS = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }
const CURSOR_STEP = 0.02

/** キーボードカーソルの初期位置：叩くなら叩ける点、描くなら定義域の中心。 */
function initialCursor() {
  if (S.tool !== 'draw') { const p = keyboardStrikePoint(); if (p) return [p[0], p[1]] }
  return [0.5, 0.5]
}

/** Shift+矢印でキーボードカーソルを動かす（[0.02,0.98] に制限）。 */
function moveCursor(dx, dy) {
  if (!S.cursor) S.cursor = initialCursor()
  else S.cursor = [clamp(S.cursor[0] + dx * CURSOR_STEP, 0.02, 0.98), clamp(S.cursor[1] + dy * CURSOR_STEP, 0.02, 0.98)]
  dirty.frame = true
  dirty.probe = true
}

/** キーボードで叩く位置：前回の打点、無ければ重心付近の内側の点。 */
function keyboardStrikePoint() {
  if (S.lastStrike && insideShape(S.lastStrike.x, S.lastStrike.y)) return [S.lastStrike.x, S.lastStrike.y]
  const poly = S.solution ? S.solution.polygon : S.polygon
  if (!poly) return null
  const c = centroid(poly)
  // 対称な形の中心は多くのモードの節になるので少しずらす
  const cand = [[c[0] - 0.07, c[1] + 0.05], c, [c[0] + 0.03, c[1] - 0.04]]
  for (const p of cand) if (insideShape(p[0], p[1])) return p
  const { grid } = S.solution
  if (grid && grid.n) { const s = grid.nodes[grid.n >> 1]; const M = grid.N + 1; return [(s % M) / grid.N, Math.floor(s / M) / grid.N] }
  return null
}

// ボタン類
for (const b of document.querySelectorAll('[data-preset]')) {
  b.addEventListener('click', () => { audio.resume(); dispatch({ type: 'preset', name: b.dataset.preset, d: S.distortion }) })
}
for (const b of document.querySelectorAll('[data-model]')) b.addEventListener('click', () => dispatch({ type: 'model', model: b.dataset.model }))
for (const b of document.querySelectorAll('[data-material]')) b.addEventListener('click', () => dispatch({ type: 'material', material: b.dataset.material }))
for (const b of document.querySelectorAll('[data-hammer]')) b.addEventListener('click', () => dispatch({ type: 'hammer', hammer: b.dataset.hammer }))
$('tool-draw').addEventListener('click', () => dispatch({ type: 'tool', tool: S.tool === 'draw' ? 'strike' : 'draw' }))
$('distortion').addEventListener('input', (e) => {
  pendingDistortion = Number(e.target.value)
  $('distortion-out').textContent = pendingDistortion.toFixed(2)
})
function toggleReplay() {
  replay.on = !replay.on
  replay.pending = false
  if (replay.on) showMessage('比較：歪みを変えるたびに同じ点を叩きます', 'info')
  invalidate()
}
$('replay').addEventListener('click', () => { audio.resume(); toggleReplay() })
$('pitch').addEventListener('input', (e) => dispatch({ type: 'pitch', r: Math.pow(2, Number(e.target.value)) }))
$('resolution').addEventListener('input', (e) => { $('resolution-out').textContent = e.target.value })
$('resolution').addEventListener('change', (e) => dispatch({ type: 'resolution', N: Number(e.target.value) }))
$('modecount').addEventListener('input', (e) => { $('modecount-out').textContent = e.target.value })
$('modecount').addEventListener('change', (e) => dispatch({ type: 'modeCount', k: Number(e.target.value) }))

// モード一覧（modelist.js：行・小図・ホバーの拡大プレビュー）
const modeList = createModeList({
  listEl: $('mode-list'),
  peekEl: $('mode-peek'),
  onSelect: (k) => dispatch({ type: 'select', k }),
  modeValues: (k) => modeValues(k),
  isAlias: (f) => f >= nyquistLimit(SYNTH_RATE),
})
function buildList() {
  modeList.build(S.solution, freqsOf(S.solution), S.selectedMode)
}

/** 最後の打撃での各モードの振幅（最大モード比）：ghost＝打撃直後、live＝いまの減衰後、nodal＝節線上。 */
function strikeLevels() {
  const sol = S.solution
  const k = sol ? sol.vectors.length : 0
  const ghost = new Array(k).fill(0), live = new Array(k).fill(0), nodal = new Array(k).fill(false)
  const ls = S.lastStrike
  if (!ls || !sol || ls.solId !== sol.id) return { ghost, live, nodal, any: false }
  let mx = 0
  for (const a of ls.modeAmps) mx = Math.max(mx, Math.abs(a))
  const age = (S.animFrames - ls.frame) * FRAME
  let any = false
  for (let q = 0; q < k && q < ls.modeAmps.length; q++) {
    const g = mx > 0 ? Math.abs(ls.modeAmps[q]) / mx : 0
    ghost[q] = g
    live[q] = g * Math.exp(-age / ls.taus[q])
    nodal[q] = Math.abs(ls.phiRel[q]) < NODAL_REL
    if (live[q] > 0.004) any = true
  }
  return { ghost, live, nodal, any }
}

function updateBars() {
  const lv = strikeLevels()
  modeList.update(lv, S.selectedMode)
  drawSpectrumStrip(lv)
  return lv.any
}

const specCanvas = $('spectrum')
let specHit = null
/** 倍音比のスペクトル図を描く。打撃後は振幅で重み付けした「整数倍音からのずれ」も出す。 */
function drawSpectrumStrip(lv) {
  const sol = S.solution
  if (!sol || !specCanvas) return
  const f = freqsOf(sol)
  if (!f.length || !(f[0] > 0)) return
  const ratios = f.map((v) => v / f[0])
  const struck = !!(S.lastStrike && S.lastStrike.solId === sol.id)
  let num = 0, den = 0
  for (let k = 1; k < ratios.length; k++) {
    const w = struck ? (lv.ghost[k] || 0) ** 2 : 1
    num += w * Math.abs(ratios[k] - Math.round(ratios[k])); den += w
  }
  const dev = den > 0 ? num / den : 0
  const inharm = (struck ? '鳴った成分の' : '') + `整数倍音からのずれ ${dev.toFixed(3)}`
  const inharmColor = dev < 0.04 ? '#ffd98a' : dev > 0.15 ? '#ff9d6b' : '#8d8a80'
  const lim = nyquistLimit(SYNTH_RATE)
  const dropped = f.map((v) => v >= lim)
  const many = devHistory.size >= 2
  try {
    specHit = drawSpectrum(specCanvas, {
      ratios, ghost: lv.ghost, live: lv.live, nodal: lv.nodal, dropped, selected: S.selectedMode, inharm, inharmColor,
      history: many ? devHistory.deviations() : null, trails: many ? devHistory.trails() : null, historyAt: devHistory.at,
    })
  } catch (e) { specHit = null }
}
if (specCanvas) {
  specCanvas.addEventListener('pointerdown', (e) => {
    if (!specHit) return
    const r = specCanvas.getBoundingClientRect()
    const k = specHit.hit(e.clientX - r.left)
    if (k >= 0) dispatch({ type: 'select', k })
  })
}

function setActive(sel, attr, value) {
  for (const b of document.querySelectorAll(sel)) b.classList.toggle('active', b.dataset[attr] === value)
}

function updatePanel() {
  setActive('[data-preset]', 'preset', S.presetName)
  setActive('[data-model]', 'model', S.model)
  setActive('[data-material]', 'material', S.material)
  setActive('[data-hammer]', 'hammer', S.hammer)
  $('tool-draw').classList.toggle('active', S.tool === 'draw')
  $('replay').classList.toggle('active', replay.on)
  $('replay').setAttribute('aria-pressed', replay.on ? 'true' : 'false')
  canvas.classList.toggle('draw-tool', S.tool === 'draw')
  const dEl = $('distortion')
  if (document.activeElement !== dEl) dEl.value = String(S.distortion)
  $('distortion-out').textContent = S.distortion.toFixed(2)
  const pEl = $('pitch')
  if (document.activeElement !== pEl) pEl.value = String(Math.log2(S.pitch))
  $('pitch-out').textContent = '×' + S.pitch.toFixed(2)
  const rEl = $('resolution')
  if (document.activeElement !== rEl) { rEl.value = String(S.N); $('resolution-out').textContent = String(S.N) }
  const kEl = $('modecount')
  if (document.activeElement !== kEl) { kEl.value = String(S.modeCount); $('modecount-out').textContent = String(S.modeCount) }

  const sol = S.solution
  const status = statusOf()
  const f = freqsOf(sol)
  if (sol && f.length) {
    const k = S.selectedMode
    if (k < f.length) {
      $('hud-mode').textContent = `モード ${k + 1} / ${f.length}　${f[k].toFixed(1)} Hz`
      $('hud-sub').textContent = `f/f₁ = ${(f[k] / f[0]).toFixed(3)}　λ = ${sol.lambdas[k].toPrecision(6)}　${sol.model === 'plate' ? '板（単純支持）' : '膜（縁固定）'}`
    } else {
      // モード数を増やした直後など、選んだモードの解がまだ無い
      $('hud-mode').textContent = `モード ${k + 1} / ${S.modeCount}　解析中…`
      $('hud-sub').textContent = `${S.modeCount} モードで解き直しています。届きしだい表示します`
    }
  }
  const audioState = audio.state()
  $('hud-right').textContent = `${S.problem ? S.problem.grid.n : 0} 節点 · N=${S.N}` + (audioState === 'unavailable' ? ' · 音声なし' : audioState === 'suspended' ? ' · クリックで音声開始' : '')
  const line = $('status-line')
  if (status === 'solving') { line.textContent = '解析中…'; line.className = '' }
  else if (status === 'error') { line.textContent = 'エラー: ' + S.error; line.className = 'err' }
  else if (sol) {
    const rmax = Math.max(...sol.residuals)
    line.className = ''
    line.textContent = `解析 ${sol.ms.toFixed(1)} ms · ${sol.dims} 次元 · ${sol.steps} ステップ · 残差 ${rmax.toExponential(1)} · ${sol.via === 'worker' ? 'Worker' : '同期'}`
  }
}

/** モード k の固有ベクトルの絶対値最大（打点での相対振幅の基準）。 */
function modeMaxAbs(k) {
  const sol = S.solution
  const key = 'maxabs:' + sol.id + ':' + k
  if (modeCache.has(key)) return modeCache.get(key)
  let m = 0
  const v = sol.vectors[k]
  for (let t = 0; t < v.length; t++) { const a = Math.abs(v[t]); if (a > m) m = a }
  modeCache.set(key, m)
  return m
}

/**
 * 選択中のモードが「そこを叩いたらどれだけ鳴るか」を HUD に出す。
 * カーソルが形の内側にあればその点の φ_k / max|φ_k|、なければ最後の打撃でのこのモードの振幅（最大モード比）。
 * 節線のごく近くでは「節線上」と表示し、その成分が音から消えることを示す。
 */
function updateProbe() {
  const el = $('hud-probe')
  const sol = S.solution
  if (!sol || !sol.vectors.length) { el.textContent = ''; return }
  if (selectedPending()) {
    el.textContent = `モード ${S.selectedMode + 1} は解析中です`
    el.style.color = 'var(--dim)'
    return
  }
  const k = S.selectedMode
  const pt = S.hover || S.cursor
  const hv = pt && S.tool === 'strike' && insideShape(pt[0], pt[1]) ? pt : null
  // 節線上かどうかは「形の中での相対変位 φ_k(p)/max|φ_k|」で決める（ハンマーの減衰とは独立）。
  // 音量（最後の打撃での最大モード比）が小さいだけなら「ハンマーで減衰」と区別して表示する。
  let label, rel, tag = ''
  const ls = S.lastStrike
  if (hv) {
    const m = modeMaxAbs(k)
    const phi = sampleMode(sol.vectors[k], sol.grid.index, sol.grid.N, hv[0], hv[1])
    rel = m > 0 ? phi / m : 0
    if (Math.abs(rel) < NODAL_REL) tag = '<span class="tag">節線上・この成分は鳴らない</span>'
    label = `ここを叩くと モード ${k + 1}`
  } else if (ls && ls.solId === sol.id && k < ls.phiRel.length) {
    rel = ls.phiRel[k]
    let mx = 0
    for (const a of ls.modeAmps) mx = Math.max(mx, Math.abs(a))
    const loud = mx > 0 ? Math.abs(ls.modeAmps[k]) / mx : 0
    if (Math.abs(rel) < NODAL_REL) tag = '<span class="tag">節線上・この成分は鳴らない</span>'
    else if (loud < 0.02) tag = `<span class="tag soft">ハンマーで減衰（音量 ${(loud * 100).toFixed(loud < 0.001 ? 2 : 1)}%）</span>`
    else tag = `<span class="vol">音量 ${(loud * 100).toFixed(0)}%</span>`
    label = `打点で モード ${k + 1}`
  } else {
    el.textContent = '形の内側をクリックすると鳴ります'
    el.style.color = 'var(--dim)'
    return
  }
  el.style.color = ''
  const pct = Math.abs(rel) * 100
  const w = Math.min(100, pct).toFixed(1)
  const sign = rel > 0 ? '+' : rel < 0 ? '−' : ''
  el.innerHTML = `${label}<span class="meter" title="打点の変位 φ(p)/max|φ|"><i style="width:${w}%"></i></span>φ ${sign}${pct.toFixed(pct < 10 ? 1 : 0)}%` + tag
}

// ---------------------------------------------------------------- 打撃後の振動（スローモーション）
/** 最後の打撃の揺れ（motion.js）。時刻は animFrames（固定 dt）から取るので決定的。 */
function motionState() {
  if (S.strikeFrame == null) return null
  return computeMotionState(S.lastStrike, S.solution, S.animFrames, FRAME)
}

function motionField(ms) {
  return computeMotionField(ms, S.lastStrike, S.solution, S.animFrames)
}

// ---------------------------------------------------------------- 描画ループ
function scene() {
  const sol = S.solution
  const sel = S.selectedMode
  const sameGrid = sol && S.problem && sol.grid.N === S.problem.grid.N
  const alpha = rippleAlpha()
  const ms = sol ? motionState() : null
  return {
    motion: ms ? motionField(ms) : null,
    layerKey: `${sol ? sol.id : 0}:${sel}:${S.problem ? S.problem.version : 0}`,
    polygon: S.polygon,
    N: sol ? sol.grid.N : S.N,
    nodes: sameGrid ? S.problem.grid.nodes : null,
    dropped: sameGrid ? S.problem.grid.dropped : null,
    modeValues: sol ? modeValues(sel) : null,
    nodal: sol ? nodalSegments(sel) : null,
    strike: S.lastStrike ? { x: S.lastStrike.x, y: S.lastStrike.y, alpha, age: (S.animFrames - S.strikeFrame) * FRAME } : null,
    drawPath: S.drawPath,
    cursor: S.cursor ? { x: S.cursor[0], y: S.cursor[1], draw: S.tool === 'draw', inside: insideShape(S.cursor[0], S.cursor[1]) } : null,
    solving: statusOf() === 'solving',
    pendingLabel: sol && selectedPending() ? `モード ${sel + 1} を解析中…` : null,
    time: S.animFrames * FRAME,
  }
}

let lastT = null
let acc = 0
/** step(n) を一度でも呼ぶと true：アニメーションの時計は step だけで進む。 */
let externalClock = false
let barsActive = false
function loop(t) {
  if (lastT == null) lastT = t
  acc += Math.min(0.25, Math.max(0, (t - lastT) / 1000))
  lastT = t
  // 外部から step(n) で時計を進められたら、以後は実時間では進めない（アニメーション状態の決定性を保つ）
  if (externalClock) acc = 0
  while (acc >= FRAME) { acc -= FRAME; stepFrame() }
  // 歪みスライダーの入力はフレームごとに最後の値だけ組み立てる
  if (pendingDistortion != null) {
    const d = pendingDistortion
    pendingDistortion = null
    dispatch({ type: 'distortion', d })
  }
  const solving = statusOf() === 'solving'
  if (dirty.list) { buildList(); dirty.list = false; dirty.panel = true }
  if (dirty.panel) { updatePanel(); dirty.panel = false; dirty.probe = true }
  if (dirty.probe) { updateProbe(); dirty.probe = false }
  const dprNow = window.devicePixelRatio || 1
  if (specCanvas && specCanvas.clientWidth > 0 && specCanvas.width !== Math.round(specCanvas.clientWidth * dprNow)) dirty.frame = true
  if (barsActive || dirty.frame) barsActive = updateBars()
  if (S.solution && dprNow !== modeList.dpr) modeList.queueThumbs(S.selectedMode)
  if (modeList.pending) modeList.drawSome(dirty.frame ? 3 : 6)
  const moving = !!S.lastStrike && motionState() !== null
  if (dirty.frame || solving || moving || rippleAlpha() > 0 || S.drawPath) {
    dirty.frame = false
    try { view.draw(scene()) } catch (e) { /* 描画の失敗で状態を壊さない */ }
  }
  requestAnimationFrame(loop)
}

if (typeof ResizeObserver === 'function') {
  const ro = new ResizeObserver(() => { dirty.frame = true })
  ro.observe(canvas)
  if (specCanvas) ro.observe(specCanvas)
}
window.addEventListener('resize', () => { dirty.frame = true })

// ---------------------------------------------------------------- testHooks
function exportShape() {
  return JSON.stringify({ version: 1, polygon: S.polygon.map((p) => [p[0], p[1]]), model: S.model, N: S.N, material: S.material })
}

function importShape(s) {
  const r = importShapeInner(s)
  if (!r.ok) showMessage('形を読み込めません（' + (ERROR_TEXT[r.error] || r.error) + '）')
  return r
}

function importShapeInner(s) {
  let j
  try { j = typeof s === 'string' ? JSON.parse(s) : s } catch (e) { return { ok: false, error: 'parse' } }
  if (!j || j.version !== 1 || !Array.isArray(j.polygon)) return { ok: false, error: 'format' }
  const v = validatePolygon(j.polygon)
  if (!v.ok) return { ok: false, error: v.error }
  const prev = { N: S.N, model: S.model, material: S.material }
  if (Number.isFinite(j.N)) S.N = clamp(Math.round(j.N), 32, 80)
  if (j.model === 'membrane' || j.model === 'plate') S.model = j.model
  if (MATERIALS[j.material]) S.material = j.material
  const r = tryApplyPolygon(v.polygon, { sync: true, preset: null, distortion: 0 })
  if (!r.ok) { Object.assign(S, prev); return { ok: false, error: r.error } }
  noteOutside(v.clipped)
  return { ok: true }
}

/** 定義域 [0,1]² の外に頂点がある形を受け取ったら、そこは縁で固定されることを知らせる（形は変えない）。 */
function noteOutside(count) {
  if (count > 0) showMessage(`${count} 個の頂点が枠の外です。枠の外は縁で固定されたものとして解きます`, 'info')
}

function orthoError() {
  const sol = S.solution
  if (!sol) return 0
  const V = sol.vectors
  let worst = 0
  for (let a = 0; a < V.length; a++) {
    for (let b = a; b < V.length; b++) {
      let d = 0
      const x = V[a], y = V[b]
      for (let t = 0; t < x.length; t++) d += x[t] * y[t]
      const e = Math.abs(d - (a === b ? 1 : 0))
      if (e > worst) worst = e
    }
  }
  return worst
}

/** getState() の中身（settle 済みの状態を JSON 互換で）。 */
function snapshot() {
  const sol = S.solution
  return {
    status: statusOf(),
    error: S.error,
    model: S.model,
    N: S.N,
    h: 1 / S.N,
    interior: S.problem ? S.problem.grid.n : 0,
    area: S.area,
    modeCount: S.modeCount,
    eigenvalues: sol ? sol.lambdas.slice() : [],
    frequencies: freqsOf(sol),
    residualMax: sol ? Math.max(...sol.residuals) : null,
    selectedMode: S.selectedMode,
    lastStrike: S.lastStrike ? { x: S.lastStrike.x, y: S.lastStrike.y, modeAmps: S.lastStrike.modeAmps.slice() } : null,
    animTime: S.animFrames / 60,
    rippleAlpha: rippleAlpha(),
    audioState: audio.state(),
  }
}

/** getMode(k)：(N+1)² の行優先、外部は null。 */
function modeSnapshot(k) {
  const vals = modeValues(k)
  if (!vals) return { values: [], min: 0, max: 0 }
  let mn = Infinity, mx = -Infinity
  const values = new Array(vals.length)
  for (let s = 0; s < vals.length; s++) {
    const v = vals[s]
    if (v === v) { values[s] = v; if (v < mn) mn = v; if (v > mx) mx = v } else values[s] = null
  }
  return { values, min: mn, max: mx }
}

/** testHooks の setPolygon：検査 → 適用（成功したら同期で解き直す）。失敗は DOM のトーストにも出す。 */
function setPolygonHook(pts) {
  const v = validatePolygon(pts)
  if (!v.ok) { showMessage(ERROR_TEXT[v.error] || '形を読み込めません'); return { ok: false, error: v.error } }
  const r = tryApplyPolygon(v.polygon, { sync: true, preset: null, distortion: 0 })
  if (!r.ok) showMessage(ERROR_TEXT[r.error] || '形を読み込めません')
  else noteOutside(v.clipped)
  return r.ok ? r : { ok: false, error: r.error }
}

/** 固定 dt で n フレーム進める。以後アニメーションの時計は step だけで進む（決定性）。 */
function stepHook(n) {
  externalClock = true
  acc = 0
  const c = Math.max(0, Math.floor(Number(n) || 0))
  for (let i = 0; i < c; i++) stepFrame()
  dirty.frame = true
}

const app = createTestHooks({
  whenReady: () => readyPromise,
  seed: (n) => { S.seed = Number(n) | 0 },
  // setPreset は setPolygon・simulateDraw と同じく、成功したら同期で解き直す（UI のボタンは Worker）
  setPreset: (name, d) => dispatch({ type: 'preset', name, d, sync: true }),
  setPolygon: setPolygonHook,
  simulateDraw: (pts) => {
    simulating = true
    try { return input.simulateDraw(pts) } finally { simulating = false }
  },
  dispatch,
  markStale: markHookChange,
  settle: settleHooks,
  solve: solveSync,
  requestSolve,
  snapshot,
  matrixInfo: () => matrixInfo(S.problem.csr),
  mode: modeSnapshot,
  orthoError,
  nodalSegments,
  renderStrike,
  strike,
  step: stepHook,
  exportShape,
  importShape,
})
window.__app = app

// ---------------------------------------------------------------- 起動
S.basePolygon = presetPolygon('square')
S.polygon = S.basePolygon
S.presetName = 'square'
rebuild()
requestAnimationFrame(loop)
