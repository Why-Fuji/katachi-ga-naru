// motion.js — 打撃後の振動のスローモーション表示（決定的：時刻は固定 dt のフレーム数から取る）。
import { MATERIALS } from './synth.js'

/** 基本音を 1.1Hz に落として見せる。揺れのエネルギーがこの比を下回ったら止める。 */
export const VIS_F1 = 1.1
export const VIS_END = 0.035

/**
 * 打撃後の変位 u(x,t) = Σ a_k·e^{−t/τ'_k}·cos(2π·VIS_F1·(f_k/f_1)·t)·φ_k(x) の係数。
 * 時間は基本音が VIS_F1 Hz になるまで遅くし、減衰 τ'_k = T·τ_k/τ_1（T は素材の τ0 で決まる）で見える長さにする。
 * ls: 打撃の記録 { modeAmps, taus, freqs, material, frame, solId }、sol: 今の解。揺れが十分小さくなったら null。
 */
export function motionState(ls, sol, animFrames, frameDt) {
  if (!ls || !sol || ls.solId !== sol.id) return null
  const t = (animFrames - ls.frame) * frameDt
  if (t < 0) return null
  const mat = MATERIALS[ls.material] || MATERIALS.wood
  const T = 0.5 + 1.0 * mat.tau0
  const tau1 = ls.taus[0] > 0 ? ls.taus[0] : 1
  const k = Math.min(ls.modeAmps.length, sol.vectors.length)
  const coef = new Float64Array(k)
  let e0 = 0, e = 0
  for (let q = 0; q < k; q++) {
    const a = ls.modeAmps[q]
    const env = a * Math.exp(-t / (T * ls.taus[q] / tau1))
    coef[q] = env * Math.cos(2 * Math.PI * VIS_F1 * (ls.freqs[q] / ls.freqs[0]) * t)
    e0 += a * a; e += env * env
  }
  const E = e0 > 0 ? Math.sqrt(e / e0) : 0
  if (E < VIS_END) return null
  return { t, coef, E }
}

let motionBuf = null
/**
 * 節点ごとの変位を (N+1)² の配列に（外部は 0）。打撃直後（全成分が同位相）の最大変位で正規化し、
 * 揺れが小さくなっても形は保ったまま、alpha（不透明度の目安）で消えていく。
 */
export function motionField(ms, ls, sol, animFrames) {
  const { nodes, N } = sol.grid
  const M = N + 1
  if (!motionBuf || motionBuf.length !== M * M) motionBuf = new Float32Array(M * M)
  motionBuf.fill(0)
  const V = sol.vectors
  const k = ms.coef.length
  if (ls.u0 == null) {
    let u0 = 0
    for (let t = 0; t < nodes.length; t++) {
      let u = 0
      for (let q = 0; q < k; q++) u += ls.modeAmps[q] * V[q][t]
      if (Math.abs(u) > u0) u0 = Math.abs(u)
    }
    ls.u0 = u0 > 0 ? u0 : 1
  }
  const inv = 1 / (ls.u0 * Math.max(0.3, ms.E))
  for (let t = 0; t < nodes.length; t++) {
    let u = 0
    for (let q = 0; q < k; q++) u += ms.coef[q] * V[q][t]
    motionBuf[nodes[t]] = u * inv
  }
  const age = animFrames - ls.frame
  const fadeIn = Math.min(1, (age + 1) / 4)
  const alpha = fadeIn * Math.min(1, (ms.E - VIS_END) / 0.2)
  return { values: motionBuf, N, alpha }
}
