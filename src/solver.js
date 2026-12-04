// solver.js — 帯 Cholesky・ブロック Lanczos・巡回 Jacobi 法。
// ここの関数はすべて自己完結（モジュールスコープの変数を参照しない）。worker.js が toString で連結して
// Blob URL の Worker に流し込むので、関数名どうしの参照と mulberry32 以外は使わないこと。
import { mulberry32 } from './rng.js'

/** y = A x（CSR） */
export function csrMatVec(csr, x, y) {
  const rp = csr.rowPtr, ci = csr.colIdx, v = csr.vals, n = csr.n
  for (let r = 0; r < n; r++) {
    let s = 0
    for (let p = rp[r]; p < rp[r + 1]; p++) s += v[p] * x[ci[p]]
    y[r] = s
  }
}

/** y = A x、膜は A=L、板は A=L²（L を 2 回適用）。tmp は長さ n の作業領域。 */
export function applyModelOperator(csr, plate, x, y, tmp) {
  if (plate) { csrMatVec(csr, x, tmp); csrMatVec(csr, tmp, y) } else csrMatVec(csr, x, y)
}

/** 行優先番号のままの帯 Cholesky 分解 A = L Lᵀ。L は行ごとに [i-b, i] の b+1 個を格納。 */
export function bandCholesky(csr) {
  const n = csr.n, rp = csr.rowPtr, ci = csr.colIdx, v = csr.vals
  let b = 0
  for (let r = 0; r < n; r++) for (let p = rp[r]; p < rp[r + 1]; p++) if (r - ci[p] > b) b = r - ci[p]
  const w = b + 1
  const L = new Float64Array(n * w)
  for (let r = 0; r < n; r++) {
    for (let p = rp[r]; p < rp[r + 1]; p++) {
      const c = ci[p]
      if (c <= r) L[r * w + (c - r + b)] = v[p]
    }
  }
  for (let i = 0; i < n; i++) {
    const bi = i * w
    const j0 = i - b > 0 ? i - b : 0
    for (let j = j0; j <= i; j++) {
      const bj = j * w
      let s = L[bi + (j - i + b)]
      // k は [max(0,i-b), j)
      const offI = bi - i + b, offJ = bj - j + b
      for (let k = j0; k < j; k++) s -= L[offI + k] * L[offJ + k]
      if (j === i) {
        if (!(s > 0)) throw new Error('matrix is not positive definite')
        L[bi + b] = Math.sqrt(s)
      } else {
        L[bi + (j - i + b)] = s / L[bj + b]
      }
    }
  }
  return { n, b, w, L }
}

/** (L Lᵀ) x = rhs をその場で解く。 */
export function bandSolveInPlace(chol, x) {
  const n = chol.n, b = chol.b, w = chol.w, L = chol.L
  for (let i = 0; i < n; i++) {
    const off = i * w - i + b
    const k0 = i - b > 0 ? i - b : 0
    let s = x[i]
    for (let k = k0; k < i; k++) s -= L[off + k] * x[k]
    x[i] = s / L[i * w + b]
  }
  for (let i = n - 1; i >= 0; i--) {
    const off = i * w - i + b
    const k0 = i - b > 0 ? i - b : 0
    const xi = x[i] / L[i * w + b]
    x[i] = xi
    for (let k = k0; k < i; k++) x[k] -= L[off + k] * xi
  }
}

/** 4 本まとめての前進・後退代入（L の読み込みを共有して速くする）。xs は長さ 1〜4 の配列。 */
export function bandSolveBlock(chol, xs) {
  if (xs.length !== 4) { for (const x of xs) bandSolveInPlace(chol, x); return }
  const n = chol.n, b = chol.b, w = chol.w, L = chol.L
  const x0 = xs[0], x1 = xs[1], x2 = xs[2], x3 = xs[3]
  for (let i = 0; i < n; i++) {
    const off = i * w - i + b
    const k0 = i - b > 0 ? i - b : 0
    let s0 = x0[i], s1 = x1[i], s2 = x2[i], s3 = x3[i]
    for (let k = k0; k < i; k++) {
      const l = L[off + k]
      s0 -= l * x0[k]; s1 -= l * x1[k]; s2 -= l * x2[k]; s3 -= l * x3[k]
    }
    const d = L[i * w + b]
    x0[i] = s0 / d; x1[i] = s1 / d; x2[i] = s2 / d; x3[i] = s3 / d
  }
  for (let i = n - 1; i >= 0; i--) {
    const off = i * w - i + b
    const k0 = i - b > 0 ? i - b : 0
    const d = L[i * w + b]
    const y0 = x0[i] / d, y1 = x1[i] / d, y2 = x2[i] / d, y3 = x3[i] / d
    x0[i] = y0; x1[i] = y1; x2[i] = y2; x3[i] = y3
    for (let k = k0; k < i; k++) {
      const l = L[off + k]
      x0[k] -= l * y0; x1[k] -= l * y1; x2[k] -= l * y2; x3[k] -= l * y3
    }
  }
}

/**
 * 4 本の列 W を基底 Q[0..upto) に対して 2 回の修正 Gram–Schmidt で直交化する。
 * 各列に対する演算の順序は 1 本ずつ処理した場合と同じ（結果はビット単位で一致）だが、
 * q を 1 回読むだけで 4 列ぶんの内積と更新をまとめて行うのでメモリ転送が約 1/4 になる。
 * coefs[c][i] に直交化の係数を足し込む。
 */
export function orthBlock4(Q, upto, W, coefs, n) {
  const w0 = W[0], w1 = W[1], w2 = W[2], w3 = W[3]
  const c0 = coefs[0], c1 = coefs[1], c2 = coefs[2], c3 = coefs[3]
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < upto; i++) {
      const q = Q[i]
      let d0 = 0, d1 = 0, d2 = 0, d3 = 0
      for (let t = 0; t < n; t++) {
        const qt = q[t]
        d0 += qt * w0[t]; d1 += qt * w1[t]; d2 += qt * w2[t]; d3 += qt * w3[t]
      }
      c0[i] += d0; c1[i] += d1; c2[i] += d2; c3[i] += d3
      for (let t = 0; t < n; t++) {
        const qt = q[t]
        w0[t] -= d0 * qt; w1[t] -= d1 * qt; w2[t] -= d2 * qt; w3[t] -= d3 * qt
      }
    }
  }
}

/**
 * 巡回 Jacobi 法。A（m×m 全格納の対称行列）をその場で対角化し、回転を累積する。
 * V は固有ベクトルを「行」に持つ（V[c*m + r] が固有ベクトル c の成分 r）。回転は V の 2 行を
 * 連続したメモリで更新するので速い。A も行 p・q を連続に読み、対称に書き戻す。
 * 非対角が数値的に 0 とみなせる組は飛ばすので、ほぼ対角な行列（ウォームスタート）では速い。
 */
export function jacobiEigen(A, V, m, maxSweeps) {
  let sweeps = 0
  let scale = 0
  for (let i = 0; i < m; i++) { const a = Math.abs(A[i * m + i]); if (a > scale) scale = a }
  const absTol = 1e-17 * (scale > 0 ? scale : 1)
  for (; sweeps < maxSweeps; sweeps++) {
    let rotated = 0, skipped = 0
    // 最初の 3 巡は大きな非対角要素だけを回す（Rutishauser のしきい値付き Jacobi）。
    // ウォームスタートでは新しく足した行の結合だけが大きいので、回転で生じた小さな埋め込みを
    // 早い巡で追いかけずに済み、回転の回数が減る。
    let thresh = 0
    if (sweeps < 3) {
      let sm = 0
      for (let p = 0; p < m - 1; p++) for (let q = p + 1; q < m; q++) sm += Math.abs(A[p * m + q])
      thresh = (0.2 * sm) / (m * m)
    }
    for (let p = 0; p < m - 1; p++) {
      for (let q = p + 1; q < m; q++) {
        const apq = A[p * m + q]
        if (apq === 0) continue
        const app = A[p * m + p], aqq = A[q * m + q]
        const aa = Math.abs(apq)
        if (aa <= absTol || aa <= 1e-16 * Math.sqrt(Math.abs(app * aqq))) {
          A[p * m + q] = 0; A[q * m + p] = 0
          continue
        }
        if (aa < thresh) { skipped++; continue }
        rotated++
        const theta = (aqq - app) / (2 * apq)
        let t
        if (Math.abs(theta) > 1e150) t = 1 / (2 * theta)
        else t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1))
        const c = 1 / Math.sqrt(t * t + 1), s = t * c
        A[p * m + p] = app - t * apq
        A[q * m + q] = aqq + t * apq
        A[p * m + q] = 0; A[q * m + p] = 0
        const bp = p * m, bq = q * m
        for (let r = 0; r < m; r++) {
          if (r === p || r === q) continue
          const arp = A[bp + r], arq = A[bq + r]
          const nrp = c * arp - s * arq, nrq = s * arp + c * arq
          A[bp + r] = nrp; A[r * m + p] = nrp
          A[bq + r] = nrq; A[r * m + q] = nrq
        }
        for (let r = 0; r < m; r++) {
          const vrp = V[bp + r], vrq = V[bq + r]
          V[bp + r] = c * vrp - s * vrq
          V[bq + r] = s * vrp + c * vrq
        }
      }
    }
    if (rotated === 0 && skipped === 0) break
  }
  return sweeps
}

/**
 * 投影行列 T（block 三重対角、先頭 m×m）の固有分解をウォームスタートで求める。
 * prev（前回の {m, A, V}）があれば U=diag(V_prev, I) で回した UᵀTU から Jacobi を始める。
 * V は jacobiEigen と同じく行が固有ベクトル（V[c*m + l] が Ritz ベクトル c の基底 l の係数）。
 */
export function rayleighRitzWarm(T, ld, m, p, prev) {
  const A = new Float64Array(m * m)
  const V = new Float64Array(m * m)
  const mp = prev ? prev.m : 0
  if (prev) {
    const PA = prev.A, PV = prev.V
    for (let r = 0; r < mp; r++) {
      for (let c = 0; c < mp; c++) { A[r * m + c] = PA[r * mp + c]; V[r * m + c] = PV[r * mp + c] }
    }
  }
  for (let r = mp; r < m; r++) V[r * m + r] = 1
  for (let r = mp; r < m; r++) {
    for (let c = mp; c < m; c++) A[r * m + c] = T[r * ld + c]
    if (mp > 0) {
      // E V_prev：T の行 r は列 r-2p 付近からしか非零でない
      const l0 = r - 2 * p > 0 ? r - 2 * p : 0
      for (let c = 0; c < mp; c++) {
        let s = 0
        const pv = c * mp
        for (let l = l0; l < mp; l++) s += T[r * ld + l] * prev.V[pv + l]
        A[r * m + c] = s; A[c * m + r] = s
      }
    }
  }
  const sweeps = jacobiEigen(A, V, m, 60)
  return { m, A, V, sweeps }
}

/** 稠密な小問題（n が小さいとき）：A を直接 Jacobi で対角化する。 */
export function denseEigen(csr, plate, k) {
  const n = csr.n
  const L = new Float64Array(n * n)
  for (let r = 0; r < n; r++) for (let p = csr.rowPtr[r]; p < csr.rowPtr[r + 1]; p++) L[r * n + csr.colIdx[p]] = csr.vals[p]
  let A = L
  if (plate) {
    A = new Float64Array(n * n)
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      let s = 0
      for (let l = 0; l < n; l++) s += L[i * n + l] * L[l * n + j]
      A[i * n + j] = s
    }
  }
  const V = new Float64Array(n * n)
  for (let i = 0; i < n; i++) V[i * n + i] = 1
  jacobiEigen(A, V, n, 100)
  const order = []
  for (let i = 0; i < n; i++) order.push(i)
  order.sort((a, b) => A[a * n + a] - A[b * n + b])
  const kk = Math.min(k, n)
  const vecs = []
  for (let t = 0; t < kk; t++) {
    const c = order[t]
    const x = new Float64Array(n)
    for (let r = 0; r < n; r++) x[r] = V[c * n + r]
    vecs.push(x)
  }
  return vecs
}

/** Ritz ベクトルを仕上げる：L2 正規化、Rayleigh 商、符号の統一、残差、昇順の並べ替え。 */
export function finalizeModes(csr, plate, vecs) {
  const n = csr.n
  const y = new Float64Array(n), tmp = new Float64Array(n)
  const items = []
  for (const x of vecs) {
    let nn = 0
    for (let i = 0; i < n; i++) nn += x[i] * x[i]
    const inv = 1 / Math.sqrt(nn)
    let big = 0, bi = 0
    for (let i = 0; i < n; i++) {
      x[i] *= inv
      const a = Math.abs(x[i])
      if (a > big * (1 + 1e-9)) { big = a; bi = i }
    }
    if (x[bi] < 0) for (let i = 0; i < n; i++) x[i] = -x[i]
    applyModelOperator(csr, plate, x, y, tmp)
    let lam = 0
    for (let i = 0; i < n; i++) lam += x[i] * y[i]
    let rr = 0
    for (let i = 0; i < n; i++) { const d = y[i] - lam * x[i]; rr += d * d }
    items.push({ lam, x, res: Math.sqrt(rr) / Math.abs(lam) })
  }
  items.sort((a, b) => a.lam - b.lam)
  const k = items.length
  const lambdas = new Float64Array(k), residuals = new Float64Array(k), vectors = new Float64Array(k * n)
  for (let t = 0; t < k; t++) {
    lambdas[t] = items[t].lam; residuals[t] = items[t].res
    vectors.set(items[t].x, t * n)
  }
  return { lambdas, residuals, vectors }
}

/**
 * 最小の k 個の固有対を求める。A⁻¹（帯 Cholesky による前進・後退代入、板は 2 回）に
 * ブロック幅 4 のブロック Lanczos 法（完全再直交化）を適用し、2 ステップごとに投影行列を
 * 巡回 Jacobi 法で対角化して、上位 k 個の残差推定が tol 未満か maxDim に達したら止める。
 * opts: { k, plate, seed, block=4, maxDim=240, tol=1e-10 }
 * cache: 省略可。同じ行列について呼ぶ間 { chol } を保持する入れ物。
 */
export function solveEigen(csr, opts, cache) {
  const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now())
  const t0 = now()
  const n = csr.n
  const plate = !!opts.plate
  const k = Math.max(1, Math.min(opts.k | 0, n))
  if (n === 0) throw new Error('empty problem')
  if (n <= 64) {
    const vecs = denseEigen(csr, plate, k)
    const fin = finalizeModes(csr, plate, vecs)
    return { lambdas: fin.lambdas, residuals: fin.residuals, vectors: fin.vectors, n, k, steps: 1, dims: n, converged: true, ms: now() - t0 }
  }
  const p = opts.block || 4
  const tol = opts.tol || 1e-10
  let maxDim = Math.min(opts.maxDim || 240, n)
  maxDim -= maxDim % p
  // 同じ行列（モデル・モード数・シードだけ変えた）なら分解を使い回す。分解は決定的なので結果は変わらない。
  let chol = cache && cache.chol && cache.chol.n === n ? cache.chol : null
  if (!chol) { chol = bandCholesky(csr); if (cache) cache.chol = chol }
  const rng = mulberry32((opts.seed | 0) ^ 0x5bd1e995)
  const applyInv = (block) => { bandSolveBlock(chol, block); if (plate) bandSolveBlock(chol, block) }

  const Q = []
  const T = new Float64Array(maxDim * maxDim)
  const ld = maxDim

  // 新しい列 w を既存の基底すべてに対して 2 回直交化する。直交化の係数を coef に足し込む。
  const orthAgainst = (w, upto, coef) => {
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < upto; i++) {
        const q = Q[i]
        let d = 0
        for (let t = 0; t < n; t++) d += q[t] * w[t]
        if (coef) coef[i] += d
        for (let t = 0; t < n; t++) w[t] -= d * q[t]
      }
    }
  }
  const randomUnitOrthogonal = (extra) => {
    for (let attempt = 0; attempt < 8; attempt++) {
      const w = new Float64Array(n)
      for (let t = 0; t < n; t++) w[t] = rng() * 2 - 1
      orthAgainst(w, Q.length, null)
      for (const e of extra) {
        for (let pass = 0; pass < 2; pass++) {
          let d = 0
          for (let t = 0; t < n; t++) d += e[t] * w[t]
          for (let t = 0; t < n; t++) w[t] -= d * e[t]
        }
      }
      let nn = 0
      for (let t = 0; t < n; t++) nn += w[t] * w[t]
      nn = Math.sqrt(nn)
      if (nn > 1e-8) { for (let t = 0; t < n; t++) w[t] /= nn; return w }
    }
    throw new Error('krylov basis exhausted')
  }

  // 開始ブロック：シード付き乱数
  {
    const start = []
    for (let c = 0; c < p; c++) {
      const w = new Float64Array(n)
      for (let t = 0; t < n; t++) w[t] = rng() * 2 - 1
      for (const e of start) {
        for (let pass = 0; pass < 2; pass++) {
          let d = 0
          for (let t = 0; t < n; t++) d += e[t] * w[t]
          for (let t = 0; t < n; t++) w[t] -= d * e[t]
        }
      }
      let nn = 0
      for (let t = 0; t < n; t++) nn += w[t] * w[t]
      nn = Math.sqrt(nn)
      for (let t = 0; t < n; t++) w[t] /= nn
      start.push(w)
    }
    for (const w of start) Q.push(w)
  }

  let prev = null
  let steps = 0
  let converged = false
  let finalRR = null
  let topIdx = null
  const R = new Float64Array(p * p)

  while (true) {
    const s = Q.length - p
    const W = []
    for (let c = 0; c < p; c++) W.push(Float64Array.from(Q[s + c]))
    applyInv(W)
    let scaleRef = 0
    for (let c = 0; c < p; c++) {
      let nn = 0
      for (let t = 0; t < n; t++) nn += W[c][t] * W[c][t]
      if (nn > scaleRef) scaleRef = nn
    }
    scaleRef = Math.sqrt(scaleRef)
    // 完全再直交化（係数のうち対角ブロック分を T に使う）
    const m = s + p
    const coefs = []
    for (let c = 0; c < p; c++) coefs.push(new Float64Array(m))
    if (p === 4) orthBlock4(Q, m, W, coefs, n)
    else for (let c = 0; c < p; c++) orthAgainst(W[c], m, coefs[c])
    for (let r = 0; r < p; r++) {
      for (let c = 0; c < p; c++) {
        const v = 0.5 * (coefs[c][s + r] + coefs[r][s + c])
        T[(s + r) * ld + (s + c)] = v
      }
    }
    steps++
    // W の QR：W = Q_next R
    R.fill(0)
    const Qn = []
    for (let c = 0; c < p; c++) {
      const w = W[c]
      for (let pass = 0; pass < 2; pass++) {
        for (let r = 0; r < Qn.length; r++) {
          const q = Qn[r]
          let d = 0
          for (let t = 0; t < n; t++) d += q[t] * w[t]
          R[r * p + c] += d
          for (let t = 0; t < n; t++) w[t] -= d * q[t]
        }
      }
      let nn = 0
      for (let t = 0; t < n; t++) nn += w[t] * w[t]
      nn = Math.sqrt(nn)
      if (nn > 1e-11 * scaleRef && m + p <= n) {
        R[c * p + c] = nn
        for (let t = 0; t < n; t++) w[t] /= nn
        Qn.push(w)
      } else {
        // Krylov 空間が尽きた方向：R の対角を 0 にして、直交する乱数ベクトルで補う
        R[c * p + c] = 0
        Qn.push(m + p <= n ? randomUnitOrthogonal(Qn) : w)
      }
    }
    const noRoom = m + p > maxDim
    if ((steps % 2 === 0 && m >= k) || noRoom) {
      const rr = rayleighRitzWarm(T, ld, m, p, prev)
      prev = rr
      // 上位 k 個の Ritz 値（A⁻¹ の大きい方）
      const idx = []
      for (let i = 0; i < m; i++) idx.push(i)
      idx.sort((a, b) => rr.A[b * m + b] - rr.A[a * m + a])
      const top = idx.slice(0, k)
      let worst = 0
      for (const c of top) {
        const th = rr.A[c * m + c]
        let e2 = 0
        for (let r = 0; r < p; r++) {
          let sum = 0
          for (let cc = r; cc < p; cc++) sum += R[r * p + cc] * rr.V[c * m + (m - p + cc)]
          e2 += sum * sum
        }
        const est = Math.sqrt(e2) / Math.abs(th)
        if (est > worst) worst = est
      }
      if (worst < tol || noRoom) {
        converged = worst < tol
        finalRR = rr; topIdx = top
        break
      }
    }
    // 次のブロックを T に結合
    for (let r = 0; r < p; r++) {
      for (let c = r; c < p; c++) {
        const v = R[r * p + c]
        T[(m + r) * ld + (s + c)] = v
        T[(s + c) * ld + (m + r)] = v
      }
    }
    for (const q of Qn) Q.push(q)
  }

  // Ritz ベクトル x = Q y
  const m = finalRR.m
  const vecs = []
  for (const c of topIdx) {
    const x = new Float64Array(n)
    for (let l = 0; l < m; l++) {
      const y = finalRR.V[c * m + l]
      if (y === 0) continue
      const q = Q[l]
      for (let t = 0; t < n; t++) x[t] += y * q[t]
    }
    vecs.push(x)
  }
  const fin = finalizeModes(csr, plate, vecs)
  return { lambdas: fin.lambdas, residuals: fin.residuals, vectors: fin.vectors, n, k, steps, dims: m, converged, ms: now() - t0 }
}

/** Worker に連結する関数の一覧（順序は問わない）。 */
export const SOLVER_FUNCTIONS = [mulberry32, csrMatVec, applyModelOperator, bandCholesky, bandSolveInPlace, bandSolveBlock,
  orthBlock4, jacobiEigen, rayleighRitzWarm, denseEigen, finalizeModes, solveEigen]
