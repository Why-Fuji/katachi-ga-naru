// worker.js — solver の関数群を toString で連結して Blob URL から Worker を作る。失敗したら同期実行に切り替える。
import { SOLVER_FUNCTIONS, solveEigen } from './solver.js'

function workerSource() {
  const body = SOLVER_FUNCTIONS.map((f) => f.toString()).join('\n\n')
  return `'use strict';\n${body}\n
var cacheKey = null, cache = null
self.onmessage = function (e) {
  var d = e.data
  try {
    // 同じ格子・同じ行列なら帯 Cholesky の分解を使い回す（モデルやモード数だけ変えたとき）
    if (d.key == null || d.key !== cacheKey) { cacheKey = d.key; cache = {} }
    var r = solveEigen(d.csr, d.opts, cache)
    self.postMessage({ id: d.id, ok: true, result: r }, [r.lambdas.buffer, r.residuals.buffer, r.vectors.buffer])
  } catch (err) {
    self.postMessage({ id: d.id, ok: false, error: String((err && err.message) || err) })
  }
}
`
}

const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now())

/**
 * 1 つずつ順に解く Worker クライアント。
 * submit(csr, opts, {replaceable, key}) は Promise を返す。replaceable なジョブ（形・モデルを変えたときの自動解析）は、
 *  - まだ送っていなければ新しいもので置き換えられ、
 *  - すでに Worker で実行中でも、新しいジョブが来たら Worker ごと terminate して作り直し、すぐに新しいジョブを送る。
 * 置き換えられたものは {superseded:true} で解決する。ただし連続操作で結果が一度も届かなくならないよう、
 * しばらく結果が無く、実行中のジョブが半分以上進んでいるときはそのジョブを最後まで走らせる。
 * key は行列の識別子：同じ key のジョブは Worker 側で Cholesky 分解を使い回す。
 */
export function createSolverClient() {
  let worker = null
  let broken = false
  let url = null
  let nextId = 1
  let inflight = null
  const queue = []
  let lastResultAt = now()
  let estMs = 150
  let respawns = 0

  function spawn() {
    try {
      if (!url) url = URL.createObjectURL(new Blob([workerSource()], { type: 'text/javascript' }))
      const w = new Worker(url)
      w.onmessage = (e) => onMessage(w, e)
      w.onerror = (e) => onError(w, e)
      return w
    } catch (e) {
      broken = true
      return null
    }
  }

  const runSync = (job) => {
    setTimeout(() => {
      try {
        const r = solveEigen(job.csr, job.opts)
        noteDone(r)
        job.resolve(r)
      } catch (e) { job.reject(e) }
      inflight = null
      pump()
    }, 0)
  }

  function noteDone(r) {
    lastResultAt = now()
    if (r && Number.isFinite(r.ms) && r.ms > 0) estMs = 0.6 * estMs + 0.4 * r.ms
  }

  function onMessage(w, e) {
    if (w !== worker) return
    const d = e.data
    const job = inflight
    if (!job || job.id !== d.id) return
    inflight = null
    if (d.ok) { noteDone(d.result); job.resolve(d.result) } else job.reject(new Error(d.error))
    pump()
  }

  function onError(w, e) {
    if (e && e.preventDefault) e.preventDefault()
    if (w !== worker) return
    broken = true
    try { w.terminate() } catch (_) { /* ignore */ }
    worker = null
    const job = inflight
    inflight = null
    if (job) queue.unshift(job)
    pump()
  }

  function pump() {
    if (inflight || queue.length === 0) return
    const job = queue.shift()
    inflight = job
    job.startedAt = now()
    if (!worker || broken) { job.viaWorker = false; runSync(job); return }
    try {
      job.viaWorker = true
      worker.postMessage({ id: job.id, key: job.key, csr: { n: job.csr.n, rowPtr: job.csr.rowPtr, colIdx: job.csr.colIdx, vals: job.csr.vals }, opts: job.opts })
    } catch (e) {
      broken = true
      job.viaWorker = false
      runSync(job)
    }
  }

  /** 実行中の replaceable なジョブを打ち切ってよいか。 */
  function mayPreempt(force) {
    const job = inflight
    if (!job || !job.replaceable || !job.viaWorker || !worker || broken) return false
    if (force) return true
    const t = now()
    const starving = t - lastResultAt > Math.max(320, 2.2 * estMs)
    const halfDone = t - job.startedAt > 0.5 * estMs
    return !(starving && halfDone)
  }

  /** 実行中の Worker を捨てて作り直す（実行中のジョブは superseded で解決）。 */
  function preempt() {
    const old = inflight
    inflight = null
    try { worker.terminate() } catch (_) { /* ignore */ }
    worker = spawn()
    respawns++
    if (old) old.resolve({ superseded: true })
  }

  function dropQueuedReplaceable() {
    for (let i = queue.length - 1; i >= 0; i--) {
      if (queue[i].replaceable) { queue[i].resolve({ superseded: true }); queue.splice(i, 1) }
    }
  }

  // スライダーを動かし続けると毎フレーム新しいジョブが来る。Worker の作り直しは PREEMPT_GAP ms に 1 回までにし、
  // そのあいだに来たジョブは待ち行列で最新の 1 つに置き換えておき、間隔が空いたら改めて打ち切る。
  const PREEMPT_GAP = 90
  let lastPreemptAt = -1e9
  let preemptTimer = 0
  function tryPreempt() {
    preemptTimer = 0
    if (!queue.some((j) => j.replaceable)) return
    if (!mayPreempt(false)) return
    const wait = PREEMPT_GAP - (now() - lastPreemptAt)
    if (wait > 0) { preemptTimer = setTimeout(tryPreempt, wait); return }
    lastPreemptAt = now()
    preempt()
    pump()
  }

  function submit(csr, opts, { replaceable = false, key = null } = {}) {
    return new Promise((resolve, reject) => {
      const job = { id: nextId++, csr, opts, resolve, reject, replaceable, key, startedAt: 0, viaWorker: false }
      if (replaceable) dropQueuedReplaceable()
      queue.push(job)
      if (replaceable && inflight && !preemptTimer) tryPreempt()
      pump()
    })
  }

  /** 自動解析をすべて取りやめる（同期で解き直したとき）。実行中なら Worker ごと止める。 */
  function cancelReplaceable() {
    dropQueuedReplaceable()
    if (preemptTimer) { clearTimeout(preemptTimer); preemptTimer = 0 }
    if (mayPreempt(true)) { lastPreemptAt = now(); preempt(); pump() }
  }

  worker = spawn()

  return {
    submit,
    cancelReplaceable,
    get mode() { return worker && !broken ? 'worker' : 'sync' },
    get respawns() { return respawns },
    busy() { return !!inflight || queue.length > 0 },
  }
}
