// Startup benchmark (E-19): spawn -> ready-to-show -> first image, measured
// against the BUILT app (dist/ + dist-electron/) over CDP, N runs, median/p95.
//
// Usage: node scripts/bench-startup.mjs [image-file] [runs]
//   image-file  defaults to $PB_BENCH_IMAGE, else the first JPEG in
//               bench-data/album (falling back to bench-data/album-small).
//   runs        defaults to $PB_BENCH_STARTUP_RUNS or 5.
//
// Phase definitions:
//   spawn            bench t0, immediately before spawning the app.
//   cdp-target       the renderer's page target appears on the debug port
//                    (electron boot + browser init + renderer process up).
//   ready-to-show    the page reports document.visibilityState === 'visible'.
//                    With the ready-to-show window policy (C-18a) the window
//                    is shown exactly when the renderer's first frame is
//                    ready, so the first visible poll brackets that event;
//                    before C-18a the window shows at creation and this phase
//                    measures ~0 — the before/after comparison is the gate's
//                    job, not this script's.
//   first-image      .viewer-image is complete with a nonzero natural size.
//
// Every phase boundary also gets a performance mark/measure in the bench
// process, so the raw trace is recoverable from the printed measures.
//
// Packaged-app variant (used by the CI packaged job): set PB_ELECTRON_EXE to
// the installed/unpacked exe and PB_PACKAGED_APP=1 (no '.' app-dir argument).
import { spawn } from 'node:child_process'
import http from 'node:http'
import path from 'node:path'
import fs from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { recordResult } = require('./bench/bench-common.cjs')

const electronExe = process.env.PB_ELECTRON_EXE
  ? path.resolve(process.env.PB_ELECTRON_EXE)
  : path.resolve('node_modules/electron/dist/electron.exe')
const packagedApp = process.env.PB_PACKAGED_APP === '1'

function defaultImage() {
  if (process.env.PB_BENCH_IMAGE) return path.resolve(process.env.PB_BENCH_IMAGE)
  for (const dir of ['bench-data/album', 'bench-data/album-small']) {
    const abs = path.resolve(dir)
    if (!fs.existsSync(abs)) continue
    const first = fs.readdirSync(abs).filter((f) => f.toLowerCase().endsWith('.jpg')).sort()[0]
    if (first) return path.join(abs, first)
  }
  return null
}

const imageFile = process.argv[2] ? path.resolve(process.argv[2]) : defaultImage()
const runs = Number(process.argv[3] || process.env.PB_BENCH_STARTUP_RUNS) || 5
const PORT_BASE = 9240
const TARGET_TIMEOUT_MS = 20_000
const READY_TIMEOUT_MS = 15_000
const FIRST_IMAGE_TIMEOUT_MS = 30_000

if (!imageFile || !fs.existsSync(imageFile)) {
  console.error('Usage: node scripts/bench-startup.mjs [image-file] [runs]')
  console.error('No usable image found — generate the album first (npm run bench:dataset).')
  process.exit(1)
}
if (!fs.existsSync(electronExe)) {
  console.error(`Electron binary not found at ${electronExe} — run npm ci / npm run build first.`)
  process.exit(1)
}

function fmt(ms) {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms.toFixed(0)}ms`
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = ''
      res.on('data', (chunk) => (body += chunk))
      res.on('end', () => {
        try {
          resolve(JSON.parse(body))
        } catch (e) {
          reject(e)
        }
      })
    }).on('error', reject)
  })
}

async function waitForTarget(port, timeoutMs) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const targets = await getJson(`http://127.0.0.1:${port}/json/list`)
      const page = targets.find((t) => t.type === 'page' && t.url.includes('index.html'))
      if (page) return page
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('CDP target not found')
}

async function openCdp(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = reject
  })
  let msgId = 0
  const pending = new Map()
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data)
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg)
      pending.delete(msg.id)
    }
  }
  const evaluate = (expression) => {
    const id = ++msgId
    return new Promise((resolve) => {
      pending.set(id, (msg) => resolve(msg.result?.result?.value))
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }))
    })
  }
  return { ws, evaluate }
}

async function runOnce(index) {
  const port = PORT_BASE + index
  const userData = path.resolve('bench-data/startup-userdata')
  fs.rmSync(userData, { recursive: true, force: true })
  fs.mkdirSync(userData, { recursive: true })

  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE

  const spawnStart = performance.now()
  performance.mark(`pb-startup:run${index}:spawn`)
  const child = spawn(
    electronExe,
    packagedApp
      ? [imageFile, `--remote-debugging-port=${port}`, '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', `--user-data-dir=${userData}`]
      : ['.', imageFile, `--remote-debugging-port=${port}`, '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', `--user-data-dir=${userData}`],
    { env, stdio: 'ignore' },
  )

  const phases = { spawnToTarget: null, targetToReady: null, readyToFirstImage: null, total: null }
  try {
    const target = await waitForTarget(port, TARGET_TIMEOUT_MS)
    const tTarget = performance.now()
    phases.spawnToTarget = tTarget - spawnStart
    performance.mark(`pb-startup:run${index}:cdp-target`)

    const { ws, evaluate } = await openCdp(target)
    try {
      // ready-to-show: first poll where the page reports itself visible.
      let tReady = null
      const readyStart = performance.now()
      while (performance.now() - readyStart < READY_TIMEOUT_MS) {
        const state = await evaluate('document.visibilityState')
        if (state === 'visible') {
          tReady = performance.now()
          break
        }
        await new Promise((r) => setTimeout(r, 25))
      }
      if (tReady === null) throw new Error('window never became visible (ready-to-show timeout)')
      phases.targetToReady = tReady - tTarget
      performance.mark(`pb-startup:run${index}:ready-to-show`)

      // first image: viewer img complete with a real natural size.
      let tFirst = null
      const imageStart = performance.now()
      while (performance.now() - imageStart < FIRST_IMAGE_TIMEOUT_MS) {
        const ready = await evaluate(`(() => {
          const img = document.querySelector('.viewer-image')
          return Boolean(img && img.complete && img.naturalWidth > 0)
        })()`)
        if (ready) {
          tFirst = performance.now()
          break
        }
        await new Promise((r) => setTimeout(r, 50))
      }
      if (tFirst === null) throw new Error('first image never appeared')
      phases.readyToFirstImage = tFirst - tReady
      phases.total = tFirst - spawnStart
      performance.mark(`pb-startup:run${index}:first-image`)
    } finally {
      ws.close()
    }
  } finally {
    child.kill()
    // Give the OS a moment to release the debug port before the next run.
    await new Promise((r) => setTimeout(r, 400))
  }

  performance.measure(`pb-startup:run${index}:spawn-to-target`, { start: spawnStart, end: spawnStart + phases.spawnToTarget })
  performance.measure(`pb-startup:run${index}:target-to-ready`, { start: spawnStart + phases.spawnToTarget, end: spawnStart + phases.spawnToTarget + phases.targetToReady })
  performance.measure(`pb-startup:run${index}:ready-to-first-image`, { start: spawnStart + phases.spawnToTarget + phases.targetToReady, end: spawnStart + phases.total })
  performance.measure(`pb-startup:run${index}:total`, { start: spawnStart, end: spawnStart + phases.total })
  return phases
}

function median(sorted) {
  return sorted[Math.floor(sorted.length / 2)]
}

function p95(sorted) {
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)
  return sorted[index]
}

async function main() {
  console.log('=== Startup benchmark (built app, CDP) ===')
  console.log(`Image: ${imageFile}`)
  console.log(`Runs: ${runs} (median/p95 reported)`)
  console.log('')

  const rows = []
  for (let i = 0; i < runs; i++) {
    const phases = await runOnce(i)
    rows.push(phases)
    console.log(
      `run ${i + 1}: spawn->target ${fmt(phases.spawnToTarget)}, ` +
      `target->ready-to-show ${fmt(phases.targetToReady)}, ` +
      `ready->first image ${fmt(phases.readyToFirstImage)}, ` +
      `total ${fmt(phases.total)}`,
    )
  }

  const stats = (pick) => {
    const sorted = rows.map(pick).sort((a, b) => a - b)
    return { median: median(sorted), p95: p95(sorted) }
  }
  const spawnToTarget = stats((p) => p.spawnToTarget)
  const targetToReady = stats((p) => p.targetToReady)
  const readyToFirst = stats((p) => p.readyToFirstImage)
  const total = stats((p) => p.total)

  console.log('')
  console.log('--- summary (median / p95 over ' + runs + ' runs) ---')
  console.log(`spawn -> cdp target:        ${fmt(spawnToTarget.median)} / ${fmt(spawnToTarget.p95)}`)
  console.log(`target -> ready-to-show:    ${fmt(targetToReady.median)} / ${fmt(targetToReady.p95)}`)
  console.log(`ready -> first image:       ${fmt(readyToFirst.median)} / ${fmt(readyToFirst.p95)}`)
  console.log(`spawn -> first image (total): ${fmt(total.median)} / ${fmt(total.p95)}`)

  recordResult('startup.total-median-ms', Number(total.median.toFixed(1)), 'ms', { runs, image: path.basename(imageFile) })
  recordResult('startup.total-p95-ms', Number(total.p95.toFixed(1)), 'ms', { runs, image: path.basename(imageFile) })
  recordResult('startup.ready-to-first-image-median-ms', Number(readyToFirst.median.toFixed(1)), 'ms', { runs })

  const measures = performance.getEntriesByType('measure').map((m) => `${m.name}: ${m.duration.toFixed(1)}ms`)
  if (measures.length > 0) {
    console.log('')
    console.log('--- performance measures ---')
    for (const m of measures) console.log(m)
  }
  process.exit(0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})