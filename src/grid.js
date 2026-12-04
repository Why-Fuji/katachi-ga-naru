// grid.js — 多角形のラスタ化と 5 点ラプラシアン（CSR）の組立。
// 節点 (i,j) は (x_i, y_j) = (i/N, j/N)、行優先 node = j*(N+1)+i。
import { pointInPolygon, distToPolygon } from './shape.js'

/** 節点 p から軸方向に距離 h だけ離れた近傍 q へ向かう線分と輪郭の最初の交点の比 t∈(0,1]（無ければ 1）。 */
function crossingRatio(px, py, qx, qy, poly) {
  let best = Infinity
  const n = poly.length
  const horizontal = py === qy
  for (let e = 0; e < n; e++) {
    const a = poly[e], b = poly[(e + 1) % n]
    if (horizontal) {
      const y = py
      const da = a[1] - y, db = b[1] - y
      if (da === 0 && db === 0) {
        // 線分と同一直線上の辺：端点のうち区間内のもの
        for (const xx of [a[0], b[0]]) {
          const t = (xx - px) / (qx - px)
          if (t > 0 && t <= 1 && t < best) best = t
        }
        continue
      }
      if ((da > 0 && db > 0) || (da < 0 && db < 0)) continue
      const x = a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0])
      const t = (x - px) / (qx - px)
      if (t > 0 && t <= 1 && t < best) best = t
    } else {
      const x = px
      const da = a[0] - x, db = b[0] - x
      if (da === 0 && db === 0) {
        for (const yy of [a[1], b[1]]) {
          const t = (yy - py) / (qy - py)
          if (t > 0 && t <= 1 && t < best) best = t
        }
        continue
      }
      if ((da > 0 && db > 0) || (da < 0 && db < 0)) continue
      const y = a[1] + ((x - a[0]) / (b[0] - a[0])) * (b[1] - a[1])
      const t = (y - py) / (qy - py)
      if (t > 0 && t <= 1 && t < best) best = t
    }
  }
  return best === Infinity ? 1 : best
}

/**
 * 多角形をラスタ化し、内部節点（4 連結の最大成分）に行優先で番号を振る。
 * 返り値: { N, h, M, index:Int32Array(M²)（未知数番号、外部は -1）, nodes:Int32Array(n)（節点番号）, n }
 */
export function rasterize(poly, N) {
  const M = N + 1
  const h = 1 / N
  const tol = 1e-9 * h
  const inside = new Uint8Array(M * M)
  // 多角形の外接矩形内だけを調べる
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const [x, y] of poly) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y }
  const i0 = Math.max(1, Math.floor(x0 * N)), i1 = Math.min(N - 1, Math.ceil(x1 * N))
  const j0 = Math.max(1, Math.floor(y0 * N)), j1 = Math.min(N - 1, Math.ceil(y1 * N))
  for (let j = j0; j <= j1; j++) {
    const y = j / N
    for (let i = i0; i <= i1; i++) {
      const x = i / N
      if (pointInPolygon(x, y, poly) && distToPolygon(x, y, poly) > tol) inside[j * M + i] = 1
    }
  }
  // 4 連結成分のうち最大のものだけを残す
  const label = new Int32Array(M * M).fill(-1)
  const stack = new Int32Array(M * M)
  let bestLabel = -1, bestSize = 0, nLabels = 0
  for (let s = 0; s < M * M; s++) {
    if (!inside[s] || label[s] >= 0) continue
    const L = nLabels++
    let top = 0, size = 0
    stack[top++] = s; label[s] = L
    while (top > 0) {
      const c = stack[--top]; size++
      const ci = c % M
      const nb = [c - M, c + M, ci > 0 ? c - 1 : -1, ci < M - 1 ? c + 1 : -1]
      for (const q of nb) {
        if (q >= 0 && q < M * M && inside[q] && label[q] < 0) { label[q] = L; stack[top++] = q }
      }
    }
    if (size > bestSize) { bestSize = size; bestLabel = L }
  }
  const index = new Int32Array(M * M).fill(-1)
  const nodes = new Int32Array(bestSize)
  const droppedList = []
  let n = 0
  for (let s = 0; s < M * M; s++) {
    if (bestLabel >= 0 && label[s] === bestLabel) { index[s] = n; nodes[n++] = s }
    else if (label[s] >= 0) droppedList.push(s)
  }
  // dropped：内側にあるが最大成分ではないので捨てた節点（表示で「解析対象外」と示す）
  return { N, h, M, index, nodes, n, dropped: Int32Array.from(droppedList) }
}

/**
 * 5 点ラプラシアンを CSR で組む。対角 = Σ(近傍が未知数なら 1、そうでなければ 1/θ)/h²、非対角 = -1/h²。
 * θ は格子辺と輪郭の交点までの距離比で [0.05,1] に制限し、1−1e-9 を超えたら 1。
 */
export function assembleLaplacian(grid, poly) {
  const { N, M, index, nodes, n } = grid
  const inv = N * N
  const rowPtr = new Int32Array(n + 1)
  const colIdx = new Int32Array(5 * n)
  const vals = new Float64Array(5 * n)
  const diag = new Float64Array(n)
  let nnz = 0
  // 近傍の順序（下・左・右・上）は行優先の番号で昇順になる
  const di = [0, -1, 1, 0], dj = [-1, 0, 0, 1]
  for (let r = 0; r < n; r++) {
    const s = nodes[r]
    const i = s % M, j = (s - i) / M
    rowPtr[r] = nnz
    let d = 0
    const nb = [-1, -1, -1, -1]
    for (let k = 0; k < 4; k++) {
      const ii = i + di[k], jj = j + dj[k]
      const q = jj * M + ii
      const c = index[q]
      if (c >= 0) { nb[k] = c; d += 1 } else {
        let th = crossingRatio(i / N, j / N, ii / N, jj / N, poly)
        if (th < 0.05) th = 0.05
        if (th > 1 - 1e-9) th = 1
        d += 1 / th
      }
    }
    diag[r] = d * inv
    // 下・左
    for (let k = 0; k < 2; k++) if (nb[k] >= 0) { colIdx[nnz] = nb[k]; vals[nnz] = -inv; nnz++ }
    colIdx[nnz] = r; vals[nnz] = diag[r]; nnz++
    for (let k = 2; k < 4; k++) if (nb[k] >= 0) { colIdx[nnz] = nb[k]; vals[nnz] = -inv; nnz++ }
  }
  rowPtr[n] = nnz
  return { n, rowPtr, colIdx: colIdx.slice(0, nnz), vals: vals.slice(0, nnz), nnz, diag }
}

export function matrixInfo(csr) {
  const { n, rowPtr, colIdx, vals, nnz } = csr
  let bandwidth = 0, symError = 0, diagMin = Infinity, diagMax = -Infinity
  const lookup = (r, c) => {
    for (let p = rowPtr[r]; p < rowPtr[r + 1]; p++) if (colIdx[p] === c) return vals[p]
    return 0
  }
  for (let r = 0; r < n; r++) {
    for (let p = rowPtr[r]; p < rowPtr[r + 1]; p++) {
      const c = colIdx[p]
      if (Math.abs(r - c) > bandwidth) bandwidth = Math.abs(r - c)
      if (c === r) {
        if (vals[p] < diagMin) diagMin = vals[p]
        if (vals[p] > diagMax) diagMax = vals[p]
      } else {
        const e = Math.abs(vals[p] - lookup(c, r))
        if (e > symError) symError = e
      }
    }
  }
  if (n === 0) { diagMin = 0; diagMax = 0 }
  return { n, nnz, bandwidth, symError, diagMin, diagMax }
}

/** ラスタ化と組立をまとめて行う。 */
export function buildProblem(poly, N) {
  const grid = rasterize(poly, N)
  const csr = assembleLaplacian(grid, poly)
  return { grid, csr }
}
