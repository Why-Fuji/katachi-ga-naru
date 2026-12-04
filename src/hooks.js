// hooks.js — window.__app（testHooks）。値は JSON 互換、配列は number[]。
// 状態の整合の規則をここにまとめる：
//  - 形を変えるフック（setPreset・setPolygon・simulateDraw・importShape）は成功したら同期で解き直す。
//  - setModel・setResolution・setModeCount は問題を組み直して Worker に送り、「フックから見て古い」印を付ける。
//    続けて呼ばれても何度も解かないよう、読み出し（getState・getMode・strike など）の直前に同期で解き直す（settle）。
//    なのでフックから読む N・モデル・k と固有値・周波数は常にそろう。UI の操作は Worker のまま。
//  - requestSolve は Worker 経由で今の問題を解き、その解が届くまで status は 'solving'。

/**
 * d: main.js が渡す操作。
 * { whenReady, seed, setPreset, setPolygon, simulateDraw, dispatch, markStale, settle, solve, requestSolve,
 *   snapshot, matrixInfo, mode, orthoError, nodalSegments, renderStrike, strike, step, exportShape, importShape }
 */
export function createTestHooks(d) {
  const settled = (fn) => (...args) => { d.settle(); return fn(...args) }
  const app = {
    ready: false,
    whenReady: () => d.whenReady(),
    seed(n) { d.seed(n) },
    setPreset(name, dist = 0) { return d.setPreset(name, dist) },
    setPolygon(pts) { return d.setPolygon(pts) },
    simulateDraw(pts) { return d.simulateDraw(pts) },
    setModel(m) { d.dispatch({ type: 'model', model: m }); d.markStale() },
    setResolution(N) { d.dispatch({ type: 'resolution', N }); d.markStale() },
    setModeCount(k) { d.dispatch({ type: 'modeCount', k }); d.markStale() },
    setMaterial(m) { d.dispatch({ type: 'material', material: m }) },
    setHammer(h) { d.dispatch({ type: 'hammer', hammer: h }) },
    setPitch(r) { d.dispatch({ type: 'pitch', r }) },
    selectMode(k) { d.dispatch({ type: 'select', k }) },
    solve() { return d.solve() },
    requestSolve() { return d.requestSolve() },
    getState: settled(() => d.snapshot()),
    getMatrixInfo() { return d.matrixInfo() },
    getMode: settled((k) => d.mode(Number(k))),
    getOrthoError: settled(() => d.orthoError()),
    getNodalSegments: settled((k) => d.nodalSegments(Number(k)).map((s) => s.slice())),
    renderStrike: settled((x, y, opts) => d.renderStrike(x, y, opts)),
    strike: settled((x, y, opts) => d.strike(x, y, opts)),
    step(n) { d.step(n) },
    exportShape() { return d.exportShape() },
    importShape(s) { return d.importShape(s) },
  }
  return app
}
