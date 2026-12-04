// M4 自由描画・板モデル・節線・連続変形
// 板（単純支持）は A=L^2 なので固有値は膜の固有値の2乗。f=c'√λ で連続体の正方形の基本音が220Hz。
// 歪み d：重心からの半径を (1+0.25d·sin(3φ+0.7)) 倍。θ 補正により形に対して連続に変わる。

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

async function configure(page, { k = 16, N = 50, preset, d = 0, model = 'membrane' }) {
  await page.evaluate(({ k, N, preset, d, model }) => {
    const a = window.__app
    a.setModel(model); a.setModeCount(k); a.setResolution(N); a.setPreset(preset, d)
  }, { k, N, preset, d, model })
  await settle(page)
}

function assertAscendingPositive(assert, arr, label) {
  assert.ok(Array.isArray(arr) && arr.length > 0, `${label}: 配列でない/空`)
  for (let i = 0; i < arr.length; i++) {
    assert.ok(Number.isFinite(arr[i]) && arr[i] > 0, `${label}[${i}]=${arr[i]}`)
    if (i > 0) assert.ok(arr[i] >= arr[i - 1], `${label} が昇順でない at ${i}`)
  }
}

function circlePath(cx, cy, r, n, start = 0, dir = 1) {
  const pts = []
  for (let i = 0; i < n; i++) {
    const t = start + dir * 2 * Math.PI * i / n
    pts.push([cx + r * Math.cos(t), cy + r * Math.sin(t)])
  }
  return pts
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
  return { xAnti: devX < 1e-6 * maxAbs, yAnti: devY < 1e-6 * maxAbs }
}

export default [
  {
    name: '半径0.35の円を200点で描くと 128頂点に再標本化され面積が π·0.35² の2%以内、同期で解き直される',
    async run({ page, assert, shot }) {
      await boot(page)
      await configure(page, { preset: 'square' })
      const before = await page.evaluate(() => window.__app.getState().eigenvalues)
      const pts = circlePath(0.5, 0.5, 0.35, 200)
      const r = await page.evaluate((pts) => {
        const a = window.__app
        const res = a.simulateDraw(pts)
        return { res, st: a.getState() }
      }, pts)
      assert.equal(r.res.ok, true, `error=${r.res.error}`)
      assert.equal(r.res.vertexCount, 128)
      const A = Math.PI * 0.35 * 0.35
      assert.ok(rel(r.res.area, A) < 0.02, `area=${r.res.area} 期待≈${A}`)
      assert.ok(r.res.interior > 0)
      assert.equal(r.st.interior, r.res.interior)
      // 同期で解き直されている：固有値が円（半径≈0.35）の値に変わっている
      const l1 = (2.40483 / 0.35) ** 2
      assert.ok(rel(r.st.eigenvalues[0], l1) < 0.04, `λ1=${r.st.eigenvalues[0]} 期待≈${l1}`)
      assert.ok(rel(r.st.eigenvalues[0], before[0]) > 0.1, '固有値が描いた形で更新されていない')
      await page.evaluate(() => window.__app.selectMode(3))
      await frames(page, 3)
      await shot('m4-drawn-circle-mode')
    },
  },
  {
    name: '始点と終点が0.3離れた経路は error=open を返し、固有値と内部節点は変わらない',
    async run({ page, assert }) {
      await boot(page)
      await configure(page, { preset: 'square' })
      // 半径0.3の円弧 30°→330°：端点間の距離 = 2·0.3·sin(30°) = 0.3
      const pts = []
      for (let i = 0; i <= 150; i++) {
        const t = (30 + 300 * i / 150) * Math.PI / 180
        pts.push([0.5 + 0.3 * Math.cos(t), 0.5 + 0.3 * Math.sin(t)])
      }
      const gap = Math.hypot(pts[0][0] - pts[150][0], pts[0][1] - pts[150][1])
      assert.ok(Math.abs(gap - 0.3) < 1e-9)
      const r = await page.evaluate((pts) => {
        const a = window.__app
        const before = a.getState()
        const res = a.simulateDraw(pts)
        return { before, res, after: a.getState() }
      }, pts)
      assert.equal(r.res.ok, false)
      assert.equal(r.res.error, 'open')
      assert.deepEqual(r.after.eigenvalues, r.before.eigenvalues)
      assert.equal(r.after.interior, r.before.interior)
      assert.equal(r.after.status, 'ready')
    },
  },
  {
    name: 'square・plate の固有値が膜の固有値の2乗（相対1e-7）、plate の f1=220±0.5Hz',
    async run({ page, assert }) {
      await boot(page)
      await page.evaluate(() => window.__app.setPitch(1))
      await configure(page, { preset: 'square' })
      const m = await page.evaluate(() => { const a = window.__app; a.seed(2); return a.solve() })
      await page.evaluate(() => window.__app.setModel('plate'))
      await settle(page)
      const p = await page.evaluate(() => { const a = window.__app; a.seed(2); return { s: a.solve(), st: a.getState() } })
      assert.equal(p.st.model, 'plate')
      assert.equal(p.s.eigenvalues.length, 16)
      for (let k = 0; k < 16; k++) {
        const want = m.eigenvalues[k] ** 2
        assert.ok(rel(p.s.eigenvalues[k], want) < 1e-7, `k=${k}: plate ${p.s.eigenvalues[k]} vs λ²=${want}`)
      }
      assert.ok(Math.abs(p.s.frequencies[0] - 220) <= 0.5, `plate f1=${p.s.frequencies[0]}`)
      // 板の倍音比は膜の λ 比そのもの（√(λ²) = λ）
      for (let k = 0; k < 16; k++) {
        assert.ok(Math.abs(p.s.frequencies[k] / p.s.frequencies[0] - m.eigenvalues[k] / m.eigenvalues[0]) < 1e-6)
      }
    },
  },
  {
    name: 'circle の歪み d を0→1で0.01刻みにすると f1 の隣接相対変化はすべて1%未満、両端は2%以上違う',
    async run({ page, assert }) {
      await boot(page)
      await configure(page, { k: 4, preset: 'circle' })
      const f = await page.evaluate(() => {
        const a = window.__app
        const out = []
        for (let i = 0; i <= 100; i++) {
          a.setPreset('circle', i / 100)
          a.seed(1)
          out.push(a.solve().frequencies[0])
        }
        return out
      })
      assert.equal(f.length, 101)
      for (const v of f) assert.ok(Number.isFinite(v) && v > 0)
      let worst = 0, at = -1
      for (let i = 1; i <= 100; i++) {
        const c = rel(f[i], f[i - 1])
        if (c > worst) { worst = c; at = i }
      }
      assert.ok(worst < 0.01, `最大の隣接相対変化 ${worst} at d=${at / 100}`)
      assert.ok(rel(f[100], f[0]) >= 0.02, `d=0:${f[0]} d=1:${f[100]}`)
      // 小さな変化に対して実際に動いている（形を無視する実装ではない）
      assert.ok(f.slice(1).some((v, i) => v !== f[i]))
    },
  },
  {
    name: 'rect の最も低い x 反対称モードの節線が x=0.5 の上にあり、基本モードには節線が無い',
    async run({ page, assert }) {
      await boot(page)
      await configure(page, { preset: 'rect' })
      await page.evaluate(() => { window.__app.seed(1); window.__app.solve() })
      const r = await page.evaluate(() => {
        const a = window.__app
        const N = a.getState().N
        const modes = []
        for (let k = 0; k < 4; k++) modes.push(a.getMode(k).values)
        const segs = []
        for (let k = 0; k < 4; k++) segs.push(a.getNodalSegments(k))
        return { N, modes, segs }
      })
      const h = 1 / r.N
      const sym = r.modes.map((v) => symmetryOf(v, r.N))
      const kx = sym.findIndex((s) => s.xAnti)
      assert.equal(kx, 1, `最も低い x 反対称モードは (2,1)＝2番目のはず（実際 ${kx}）`)
      const segs = r.segs[kx]
      assert.ok(Array.isArray(segs) && segs.length >= 1, '節線が無い')
      let len = 0
      for (const s of segs) {
        assert.equal(s.length, 4)
        assert.ok(Math.abs(s[0] - 0.5) <= h + 1e-12 && Math.abs(s[2] - 0.5) <= h + 1e-12, `端点が x=0.5 から離れている: ${s}`)
        assert.ok(s[1] >= 0.2 - h && s[1] <= 0.8 + h && s[3] >= 0.2 - h && s[3] <= 0.8 + h, `端点が長方形の外: ${s}`)
        len += Math.hypot(s[2] - s[0], s[3] - s[1])
      }
      assert.ok(len >= 0.4, `節線の総延長 ${len}（高さ0.6の長方形を縦断するはず）`)
      // y 反対称モード (1,2) の節線は y=0.5 の上
      const ky = sym.findIndex((s) => s.yAnti && !s.xAnti)
      assert.equal(ky, 2)
      assert.ok(r.segs[ky].length >= 1)
      for (const s of r.segs[ky]) assert.ok(Math.abs(s[1] - 0.5) <= h + 1e-12 && Math.abs(s[3] - 0.5) <= h + 1e-12, `y 節線の端点 ${s}`)
      assert.equal(r.segs[0].length, 0, '基本モードに内部の節線は無い')
    },
  },
  {
    name: 'exportShape→importShape で N・モデルも戻り、固有値が相対1e-12以内で一致',
    async run({ page, assert }) {
      await boot(page)
      await configure(page, { preset: 'circle', d: 0.4 })
      const r = await page.evaluate(() => {
        const a = window.__app
        a.setMaterial('metal')
        a.seed(3)
        const before = a.solve().eigenvalues
        const st0 = a.getState()
        const s = a.exportShape()
        a.setResolution(40); a.setPreset('square'); a.setModel('plate')
        const mid = a.getState()
        const imp = a.importShape(s)
        a.seed(3)
        const after = a.solve().eigenvalues
        return { before, after, s, imp, st0, mid, st1: a.getState() }
      })
      assert.equal(typeof r.s, 'string')
      const j = JSON.parse(r.s)
      assert.equal(j.version, 1)
      assert.ok(Array.isArray(j.polygon) && j.polygon.length >= 3 && j.polygon.every((p) => Array.isArray(p) && p.length === 2))
      assert.equal(j.model, 'membrane')
      assert.equal(j.N, 50)
      assert.equal(j.material, 'metal')
      assert.equal(r.mid.N, 40)
      assert.equal(r.imp.ok, true, `importShape error=${r.imp.error}`)
      assert.equal(r.st1.N, 50)
      assert.equal(r.st1.model, 'membrane')
      assert.equal(r.st1.interior, r.st0.interior)
      assert.equal(r.after.length, r.before.length)
      for (let i = 0; i < r.before.length; i++) assert.ok(rel(r.after[i], r.before[i]) < 1e-12, `[${i}] ${r.after[i]} vs ${r.before[i]}`)
    },
  },
  {
    name: 'star と L の各プリセットで residualMax<1e-8、全固有値が正で昇順',
    async run({ page, assert }) {
      await boot(page)
      const seen = []
      for (const preset of ['star', 'L']) {
        await configure(page, { preset })
        const r = await page.evaluate(() => {
          const a = window.__app
          a.seed(1)
          const s = a.solve()
          return { s, st: a.getState() }
        })
        assert.ok(r.st.interior > 50, `${preset}: interior=${r.st.interior}`)
        assert.equal(r.s.eigenvalues.length, 16)
        assertAscendingPositive(assert, r.s.eigenvalues, preset)
        assert.ok(r.st.residualMax < 1e-8, `${preset}: residualMax=${r.st.residualMax}`)
        seen.push(r.s.eigenvalues[0])
      }
      assert.ok(rel(seen[0], seen[1]) > 1e-6, 'star と L が同じ形として解かれている')
    },
  },
]
