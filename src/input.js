// input.js — ポインタ（叩く・描く）とキー操作。描いた経路はここで閉じて 128 点に再標本化・平滑化する。
import { resampleClosed, smoothClosed, validatePolygon, closingInfo, trimOvershoot, RESAMPLE_COUNT } from './shape.js'

/** 経路を閉曲線として仕上げる。{ok, polygon} または {ok:false, error}。 */
export function finishPath(raw) {
  const pts = []
  for (const p of raw || []) {
    if (!p) continue
    const x = Number(p[0]), y = Number(p[1])
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    const last = pts[pts.length - 1]
    if (last && Math.abs(last[0] - x) < 1e-6 && Math.abs(last[1] - y) < 1e-6) continue
    pts.push([x, y])
  }
  if (pts.length < 3) return { ok: false, error: 'degenerate' }
  let len = 0
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
  if (len < 1e-3 || closingInfo(pts).diag < 1e-4) return { ok: false, error: 'degenerate' }
  // 始点を通り過ぎて描き足した部分を切り落としてから閉じ判定する
  const trimmed = trimOvershoot(pts)
  if (trimmed.length !== pts.length || trimmed[0] !== pts[0]) {
    pts.length = 0
    for (const p of trimmed) pts.push(p)
  }
  if (pts.length < 3) return { ok: false, error: 'degenerate' }
  const { gap, closable } = closingInfo(pts)
  // 始点と終点が離れすぎていたら「開いた経路」
  if (!closable) return { ok: false, error: 'open' }
  // 経路が閉じた後に始点付近まで戻ってきた余分を避けるため、最後の点が始点と重なれば落とす
  if (gap < 1e-9) pts.pop()
  if (pts.length < 3) return { ok: false, error: 'degenerate' }
  const resampled = smoothClosed(resampleClosed(pts, RESAMPLE_COUNT), 2)
  const v = validatePolygon(resampled)
  if (!v.ok) return v
  return { ok: true, polygon: v.polygon.length === RESAMPLE_COUNT ? v.polygon : resampled }
}

export function createInput({ canvas, view, handlers }) {
  let drawing = null // { id, path: [[x,y]] }
  let downInfo = null

  function emitDraw() { handlers.onDrawProgress && handlers.onDrawProgress(drawing ? drawing.path : null) }

  function beginPath(pt) { drawing = { path: [pt] }; emitDraw() }
  function addPoint(pt) {
    if (!drawing) return
    const last = drawing.path[drawing.path.length - 1]
    if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) < 0.002) return
    drawing.path.push(pt)
    emitDraw()
  }
  function endPath() {
    if (!drawing) return null
    const path = drawing.path
    drawing = null
    emitDraw()
    return handlers.onDrawEnd(finishPath(path), path)
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return
    handlers.onGesture && handlers.onGesture()
    handlers.onPointer && handlers.onPointer()
    const pt = view.toDomain(e.clientX, e.clientY)
    const tool = handlers.getTool()
    const inside = handlers.isInside(pt[0], pt[1])
    try { canvas.setPointerCapture(e.pointerId) } catch (_) { /* ignore */ }
    if (tool === 'strike' && inside) {
      // 押した瞬間に鳴らす（遅延を最小に）
      handlers.onStrike(pt[0], pt[1])
      downInfo = { id: e.pointerId, mode: 'strike' }
    } else {
      downInfo = { id: e.pointerId, mode: 'draw' }
      beginPath(pt)
    }
    e.preventDefault()
  })
  canvas.addEventListener('pointermove', (e) => {
    const pt = view.toDomain(e.clientX, e.clientY)
    handlers.onHover && handlers.onHover(pt)
    if (!downInfo || downInfo.id !== e.pointerId) return
    if (downInfo.mode === 'draw') {
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e]
      for (const ce of evs.length ? evs : [e]) addPoint(view.toDomain(ce.clientX, ce.clientY))
    }
  })
  const finish = (e) => {
    if (!downInfo || downInfo.id !== e.pointerId) return
    const mode = downInfo.mode
    downInfo = null
    if (mode === 'draw') {
      if (drawing && drawing.path.length < 4) { drawing = null; emitDraw(); return }
      endPath()
    }
  }
  canvas.addEventListener('pointerup', finish)
  canvas.addEventListener('pointercancel', (e) => {
    if (!downInfo || downInfo.id !== e.pointerId) return
    downInfo = null; drawing = null; emitDraw()
  })
  canvas.addEventListener('pointerleave', () => handlers.onHover && handlers.onHover(null))

  window.addEventListener('keydown', (e) => {
    const t = e.target
    const tag = t && t.tagName
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
      if (e.key === 'Escape' && t.blur) t.blur()
      return
    }
    if ((tag === 'BUTTON' || tag === 'SUMMARY') && (e.key === ' ' || e.key === 'Enter')) return
    if (e.ctrlKey || e.metaKey || e.altKey) return
    handlers.onGesture && handlers.onGesture()
    if (handlers.onKey(e.key, e)) e.preventDefault()
  })

  return {
    /** ポインタ経路と同じ処理を通す（testHooks.simulateDraw 用）。 */
    simulateDraw(pts) {
      if (!Array.isArray(pts) || pts.length === 0) return handlers.onDrawEnd({ ok: false, error: 'degenerate' }, [])
      beginPath([Number(pts[0][0]), Number(pts[0][1])])
      for (let i = 1; i < pts.length; i++) {
        const p = pts[i]
        if (!drawing) break
        drawing.path.push([Number(p && p[0]), Number(p && p[1])])
      }
      return endPath()
    },
    cancelDraw() { drawing = null; downInfo = null; emitDraw() },
    /** キーボード描画：カーソル位置に頂点を置く。 */
    keyVertex(pt) {
      if (!drawing || downInfo) { downInfo = null; beginPath([pt[0], pt[1]]); return 1 }
      const last = drawing.path[drawing.path.length - 1]
      if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) < 1e-6) return drawing.path.length
      drawing.path.push([pt[0], pt[1]])
      emitDraw()
      return drawing.path.length
    },
    /** キーボード描画：最後の頂点を取り消す。 */
    keyUndo() {
      if (!drawing) return 0
      drawing.path.pop()
      if (!drawing.path.length) drawing = null
      emitDraw()
      return drawing ? drawing.path.length : 0
    },
    /** キーボード描画：始点へ戻る辺を足して閉じ、描いた経路と同じ処理（再標本化・平滑化）を通す。 */
    keyClose() {
      if (!drawing) return null
      if (drawing.path.length < 3) return handlers.onDrawEnd({ ok: false, error: 'degenerate' }, drawing.path)
      const p0 = drawing.path[0]
      drawing.path.push([p0[0], p0[1]])
      return endPath()
    },
    get keyDrawing() { return !!drawing && !downInfo },
  }
}
