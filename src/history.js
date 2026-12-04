// history.js — 歪み d の履歴：解けた d ごとに、倍音比 f_k/f_1 と「整数倍音からのずれ」を残す。
// 同じ元の形・モデル・格子・モード数のあいだだけ溜め、どれかが変わったら捨てる。
// スペクトル帯に、ずれの折れ線と各モードの比の軌跡（モードの交差・回避交差）として描く。

/** 膜も板も f ∝ √λ（板の λ は A=L² の固有値）。 */
export function harmonicRatios(lambdas) {
  if (!lambdas.length || !(lambdas[0] > 0)) return []
  const f1 = Math.sqrt(lambdas[0])
  return lambdas.map((l) => Math.sqrt(l) / f1)
}

/** 最も近い整数比からのずれの平均（基本音を除く全モード）。 */
export function harmonicDeviation(ratios) {
  if (ratios.length < 2) return 0
  let s = 0
  for (let k = 1; k < ratios.length; k++) s += Math.abs(ratios[k] - Math.round(ratios[k]))
  return s / (ratios.length - 1)
}

export function createDeviationHistory() {
  let key = null, base = null
  let pts = new Map() // d → { dev, ratios }
  let at = null

  return {
    /** problem: { base, model, N, k, distortion } */
    record(problem, lambdas) {
      const kk = `${problem.model}|${problem.N}|${problem.k}`
      if (base !== problem.base || key !== kk) {
        base = problem.base
        key = kk
        pts = new Map()
      }
      const d = Math.round((problem.distortion || 0) * 1000) / 1000
      const ratios = harmonicRatios(lambdas)
      pts.set(d, { dev: harmonicDeviation(ratios), ratios })
      at = d
    },
    /** [[d, dev]] を d の昇順で。 */
    deviations() {
      return [...pts.entries()].sort((a, b) => a[0] - b[0]).map(([d, v]) => [d, v.dev])
    },
    /** [[d, ratios]] を d の昇順で。 */
    trails() {
      return [...pts.entries()].sort((a, b) => a[0] - b[0]).map(([d, v]) => [d, v.ratios])
    },
    get at() { return at },
    get size() { return pts.size },
  }
}
