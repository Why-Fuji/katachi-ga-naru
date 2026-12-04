// synth.js — モード合成。固有ベクトルを打点で双線形補間し、減衰する正弦の和を複素回転の漸化式で作る。

export const SYNTH_RATE = 48000

/** 素材ごとの減衰：τ_k = τ0 / (1 + β f_k / f_1) */
export const MATERIALS = {
  drum: { tau0: 0.25, beta: 0.6, label: 'drum（皮）' },
  wood: { tau0: 0.7, beta: 0.9, label: 'wood（木）' },
  metal: { tau0: 2.0, beta: 0.12, label: 'metal（金属）' },
}

/**
 * ハンマーの硬さ：f_h = f_1·factor（その形の基本音に比例。柔らかいほど高いモードが鳴りにくい）。
 * 基本音に比例させるので、板や小さな形（f_1 が高い）でも soft で倍音が消え切らない。
 */
export const HAMMERS = {
  soft: { factor: 2.5, label: 'soft' },
  hard: { factor: 12.0, label: 'hard' },
}

/** 合成バッファのピーク（仕様：0.9 に正規化）。 */
export const PEAK = 0.9

/**
 * 打撃の強さ v∈[0,1]。波形（modeAmps・centroid・ピーク 0.9 の正規化）には影響させず、
 * 正規化の後に再生側で掛ける音量だけを変える（v=1 で 1、v=0 でも 0.25 は残す）。
 */
export function clampVelocity(v) {
  const x = Number(v)
  if (!Number.isFinite(x)) return 1
  return x < 0 ? 0 : x > 1 ? 1 : x
}
export function velocityGain(v) { return 0.25 + 0.75 * clampVelocity(v) }

/** f_h（Hz）：ハンマー soft/hard だけで決まる倍率をその形の基本音 f1 に掛ける。 */
export function hammerFrequency(f1, hammer) {
  const h = HAMMERS[hammer] || HAMMERS.soft
  return Math.max(1e-6, f1) * h.factor
}

/**
 * 節点値（行優先 (N+1)²、外部は 0）を (x,y) で双線形補間する。
 * vec は未知数の並び、index は節点→未知数番号（外部 -1）。
 */
export function sampleMode(vec, index, N, x, y) {
  const M = N + 1
  const gx = x * N, gy = y * N
  let i = Math.floor(gx), j = Math.floor(gy)
  if (i < 0) i = 0; if (j < 0) j = 0
  if (i > N - 1) i = N - 1; if (j > N - 1) j = N - 1
  const fx = gx - i, fy = gy - j
  const at = (ii, jj) => { const c = index[jj * M + ii]; return c >= 0 ? vec[c] : 0 }
  const v00 = fx === 1 && fy === 1 ? 0 : at(i, j)
  const v10 = fx === 0 ? 0 : at(i + 1, j)
  const v01 = fy === 0 ? 0 : at(i, j + 1)
  const v11 = fx === 0 || fy === 0 ? 0 : at(i + 1, j + 1)
  return v00 * (1 - fx) * (1 - fy) + v10 * fx * (1 - fy) + v01 * (1 - fx) * fy + v11 * fx * fy
}

/**
 * 打点 (x,y) の双線形補間で、未知数の節点が受け持つ重みの和（0〜1）。
 * 0 なら補間に使う 4 節点に未知数が無い（星の先端・捨てた連結成分など）＝叩いても何も鳴らない点。
 * sampleMode と同じ重みの規則を使う。
 */
export function cellSupport(index, N, x, y) {
  const M = N + 1
  const gx = x * N, gy = y * N
  let i = Math.floor(gx), j = Math.floor(gy)
  if (i < 0) i = 0; if (j < 0) j = 0
  if (i > N - 1) i = N - 1; if (j > N - 1) j = N - 1
  const fx = gx - i, fy = gy - j
  const has = (ii, jj) => (index[jj * M + ii] >= 0 ? 1 : 0)
  const w00 = fx === 1 && fy === 1 ? 0 : has(i, j) * (1 - fx) * (1 - fy)
  const w10 = fx === 0 ? 0 : has(i + 1, j) * fx * (1 - fy)
  const w01 = fy === 0 ? 0 : has(i, j + 1) * (1 - fx) * fy
  const w11 = fx === 0 || fy === 0 ? 0 : has(i + 1, j + 1) * fx * fy
  return w00 + w10 + w01 + w11
}

/** 打点でのモード振幅 a_k = φ_k(p)·exp(−(f_k/f_h)²) */
export function modeAmplitudes(phis, freqs, fh) {
  const a = new Array(phis.length)
  for (let k = 0; k < phis.length; k++) a[k] = phis[k] * Math.exp(-((freqs[k] / fh) ** 2))
  return a
}

export function decayTimes(freqs, material) {
  const m = MATERIALS[material] || MATERIALS.wood
  const f1 = freqs[0] > 0 ? freqs[0] : 1
  return freqs.map((f) => m.tau0 / (1 + (m.beta * f) / f1))
}

/**
 * 減衰する正弦の和を生成する。複素回転 z ← z·r·e^{iω/sr} で 1 サンプルずつ進め、Im(z) を足し込む。
 * 5ms のアタック窓（上げ余弦）を掛け、ピークを PEAK=0.9 に正規化する。
 * 鳴る成分が無い（全振幅 0、またはすべてナイキスト付近の上限 0.45·sr 以上）・非有限なら null。
 */
export function synthesize({ amps, freqs, taus, sampleRate = SYNTH_RATE, duration = 1.5 }) {
  const length = Math.max(1, Math.round(duration * sampleRate))
  const acc = new Float64Array(length)
  const nyq = nyquistLimit(sampleRate)
  for (let k = 0; k < amps.length; k++) {
    const a = amps[k]
    if (!(Math.abs(a) > 0) || !Number.isFinite(a) || !(freqs[k] > 0) || freqs[k] >= nyq || !(taus[k] > 0)) continue
    const w = (2 * Math.PI * freqs[k]) / sampleRate
    const r = Math.exp(-1 / (taus[k] * sampleRate))
    const cr = r * Math.cos(w), ci = r * Math.sin(w)
    let re = a, im = 0
    for (let n = 0; n < length; n++) {
      acc[n] += im
      const nr = re * cr - im * ci
      im = re * ci + im * cr
      re = nr
    }
  }
  const attack = Math.min(length, Math.round(0.005 * sampleRate))
  for (let n = 0; n < attack; n++) acc[n] *= 0.5 - 0.5 * Math.cos((Math.PI * n) / attack)
  let peakRaw = 0
  for (let n = 0; n < length; n++) { const v = Math.abs(acc[n]); if (v > peakRaw) peakRaw = v }
  if (!(peakRaw > 0) || !Number.isFinite(peakRaw)) return null
  const gain = PEAK / peakRaw
  const out = new Float32Array(length)
  let peak = 0, sum2 = 0
  for (let n = 0; n < length; n++) {
    const v = Math.fround(acc[n] * gain)
    out[n] = v
    const av = Math.abs(v)
    if (av > peak) peak = av
    sum2 += v * v
  }
  const win = Math.round(0.01 * sampleRate)
  const envelope = []
  for (let s = 0; s + win <= length; s += win) {
    let e = 0
    for (let n = s; n < s + win; n++) e += out[n] * out[n]
    envelope.push(Math.sqrt(e / win))
  }
  return { samples: out, sampleRate, length, peak, rms: Math.sqrt(sum2 / length), envelope }
}

/** 合成で鳴らせる周波数の上限（これ以上のモードはエイリアスを避けて捨てる）。 */
export function nyquistLimit(sampleRate = SYNTH_RATE) { return sampleRate * 0.45 }

export function spectralCentroid(amps, freqs) {
  let num = 0, den = 0
  for (let k = 0; k < amps.length; k++) { const a2 = amps[k] * amps[k]; num += freqs[k] * a2; den += a2 }
  return den > 0 ? num / den : 0
}
