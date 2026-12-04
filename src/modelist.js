// modelist.js — パネルのモード一覧：行（番号・小さな Chladni 図・周波数・振幅バー・倍音比）、
// 小図を数枚ずつ描く予約、ホバーで大きく見せるプレビュー（高次モードの細かな節線も読める）。
import { renderThumb, thumbMask } from './view.js'

const THUMB_CSS = 18
const PEEK_CSS = 148

/**
 * opts: {
 *   listEl, peekEl,                 // <ol> と プレビュー（canvas と .peek-text を含む要素）
 *   onSelect(k),                    // 行のクリック
 *   modeValues(k),                  // 今の解のモード k の節点値（(N+1)²、外部 NaN）または null
 *   isAlias(f),                     // 合成の上限を超える周波数か
 * }
 */
export function createModeList({ listEl, peekEl, onSelect, modeValues, isAlias }) {
  listEl.setAttribute('role', 'listbox')
  listEl.setAttribute('aria-label', '固有振動モード')
  let rows = []
  let sol = null
  let freqs = []
  let queue = []
  let thumb = { solId: 0, dpr: 0, mask: null }
  let lastScrolled = null
  const peekCanvas = peekEl ? peekEl.querySelector('canvas') : null
  const peekText = peekEl ? peekEl.querySelector('.peek-text') : null
  let peek = { k: -1, solId: 0, T: 0, mask: null, maskSol: 0, li: null }

  listEl.addEventListener('click', (e) => {
    const li = e.target.closest('li')
    if (li) onSelect(Number(li.dataset.k))
  })
  // ホバーで拡大プレビュー（タッチでは出さない：指で隠れるうえ、タップで選択すれば本図が変わる）
  listEl.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return
    const li = e.target.closest('li')
    if (!li) { hidePeek(); return }
    showPeek(Number(li.dataset.k), li)
  })
  listEl.addEventListener('pointerleave', () => hidePeek())
  listEl.addEventListener('scroll', () => hidePeek(), { passive: true })

  function hidePeek() {
    if (!peekEl) return
    peekEl.classList.remove('show')
    peek.k = -1
    peek.li = null
  }

  function showPeek(k, li) {
    if (!peekEl || !peekCanvas || !sol) return
    const vals = modeValues(k)
    if (!vals) { hidePeek(); return }
    const dpr = window.devicePixelRatio || 1
    const T = Math.max(16, Math.round(PEEK_CSS * dpr))
    if (peek.maskSol !== sol.id || peek.T !== T || !peek.mask) {
      peek.mask = thumbMask(sol.polygon, T)
      peek.maskSol = sol.id
      peek.T = T
      peek.k = -1
    }
    if (peek.k !== k || peek.solId !== sol.id) {
      try { renderThumb(peekCanvas, vals, sol.grid.N, peek.mask, 1.5 * dpr) } catch (e) { hidePeek(); return }
      const f = freqs[k], r = f / freqs[0]
      if (peekText) peekText.textContent = `モード ${k + 1}　${f.toFixed(1)} Hz　×${r.toFixed(3)}`
      peek.k = k
      peek.solId = sol.id
    }
    // 一覧の左隣、行の高さに合わせて置く（画面からはみ出さないように）
    const r = li.getBoundingClientRect()
    const w = peekEl.offsetWidth || PEEK_CSS + 16
    const h = peekEl.offsetHeight || PEEK_CSS + 36
    const left = Math.max(6, r.left - w - 10)
    const top = Math.min(Math.max(6, r.top + r.height / 2 - h / 2), window.innerHeight - h - 6)
    peekEl.style.left = left + 'px'
    peekEl.style.top = top + 'px'
    peekEl.classList.add('show')
    peek.li = li
  }

  /** 解が変わったら行を作り直す。 */
  function build(solution, f, selected) {
    sol = solution
    freqs = f
    listEl.textContent = ''
    rows = []
    queue = []
    lastScrolled = null
    hidePeek()
    if (!sol) return
    for (let k = 0; k < f.length; k++) {
      const li = document.createElement('li')
      li.dataset.k = String(k)
      li.setAttribute('role', 'option')
      const ratio = f[k] / f[0]
      const near = k > 0 && Math.abs(ratio - Math.round(ratio)) < 0.02
      const alias = isAlias(f[k])
      li.title = `モード ${k + 1}：${f[k].toFixed(2)} Hz（f₁ の ${ratio.toFixed(4)} 倍）` + (alias ? '・合成の上限を超えるので鳴らしません' : '')
      if (alias) li.classList.add('alias')
      li.innerHTML = `<span class="k">${k + 1}</span><canvas class="thumb" aria-hidden="true"></canvas><span class="f">${f[k].toFixed(1)} Hz</span>` +
        `<span class="bar"><span class="ghost"></span><span class="live"></span></span>` +
        `<span class="ratio${near ? ' near' : ''}">×${ratio.toFixed(3)}</span>`
      listEl.appendChild(li)
      rows.push({ li, ghost: li.querySelector('.ghost'), live: li.querySelector('.live'), thumb: li.querySelector('canvas') })
    }
    queueThumbs(selected)
  }

  /** 小図を描き直す予約（重い処理を 1 フレームに集めないよう、数枚ずつ描く）。選択中のモードから先に。 */
  function queueThumbs(selected) {
    if (!sol) return
    const dpr = window.devicePixelRatio || 1
    const T = Math.max(8, Math.round(THUMB_CSS * dpr))
    if (thumb.solId !== sol.id || !thumb.mask || thumb.mask.T !== T) {
      thumb = { solId: sol.id, dpr, mask: thumbMask(sol.polygon, T) }
    }
    thumb.dpr = dpr
    // 描き終わる前でも高 DPI で滲まない大きさにしておく
    for (const row of rows) if (row.thumb.width !== T || row.thumb.height !== T) { row.thumb.width = T; row.thumb.height = T }
    queue = rows.map((_, k) => k)
    queue.sort((a, b) => Math.abs(a - selected) - Math.abs(b - selected))
  }

  function drawSome(budget) {
    if (!sol || !queue.length) return
    const t0 = performance.now()
    while (queue.length && performance.now() - t0 < budget) {
      const k = queue.shift()
      const row = rows[k]
      const vals = modeValues(k)
      if (!row || !vals) continue
      try { renderThumb(row.thumb, vals, sol.grid.N, thumb.mask) } catch (e) { /* 小図の失敗は無視 */ }
    }
  }

  /** 振幅バー・選択・節線上の印を更新し、選択行を見える位置へ。 */
  function update(levels, selected) {
    rows.forEach((row, k) => {
      const g = levels.ghost[k] || 0, l = levels.live[k] || 0
      const gw = (g * 100).toFixed(1) + '%', lw = (l * 100).toFixed(1) + '%'
      if (row.ghost.style.width !== gw) row.ghost.style.width = gw
      if (row.live.style.width !== lw) row.live.style.width = lw
      row.li.classList.toggle('sel', k === selected)
      row.li.classList.toggle('nodal', !!levels.nodal[k])
      row.li.setAttribute('aria-selected', k === selected ? 'true' : 'false')
    })
    const selRow = rows[selected]
    if (selRow && lastScrolled !== selRow.li) {
      lastScrolled = selRow.li
      const top = selRow.li.offsetTop - listEl.offsetTop, bottom = top + selRow.li.offsetHeight
      if (top < listEl.scrollTop) listEl.scrollTop = top
      else if (bottom > listEl.scrollTop + listEl.clientHeight) listEl.scrollTop = bottom - listEl.clientHeight
    }
  }

  return {
    build,
    queueThumbs,
    drawSome,
    update,
    get pending() { return queue.length > 0 },
    get dpr() { return thumb.dpr },
  }
}
