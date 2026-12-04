// M2 帯 Cholesky と ブロック Lanczos による高精度固有解析
// square = [0.1,0.9]^2（一辺0.8）の離散ラプラシアン固有値は
//   (4/h^2)(sin^2(mπh/1.6) + sin^2(nπh/1.6))   m,n = 1..(0.8/h - 1)
// circle（半径0.4）の連続解: λ1 = (2.40483/0.4)^2, λ2/λ1 = (3.83171/2.40483)^2 = 2.5387

const READY = () => !!(window.__app && window.__app.ready === true &&
  typeof window.__app.getState === 'function' && window.__app.getState().status === 'ready')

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

function squareSpectrum(N, k) {
  const h = 1 / N
  const M = Math.round(0.8 * N) - 1
  const out = []
  for (let m = 1; m <= M; m++) for (let n = 1; n <= M; n++) {
    out.push((4 / (h * h)) * (Math.sin(m * Math.PI * h / 1.6) ** 2 + Math.sin(n * Math.PI * h / 1.6) ** 2))
  }
  out.sort((a, b) => a - b)
  return out.slice(0, k)
}

function assertAscendingPositive(assert, arr, label) {
  assert.ok(Array.isArray(arr) && arr.length > 0, `${label}: 配列でない/空`)
  for (let i = 0; i < arr.length; i++) {
    assert.ok(Number.isFinite(arr[i]) && arr[i] > 0, `${label}[${i}]=${arr[i]}`)
    if (i > 0) assert.ok(arr[i] >= arr[i - 1], `${label} が昇順でない at ${i}`)
  }
}

async function configure(page, { k, N, preset, d = 0 }) {
  await page.evaluate(({ k, N, preset, d }) => {
    const a = window.__app
    a.setModeCount(k); a.setResolution(N); a.setPreset(preset, d)
  }, { k, N, preset, d })
  await settle(page)
}

export default [
  {
    name: 'square・N=50・k=16 の16固有値が離散解析解とそれぞれ相対1e-8以内',
    async run({ page, assert }) {
      await boot(page)
      await configure(page, { k: 16, N: 50, preset: 'square' })
      const r = await page.evaluate(() => { window.__app.seed(1); return window.__app.solve() })
      assert.equal(r.eigenvalues.length, 16)
      assertAscendingPositive(assert, r.eigenvalues, 'eigenvalues')
      const ex = squareSpectrum(50, 16)
      for (let i = 0; i < 16; i++) {
        assert.ok(rel(r.eigenvalues[i], ex[i]) < 1e-8, `λ${i + 1}=${r.eigenvalues[i]} 期待 ${ex[i]} rel=${rel(r.eigenvalues[i], ex[i])}`)
      }
      const st = await page.evaluate(() => window.__app.getState())
      assert.equal(st.eigenvalues.length, 16)
      for (let i = 0; i < 16; i++) assert.ok(rel(st.eigenvalues[i], ex[i]) < 1e-8, 'getState().eigenvalues が solve と食い違う')
    },
  },
  {
    name: 'square の (1,2)/(2,1) 縮退対：λ2≈λ3（相対1e-9未満）で、当てはまる固有値がちょうど2個',
    async run({ page, assert }) {
      await boot(page)
      await configure(page, { k: 16, N: 50, preset: 'square' })
      const ev = await page.evaluate(() => { window.__app.seed(4); return window.__app.solve().eigenvalues })
      const h = 0.02
      const l12 = (4 / (h * h)) * (Math.sin(Math.PI * h / 1.6) ** 2 + Math.sin(2 * Math.PI * h / 1.6) ** 2)
      assert.ok(rel(ev[2], ev[1]) < 1e-9, `λ2=${ev[1]} λ3=${ev[2]}`)
      const hits = ev.filter((v) => rel(v, l12) < 1e-8)
      assert.equal(hits.length, 2, `λ(1,2) に一致する固有値の数 ${hits.length}`)
      assert.ok(rel(ev[1], l12) < 1e-8 && rel(ev[2], l12) < 1e-8)
      // (2,2) は縮退しない：λ4 の近傍には1個だけ
      const l22 = (4 / (h * h)) * 2 * Math.sin(2 * Math.PI * h / 1.6) ** 2
      assert.equal(ev.filter((v) => rel(v, l22) < 1e-8).length, 1)
    },
  },
  {
    name: 'solve() 後の residualMax<1e-8・直交誤差<1e-10（square と circle）',
    async run({ page, assert }) {
      await boot(page)
      for (const preset of ['square', 'circle']) {
        await configure(page, { k: 16, N: 50, preset })
        const r = await page.evaluate(() => {
          const a = window.__app
          a.seed(2)
          const s = a.solve()
          return { s, st: a.getState(), ortho: a.getOrthoError() }
        })
        assert.equal(r.s.residuals.length, 16)
        for (const x of r.s.residuals) assert.ok(Number.isFinite(x) && x >= 0 && x < 1e-8, `${preset}: residual ${x}`)
        assert.ok(Number.isFinite(r.st.residualMax) && r.st.residualMax < 1e-8, `${preset}: residualMax=${r.st.residualMax}`)
        assert.ok(Math.abs(r.st.residualMax - Math.max(...r.s.residuals)) <= 1e-15 + 1e-6 * r.st.residualMax, `${preset}: residualMax が residuals の最大と食い違う`)
        assert.ok(Number.isFinite(r.ortho) && r.ortho >= 0 && r.ortho < 1e-10, `${preset}: orthoError=${r.ortho}`)
        assertAscendingPositive(assert, r.s.eigenvalues, preset)
      }
    },
  },
  {
    name: 'circle・N=64 で λ1≈36.144、λ2/λ1≈2.5387（1.5%以内）、λ2≈λ3（1%以内）',
    async run({ page, assert, shot }) {
      await boot(page)
      await configure(page, { k: 16, N: 64, preset: 'circle' })
      const ev = await page.evaluate(() => { window.__app.seed(1); return window.__app.solve().eigenvalues })
      const l1 = (2.40483 / 0.4) ** 2
      assert.ok(rel(ev[0], l1) < 0.015, `λ1=${ev[0]} 期待≈${l1}`)
      assert.ok(rel(ev[1] / ev[0], 2.5387) < 0.015, `λ2/λ1=${ev[1] / ev[0]}`)
      assert.ok(rel(ev[2], ev[1]) < 0.01, `λ2=${ev[1]} λ3=${ev[2]}`)
      const st = await page.evaluate(() => window.__app.getState())
      assert.equal(st.N, 64)
      assert.ok(Math.abs(st.h - 1 / 64) < 1e-12)
      await page.evaluate(() => window.__app.selectMode(1))
      await frames(page, 3)
      await shot('m2-circle-mode2')
    },
  },
  {
    name: '性能：square・N=50・k=16 の solve().ms<400',
    async run({ page, assert }) {
      await boot(page)
      await configure(page, { k: 16, N: 50, preset: 'square' })
      const r = await page.evaluate(() => {
        const a = window.__app
        a.seed(1); a.solve() // ウォームアップ
        a.seed(1)
        const t0 = performance.now()
        const s = a.solve()
        return { ms: s.ms, wall: performance.now() - t0, n: s.eigenvalues.length }
      })
      assert.equal(r.n, 16)
      assert.ok(typeof r.ms === 'number' && r.ms > 0, `ms=${r.ms}`)
      assert.ok(r.ms < 400, `solve().ms=${r.ms}`)
      assert.ok(r.wall < 500, `実測 ${r.wall}ms`)
      assert.ok(r.ms <= r.wall + 2, `報告 ms=${r.ms} が実測 ${r.wall} より大きい`)
    },
  },
  {
    name: '性能：circle・N=80・k=24 の solve().ms<1500',
    async run({ page, assert }) {
      await boot(page)
      await configure(page, { k: 24, N: 80, preset: 'circle' })
      const r = await page.evaluate(() => {
        const a = window.__app
        a.seed(1)
        const t0 = performance.now()
        const s = a.solve()
        return { s, wall: performance.now() - t0, st: a.getState() }
      })
      assert.equal(r.s.eigenvalues.length, 24)
      assert.ok(r.s.ms > 0 && r.s.ms < 1500, `solve().ms=${r.s.ms}`)
      assert.ok(r.wall < 1800, `実測 ${r.wall}ms`)
      assert.ok(r.st.residualMax < 1e-8, `residualMax=${r.st.residualMax}`)
      assertAscendingPositive(assert, r.s.eigenvalues, 'eigenvalues')
    },
  },
  {
    name: 'requestSolve() が同じシードの solve() と相対1e-12以内で一致し、待つ間に setTimeout(0) が先に走る',
    async run({ page, assert }) {
      await boot(page)
      await configure(page, { k: 16, N: 50, preset: 'circle', d: 0.3 })
      const r = await page.evaluate(async () => {
        const a = window.__app
        a.seed(5)
        const sync = a.solve().eigenvalues
        a.seed(5)
        const order = []
        setTimeout(() => order.push('timeout'), 0)
        const res = await a.requestSolve().then((x) => { order.push('solved'); return x })
        return { sync, async: res.eigenvalues, freqs: res.frequencies, residuals: res.residuals, order, st: a.getState() }
      })
      assert.equal(r.async.length, 16)
      assert.equal(r.freqs.length, 16)
      assert.equal(r.residuals.length, 16)
      for (let i = 0; i < 16; i++) assert.ok(rel(r.async[i], r.sync[i]) < 1e-12, `[${i}] worker ${r.async[i]} vs sync ${r.sync[i]}`)
      assert.deepEqual(r.order, ['timeout', 'solved'], `実行順 ${r.order.join(',')}`)
      assert.equal(r.st.status, 'ready')
    },
  },
]
