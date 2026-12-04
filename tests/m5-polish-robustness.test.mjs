// M5 仕上げ：操作感・見た目・堅牢性・性能
import { inflateSync } from 'node:zlib'

const READY = () => !!(window.__app && window.__app.ready === true &&
  typeof window.__app.getState === 'function' && window.__app.getState().status === 'ready')

function collectErrors(page) {
  const errors = []
  page.on('console', (m) => {
    if (m.type() !== 'error') return
    const text = m.text()
    const loc = (typeof m.location === 'function' && m.location()) || {}
    if (/favicon/i.test(text) || /favicon/i.test(loc.url || '')) return
    errors.push(text)
  })
  page.on('pageerror', (e) => errors.push('pageerror: ' + (e && e.message)))
  return errors
}

async function boot(page) {
  await page.goto('/')
  await page.waitForFunction(READY, null, { timeout: 10000 })
}
async function settle(page) {
  await page.waitForFunction(READY, null, { timeout: 10000 })
}
function frames(page, n = 2) {
  return page.evaluate((n) => new Promise((res) => {
    let i = 0
    const f = () => { if (++i >= n) res(); else requestAnimationFrame(f) }
    requestAnimationFrame(f)
  }), n)
}
const rel = (a, b) => Math.abs(a - b) / Math.abs(b)

async function configure(page, { k = 16, N = 50, preset, d = 0, model = 'membrane' }) {
  await page.evaluate(({ k, N, preset, d, model }) => {
    const a = window.__app
    a.setModel(model); a.setModeCount(k); a.setResolution(N); a.setPreset(preset, d)
  }, { k, N, preset, d, model })
  await settle(page)
}

async function mainCanvasIndex(page) {
  return page.evaluate(() => {
    const cs = [...document.querySelectorAll('canvas')]
    let best = -1, area = 0
    cs.forEach((c, i) => {
      const r = c.getBoundingClientRect()
      const a = r.width * r.height
      if (a > area) { area = a; best = i }
    })
    return best
  })
}

// 最小限の PNG デコーダ（8bit・非インターレース・カラータイプ 0/2/4/6）
function decodePNG(buf) {
  let p = 8, w = 0, h = 0, ct = 0, bd = 8
  const idat = []
  while (p < buf.length) {
    const len = buf.readUInt32BE(p)
    const type = buf.toString('ascii', p + 4, p + 8)
    const data = buf.subarray(p + 8, p + 8 + len)
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); bd = data[8]; ct = data[9] }
    else if (type === 'IDAT') idat.push(data)
    else if (type === 'IEND') break
    p += 12 + len
  }
  if (bd !== 8) throw new Error('PNG bit depth ' + bd)
  const bpp = { 0: 1, 2: 3, 4: 2, 6: 4 }[ct]
  if (!bpp) throw new Error('PNG color type ' + ct)
  const raw = inflateSync(Buffer.concat(idat))
  const stride = w * bpp
  const out = new Uint8Array(w * h * 4)
  let prev = new Uint8Array(stride)
  for (let y = 0; y < h; y++) {
    const ft = raw[y * (stride + 1)]
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    const cur = new Uint8Array(stride)
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0
      const b = prev[x]
      const c = x >= bpp ? prev[x - bpp] : 0
      let v = line[x]
      if (ft === 1) v += a
      else if (ft === 2) v += b
      else if (ft === 3) v += (a + b) >> 1
      else if (ft === 4) {
        const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c)
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      }
      cur[x] = v & 255
    }
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4, s = x * bpp
      if (ct === 6) { out[o] = cur[s]; out[o + 1] = cur[s + 1]; out[o + 2] = cur[s + 2]; out[o + 3] = cur[s + 3] }
      else if (ct === 2) { out[o] = cur[s]; out[o + 1] = cur[s + 1]; out[o + 2] = cur[s + 2]; out[o + 3] = 255 }
      else if (ct === 4) { out[o] = out[o + 1] = out[o + 2] = cur[s]; out[o + 3] = cur[s + 1] }
      else { out[o] = out[o + 1] = out[o + 2] = cur[s]; out[o + 3] = 255 }
    }
    prev = cur
  }
  return { w, h, data: out }
}

function countRedBlue(img) {
  let red = 0, blue = 0
  const d = img.data
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2]
    if (r >= 120 && r - b >= 60 && r - g >= 40) red++
    else if (b >= 120 && b - r >= 60 && b - g >= 20) blue++
  }
  const total = img.w * img.h
  return { red: red / total, blue: blue / total }
}

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export default [
  {
    name: '2点の setPolygon は degenerate、面積1e-4の三角形は too_small。status は ready のままで直前のモードが残る',
    async run({ page, assert }) {
      await boot(page)
      await configure(page, { preset: 'rect' })
      const r = await page.evaluate(() => {
        const a = window.__app
        a.seed(1); a.solve(); a.selectMode(2)
        const before = a.getState()
        const mode2 = a.getMode(2).values
        const r1 = a.setPolygon([[0.2, 0.2], [0.8, 0.8]])
        const s1 = a.getState()
        const r2 = a.setPolygon([[0.5, 0.5], [0.52, 0.5], [0.5, 0.51]])
        const s2 = a.getState()
        const mode2b = a.getMode(2).values
        return { before, r1, s1, r2, s2, same: JSON.stringify(mode2) === JSON.stringify(mode2b) }
      })
      assert.equal(r.r1.ok, false)
      assert.equal(r.r1.error, 'degenerate')
      assert.equal(r.r2.ok, false)
      assert.equal(r.r2.error, 'too_small')
      for (const s of [r.s1, r.s2]) {
        assert.equal(s.status, 'ready')
        assert.deepEqual(s.eigenvalues, r.before.eigenvalues)
        assert.equal(s.interior, r.before.interior)
        assert.equal(s.selectedMode, 2)
      }
      assert.ok(r.same, '直前のモード形状が失われた')
    },
  },
  {
    name: 'シード付き乱数の多角形100個（3〜40頂点・自己交差あり）で例外0件、ok はすべて residualMax<1e-7・正の昇順',
    async run({ page, assert }) {
      const errors = collectErrors(page)
      await boot(page)
      await configure(page, { k: 4, N: 32, preset: 'square' })
      // テスト側の決定的な乱数で多角形を作る（偶数番：角度順の単純な星形、奇数番：一様乱数で自己交差）
      const rnd = mulberry32(20261118)
      const polys = []
      for (let p = 0; p < 100; p++) {
        const n = 3 + Math.floor(rnd() * 38)
        const pts = []
        if (p % 2 === 0) {
          for (let i = 0; i < n; i++) {
            const t = 2 * Math.PI * (i + 0.5 * rnd()) / n
            const rr = 0.2 + 0.2 * rnd()
            pts.push([0.5 + rr * Math.cos(t), 0.5 + rr * Math.sin(t)])
          }
        } else {
          for (let i = 0; i < n; i++) pts.push([0.05 + 0.9 * rnd(), 0.05 + 0.9 * rnd()])
        }
        polys.push(pts)
      }
      const r = await page.evaluate((polys) => {
        const a = window.__app
        const out = []
        let exceptions = 0
        for (let i = 0; i < polys.length; i++) {
          try {
            a.seed(i)
            const res = a.setPolygon(polys[i])
            const s = a.solve()
            const st = a.getState()
            out.push({ ok: !!(res && res.ok), simple: i % 2 === 0, ev: s.eigenvalues, rmax: st.residualMax, status: st.status })
          } catch (e) {
            exceptions++
            out.push({ exception: String(e && e.message) })
          }
        }
        return { out, exceptions, final: a.getState().status }
      }, polys)
      assert.equal(r.exceptions, 0, '例外: ' + r.out.filter((o) => o.exception).map((o) => o.exception).slice(0, 3).join(' | '))
      const ok = r.out.filter((o) => o.ok)
      assert.ok(r.out.filter((o) => o.ok && o.simple).length >= 40, `単純な星形の成功数 ${r.out.filter((o) => o.ok && o.simple).length}/50`)
      for (const o of ok) {
        assert.ok(o.rmax < 1e-7, `residualMax=${o.rmax}`)
        assert.ok(o.ev.length > 0)
        for (let i = 0; i < o.ev.length; i++) {
          assert.ok(Number.isFinite(o.ev[i]) && o.ev[i] > 0, `固有値 ${o.ev[i]}`)
          if (i > 0) assert.ok(o.ev[i] >= o.ev[i - 1], '昇順でない')
        }
      }
      assert.equal(r.final, 'ready')
      assert.equal(errors.filter((e) => e.startsWith('pageerror')).length, 0, errors.join(' | '))
    },
  },
  {
    name: 'ArrowRight で selectedMode が1ずつ増え modeCount−1 で止まる。p で membrane⇄plate が切り替わり解き直される',
    async run({ page, assert }) {
      await boot(page)
      await configure(page, { preset: 'square' })
      const m1 = await page.evaluate(() => {
        const a = window.__app
        a.selectMode(0)
        if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur()
        return a.getState().eigenvalues[0]
      })
      await page.keyboard.press('ArrowRight')
      let st = await page.evaluate(() => window.__app.getState())
      assert.equal(st.selectedMode, 1)
      await page.keyboard.press('ArrowRight')
      st = await page.evaluate(() => window.__app.getState())
      assert.equal(st.selectedMode, 2)
      for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowRight')
      st = await page.evaluate(() => window.__app.getState())
      assert.equal(st.selectedMode, st.modeCount - 1)
      assert.equal(st.selectedMode, 15)

      assert.equal(st.model, 'membrane')
      await page.keyboard.press('p')
      await page.waitForFunction((m) => {
        const s = window.__app.getState()
        return s.model === 'plate' && s.status === 'ready' && Math.abs(s.eigenvalues[0] - m * m) / (m * m) < 1e-6
      }, m1, { timeout: 10000 })
      await page.keyboard.press('p')
      await page.waitForFunction((m) => {
        const s = window.__app.getState()
        return s.model === 'membrane' && s.status === 'ready' && Math.abs(s.eigenvalues[0] - m) / m < 1e-9
      }, m1, { timeout: 10000 })
    },
  },
  {
    name: 'strike の後 step(60) で animTime がちょうど1.0増え、step(120) 以降は rippleAlpha=0',
    async run({ page, assert }) {
      await boot(page)
      await configure(page, { preset: 'square' })
      const r = await page.evaluate(() => {
        const a = window.__app
        const hit = a.strike(0.4, 0.45)
        const s0 = a.getState()
        a.step(60)
        const s1 = a.getState()
        a.step(60)
        const s2 = a.getState()
        a.step(1)
        const s3 = a.getState()
        a.strike(0.6, 0.3)
        const s4 = a.getState()
        return { hit: !!hit, s0, s1, s2, s3, s4 }
      })
      assert.ok(r.hit)
      assert.ok(r.s0.rippleAlpha > 0, `打撃直後の rippleAlpha=${r.s0.rippleAlpha}`)
      assert.ok(Math.abs(r.s1.animTime - r.s0.animTime - 1.0) <= 1e-9, `Δt=${r.s1.animTime - r.s0.animTime}`)
      assert.ok(Math.abs(r.s2.animTime - r.s0.animTime - 2.0) <= 1e-9)
      assert.ok(r.s1.rippleAlpha <= r.s0.rippleAlpha)
      assert.ok(r.s2.rippleAlpha === 0, `step(120) 後の rippleAlpha=${r.s2.rippleAlpha}`)
      assert.ok(r.s3.rippleAlpha === 0)
      assert.ok(r.s4.rippleAlpha > 0, '2回目の打撃で波紋が出ない')
      assert.ok(Math.abs(r.s4.lastStrike.x - 0.6) < 1e-12 && Math.abs(r.s4.lastStrike.y - 0.3) < 1e-12)
    },
  },
  {
    name: 'AudioContext が無くても ready になり、strike・クリックが数値データを返し audioState=unavailable、例外0件',
    async run({ page, assert }) {
      await page.addInitScript(() => {
        for (const k of ['AudioContext', 'webkitAudioContext']) {
          try { Object.defineProperty(window, k, { value: undefined, configurable: true, writable: true }) } catch (e) { window[k] = undefined }
        }
      })
      const errors = collectErrors(page)
      await boot(page)
      assert.equal(await page.evaluate(() => typeof window.AudioContext), 'undefined')
      await configure(page, { preset: 'square' })
      const r = await page.evaluate(() => window.__app.strike(0.35, 0.45))
      assert.ok(r && Number.isFinite(r.length) && r.length > 0 && r.peak > 0 && r.peak <= 0.9 + 1e-6 && Number.isFinite(r.rms))
      assert.ok(Array.isArray(r.modeAmps) && r.modeAmps.length === 16)
      const idx = await mainCanvasIndex(page)
      const box = await page.locator('canvas').nth(idx).boundingBox()
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      await page.keyboard.press('ArrowRight')
      await frames(page, 3)
      const st = await page.evaluate(() => window.__app.getState())
      assert.equal(await page.evaluate(() => window.__app.ready), true)
      assert.equal(st.audioState, 'unavailable')
      assert.equal(st.status, 'ready')
      assert.ok(st.lastStrike !== null)
      assert.equal(errors.filter((e) => e.startsWith('pageerror')).length, 0, errors.join(' | '))
    },
  },
  {
    name: 'localStorage などが例外を投げる環境でも ready になり、コンソールエラー0件',
    async run({ page, assert }) {
      await page.addInitScript(() => {
        const thrower = (name) => ({ configurable: true, get() { throw new DOMException(name + ' is not available in sandbox', 'SecurityError') } })
        for (const k of ['localStorage', 'sessionStorage', 'indexedDB']) {
          try { Object.defineProperty(window, k, thrower(k)) } catch (e) { /* ignore */ }
        }
        try {
          Object.defineProperty(Document.prototype, 'cookie', {
            configurable: true,
            get() { throw new DOMException('cookie', 'SecurityError') },
            set() { throw new DOMException('cookie', 'SecurityError') },
          })
        } catch (e) { /* ignore */ }
      })
      const errors = collectErrors(page)
      await page.goto('/')
      await page.waitForFunction(READY, null, { timeout: 5000 })
      const threw = await page.evaluate(() => { try { void window.localStorage.length; return false } catch (e) { return true } })
      assert.equal(threw, true)
      await page.evaluate(() => {
        const a = window.__app
        a.setMaterial('wood'); a.setHammer('hard'); a.setPreset('rect'); a.selectMode(1)
      })
      await settle(page)
      const r = await page.evaluate(() => window.__app.strike(0.4, 0.4))
      assert.ok(r && r.length > 0)
      const st = await page.evaluate(() => window.__app.getState())
      assert.equal(st.selectedMode, 1)
      assert.equal(st.interior, 1131)
      await frames(page, 3)
      assert.deepEqual(errors, [], errors.join(' | '))
    },
  },
  {
    name: 'N=80 の circle で requestSolve 中に50msを超える longtask が無い',
    async run({ page, assert }) {
      await boot(page)
      await configure(page, { k: 16, N: 80, preset: 'circle' })
      await frames(page, 3)
      const r = await page.evaluate(async () => {
        const long = []
        const obs = new PerformanceObserver((list) => { for (const e of list.getEntries()) long.push(e.duration) })
        obs.observe({ entryTypes: ['longtask'] })
        const t0 = performance.now()
        const res = await window.__app.requestSolve()
        const dt = performance.now() - t0
        await new Promise((res2) => requestAnimationFrame(() => requestAnimationFrame(res2)))
        for (const e of obs.takeRecords()) long.push(e.duration)
        obs.disconnect()
        return { long, n: res.eigenvalues.length, dt, st: window.__app.getState() }
      })
      assert.equal(r.n, 16)
      assert.equal(r.st.N, 80)
      assert.equal(r.st.status, 'ready')
      assert.ok(r.st.residualMax < 1e-8)
      const bad = r.long.filter((d) => d > 50)
      assert.equal(bad.length, 0, `longtask: ${bad.map((d) => d.toFixed(1)).join(', ')}ms（解析 ${r.dt.toFixed(0)}ms）`)
    },
  },
  {
    name: '高DPI（devicePixelRatio=2）で canvas.width が clientWidth×dpr と±1px で一致',
    async run({ page, assert }) {
      let emulated = false
      try {
        const cdp = await page.context().newCDPSession(page)
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 720, deviceScaleFactor: 2, mobile: false })
        emulated = true
      } catch (e) { emulated = false }
      await boot(page)
      await frames(page, 3)
      const r = await page.evaluate(() => ({
        dpr: window.devicePixelRatio,
        cs: [...document.querySelectorAll('canvas')].map((c) => ({ w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight })),
      }))
      if (emulated) assert.equal(r.dpr, 2)
      const visible = r.cs.filter((c) => c.cw > 0 && c.ch > 0)
      assert.ok(visible.length >= 1)
      for (const c of visible) {
        assert.ok(Math.abs(c.w - c.cw * r.dpr) <= 1, `canvas.width=${c.w} clientWidth=${c.cw} dpr=${r.dpr}`)
        assert.ok(Math.abs(c.h - c.ch * r.dpr) <= 1, `canvas.height=${c.h} clientHeight=${c.ch} dpr=${r.dpr}`)
      }
    },
  },
  {
    name: '選択モードの符号付きカラーマップ：基本モードは片側の色、2番目のモードは青と赤の両方が出る',
    async run({ page, assert, shot }) {
      await boot(page)
      await configure(page, { preset: 'square' })
      const idx = await mainCanvasIndex(page)
      assert.ok(idx >= 0)
      const canvas = page.locator('canvas').nth(idx)
      await page.evaluate(() => window.__app.selectMode(0))
      await frames(page, 3)
      const c0 = countRedBlue(decodePNG(await canvas.screenshot()))
      await page.evaluate(() => window.__app.selectMode(1))
      await frames(page, 3)
      const c1 = countRedBlue(decodePNG(await canvas.screenshot()))

      // 仕上げの見せ場：星形・板モデル・高次モード・打撃直後
      await page.evaluate(() => { const a = window.__app; a.setModel('plate'); a.setPreset('star') })
      await settle(page)
      await page.evaluate(() => { const a = window.__app; a.selectMode(5); a.strike(0.5, 0.5) })
      await frames(page, 3)
      await shot('m5-star-plate-final')

      assert.ok(c1.red >= 0.01 && c1.blue >= 0.01, `モード2の色の割合 red=${c1.red} blue=${c1.blue}`)
      const minor0 = Math.min(c0.red, c0.blue), major0 = Math.max(c0.red, c0.blue)
      assert.ok(major0 >= 0.01, `基本モードの色の割合 red=${c0.red} blue=${c0.blue}`)
      assert.ok(minor0 <= 0.5 * Math.min(c1.red, c1.blue), `基本モードに逆符号の色が多すぎる red=${c0.red} blue=${c0.blue}`)
    },
  },
]
