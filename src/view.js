// view.js — Canvas 描画：符号付きカラーマップ、節線（マーチングスクエアの零等値線）、輪郭、内部節点、打点と波紋。
import { pointInPolygon, closingInfo } from './shape.js'

const BASE = [20, 23, 30]
const POS = [238, 84, 62]
const NEG = [62, 130, 242]

/**
 * 零等値線をマーチングスクエアで求める。values は (N+1)² の行優先（外部は NaN）。
 * 絶対値が最大の 1e-9 倍未満の値は 0 とみなし、0 は正側に分類する（対称な節線が格子線上にきれいに乗る）。
 */
export function marchingZero(values, N, polygon = null) {
  const M = N + 1
  let mx = 0
  for (let s = 0; s < values.length; s++) { const v = values[s]; if (v === v && Math.abs(v) > mx) mx = Math.abs(v) }
  const segs = []
  if (!(mx > 0)) return segs
  const eps = 1e-9 * mx
  const snap = (v) => (Math.abs(v) < eps ? 0 : v)
  const h = 1 / N
  const extend = !!(polygon && polygon.length >= 3)
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const raw = [values[j * M + i], values[j * M + i + 1], values[(j + 1) * M + i + 1], values[(j + 1) * M + i]]
      let missing = 0
      for (let c = 0; c < 4; c++) if (raw[c] !== raw[c]) missing++
      if (missing === 4) continue
      const boundaryCell = missing > 0
      if (boundaryCell) {
        // 輪郭をまたぐセル：外部の角を、セル内で隣り合う内部の角の値で埋める（符号の並びを保つ定数外挿）。
        // 1角しか内部に無いセルは全角が同符号になるので線は出ない。得た線分は輪郭で切り取る。
        if (!extend || missing === 3) continue
        const filled = raw.slice()
        for (let c = 0; c < 4; c++) {
          if (raw[c] === raw[c]) continue
          const p = raw[(c + 3) % 4], q = raw[(c + 1) % 4]
          const okP = p === p, okQ = q === q
          filled[c] = okP && okQ ? (p + q) / 2 : okP ? p : q
        }
        for (let c = 0; c < 4; c++) raw[c] = filled[c]
      }
      const a = [snap(raw[0]), snap(raw[1]), snap(raw[2]), snap(raw[3])]
      const before = segs.length
      cellSegments(a, i * h, j * h, h, segs)
      if (boundaryCell) {
        // 輪郭の外に出た部分を切り落とす
        let w = before
        for (let r = before; r < segs.length; r++) {
          const c = clipSegment(segs[r], polygon)
          if (c) segs[w++] = c
        }
        segs.length = w
      }
    }
  }
  return segs
}

/** 線分の端点が輪郭の外なら、内側の端点との間の二分法で輪郭上へ寄せる。両端が外なら捨てる。 */
function clipSegment(s, poly) {
  const p = [s[0], s[1]], q = [s[2], s[3]]
  const inP = pointInPolygon(p[0], p[1], poly), inQ = pointInPolygon(q[0], q[1], poly)
  if (inP && inQ) return s
  if (!inP && !inQ) return null
  const inside = inP ? p : q, outside = inP ? q : p
  let lo = 0, hi = 1 // lo: 内側, hi: 外側（inside からのパラメータ）
  for (let it = 0; it < 40; it++) {
    const m = 0.5 * (lo + hi)
    const x = inside[0] + (outside[0] - inside[0]) * m, y = inside[1] + (outside[1] - inside[1]) * m
    if (pointInPolygon(x, y, poly)) lo = m; else hi = m
  }
  const e = [inside[0] + (outside[0] - inside[0]) * lo, inside[1] + (outside[1] - inside[1]) * lo]
  if (Math.hypot(e[0] - inside[0], e[1] - inside[1]) < 1e-12) return null
  return inP ? [p[0], p[1], e[0], e[1]] : [e[0], e[1], q[0], q[1]]
}

/** 1セル分のマーチングスクエア。a は角の値（左下・右下・右上・左上）、(x0,y0) は左下の座標。 */
function cellSegments(a, x0, y0, h, segs) {
  const s = [a[0] >= 0, a[1] >= 0, a[2] >= 0, a[3] >= 0]
  const idx = (s[0] ? 1 : 0) | (s[1] ? 2 : 0) | (s[2] ? 4 : 0) | (s[3] ? 8 : 0)
  if (idx === 0 || idx === 15) return
  const P = [[x0, y0], [x0 + h, y0], [x0 + h, y0 + h], [x0, y0 + h]]
  // 辺 e: 角 e と角 (e+1)%4 の間
  const cross = (e) => {
    const c0 = e, c1 = (e + 1) % 4
    const t = a[c0] / (a[c0] - a[c1])
    return [P[c0][0] + (P[c1][0] - P[c0][0]) * t, P[c0][1] + (P[c1][1] - P[c0][1]) * t]
  }
  const edges = []
  for (let e = 0; e < 4; e++) if (s[e] !== s[(e + 1) % 4]) edges.push(e)
  if (edges.length === 2) {
    const p = cross(edges[0]), q = cross(edges[1])
    segs.push([p[0], p[1], q[0], q[1]])
  } else if (edges.length === 4) {
    // 鞍点セル：中心値の符号で結び方を決める
    const center = (a[0] + a[1] + a[2] + a[3]) / 4
    const cPos = center >= 0
    let pairs
    if (idx === 5) pairs = cPos ? [[0, 1], [2, 3]] : [[3, 0], [1, 2]]
    else pairs = cPos ? [[3, 0], [1, 2]] : [[0, 1], [2, 3]]
    for (const [e1, e2] of pairs) {
      const p = cross(e1), q = cross(e2)
      segs.push([p[0], p[1], q[0], q[1]])
    }
  }
}

/**
 * 符号付きの値 v∈[-1,1]（モードごとに max|φ| で正規化済み）→ 色。
 * 強度はガンマ 0.5 で持ち上げる：星や L 字の先端のように振幅が最大の 1 割しかない所でも、
 * 地の色から 3 割ほど離れて青・赤がはっきり読める。強い所は少し明るい色へ寄せて、山の頂も見分ける。
 */
const GAMMA = 0.5
const POS_HI = [255, 176, 140]
const NEG_HI = [150, 196, 255]
function colorFor(v, out, o) {
  const t = Math.min(1, Math.abs(v))
  const e = Math.pow(t, GAMMA)
  const C = v >= 0 ? POS : NEG
  const H = v >= 0 ? POS_HI : NEG_HI
  // 振幅の大きい 2 割だけ明るい色へ（頂の位置が分かる）
  const hi = t > 0.8 ? ((t - 0.8) / 0.2) ** 2 * 0.45 : 0
  // 等高線のかすかな縞
  const band = 0.955 + 0.045 * Math.cos(2 * Math.PI * t * 5)
  for (let c = 0; c < 3; c++) {
    const base = BASE[c] + (C[c] - BASE[c]) * e
    out[o + c] = (base + (H[c] - base) * hi) * band
  }
  out[o + 3] = 255
}

/** colorFor の表引き版（v∈[-1,1] を 4096 段に量子化）。1 画素ごとの pow・cos を避ける。 */
const LUT_N = 4096
const COLOR_LUT = (() => {
  const lut = new Uint8ClampedArray(LUT_N * 4)
  for (let q = 0; q < LUT_N; q++) colorFor((q / (LUT_N - 1)) * 2 - 1, lut, q * 4)
  return lut
})()
function colorLut(v, out, o) {
  const c = v > 1 ? 1 : v < -1 ? -1 : v === v ? v : 0
  const q = ((c + 1) * 0.5 * (LUT_N - 1) + 0.5) | 0
  const p = q * 4
  out[o] = COLOR_LUT[p]; out[o + 1] = COLOR_LUT[p + 1]; out[o + 2] = COLOR_LUT[p + 2]; out[o + 3] = 255
}

/**
 * モード一覧の小さな図（符号付きカラーマップ＋節線の明るい筋）。canvas の CSS サイズ×dpr で描く。
 * mask は thumbMask() で作った「輪郭の内側か」の配列（全モードで共有）。
 */
export function thumbMask(polygon, T) {
  const b = polyBox(polygon)
  const mask = new Uint8Array(T * T)
  for (let py = 0; py < T; py++) {
    const y = b.y1 - ((py + 0.5) / T) * b.s
    for (let px = 0; px < T; px++) {
      const x = b.x0 + ((px + 0.5) / T) * b.s
      mask[py * T + px] = pointInPolygon(x, y, polygon) ? 1 : 0
    }
  }
  return { mask, box: b, T }
}

function polyBox(polygon) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const [x, y] of polygon) {
    if (x < x0) x0 = x; if (x > x1) x1 = x
    if (y < y0) y0 = y; if (y > y1) y1 = y
  }
  const s = Math.max(x1 - x0, y1 - y0) * 1.08 + 1e-9
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2
  return { x0: cx - s / 2, y1: cy + s / 2, s }
}

export function renderThumb(tc, values, N, m, linePx = 1.1) {
  const T = m.T
  if (tc.width !== T || tc.height !== T) { tc.width = T; tc.height = T }
  const c = tc.getContext('2d')
  const img = c.createImageData(T, T)
  const d = img.data
  const M = N + 1
  let mx = 0
  for (let s = 0; s < values.length; s++) { const v = values[s]; if (v === v && Math.abs(v) > mx) mx = Math.abs(v) }
  const inv = mx > 0 ? 1 / mx : 0
  const val = (s) => { const v = values[s]; return v === v ? v * inv : 0 }
  const { box: b } = m
  const lineW = linePx / T // 節線の半幅（図の一辺に対する比。linePx ピクセル）
  for (let py = 0; py < T; py++) {
    const y = b.y1 - ((py + 0.5) / T) * b.s
    const gy = Math.min(N - 1e-9, Math.max(0, y * N))
    const j = Math.floor(gy), fy = gy - j
    for (let px = 0; px < T; px++) {
      const o = (py * T + px) * 4
      if (!m.mask[py * T + px]) { d[o + 3] = 0; continue }
      const x = b.x0 + ((px + 0.5) / T) * b.s
      const gx = Math.min(N - 1e-9, Math.max(0, x * N))
      const i = Math.floor(gx), fx = gx - i
      const v = (val(j * M + i) * (1 - fx) + val(j * M + i + 1) * fx) * (1 - fy) +
        (val((j + 1) * M + i) * (1 - fx) + val((j + 1) * M + i + 1) * fx) * fy
      colorFor(v, d, o)
      // 節線：符号が入れ替わるセルの中だけ、零点の近くを明るく（勾配で割って太さをそろえる）。
      // 縁（膜では φ=0）が線に見えないよう、外部の角を含むセルは対象外。
      const r0 = values[j * M + i], r1 = values[j * M + i + 1], r2 = values[(j + 1) * M + i], r3 = values[(j + 1) * M + i + 1]
      if (!(r0 === r0 && r1 === r1 && r2 === r2 && r3 === r3)) continue
      const pos = (r0 > 0) + (r1 > 0) + (r2 > 0) + (r3 > 0)
      if (pos === 0 || pos === 4) continue
      const gxv = (val(j * M + i + 1) - val(j * M + i)) * (1 - fy) + (val((j + 1) * M + i + 1) - val((j + 1) * M + i)) * fy
      const gyv = (val((j + 1) * M + i) - val(j * M + i)) * (1 - fx) + (val((j + 1) * M + i + 1) - val(j * M + i + 1)) * fx
      const g = Math.hypot(gxv, gyv) * N * b.s
      const dist = g > 1e-9 ? Math.abs(v) / g : 1
      if (dist < lineW) {
        const w = 1 - dist / lineW
        d[o] += (246 - d[o]) * w; d[o + 1] += (241 - d[o + 1]) * w; d[o + 2] += (223 - d[o + 2]) * w
      }
    }
  }
  c.putImageData(img, 0, 0)
}

/**
 * 倍音比のスペクトル図：横軸 f_k/f_1、整数比（調和倍音）の目盛に各モードを縦線で並べる。
 * 線の高さは最後の打撃での振幅（ghost＝打撃直後、live＝いまの減衰後）。整数比に近いモードは金色。
 * 戻り値の hit(x) で CSS 座標 x に最も近いモード番号を返す。
 */
export function drawSpectrum(cv, data) {
  const dpr = window.devicePixelRatio || 1
  const cw = cv.clientWidth, ch = cv.clientHeight
  if (!(cw > 0 && ch > 0)) return null
  const W = Math.max(1, Math.round(cw * dpr)), H = Math.max(1, Math.round(ch * dpr))
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H }
  const c = cv.getContext('2d')
  c.setTransform(1, 0, 0, 1, 0, 0)
  c.clearRect(0, 0, W, H)
  c.setTransform(dpr, 0, 0, dpr, 0, 0)
  const { ratios } = data
  if (!ratios || !ratios.length) return null
  const rMax = Math.max(4, Math.ceil(ratios[ratios.length - 1] * 1.04 + 0.05))
  const left = 10, right = cw - 10, top = 20, bottom = ch - 14
  const X = (r) => left + ((r - 0.6) / (rMax - 0.6)) * (right - left)
  const step = rMax <= 8 ? 1 : rMax <= 16 ? 2 : rMax <= 40 ? 5 : 10
  c.font = '10px system-ui, sans-serif'
  c.textAlign = 'center'
  c.textBaseline = 'alphabetic'
  // 整数比の目盛
  for (let n = 1; n <= rMax; n++) {
    const x = Math.round(X(n)) + 0.5
    c.strokeStyle = n === 1 ? 'rgba(255,217,138,0.35)' : 'rgba(255,255,255,0.10)'
    c.lineWidth = 1
    c.beginPath(); c.moveTo(x, top - 2); c.lineTo(x, bottom); c.stroke()
    if (n === 1 || n % step === 0) { c.fillStyle = '#6f6c64'; c.fillText('×' + n, x, ch - 3) }
  }
  c.strokeStyle = 'rgba(255,255,255,0.18)'
  c.beginPath(); c.moveTo(left, bottom + 0.5); c.lineTo(right, bottom + 0.5); c.stroke()
  const hgt = bottom - top
  // 歪み d の履歴から各モードの f_k/f_1 の軌跡（縦軸 d：上が 0、下が 1）。モードが近づいて離れる
  // （回避交差）・整数の目盛から離れていく様子が、和音から金属音への変わり目として見える。
  const trails = data.trails
  if (trails && trails.length >= 2) {
    const Y = (d) => top + d * hgt
    c.save()
    c.beginPath(); c.rect(left, top - 1, right - left, hgt + 2); c.clip()
    const K = ratios.length
    for (let k = 1; k < K; k++) {
      const sel = k === data.selected
      c.strokeStyle = sel ? 'rgba(255,217,138,0.75)' : 'rgba(150,190,255,0.30)'
      c.lineWidth = sel ? 1.4 : 1
      c.beginPath()
      let started = false
      for (const [d, rs] of trails) {
        if (!rs || k >= rs.length) { started = false; continue }
        const x = X(rs[k]), y = Y(d)
        if (!started) { c.moveTo(x, y); started = true } else c.lineTo(x, y)
      }
      c.stroke()
    }
    if (data.historyAt != null) {
      const y = Math.round(Y(data.historyAt)) + 0.5
      c.setLineDash([3, 3])
      c.strokeStyle = 'rgba(233,228,212,0.35)'
      c.lineWidth = 1
      c.beginPath(); c.moveTo(left, y); c.lineTo(right, y); c.stroke()
      c.setLineDash([])
    }
    c.restore()
  }
  const xs = []
  for (let k = 0; k < ratios.length; k++) {
    const r = ratios[k]
    const x = X(r)
    xs.push(x)
    const near = Math.abs(r - Math.round(r)) < 0.02
    const sel = k === data.selected
    // 全モードの位置（薄い線）
    c.strokeStyle = sel ? 'rgba(255,217,138,0.55)' : 'rgba(233,228,212,0.16)'
    c.lineWidth = sel ? 1.5 : 1
    c.beginPath(); c.moveTo(x, top); c.lineTo(x, bottom); c.stroke()
    const g = data.ghost ? data.ghost[k] : 0
    const l = data.live ? data.live[k] : 0
    // 合成の上限（0.45·sr）以上で捨てたモード：赤い破線と ⊘
    if (data.dropped && data.dropped[k]) {
      c.save()
      c.setLineDash([2, 3])
      c.strokeStyle = 'rgba(255,120,100,0.75)'
      c.lineWidth = 1
      c.beginPath(); c.moveTo(x, top); c.lineTo(x, bottom); c.stroke()
      c.setLineDash([])
      c.beginPath(); c.arc(x, bottom - 5, 3.2, 0, 2 * Math.PI); c.moveTo(x - 2.3, bottom - 2.7); c.lineTo(x + 2.3, bottom - 7.3); c.stroke()
      c.restore()
    }
    if (g > 0) {
      c.fillStyle = 'rgba(233,228,212,0.22)'
      c.fillRect(x - 2, bottom - g * hgt, 4, g * hgt)
    }
    if (l > 0) {
      c.fillStyle = near ? '#ffd98a' : '#ff9d6b'
      c.fillRect(x - 2, bottom - l * hgt, 4, l * hgt)
    }
    // 節線上で打って鳴らないモードは × 印
    if (data.nodal && data.nodal[k]) {
      c.strokeStyle = '#f6f1df'
      c.lineWidth = 1.2
      c.beginPath(); c.moveTo(x - 3, bottom - 7); c.lineTo(x + 3, bottom - 1); c.moveTo(x + 3, bottom - 7); c.lineTo(x - 3, bottom - 1); c.stroke()
    }
    if (sel) {
      c.fillStyle = '#ffd98a'
      c.beginPath(); c.moveTo(x - 4, top - 8); c.lineTo(x + 4, top - 8); c.lineTo(x, top - 2); c.closePath(); c.fill()
    }
  }
  c.textAlign = 'left'
  c.fillStyle = '#8d8a80'
  c.fillText('f / f₁', left, 11)
  // 調和性：振幅で重み付けした「最も近い整数比からのずれ」
  let tx = left + 40
  if (data.inharm) {
    c.fillStyle = data.inharmColor || '#8d8a80'
    c.fillText(data.inharm, tx, 11)
    tx += c.measureText(data.inharm).width + 12
  }
  // 歪みスライダーの履歴：横軸 d∈[0,1]、縦軸 整数倍音からのずれ（0〜0.3）。和音→金属音への移り変わりを残す
  const hist = data.history
  const legendW = 118
  const hw = Math.min(150, right - legendW - tx - 34)
  if (hist && hist.length >= 1 && hw >= 50) {
    const hx0 = tx + 22, hy0 = 2, hh = 14
    const HX = (d) => hx0 + d * hw
    const HY = (v) => hy0 + hh - Math.min(1, v / 0.3) * hh
    c.fillStyle = '#6f6c64'
    c.fillText('d→', tx, 11)
    c.strokeStyle = 'rgba(255,255,255,0.12)'
    c.lineWidth = 1
    c.strokeRect(hx0 - 0.5, hy0 - 0.5, hw + 1, hh + 1)
    // 0.04（和音らしい）と 0.15（金属的）の目安
    for (const [v, col] of [[0.04, 'rgba(255,217,138,0.25)'], [0.15, 'rgba(255,157,107,0.25)']]) {
      c.strokeStyle = col
      c.beginPath(); c.moveTo(hx0, Math.round(HY(v)) + 0.5); c.lineTo(hx0 + hw, Math.round(HY(v)) + 0.5); c.stroke()
    }
    c.lineWidth = 1.3
    c.strokeStyle = '#d9c9a0'
    c.beginPath()
    hist.forEach(([d, v], i) => { if (i === 0) c.moveTo(HX(d), HY(v)); else c.lineTo(HX(d), HY(v)) })
    c.stroke()
    if (data.historyAt != null) {
      const cur = hist.find((p) => Math.abs(p[0] - data.historyAt) < 1e-9)
      if (cur) {
        c.fillStyle = cur[1] < 0.04 ? '#ffd98a' : cur[1] > 0.15 ? '#ff9d6b' : '#e9e4d4'
        c.beginPath(); c.arc(HX(cur[0]), HY(cur[1]), 2.4, 0, 2 * Math.PI); c.fill()
      }
    }
  }
  return { hit: (px) => { let best = -1, bd = Infinity; xs.forEach((x, k) => { const d = Math.abs(x - px); if (d < bd) { bd = d; best = k } }); return bd <= 8 ? best : -1 } }
}

export function createView(canvas) {
  const ctx = canvas.getContext('2d')
  const layer = document.createElement('canvas')
  const lctx = layer.getContext('2d')
  const cmap = document.createElement('canvas')
  const cctx = cmap.getContext('2d')
  let dpr = 1
  let cssW = 0, cssH = 0
  let box = { ox: 0, oy: 0, size: 1 }
  let layerKey = null
  let sizeVersion = 0

  function resize() {
    dpr = window.devicePixelRatio || 1
    const r = canvas.getBoundingClientRect()
    cssW = canvas.clientWidth || r.width
    cssH = canvas.clientHeight || r.height
    const w = Math.max(1, Math.round(cssW * dpr)), h = Math.max(1, Math.round(cssH * dpr))
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w; canvas.height = h
      sizeVersion++
    }
    const pad = Math.max(6, Math.min(cssW, cssH) * 0.012)
    const size = Math.max(10, Math.min(cssW, cssH) - 2 * pad)
    box = { ox: (cssW - size) / 2, oy: (cssH - size) / 2, size }
    return sizeVersion
  }

  // 定義域 [0,1]²（y 上向き）→ CSS ピクセル
  const toPx = (x, y) => [box.ox + x * box.size, box.oy + (1 - y) * box.size]
  const toDomain = (clientX, clientY) => {
    const r = canvas.getBoundingClientRect()
    const px = clientX - r.left, py = clientY - r.top
    return [(px - box.ox) / box.size, 1 - (py - box.oy) / box.size]
  }

  function polyPath(c, poly) {
    c.beginPath()
    poly.forEach(([x, y], i) => { const [px, py] = toPx(x, y); if (i === 0) c.moveTo(px, py); else c.lineTo(px, py) })
    c.closePath()
  }

  function renderColormap(values, N) {
    const S = Math.max(8, Math.round(box.size * dpr))
    if (cmap.width !== S || cmap.height !== S) { cmap.width = S; cmap.height = S }
    const img = cctx.createImageData(S, S)
    const d = img.data
    const M = N + 1
    let mx = 0
    for (let s = 0; s < values.length; s++) { const v = values[s]; if (v === v && Math.abs(v) > mx) mx = Math.abs(v) }
    const inv = mx > 0 ? 1 / mx : 0
    const g = new Float32Array(values.length)
    for (let s = 0; s < values.length; s++) { const v = values[s]; g[s] = v === v ? v * inv : 0 }
    for (let py = 0; py < S; py++) {
      const y = 1 - (py + 0.5) / S
      const gy = y * N
      let j = Math.floor(gy); if (j > N - 1) j = N - 1; if (j < 0) j = 0
      const fy = gy - j
      const r0 = j * M, r1 = (j + 1) * M
      for (let px = 0; px < S; px++) {
        const x = (px + 0.5) / S
        const gx = x * N
        let i = Math.floor(gx); if (i > N - 1) i = N - 1; if (i < 0) i = 0
        const fx = gx - i
        const v = (g[r0 + i] * (1 - fx) + g[r0 + i + 1] * fx) * (1 - fy) + (g[r1 + i] * (1 - fx) + g[r1 + i + 1] * fx) * fy
        colorLut(v, d, (py * S + px) * 4)
      }
    }
    cctx.putImageData(img, 0, 0)
  }

  /** 形・モードが変わったときだけ作り直す静的レイヤ。 */
  function buildLayer(scene) {
    if (layer.width !== canvas.width || layer.height !== canvas.height) { layer.width = canvas.width; layer.height = canvas.height }
    const c = lctx
    c.setTransform(1, 0, 0, 1, 0, 0)
    c.clearRect(0, 0, layer.width, layer.height)
    c.setTransform(dpr, 0, 0, dpr, 0, 0)
    // 定義域の枠と格子の気配
    c.fillStyle = '#0d0f14'
    c.fillRect(box.ox, box.oy, box.size, box.size)
    c.strokeStyle = 'rgba(255,255,255,0.05)'
    c.lineWidth = 1
    c.beginPath()
    for (let q = 1; q < 10; q++) {
      const t = q / 10
      c.moveTo(box.ox + t * box.size, box.oy); c.lineTo(box.ox + t * box.size, box.oy + box.size)
      c.moveTo(box.ox, box.oy + t * box.size); c.lineTo(box.ox + box.size, box.oy + t * box.size)
    }
    c.stroke()
    const poly = scene.polygon
    if (!poly || poly.length < 3) return
    // カラーマップ（輪郭で切り抜く）
    c.save()
    polyPath(c, poly)
    c.clip()
    if (scene.modeValues) {
      renderColormap(scene.modeValues, scene.N)
      c.imageSmoothingEnabled = true
      c.drawImage(cmap, box.ox, box.oy, box.size, box.size)
    } else {
      c.fillStyle = '#1a1e27'
      c.fillRect(box.ox, box.oy, box.size, box.size)
    }
    // 内部節点（未知数）
    if (scene.nodes && scene.N) {
      const N = scene.N, M = N + 1
      const step = box.size / N
      const r = Math.max(0.6, Math.min(1.4, step * 0.09))
      c.fillStyle = scene.modeValues ? 'rgba(255,255,255,0.10)' : 'rgba(255,255,255,0.22)'
      c.beginPath()
      for (let t = 0; t < scene.nodes.length; t++) {
        const s = scene.nodes[t]
        const i = s % M, j = (s - i) / M
        const [px, py] = toPx(i / N, j / N)
        c.moveTo(px + r, py); c.arc(px, py, r, 0, 2 * Math.PI)
      }
      c.fill()
    }
    // 捨てた連結成分（内側だが最大の 4 連結成分ではない節点）：斜線で「解析対象外」と示す
    if (scene.dropped && scene.dropped.length && scene.N) {
      const N = scene.N, M = N + 1
      const step = box.size / N
      c.fillStyle = 'rgba(9,10,13,0.55)'
      c.beginPath()
      for (let t = 0; t < scene.dropped.length; t++) {
        const s = scene.dropped[t]
        const i = s % M, j = (s - i) / M
        const [px, py] = toPx(i / N, j / N)
        c.rect(px - step / 2, py - step / 2, step, step)
      }
      c.fill()
      c.save()
      c.clip()
      c.strokeStyle = 'rgba(233,228,212,0.28)'
      c.lineWidth = 1
      c.beginPath()
      const span = box.size
      for (let q = -span; q < span; q += 6) {
        c.moveTo(box.ox + q, box.oy + span); c.lineTo(box.ox + q + span, box.oy)
      }
      c.stroke()
      c.restore()
    }
    c.restore()
    // 節線
    if (scene.nodal && scene.nodal.length) {
      c.save()
      c.lineCap = 'round'
      c.lineJoin = 'round'
      c.beginPath()
      for (const [x1, y1, x2, y2] of scene.nodal) {
        const [a, b] = toPx(x1, y1), [e, f] = toPx(x2, y2)
        c.moveTo(a, b); c.lineTo(e, f)
      }
      c.strokeStyle = 'rgba(10,12,16,0.55)'
      c.lineWidth = 4.2
      c.stroke()
      c.strokeStyle = '#f6f1df'
      c.lineWidth = 1.8
      c.stroke()
      c.restore()
    }
    // 輪郭
    c.save()
    polyPath(c, poly)
    c.strokeStyle = 'rgba(0,0,0,0.6)'
    c.lineWidth = 5
    c.lineJoin = 'round'
    c.stroke()
    c.strokeStyle = '#e9e4d4'
    c.lineWidth = 2
    c.stroke()
    c.restore()
  }

  /**
   * 揺れている面（節点値 (N+1)²、[-1,1] 程度）を (N+1)×(N+1) の小さな灰色の画像に塗る（0 が中間の灰色）。
   * 拡大は drawImage の補間に任せ、soft-light で重ねるので、下のモード図の色相は変えずに明るさだけが揺れる。
   */
  const mcan = document.createElement('canvas')
  const mctx = mcan.getContext('2d')
  let mimg = null
  function renderMotion(values, N, gain) {
    const M = N + 1
    if (mcan.width !== M || mcan.height !== M) { mcan.width = M; mcan.height = M; mimg = null }
    if (!mimg) mimg = mctx.createImageData(M, M)
    const d = mimg.data
    for (let j = 0; j < M; j++) {
      const row = (N - j) * M // 画像の上が y=1
      for (let i = 0; i < M; i++) {
        const raw = values[j * M + i]
        const v = raw > 1 ? 1 : raw < -1 ? -1 : raw === raw ? raw : 0
        // 符号を保ったまま小さな揺れも見えるよう平方根で持ち上げる
        const s = v >= 0 ? Math.sqrt(v) : -Math.sqrt(-v)
        const g = 128 + 118 * gain * s
        const o = (row + i) * 4
        d[o] = g; d[o + 1] = g; d[o + 2] = g; d[o + 3] = 255
      }
    }
    mctx.putImageData(mimg, 0, 0)
  }

  function strokeNodal(c, segs, alpha) {
    if (!segs || !segs.length) return
    c.save()
    c.lineCap = 'round'
    c.beginPath()
    for (const [x1, y1, x2, y2] of segs) {
      const [a, b] = toPx(x1, y1), [e, f] = toPx(x2, y2)
      c.moveTo(a, b); c.lineTo(e, f)
    }
    c.strokeStyle = `rgba(246,241,223,${alpha.toFixed(3)})`
    c.lineWidth = 1.4
    c.setLineDash([5, 4])
    c.stroke()
    c.restore()
  }

  /**
   * 打撃後の揺れを、選択モードのカラーマップの上に明るさの変調として重ねる（soft-light 合成）。
   * 全体を暗くせず色相も変えないので、揺れているあいだも節線と符号の色（青・赤）が読める。
   * soft-light が使えない環境では弱い不透明度の灰色で代用する。
   */
  const MOTION_GAIN = 0.95
  let softLight = null
  function drawMotion(scene) {
    const m = scene.motion
    const a = Math.max(0, Math.min(1, m.alpha))
    renderMotion(m.values, m.N, MOTION_GAIN * a)
    const cell = box.size / m.N
    ctx.save()
    polyPath(ctx, scene.polygon)
    ctx.clip()
    if (softLight === null) {
      ctx.globalCompositeOperation = 'soft-light'
      softLight = ctx.globalCompositeOperation === 'soft-light'
      ctx.globalCompositeOperation = 'source-over'
    }
    if (softLight) ctx.globalCompositeOperation = 'soft-light'
    else ctx.globalAlpha = 0.3
    ctx.imageSmoothingEnabled = true
    // 2 回重ねて変調を強める（中間の灰色は何度重ねても変化しない）
    ctx.drawImage(mcan, box.ox - 0.5 * cell, box.oy - 0.5 * cell, box.size + cell, box.size + cell)
    if (softLight) ctx.drawImage(mcan, box.ox - 0.5 * cell, box.oy - 0.5 * cell, box.size + cell, box.size + cell)
    ctx.restore()
    // 選んだモードの節線は揺れの上にも描き直す（そのモードが鳴っていない場所が分かる）
    strokeNodal(ctx, scene.nodal, 0.55 + 0.4 * a)
    ctx.save()
    polyPath(ctx, scene.polygon)
    ctx.strokeStyle = '#e9e4d4'
    ctx.lineWidth = 2
    ctx.lineJoin = 'round'
    ctx.stroke()
    ctx.restore()
  }

  function draw(scene) {
    const sv = resize()
    const key = scene.layerKey + '|' + sv
    if (key !== layerKey) { buildLayer(scene); layerKey = key }
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.fillStyle = '#090a0d'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(layer, 0, 0)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    if (scene.motion && scene.polygon && scene.polygon.length >= 3) drawMotion(scene)
    // 打点と波紋
    if (scene.strike && scene.polygon) {
      const { x, y, alpha, age } = scene.strike
      const [px, py] = toPx(x, y)
      if (alpha > 0) {
        ctx.save()
        polyPath(ctx, scene.polygon)
        ctx.clip()
        for (let r = 0; r < 5; r++) {
          const rad = (age * 0.55 - r * 0.06) * box.size
          if (rad <= 0) continue
          ctx.beginPath()
          ctx.arc(px, py, rad, 0, 2 * Math.PI)
          ctx.strokeStyle = `rgba(255,236,170,${(alpha * (0.8 - r * 0.15)).toFixed(3)})`
          ctx.lineWidth = 2.4 - r * 0.4
          ctx.stroke()
        }
        ctx.restore()
      }
      ctx.beginPath()
      ctx.arc(px, py, 5 + 6 * alpha, 0, 2 * Math.PI)
      ctx.strokeStyle = `rgba(255,236,170,${(0.45 + 0.55 * alpha).toFixed(3)})`
      ctx.lineWidth = 1.6
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(px, py, 2.4, 0, 2 * Math.PI)
      ctx.fillStyle = '#fff4cf'
      ctx.fill()
    }
    // 描画中の経路
    if (scene.drawPath && scene.drawPath.length > 1) {
      ctx.save()
      ctx.beginPath()
      scene.drawPath.forEach(([x, y], i) => { const [px, py] = toPx(x, y); if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py) })
      ctx.strokeStyle = '#ffe9a8'
      ctx.lineWidth = 2.5
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.setLineDash([])
      ctx.stroke()
      // 始点の輪：離せば閉じられる距離まで戻ってきたら塗りつぶし、閉じる辺を破線で示す
      const path = scene.drawPath
      const { closable } = path.length > 8 ? closingInfo(path) : { closable: false }
      const [sx, sy] = toPx(path[0][0], path[0][1])
      const [ex, ey] = toPx(path[path.length - 1][0], path[path.length - 1][1])
      if (closable) {
        ctx.beginPath()
        ctx.moveTo(ex, ey); ctx.lineTo(sx, sy)
        ctx.setLineDash([4, 4])
        ctx.strokeStyle = 'rgba(255,233,168,0.85)'
        ctx.lineWidth = 1.5
        ctx.stroke()
        ctx.setLineDash([])
      }
      const pulse = 7 + (closable ? 2 * Math.sin((scene.time || 0) * 10) : 0)
      ctx.beginPath()
      ctx.arc(sx, sy, pulse, 0, 2 * Math.PI)
      if (closable) { ctx.fillStyle = 'rgba(255,233,168,0.35)'; ctx.fill() }
      ctx.strokeStyle = closable ? 'rgba(255,233,168,1)' : 'rgba(255,233,168,0.6)'
      ctx.lineWidth = 1.5
      ctx.stroke()
      ctx.restore()
    }
    // キーボードのカーソル（Shift+矢印で動かし、Space で叩く／頂点を置く）
    if (scene.cursor) {
      const [cx, cy] = toPx(scene.cursor.x, scene.cursor.y)
      const inside = scene.cursor.inside
      const col = scene.cursor.draw ? '#ffe9a8' : inside ? '#f6f1df' : 'rgba(255,154,122,0.95)'
      ctx.save()
      ctx.lineWidth = 3.5
      ctx.strokeStyle = 'rgba(0,0,0,0.55)'
      const ring = () => {
        ctx.beginPath()
        ctx.arc(cx, cy, 9, 0, 2 * Math.PI)
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          ctx.moveTo(cx + dx * 12, cy + dy * 12); ctx.lineTo(cx + dx * 18, cy + dy * 18)
        }
      }
      ring(); ctx.stroke()
      ctx.lineWidth = 1.5
      ctx.strokeStyle = col
      ring(); ctx.stroke()
      ctx.beginPath(); ctx.arc(cx, cy, 1.6, 0, 2 * Math.PI); ctx.fillStyle = col; ctx.fill()
      ctx.restore()
    }
    // 選んだモードの解がまだ無い（モード数を増やした直後）：空の図に案内を出す
    if (scene.pendingLabel) {
      ctx.save()
      ctx.font = '600 14px system-ui, sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillStyle = 'rgba(233,228,212,0.75)'
      ctx.fillText(scene.pendingLabel, box.ox + box.size / 2, box.oy + box.size / 2)
      ctx.restore()
    }
    // 解析中のインジケータ
    if (scene.solving) {
      const t = scene.time || 0
      ctx.save()
      ctx.strokeStyle = 'rgba(233,228,212,0.7)'
      ctx.lineWidth = 2
      ctx.beginPath()
      const cx = box.ox + box.size - 16, cy = box.oy + 16
      ctx.arc(cx, cy, 7, t * 6, t * 6 + 4.2)
      ctx.stroke()
      ctx.restore()
    }
  }

  resize()
  return { draw, resize, toDomain, toPx, get box() { return box }, get dpr() { return dpr } }
}
