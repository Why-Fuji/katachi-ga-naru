// 受入テストをまとめて実行する。
//   npm install --no-save playwright && npx playwright install chromium
//   node tests/run.mjs
// tests/m*.test.mjs はそれぞれテストの配列を default export する。各テストは新しいページ（Chromium、1000×720）で
// run({ page, assert, shot }) を呼ぶ。page.goto('/') でこのフォルダの index.html が開く。
import { createServer } from 'node:http'
import { readFile, readdir, stat } from 'node:fs/promises'
import { join, extname, dirname, normalize, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const root = normalize(join(dirname(fileURLToPath(import.meta.url)), '..'))
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.json': 'application/json', '.svg': 'image/svg+xml' }

const server = createServer(async (req, res) => {
  try {
    let file = normalize(join(root, decodeURIComponent(new URL(req.url, 'http://localhost').pathname)))
    if (file !== root && !file.startsWith(root + sep)) throw new Error('outside')
    if ((await stat(file)).isDirectory()) file = join(file, 'index.html')
    const body = await readFile(file)
    res.writeHead(200, { 'Content-Type': types[extname(file).toLowerCase()] ?? 'application/octet-stream' })
    res.end(body)
  } catch { res.writeHead(404); res.end() }
})
await new Promise(ok => server.listen(0, '127.0.0.1', ok))
const baseURL = 'http://127.0.0.1:' + server.address().port

const only = process.argv[2]
const files = (await readdir(join(root, 'tests'))).filter(f => /^m\d+-.+\.test\.mjs$/.test(f) && (!only || f.includes(only))).sort()
const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'] })
let passed = 0, failed = 0
for (const file of files) {
  const tests = (await import(pathToFileURL(join(root, 'tests', file)).href)).default
  for (const t of tests) {
    const context = await browser.newContext({ baseURL, viewport: { width: 1000, height: 720 } })
    const page = await context.newPage()
    page.setDefaultTimeout(10000)
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    let timer
    try {
      await Promise.race([t.run({ page, assert, shot: async () => {} }),
        new Promise((_, no) => { timer = setTimeout(() => no(new Error('20 秒以内に終わりませんでした')), 20000) })])
      if (errors.length) throw new Error('pageerror: ' + errors[0])
      passed++; console.log('ok   ' + file + ' › ' + t.name)
    } catch (e) {
      failed++; console.log('FAIL ' + file + ' › ' + t.name + '\n     ' + String(e?.message ?? e).split('\n')[0])
    } finally { clearTimeout(timer); await context.close() }
  }
}
await browser.close(); server.close()
console.log(`\n${passed} passed, ${failed} failed`)
process.exitCode = failed ? 1 : 0
