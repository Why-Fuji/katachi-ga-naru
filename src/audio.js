// audio.js — WebAudio 出力。AudioContext は最初の操作で作って resume する。無ければ無音のまま続ける。

export function createAudio(onChange) {
  let ctx = null
  let master = null
  let failed = false
  const Ctor = (() => {
    try { return window.AudioContext || window.webkitAudioContext || null } catch (e) { return null }
  })()

  function ensure() {
    if (ctx || failed) return ctx
    if (typeof Ctor !== 'function') { failed = true; return null }
    try {
      ctx = new Ctor({ latencyHint: 'interactive' })
      const comp = ctx.createDynamicsCompressor()
      comp.threshold.value = -6
      comp.knee.value = 6
      comp.ratio.value = 6
      comp.attack.value = 0.002
      comp.release.value = 0.15
      master = ctx.createGain()
      master.gain.value = 0.85
      master.connect(comp)
      comp.connect(ctx.destination)
      ctx.onstatechange = () => onChange && onChange()
    } catch (e) {
      ctx = null; failed = true
    }
    return ctx
  }

  function resume() {
    const c = ensure()
    if (c && c.state === 'suspended') {
      try { const p = c.resume(); if (p && p.catch) p.catch(() => {}) } catch (e) { /* ignore */ }
    }
    onChange && onChange()
  }

  /** samples はピーク 0.9 に正規化済み。gain（打撃の強さ由来、≤1）は再生時の音量だけに掛ける。 */
  function play(samples, sampleRate, gain = 1) {
    const c = ensure()
    if (!c) return false
    try {
      if (c.state === 'suspended') { const p = c.resume(); if (p && p.catch) p.catch(() => {}) }
      const buf = c.createBuffer(1, samples.length, sampleRate)
      buf.copyToChannel ? buf.copyToChannel(samples, 0) : buf.getChannelData(0).set(samples)
      const src = c.createBufferSource()
      src.buffer = buf
      const g = Number.isFinite(gain) ? Math.max(0, Math.min(1, gain)) : 1
      if (g < 1) {
        const vol = c.createGain()
        vol.gain.value = g
        src.connect(vol)
        vol.connect(master)
      } else src.connect(master)
      src.start()
      return true
    } catch (e) {
      return false
    }
  }

  function state() {
    if (typeof Ctor !== 'function' || failed) return 'unavailable'
    if (!ctx) return 'suspended'
    if (ctx.state === 'running') return 'running'
    if (ctx.state === 'closed') return 'unavailable'
    return 'suspended'
  }

  return { ensure, resume, play, state }
}
