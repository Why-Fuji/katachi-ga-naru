// M3 モード合成と叩く位置
// getMode(k).values は (N+1)^2 の行優先配列：values[j*(N+1)+i] が節点 (x_i, y_j)=(i/N, j/N)。
// x 反対称：max|φ(i,j)+φ(N-i,j)| < 1e-6·max|φ|、y 反対称：max|φ(i,j)+φ(i,N-j)| < 1e-6·max|φ|。
// 合成：a_k = φ_k(p)·exp(-(f_k/f_h)^2)、減衰 τ_k = τ0/(1+β f_k/f_1)（drum τ0=0.25s、metal τ0=2.0s）。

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

async function configure(page, { k = 16, N = 50, preset, d = 0, seed = 1 }) {
  await page.evaluate(({ k, N, preset, d }) => {
    const a = window.__app
    a.setModeCount(k); a.setResolution(N); a.setPreset(preset, d)
  }, { k, N, preset, d })
  await settle(page)
  return page.evaluate((seed) => { window.__app.seed(seed); return window.__app.solve() }, seed)
}

async function fetchModes(page, k) {
  return page.evaluate((k) => {
    const a = window.__app
    const N = a.getState().N
    const modes = []
    for (let i = 0; i < k; i++) modes.push(a.getMode(i).values)
    return { N, modes }
  }, k)
}

function symmetryOf(values, N) {
  let maxAbs = 0, devX = 0, devY = 0
  const at = (i, j) => { const v = values[j * (N + 1) + i]; return v == null ? 0 : v }
  for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) {
    const v = at(i, j)
    maxAbs = Math.max(maxAbs, Math.abs(v))
    devX = Math.max(devX, Math.abs(v + at(N - i, j)))
    devY = Math.max(devY, Math.abs(v + at(i, N - j)))
  }
  return { xAnti: devX < 1e-6 * maxAbs, yAnti: devY < 1e-6 * maxAbs, maxAbs }
}

const maxAbsOf = (arr) => arr.reduce((m, v) => Math.max(m, Math.abs(v)), 0)

export default [
  {
    name: 'square・pitch 1 で f1=220±0.5Hz、全モードで f_k/f_1 = √(λk/λ1)（差1e-9）、pitch 2 で2倍',
    async run({ page, assert }) {
      await boot(page)
      await page.evaluate(() => window.__app.setPitch(1))
      const r = await configure(page, { preset: 'square' })
      assert.equal(r.frequencies.length, 16)
      assert.ok(Math.abs(r.frequencies[0] - 220) <= 0.5, `f1=${r.frequencies[0]}`)
      for (let k = 0; k < 16; k++) {
        const want = Math.sqrt(r.eigenvalues[k] / r.eigenvalues[0])
        assert.ok(Math.abs(r.frequencies[k] / r.frequencies[0] - want) <= 1e-9, `k=${k}: ${r.frequencies[k] / r.frequencies[0]} vs ${want}`)
      }
      const r2 = await page.evaluate(() => { const a = window.__app; a.setPitch(2); a.seed(1); return a.solve() })
      for (let k = 0; k < 16; k++) assert.ok(rel(r2.frequencies[k], 2 * r.frequencies[k]) < 1e-9, `pitch2 k=${k}`)
    },
  },
  {
    name: 'rect の x=0.5 上 (0.5,0.37) を叩くと x 反対称モードの振幅がすべて≈0',
    async run({ page, assert, shot }) {
      await boot(page)
      await configure(page, { preset: 'rect' })
      const { N, modes } = await fetchModes(page, 16)
      assert.equal(N, 50)
      assert.equal(modes[0].length, 51 * 51)
      const sym = modes.map((v) => symmetryOf(v, N))
      const anti = sym.map((s, k) => (s.xAnti ? k : -1)).filter((k) => k >= 0)
      assert.ok(anti.length >= 1, '先頭16個に x 反対称モードが無い')
      const r = await page.evaluate(() => window.__app.renderStrike(0.5, 0.37))
      assert.ok(r, 'renderStrike が null')
      assert.equal(r.modeAmps.length, 16)
      const mx = maxAbsOf(r.modeAmps)
      assert.ok(mx > 0)
      for (const k of anti) assert.ok(Math.abs(r.modeAmps[k]) < 1e-6 * mx, `x反対称モード ${k} の振幅 ${r.modeAmps[k]} (max ${mx})`)
      // 対称なモードのうち少なくとも1つは鳴っている
      assert.ok(sym.some((s, k) => !s.xAnti && Math.abs(r.modeAmps[k]) > 1e-3 * mx))
      // 同じ点を strike すると lastStrike に記録され、節線表示用に x 反対称モードを選ぶ
      const ls = await page.evaluate((k) => { const a = window.__app; a.strike(0.5, 0.37); a.selectMode(k); return a.getState() }, anti[0])
      assert.ok(ls.lastStrike && Math.abs(ls.lastStrike.x - 0.5) < 1e-12 && Math.abs(ls.lastStrike.y - 0.37) < 1e-12)
      assert.equal(ls.selectedMode, anti[0])
      await frames(page, 3)
      await shot('m3-rect-nodal-strike')
    },
  },
  {
    name: 'rect の中心 (0.5,0.5) を叩くと x 反対称・y 反対称モードがすべて≈0、基本モードは鳴る',
    async run({ page, assert }) {
      await boot(page)
      await configure(page, { preset: 'rect' })
      const { N, modes } = await fetchModes(page, 16)
      const sym = modes.map((v) => symmetryOf(v, N))
      const silent = sym.map((s, k) => (s.xAnti || s.yAnti ? k : -1)).filter((k) => k >= 0)
      assert.ok(silent.length >= 2, `反対称モードが少なすぎる: ${silent.length}`)
      assert.ok(!sym[0].xAnti && !sym[0].yAnti, '基本モードは両方向に対称')
      const r = await page.evaluate(() => window.__app.renderStrike(0.5, 0.5))
      assert.ok(r)
      const mx = maxAbsOf(r.modeAmps)
      assert.ok(mx > 0, 'すべての振幅が0')
      for (const k of silent) assert.ok(Math.abs(r.modeAmps[k]) < 1e-6 * mx, `反対称モード ${k} の振幅 ${r.modeAmps[k]}`)
      assert.ok(Math.abs(r.modeAmps[0]) >= 0.5 * mx, `基本モードの振幅 ${r.modeAmps[0]} (max ${mx})`)
    },
  },
  {
    name: '同じ引数の renderStrike は length・peak・rms が完全一致し、peak∈[0.5,0.9]',
    async run({ page, assert }) {
      await boot(page)
      await configure(page, { preset: 'square' })
      const r = await page.evaluate(() => {
        const a = window.__app
        return [a.renderStrike(0.33, 0.61), a.renderStrike(0.33, 0.61)]
      })
      assert.ok(r[0] && r[1])
      assert.ok(r[0].length === r[1].length)
      assert.ok(r[0].peak === r[1].peak, `${r[0].peak} vs ${r[1].peak}`)
      assert.ok(r[0].rms === r[1].rms, `${r[0].rms} vs ${r[1].rms}`)
      assert.deepEqual(r[0].modeAmps, r[1].modeAmps)
      assert.deepEqual(r[0].envelope, r[1].envelope)
      assert.ok(r[0].peak >= 0.5 && r[0].peak <= 0.9 + 1e-6, `peak=${r[0].peak}`)
    },
  },
  {
    name: '素材：drum は1秒後の包絡が最大の10%未満、metal は20%超',
    async run({ page, assert }) {
      await boot(page)
      await configure(page, { preset: 'square' })
      const r = await page.evaluate(() => {
        const a = window.__app
        a.setMaterial('drum'); const drum = a.renderStrike(0.3, 0.4)
        a.setMaterial('metal'); const metal = a.renderStrike(0.3, 0.4)
        return { drum: drum.envelope, metal: metal.envelope }
      })
      for (const [name, env] of Object.entries(r)) {
        assert.ok(Array.isArray(env) && env.length >= 145 && env.length <= 151, `${name}: envelope の長さ ${env && env.length}（10ms×1.5秒）`)
        assert.ok(env.every((v) => Number.isFinite(v) && v >= 0), `${name}: envelope に負/非数`)
      }
      const dMax = Math.max(...r.drum), mMax = Math.max(...r.metal)
      assert.ok(dMax > 0 && mMax > 0)
      assert.ok(r.drum[100] < 0.1 * dMax, `drum env[100]=${r.drum[100]} max=${dMax}`)
      assert.ok(r.metal[100] > 0.2 * mMax, `metal env[100]=${r.metal[100]} max=${mMax}`)
      assert.ok(r.metal[100] / mMax > r.drum[100] / dMax)
    },
  },
  {
    name: 'ハンマー：hard の centroid が soft より20%以上高く、高いモードほど振幅比が大きい',
    async run({ page, assert }) {
      await boot(page)
      const sol = await configure(page, { preset: 'square' })
      const r = await page.evaluate(() => {
        const a = window.__app
        a.setHammer('soft'); const soft = a.renderStrike(0.3, 0.4)
        a.setHammer('hard'); const hard = a.renderStrike(0.3, 0.4)
        return { soft, hard }
      })
      const f = sol.frequencies
      const fmin = Math.min(...f), fmax = Math.max(...f)
      for (const s of [r.soft, r.hard]) {
        assert.ok(s.centroid >= fmin * (1 - 1e-9) && s.centroid <= fmax * (1 + 1e-9), `centroid ${s.centroid} が [${fmin},${fmax}] の外`)
      }
      assert.ok(r.hard.centroid >= 1.2 * r.soft.centroid, `hard ${r.hard.centroid} soft ${r.soft.centroid}`)
      // a_hard/a_soft = exp(-(f^2)(1/fh_hard^2 - 1/fh_soft^2)) は f について単調増加
      const mxs = maxAbsOf(r.soft.modeAmps)
      const pts = []
      for (let k = 0; k < f.length; k++) {
        if (Math.abs(r.soft.modeAmps[k]) > 1e-6 * mxs) pts.push([f[k], r.hard.modeAmps[k] / r.soft.modeAmps[k]])
      }
      assert.ok(pts.length >= 4)
      pts.sort((p, q) => p[0] - q[0])
      for (let i = 1; i < pts.length; i++) {
        assert.ok(pts[i][1] > 0, '振幅の符号がハンマーで変わった')
        assert.ok(pts[i][1] >= pts[i - 1][1] * (1 - 1e-9), `振幅比が周波数について単調でない: f=${pts[i][0]}`)
      }
    },
  },
  {
    name: 'renderStrike（1.5秒・16モード）の実行時間が25ms未満',
    async run({ page, assert }) {
      await boot(page)
      await configure(page, { preset: 'square' })
      const r = await page.evaluate(() => {
        const a = window.__app
        for (let i = 0; i < 3; i++) a.renderStrike(0.27, 0.58)
        const t = []
        let len = 0
        for (let i = 0; i < 5; i++) {
          const t0 = performance.now()
          const s = a.renderStrike(0.27 + 0.01 * i, 0.58)
          t.push(performance.now() - t0)
          len = s.length / s.sampleRate
        }
        t.sort((x, y) => x - y)
        return { median: t[2], len, k: a.getState().modeCount }
      })
      assert.equal(r.k, 16)
      assert.ok(Math.abs(r.len - 1.5) < 1e-3)
      assert.ok(r.median < 25, `renderStrike 中央値 ${r.median}ms`)
    },
  },
  {
    name: '形の外 (0.02,0.02) は renderStrike が null、strike しても lastStrike は変わらない',
    async run({ page, assert }) {
      await boot(page)
      await configure(page, { preset: 'square' })
      const r = await page.evaluate(() => {
        const a = window.__app
        const inside = a.strike(0.3, 0.4)
        const before = a.getState().lastStrike
        const rs = a.renderStrike(0.02, 0.02)
        const st = a.strike(0.02, 0.02)
        return { inside, before, rs, st, after: a.getState().lastStrike }
      })
      assert.ok(r.inside && r.inside.length > 0, '内側の strike が結果を返さない')
      assert.ok(r.before && Math.abs(r.before.x - 0.3) < 1e-12 && Math.abs(r.before.y - 0.4) < 1e-12)
      assert.equal(r.before.modeAmps.length, 16)
      assert.equal(r.rs, null)
      assert.equal(r.st, null)
      assert.deepEqual(r.after, r.before)
    },
  },
]
