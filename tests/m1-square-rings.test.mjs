// M1 骨格：正方形が鳴る
// 期待値はすべて SPEC.md の【格子】【固有値】と testHooks から導出している。
//  square = [0.1,0.9]^2, N=50 (h=0.02) → 内部節点 39x39=1521、5点ステンシルの非零数 5*1521-4*39=7449
//  すべての境界隣接辺で θ=1 → 対角 4/h^2 = 10000
//  rect = [0.1,0.9]x[0.2,0.8] → 39x29=1131、非零数 5*1131-2*39-2*29=5519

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

function assertAscendingPositive(assert, arr, label) {
  assert.ok(Array.isArray(arr) && arr.length > 0, `${label}: 配列でない/空`)
  for (let i = 0; i < arr.length; i++) {
    assert.ok(Number.isFinite(arr[i]) && arr[i] > 0, `${label}[${i}]=${arr[i]} が正の有限値でない`)
    if (i > 0) assert.ok(arr[i] >= arr[i - 1], `${label} が昇順でない: [${i - 1}]=${arr[i - 1]} > [${i}]=${arr[i]}`)
  }
}

async function mainCanvasBox(page, assert) {
  const idx = await page.evaluate(() => {
    const cs = [...document.querySelectorAll('canvas')]
    let best = -1, area = 0
    cs.forEach((c, i) => {
      const r = c.getBoundingClientRect()
      const a = r.width * r.height
      if (a > area) { area = a; best = i }
    })
    return best
  })
  assert.ok(idx >= 0, 'canvas が無い')
  const box = await page.locator('canvas').nth(idx).boundingBox()
  assert.ok(box && box.width > 50 && box.height > 50, 'メインの canvas が小さすぎる/非表示')
  return box
}

export default [
  {
    name: '読み込みから5秒以内に ready・status=ready になり、既定状態が解けていて、コンソールエラーが0件',
    async run({ page, assert }) {
      const errors = collectErrors(page)
      const t0 = Date.now()
      await page.goto('/')
      await page.waitForFunction(READY, null, { timeout: 5000 })
      const elapsed = Date.now() - t0
      assert.ok(elapsed < 5000, `ready まで ${elapsed}ms`)
      const whenReady = await page.evaluate(() => window.__app.whenReady().then(() => 'resolved'))
      assert.equal(whenReady, 'resolved')
      const st = await page.evaluate(() => window.__app.getState())
      assert.equal(st.status, 'ready')
      assert.equal(st.N, 50, '既定の N は50')
      assert.ok(Math.abs(st.h - 1 / 50) < 1e-12, `h=${st.h}`)
      assert.equal(st.modeCount, 16, '既定のモード数は16')
      assert.ok(st.interior > 0)
      assert.equal(st.eigenvalues.length, st.modeCount)
      assert.equal(st.frequencies.length, st.modeCount)
      assertAscendingPositive(assert, st.eigenvalues, 'eigenvalues')
      assert.ok(['membrane', 'plate'].includes(st.model))
      assert.equal(st.lastStrike, null, '起動直後は未打撃')
      await frames(page, 3)
      assert.deepEqual(errors, [], 'コンソールエラー/例外: ' + errors.join(' | '))
    },
  },
  {
    name: 'square・N=50 の内部節点1521・nnz=7449・対称誤差0',
    async run({ page, assert }) {
      await boot(page)
      await page.evaluate(() => { const a = window.__app; a.setResolution(50); a.setPreset('square') })
      await settle(page)
      const { st, mi } = await page.evaluate(() => ({ st: window.__app.getState(), mi: window.__app.getMatrixInfo() }))
      assert.equal(st.N, 50)
      assert.equal(st.interior, 1521)
      assert.equal(mi.n, 1521)
      assert.equal(mi.nnz, 7449)
      assert.equal(mi.symError, 0)
    },
  },
  {
    name: 'square・N=50 の対角成分が min・max とも 4/h²=10000（相対1e-9）',
    async run({ page, assert }) {
      await boot(page)
      await page.evaluate(() => { const a = window.__app; a.setResolution(50); a.setPreset('square') })
      await settle(page)
      const mi = await page.evaluate(() => window.__app.getMatrixInfo())
      assert.ok(rel(mi.diagMin, 10000) < 1e-9, `diagMin=${mi.diagMin}`)
      assert.ok(rel(mi.diagMax, 10000) < 1e-9, `diagMax=${mi.diagMax}`)
    },
  },
  {
    name: 'rect・N=50 に切り替えると内部節点1131・nnz=5519 に変わる',
    async run({ page, assert }) {
      await boot(page)
      await page.evaluate(() => { const a = window.__app; a.setResolution(50); a.setPreset('square') })
      await settle(page)
      const sq = await page.evaluate(() => window.__app.getState().interior)
      assert.equal(sq, 1521)
      await page.evaluate(() => window.__app.setPreset('rect'))
      await settle(page)
      const { st, mi } = await page.evaluate(() => ({ st: window.__app.getState(), mi: window.__app.getMatrixInfo() }))
      assert.equal(st.interior, 1131)
      assert.equal(mi.n, 1131)
      assert.equal(mi.nnz, 5519)
      assert.equal(mi.symError, 0)
      assert.ok(rel(mi.diagMin, 10000) < 1e-9 && rel(mi.diagMax, 10000) < 1e-9)
    },
  },
  {
    name: 'square・k=4 の solve() が昇順で λ1 が離散解 (4/h²)·2sin²(π·0.02/1.6) に一致',
    async run({ page, assert }) {
      await boot(page)
      await page.evaluate(() => { const a = window.__app; a.setModeCount(4); a.setResolution(50); a.setPreset('square') })
      await settle(page)
      const r = await page.evaluate(() => { window.__app.seed(1); return window.__app.solve() })
      assert.equal(r.eigenvalues.length, 4)
      assert.equal(r.frequencies.length, 4)
      assert.equal(r.residuals.length, 4)
      assertAscendingPositive(assert, r.eigenvalues, 'eigenvalues')
      const h = 0.02
      const l1 = (4 / (h * h)) * 2 * Math.sin(Math.PI * 0.02 / 1.6) ** 2
      assert.ok(rel(r.eigenvalues[0], l1) < 1e-6, `λ1=${r.eigenvalues[0]} 期待 ${l1}`)
      // λ4 は (2,2) モード
      const l4 = (4 / (h * h)) * 2 * Math.sin(2 * Math.PI * 0.02 / 1.6) ** 2
      assert.ok(rel(r.eigenvalues[3], l4) < 1e-6, `λ4=${r.eigenvalues[3]} 期待 ${l4}`)
      assert.ok(typeof r.ms === 'number' && r.ms >= 0)
      assert.ok(Number.isInteger(r.steps) && r.steps > 0)
      const st = await page.evaluate(() => window.__app.getState())
      assert.equal(st.modeCount, 4)
    },
  },
  {
    name: 'renderStrike(0.3,0.4) が1.5秒分の正規化済み波形の要約を返す',
    async run({ page, assert }) {
      await boot(page)
      await page.evaluate(() => { const a = window.__app; a.setResolution(50); a.setPreset('square') })
      await settle(page)
      const r = await page.evaluate(() => window.__app.renderStrike(0.3, 0.4))
      assert.ok(r !== null && typeof r === 'object', 'renderStrike が null')
      assert.ok(Number.isFinite(r.sampleRate) && r.sampleRate >= 8000 && r.sampleRate <= 192000, `sampleRate=${r.sampleRate}`)
      assert.equal(r.length, Math.round(1.5 * r.sampleRate))
      assert.ok(r.peak > 0 && r.peak <= 0.9 + 1e-6, `peak=${r.peak}`)
      assert.ok(r.rms > 0 && r.rms <= r.peak, `rms=${r.rms}`)
      const st = await page.evaluate(() => window.__app.getState())
      assert.ok(Array.isArray(r.modeAmps) && r.modeAmps.length === st.modeCount)
      assert.ok(r.modeAmps.some((v) => Math.abs(v) > 0))
      assert.equal(st.lastStrike, null, 'renderStrike は lastStrike を変えない')
    },
  },
  {
    name: 'seed(7) で2回 solve すると完全一致、seed(8) でも相対1e-9以内',
    async run({ page, assert }) {
      await boot(page)
      await page.evaluate(() => { const a = window.__app; a.setModeCount(4); a.setResolution(50); a.setPreset('square') })
      await settle(page)
      const r = await page.evaluate(() => {
        const a = window.__app
        a.seed(7)
        const s1 = a.solve().eigenvalues
        const s2 = a.solve().eigenvalues
        a.seed(8)
        const s3 = a.solve().eigenvalues
        return { s1, s2, s3 }
      })
      assert.equal(r.s1.length, 4)
      assert.equal(r.s2.length, 4)
      for (let i = 0; i < 4; i++) assert.ok(r.s1[i] === r.s2[i], `seed(7) の2回目が不一致 [${i}] ${r.s1[i]} vs ${r.s2[i]}`)
      assert.equal(r.s3.length, 4)
      for (let i = 0; i < 4; i++) assert.ok(rel(r.s3[i], r.s1[i]) < 1e-9, `seed(8) [${i}] ${r.s3[i]} vs ${r.s1[i]}`)
    },
  },
  {
    name: 'キャンバス中央をクリックすると形の内側が叩かれ lastStrike が更新される',
    async run({ page, assert, shot }) {
      await boot(page)
      await page.evaluate(() => { const a = window.__app; a.setResolution(50); a.setPreset('square') })
      await settle(page)
      const box = await mainCanvasBox(page, assert)
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      await page.waitForFunction(() => window.__app.getState().lastStrike !== null, null, { timeout: 5000 })
      const st = await page.evaluate(() => window.__app.getState())
      const ls = st.lastStrike
      assert.ok(ls.x > 0.1 && ls.x < 0.9 && ls.y > 0.1 && ls.y < 0.9, `打点 (${ls.x},${ls.y}) が正方形の内側でない`)
      assert.ok(Array.isArray(ls.modeAmps) && ls.modeAmps.length === st.modeCount)
      assert.ok(ls.modeAmps.some((v) => Math.abs(v) > 0))
      await frames(page, 3)
      await shot('m1-square-struck')
    },
  },
]
