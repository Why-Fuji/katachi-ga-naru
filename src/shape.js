// shape.js — プリセット、描いた経路の閉曲線化・再標本化・平滑化、歪み、面積、点内判定。
// 座標系は [0,1]²、y は上向き（数学座標）。

export const PRESET_NAMES = ['square', 'rect', 'circle', 'L', 'star']
export const PRESET_LABELS = { square: '正方形', rect: '長方形', circle: '円', L: 'L字', star: '星' }
export const RESAMPLE_COUNT = 128

const CORNERS = {
  square: [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9]],
  rect: [[0.1, 0.2], [0.9, 0.2], [0.9, 0.8], [0.1, 0.8]],
  L: [[0.1, 0.1], [0.9, 0.1], [0.9, 0.5], [0.5, 0.5], [0.5, 0.9], [0.1, 0.9]],
}

function starCorners() {
  const pts = []
  const R = 0.42, r = 0.18, cx = 0.5, cy = 0.5
  for (let i = 0; i < 10; i++) {
    const t = Math.PI / 2 + (i * Math.PI) / 5
    const rr = i % 2 === 0 ? R : r
    pts.push([cx + rr * Math.cos(t), cy + rr * Math.sin(t)])
  }
  return pts
}

function circlePoints(cx, cy, r, n) {
  const pts = []
  for (let i = 0; i < n; i++) {
    const t = (2 * Math.PI * i) / n
    pts.push([cx + r * Math.cos(t), cy + r * Math.sin(t)])
  }
  return pts
}

/** 角を保ったまま、辺の長さに比例して頂点を足す（歪みで辺そのものが曲がるように）。 */
export function densify(poly, target = RESAMPLE_COUNT) {
  const n = poly.length
  let total = 0
  const lens = []
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n]
    const l = Math.sqrt((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2)
    lens.push(l); total += l
  }
  const out = []
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n]
    const m = Math.max(1, Math.round((lens[i] / total) * target))
    for (let s = 0; s < m; s++) {
      const t = s / m
      out.push(s === 0 ? [a[0], a[1]] : [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])
    }
  }
  return out
}

export function presetPolygon(name) {
  if (name === 'circle') return circlePoints(0.5, 0.5, 0.4, RESAMPLE_COUNT)
  if (name === 'star') return densify(starCorners())
  const c = CORNERS[name]
  if (!c) return null
  return densify(c)
}

export function signedArea(poly) {
  let s = 0
  const n = poly.length
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n]
    s += a[0] * b[1] - b[0] * a[1]
  }
  return s / 2
}

/**
 * 偶奇規則で数えた内部の面積（点内判定・ラスタ化と同じ規則）。自己交差（8の字など）でも
 * 符号付き面積のように打ち消し合わない。単純な多角形では |符号付き面積| と一致する。
 */
export function polygonArea(poly) { return evenOddArea(poly) }

/** 水平線 y 上で偶奇規則の内側にある区間の長さの和。 */
function insideLength(poly, y) {
  const xs = []
  const n = poly.length
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const yi = poly[i][1], yj = poly[j][1]
    if ((yi > y) !== (yj > y)) xs.push(poly[i][0] + ((y - yi) / (yj - yi)) * (poly[j][0] - poly[i][0]))
  }
  xs.sort((a, b) => a - b)
  let L = 0
  for (let t = 0; t + 1 < xs.length; t += 2) L += xs[t + 1] - xs[t]
  return L
}

/** 交差しない 2 辺の交点の y（端点を共有する隣の辺は除く）。 */
function crossingYs(poly, out) {
  const n = poly.length
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n]
    const minAy = Math.min(a[1], b[1]), maxAy = Math.max(a[1], b[1])
    const minAx = Math.min(a[0], b[0]), maxAx = Math.max(a[0], b[0])
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue
      const c = poly[j], d = poly[(j + 1) % n]
      if (Math.max(c[1], d[1]) < minAy || Math.min(c[1], d[1]) > maxAy) continue
      if (Math.max(c[0], d[0]) < minAx || Math.min(c[0], d[0]) > maxAx) continue
      const rx = b[0] - a[0], ry = b[1] - a[1], sx = d[0] - c[0], sy = d[1] - c[1]
      const den = rx * sy - ry * sx
      if (den === 0) continue
      const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / den
      const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / den
      if (t > 0 && t < 1 && u > 0 && u < 1) out.push(a[1] + t * ry)
    }
  }
}

/**
 * 偶奇規則の面積を水平の帯ごとに積分する。帯の境界を頂点と辺どうしの交点の y に取ると、帯の中では
 * 内側の区間の長さが y の一次式になるので、中点での長さ×帯の高さで厳密に求まる。
 * 頂点が多い（>400）ときは交点を省き、帯ごとに 2 点 Gauss 則で近似する。
 */
export function evenOddArea(poly) {
  const n = poly ? poly.length : 0
  if (n < 3) return 0
  const ys = []
  for (const p of poly) ys.push(p[1])
  const exact = n <= 400
  if (exact) crossingYs(poly, ys)
  ys.sort((a, b) => a - b)
  let total = 0
  const g = 0.5 / Math.sqrt(3)
  for (let t = 0; t + 1 < ys.length; t++) {
    const y0 = ys[t], y1 = ys[t + 1]
    const dy = y1 - y0
    if (!(dy > 0)) continue
    const ym = 0.5 * (y0 + y1)
    if (exact) total += insideLength(poly, ym) * dy
    else total += 0.5 * (insideLength(poly, ym - g * dy) + insideLength(poly, ym + g * dy)) * dy
  }
  return total
}

export function centroid(poly) {
  const n = poly.length
  let a = 0, cx = 0, cy = 0
  for (let i = 0; i < n; i++) {
    const p = poly[i], q = poly[(i + 1) % n]
    const c = p[0] * q[1] - q[0] * p[1]
    a += c; cx += (p[0] + q[0]) * c; cy += (p[1] + q[1]) * c
  }
  if (Math.abs(a) < 1e-14) {
    let sx = 0, sy = 0
    for (const p of poly) { sx += p[0]; sy += p[1] }
    return [sx / n, sy / n]
  }
  return [cx / (3 * a), cy / (3 * a)]
}

/**
 * 歪み d∈[0,1]：重心からの半径を (1+0.25d·sin(3φ+0.7)) 倍。d=0 では元の頂点をそのまま返す。
 * 式どおりに変形し、座標は切り詰めない（[0,1]² の外に出た部分は、ラスタ化が i,j∈[1,N−1] の節点しか
 * 見ないので定義域の縁で固定された形として安全に扱われる）。
 */
export function distort(poly, d) {
  if (!(d > 0)) return poly.map((p) => [p[0], p[1]])
  const [cx, cy] = centroid(poly)
  return poly.map(([x, y]) => {
    const dx = x - cx, dy = y - cy
    const phi = Math.atan2(dy, dx)
    const s = 1 + 0.25 * d * Math.sin(3 * phi + 0.7)
    return [cx + dx * s, cy + dy * s]
  })
}

function clamp(v, a, b) { return v < a ? a : v > b ? b : v }

/** 偶奇規則の点内判定（自己交差のある多角形でも定義される）。 */
export function pointInPolygon(x, y, poly) {
  let inside = false
  const n = poly.length
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1]
    if ((yi > y) !== (yj > y)) {
      const xc = xi + ((y - yi) / (yj - yi)) * (xj - xi)
      if (x < xc) inside = !inside
    }
  }
  return inside
}

export function distToPolygon(x, y, poly) {
  let best = Infinity
  const n = poly.length
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n]
    const ex = b[0] - a[0], ey = b[1] - a[1]
    const L2 = ex * ex + ey * ey
    let t = L2 > 0 ? ((x - a[0]) * ex + (y - a[1]) * ey) / L2 : 0
    t = t < 0 ? 0 : t > 1 ? 1 : t
    const dx = a[0] + t * ex - x, dy = a[1] + t * ey - y
    const d2 = dx * dx + dy * dy
    if (d2 < best) best = d2
  }
  return Math.sqrt(best)
}

/** 閉じた経路（最後→最初の辺も含む）を弧長が等しい count 点に再標本化する。 */
export function resampleClosed(pts, count = RESAMPLE_COUNT) {
  const n = pts.length
  const cum = [0]
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n]
    cum.push(cum[i] + Math.sqrt((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2))
  }
  const total = cum[n]
  const out = []
  let seg = 0
  for (let k = 0; k < count; k++) {
    const s = (total * k) / count
    while (seg < n - 1 && cum[seg + 1] < s) seg++
    const a = pts[seg], b = pts[(seg + 1) % n]
    const len = cum[seg + 1] - cum[seg]
    const t = len > 0 ? (s - cum[seg]) / len : 0
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])
  }
  return out
}

/** 循環 [1,2,1]/4 平滑化。 */
export function smoothClosed(pts, passes = 2) {
  let cur = pts
  const n = pts.length
  for (let p = 0; p < passes; p++) {
    const nx = new Array(n)
    for (let i = 0; i < n; i++) {
      const a = cur[(i - 1 + n) % n], b = cur[i], c = cur[(i + 1) % n]
      nx[i] = [(a[0] + 2 * b[0] + c[0]) / 4, (a[1] + 2 * b[1] + c[1]) / 4]
    }
    cur = nx
  }
  return cur
}

export const MIN_AREA = 1e-3

/** 多角形の入力を検査し、正規化した頂点列を返す。 */
export function validatePolygon(pts) {
  if (!Array.isArray(pts)) return { ok: false, error: 'degenerate' }
  const clean = []
  let clipped = 0
  for (const p of pts) {
    if (!Array.isArray(p) && !(p && typeof p === 'object')) return { ok: false, error: 'degenerate' }
    const x = Number(Array.isArray(p) ? p[0] : p.x), y = Number(Array.isArray(p) ? p[1] : p.y)
    if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 1e6 || Math.abs(y) > 1e6) return { ok: false, error: 'degenerate' }
    // 定義域 [0,1]² の外の頂点も形を変えずに受け取る（ラスタ化は内部の節点しか見ないので、はみ出した部分は
    // 定義域の縁で固定される）。歪みで縁を越えた形の書き出し→読み直しも同じ形になる。数は clipped で知らせる。
    const q = [x, y]
    if (x < 0 || x > 1 || y < 0 || y > 1) clipped++
    const last = clean[clean.length - 1]
    if (last && Math.abs(last[0] - q[0]) < 1e-12 && Math.abs(last[1] - q[1]) < 1e-12) continue
    clean.push(q)
  }
  while (clean.length > 1) {
    const a = clean[0], b = clean[clean.length - 1]
    if (Math.abs(a[0] - b[0]) < 1e-12 && Math.abs(a[1] - b[1]) < 1e-12) clean.pop()
    else break
  }
  if (clean.length < 3) return { ok: false, error: 'degenerate' }
  // 全点が一直線上（面積も幅も無い）
  let span = 0
  for (const p of clean) span = Math.max(span, Math.abs(p[0] - clean[0][0]), Math.abs(p[1] - clean[0][1]))
  const area = polygonArea(clean)
  if (span < 1e-9 || area < 1e-12 * Math.max(span * span, 1e-30)) return { ok: false, error: 'degenerate' }
  if (area < MIN_AREA) return { ok: false, error: 'too_small', area }
  return { ok: true, polygon: clean, area, clipped }
}

// ---------------------------------------------------------------- 描いた経路の閉じ判定
/** 始点と終点がこれ以上離れていたら「開いた経路」（絶対値、または経路の対角長に対する比）。 */
export const CLOSE_GAP_ABS = 0.12
export const CLOSE_GAP_REL = 0.35

function pathDiag(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const [x, y] of pts) {
    if (x < x0) x0 = x; if (x > x1) x1 = x
    if (y < y0) y0 = y; if (y > y1) y1 = y
  }
  return Math.hypot(x1 - x0, y1 - y0)
}

/** 経路の始点と終点の距離と、閉じられるかどうか。 */
export function closingInfo(pts) {
  if (!pts || pts.length < 2) return { gap: Infinity, diag: 0, closable: false }
  const a = pts[0], b = pts[pts.length - 1]
  const gap = Math.hypot(a[0] - b[0], a[1] - b[1])
  const diag = pathDiag(pts)
  return { gap, diag, closable: gap <= CLOSE_GAP_ABS && gap <= CLOSE_GAP_REL * diag }
}

function cumulative(pts) {
  const cum = [0]
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]))
  return cum
}

/** 点 p に最も近い、経路の区間 [from,to) 上の点（線分への射影）。 */
function nearestOnPath(pts, p, from, to) {
  let best = { d: Infinity, k: -1, t: 0, q: null }
  for (let k = from; k < to; k++) {
    const a = pts[k], b = pts[k + 1]
    const ex = b[0] - a[0], ey = b[1] - a[1]
    const L2 = ex * ex + ey * ey
    let t = L2 > 0 ? ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / L2 : 0
    t = t < 0 ? 0 : t > 1 ? 1 : t
    const q = [a[0] + t * ex, a[1] + t * ey]
    const d = Math.hypot(q[0] - p[0], q[1] - p[1])
    if (d < best.d) best = { d, k, t, q }
  }
  return best
}

/**
 * 始点を通り過ぎて描き足した「はみ出し」を切り落とす。
 * 終点側：経路の後半で始点に最も近づいた点より先を捨てる。始点側：前半で終点に最も近い点より前を捨てる。
 * 始点と終点がすでに最も近い（ふつうに閉じた・開いた経路）なら何もしない。
 */
export function trimOvershoot(pts) {
  let cur = pts
  if (cur.length < 6) return cur
  // 終点側
  {
    const cum = cumulative(cur)
    const L = cum[cum.length - 1]
    let from = 0
    while (from < cur.length - 2 && cum[from + 1] < 0.55 * L) from++
    const end = cur[cur.length - 1]
    const gap = Math.hypot(end[0] - cur[0][0], end[1] - cur[0][1])
    const best = nearestOnPath(cur, cur[0], from, cur.length - 1)
    const atEnd = best.k === cur.length - 2 && best.t >= 1
    if (!atEnd && best.k >= 0 && best.d < gap - 1e-12 && best.d <= CLOSE_GAP_ABS) {
      cur = cur.slice(0, best.k + 1)
      if (best.t > 0) cur.push(best.q)
    }
  }
  if (cur.length < 6) return cur
  // 始点側
  {
    const cum = cumulative(cur)
    const L = cum[cum.length - 1]
    let to = 1
    while (to < cur.length - 1 && cum[to] < 0.45 * L) to++
    const end = cur[cur.length - 1]
    const gap = Math.hypot(end[0] - cur[0][0], end[1] - cur[0][1])
    const best = nearestOnPath(cur, end, 0, to)
    const atStart = best.k === 0 && best.t <= 0
    if (!atStart && best.k >= 0 && best.d < gap - 1e-12 && best.d <= CLOSE_GAP_ABS) {
      const head = best.t < 1 ? [best.q] : []
      cur = head.concat(cur.slice(best.k + 1))
    }
  }
  return cur
}

export function polygonPerimeter(poly) {
  let s = 0
  const n = poly.length
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n]
    s += Math.sqrt((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2)
  }
  return s
}

export function bbox(poly) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const [x, y] of poly) {
    if (x < x0) x0 = x; if (x > x1) x1 = x
    if (y < y0) y0 = y; if (y > y1) y1 = y
  }
  return { x0, y0, x1, y1 }
}
