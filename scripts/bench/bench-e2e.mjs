// End-to-end benchmark: drives the real built app over CDP and measures
// time-to-first-image, navigation latency, and memory peaks in situ.
// Usage: node scripts/bench/bench-e2e.mjs <image-file-in-album> [navigations]
// Prereq: npm run build  (uses dist/ + dist-electron/ production output)
//
// Memory sampling (E-19): the main process is inspected over a dedicated
// --inspect=0 channel (process.memoryUsage() for main; app.getAppMetrics()
// for every child process when the inspector context exposes it — the ESM
// main process does not, so that breakdown degrades gracefully), sampled on
// an interval while the renderer drives the navigation loop; the renderer
// additionally records performance.memory per step inside the page and
// Performance.getMetrics per sample. Peaks are reported and recorded to the
// results file.
//
// Packaged-app variant (CI packaged job): PB_ELECTRON_EXE points at the
// installed/unpacked exe and PB_PACKAGED_APP=1 drops the '.' app-dir argument.
import { spawn } from 'node:child_process'
import http from 'node:http'
import path from 'node:path'
import fs from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { recordResult } = require('./bench-common.cjs')

const electronExe = process.env.PB_ELECTRON_EXE
  ? path.resolve(process.env.PB_ELECTRON_EXE)
  : path.resolve('node_modules/electron/dist/electron.exe')
const packagedApp = process.env.PB_PACKAGED_APP === '1'
const imageFile = process.argv[2] ? path.resolve(process.argv[2]) : null
const navSteps = Number(process.argv[3]) || 20
const PORT = 9223

if (!imageFile) {
  console.error('Usage: node scripts/bench/bench-e2e.mjs <image-file-in-album> [navigations]')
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

async function waitForTarget(timeoutMs = 15000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const targets = await getJson(`http://127.0.0.1:${PORT}/json/list`)
      const page = targets.find((t) => t.type === 'page' && t.url.includes('index.html'))
      if (page) return page
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error('CDP target not found')
}

// Connects to the main process's inspector (opened with --inspect=0) and
// returns an evaluate helper. Resolves null when the channel never appears —
// the bench then falls back to renderer-only memory sampling.
function connectMainInspector(stderrChunks, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const start = Date.now()
    const timer = setInterval(() => {
      const text = stderrChunks.join('')
      const match = text.match(/ws:\/\/(?:127\.0\.0\.1|localhost):(\d+)\/([0-9a-f-]+)/i)
      if (match) {
        clearInterval(timer)
        const ws = new WebSocket(`ws://127.0.0.1:${match[1]}/${match[2]}`)
        ws.onopen = () => {
          let msgId = 0
          const pending = new Map()
          ws.onmessage = (event) => {
            const msg = JSON.parse(event.data)
            if (msg.id && pending.has(msg.id)) {
              pending.get(msg.id)(msg)
              pending.delete(msg.id)
            }
          }
          resolve({
            ws,
            evaluate: (expression) => {
              const id = ++msgId
              return new Promise((res) => {
                pending.set(id, res)
                ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }))
              })
            },
            close: () => ws.close(),
          })
        }
        ws.onerror = () => {
          clearInterval(timer)
          resolve(null)
        }
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer)
        resolve(null)
      }
    }, 150)
  })
}

async function main() {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE

  // Isolated userData so benches never touch the real app's caches and
  // cold/warm state is controlled entirely by wiping bench-data/prev-userdata.
  const benchUserData = path.resolve('bench-data/prev-userdata')
  // Wipe, don't just mkdir: a surviving userData directory makes every run
  // after the first warm by accident, and the comment below claimed otherwise.
  fs.rmSync(benchUserData, { recursive: true, force: true })
  fs.mkdirSync(benchUserData, { recursive: true })

  const spawnTime = performance.now()
  const stderrChunks = []
  const child = spawn(
    electronExe,
    // Occlusion throttling: bench windows open unfocused on Windows (focus-
    // stealing prevention), and Chromium throttles occluded renderers to
    // ~1fps frame production — image decode completion then quantumizes to
    // exactly 1000ms and every measurement is garbage. These flags keep the
    // renderer unthrottled regardless of window visibility.
    packagedApp
      ? [imageFile, `--remote-debugging-port=${PORT}`, '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', `--user-data-dir=${benchUserData}`, '--inspect=0']
      : ['.', imageFile, `--remote-debugging-port=${PORT}`, '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', `--user-data-dir=${benchUserData}`, '--inspect=0'],
    {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  child.stdout.on('data', (d) => process.stdout.write(d))
  child.stderr.on('data', (d) => stderrChunks.push(d.toString()))

  try {
    const target = await waitForTarget()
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
    function send(method, params = {}) {
      return new Promise((resolve) => {
        const id = ++msgId
        pending.set(id, resolve)
        ws.send(JSON.stringify({ id, method, params }))
      })
    }
    async function evaluate(expression, awaitPromise = false) {
      const result = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true })
      return result.result?.result?.value
    }

    // --- Time to first image: poll until the viewer img finishes decoding ---
    const firstImagePollStart = performance.now()
    let firstImageAt = null
    while (performance.now() - firstImagePollStart < 30000) {
      const state = await evaluate(`(() => {
        const img = document.querySelector('.viewer-image')
        const cards = document.querySelectorAll('.thumbnail-card').length
        return img && img.complete && img.naturalWidth > 0
          ? { ready: true, cards }
          : { ready: false, cards }
      })()`)
      if (state?.ready) {
        firstImageAt = performance.now()
        break
      }
      await new Promise((r) => setTimeout(r, 50))
    }

    console.log('=== E2E benchmark (real app, production build) ===')
    console.log(`Image: ${imageFile}`)
    if (firstImageAt === null) {
      console.log('TIMEOUT: first image never appeared — app is broken')
      child.kill()
      process.exit(1)
    }
    const cards = await evaluate(`document.querySelectorAll('.thumbnail-card').length`)
    console.log(`Time to first image (incl. electron boot): ${fmt(firstImageAt - spawnTime)}`)
    console.log(`Thumbnails rendered in virtualized window: ${cards}`)

    // --- Main-process inspector channel for memory sampling ---
    const inspector = await connectMainInspector(stderrChunks)
    if (!inspector) {
      console.log('NOTE: main-process inspector channel unavailable — sampling renderer memory only')
    }

    // --- Navigation latency: synthetic ArrowRight keydowns, measuring time
    // from keypress until the incoming image completes its decode. The page
    // loop also records performance.memory per step; node samples the main
    // process (and all child processes via getAppMetrics) on an interval
    // while that loop runs. ---
    const sampler = {
      mainRssPeak: 0,
      mainHeapUsedPeak: 0,
      rendererHeapPeak: 0,
      childPeaks: new Map(), // name -> peak workingSetSize
      samples: 0,
      hasAppMetrics: false,
    }
    const sampleOnce = async () => {
      sampler.samples++
      try {
        const metrics = await send('Performance.getMetrics')
        for (const m of metrics?.metrics ?? []) {
          if (m.name === 'JSHeapUsedSize' && m.value > sampler.rendererHeapPeak) {
            sampler.rendererHeapPeak = m.value
          }
        }
      } catch {
        // target busy — skip this sample
      }
      if (inspector) {
        try {
          // The inspector evaluates in the main process's global context:
          // process.memoryUsage() is available, but Electron's `app` object
          // is not (ESM main process — no require, no mainModule), so the
          // per-child-process getAppMetrics breakdown is attempted only when
          // the context actually exposes it.
          const result = await inspector.evaluate(
            `(() => {
              const mem = process.memoryUsage()
              const hasApps = typeof process.getAppMetrics === 'function'
              const apps = hasApps
                ? process.getAppMetrics().map((a) => ({ name: a.name, type: a.type, workingSetSize: a.memory.workingSetSize, peakWorkingSetSize: a.memory.peakWorkingSetSize }))
                : []
              return { rss: mem.rss, heapUsed: mem.heapUsed, apps, hasApps }
            })()`,
          )
          const value = result.result?.result?.value
          if (value) {
            sampler.hasAppMetrics = Boolean(value.hasApps)
            if (value.rss > sampler.mainRssPeak) sampler.mainRssPeak = value.rss
            if (value.heapUsed > sampler.mainHeapUsedPeak) sampler.mainHeapUsedPeak = value.heapUsed
            for (const app of value.apps ?? []) {
              const peak = sampler.childPeaks.get(app.name) ?? 0
              if (app.peakWorkingSetSize > peak) sampler.childPeaks.set(app.name, app.peakWorkingSetSize)
            }
          }
        } catch {
          // inspector busy — skip this sample
        }
      }
    }
    const samplerTimer = setInterval(() => {
      void sampleOnce()
    }, 500)

    const navResults = await evaluate(`(async () => {
      const timings = []
      const heaps = []
      const paceMs = ${process.env.NAV_PACE_MS ? Number(process.env.NAV_PACE_MS) : 0}
      for (let i = 0; i < ${navSteps}; i++) {
        const img = document.querySelector('.viewer-image')
        const start = performance.now()
        const prevSrc = img ? img.src : ''
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
        const done = await new Promise((resolve) => {
          const deadline = start + 5000
          const check = () => {
            const now = document.querySelector('.viewer-image')
            if (now && now.src !== prevSrc && now.complete && now.naturalWidth > 0) {
              resolve(performance.now() - start)
            } else if (performance.now() > deadline) {
              resolve(-1)
            } else {
              setTimeout(check, 8)
            }
          }
          setTimeout(check, 8)
        })
        timings.push(done)
        if (performance.memory) heaps.push(performance.memory.usedJSHeapSize)
        if (paceMs > 0) {
          // Simulate a human dwelling on each photo: prefetch runs ahead.
          await new Promise((r) => setTimeout(r, paceMs))
        }
      }
      return { timings, heaps }
    })()`, true)

    clearInterval(samplerTimer)
    await sampleOnce() // final sample after the loop settles

    const timings = navResults?.timings ?? []
    const heaps = navResults?.heaps ?? []
    const valid = timings.filter((t) => t >= 0)
    let navMean = NaN
    if (valid.length > 0) {
      navMean = valid.reduce((a, b) => a + b, 0) / valid.length
      const sorted = [...valid].sort((a, b) => a - b)
      console.log(`Navigation latency (next photo, ${valid.length}/${navSteps} measured): mean ${navMean.toFixed(0)}ms, p50 ${sorted[Math.floor(sorted.length / 2)].toFixed(0)}ms, max ${sorted[sorted.length - 1].toFixed(0)}ms`)
    } else {
      console.log('Navigation measurement failed')
    }

    // --- Memory report ---
    const mb = (bytes) => (bytes / 1024 / 1024).toFixed(1)
    console.log(`Memory samples taken: ${sampler.samples}`)
    if (inspector) {
      console.log(`Main process RSS peak: ${mb(sampler.mainRssPeak)} MB, heapUsed peak: ${mb(sampler.mainHeapUsedPeak)} MB`)
      if (sampler.hasAppMetrics) {
        for (const [name, peak] of [...sampler.childPeaks.entries()].sort((a, b) => b[1] - a[1])) {
          console.log(`  child "${name}" peak working set: ${mb(peak)} MB`)
        }
      } else {
        console.log('  (per-child-process working-set breakdown unavailable: the ESM main process exposes no app object to the inspector context; renderer JS heap is sampled via Performance.getMetrics instead)')
      }
    }
    if (heaps.length > 0) {
      const heapPeak = Math.max(...heaps, sampler.rendererHeapPeak)
      console.log(`Renderer JS heap peak: ${mb(heapPeak)} MB (per-step performance.memory + Performance.getMetrics)`)
    } else if (sampler.rendererHeapPeak > 0) {
      console.log(`Renderer JS heap peak: ${mb(sampler.rendererHeapPeak)} MB (Performance.getMetrics)`)
    }

    // --- Results file (E-20): record for the next run's comparison ---
    if (firstImageAt !== null) {
      recordResult('e2e.first-image-ms', Number((firstImageAt - spawnTime).toFixed(1)), 'ms', { navigations: navSteps })
    }
    if (valid.length > 0) {
      recordResult('e2e.nav-mean-ms', Number(navMean.toFixed(1)), 'ms', { navigations: valid.length })
    }
    if (inspector && sampler.mainRssPeak > 0) {
      recordResult('e2e.main-rss-peak-mb', Number(mb(sampler.mainRssPeak)), 'MB', { navigations: navSteps })
    }
    if (heaps.length > 0 || sampler.rendererHeapPeak > 0) {
      recordResult('e2e.renderer-heap-peak-mb', Number(mb(Math.max(...heaps, sampler.rendererHeapPeak))), 'MB', { navigations: navSteps })
    }

    ws.close()
    inspector?.close()
  } finally {
    child.kill()
  }
  process.exit(0)
}

main()
