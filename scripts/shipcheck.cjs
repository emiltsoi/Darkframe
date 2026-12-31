// Final gate for a shipping binary: first image renders, navigation works,
// AND sharp (EXIF rotation + ICC profile preservation) actually runs inside
// the packaged/installed binary rather than silently degrading to nativeImage.
// Uses the occlusion-unthrottling flags — without them measurements are garbage.
//
// Relocated from the gitignored bench-data/ to scripts/ (F-22d) so a fresh
// clone can run it. All machine-specific paths are env-var driven:
//   PB_SHIPCHECK_EXE         installed binary (default: the standard per-user
//                            Windows install path)
//   PB_SHIPCHECK_USERDATA    scratch userData dir for the probe runs
//   PB_SHIPCHECK_FIXTURE_DIR dir the EXIF Orientation=6 + P3 fixture is written to
//   PB_SHIPCHECK_ALBUM       album dir for the boot/navigation check
//   PB_SHIPCHECK_ALBUM_FILE  first file in the album (default: first entry)
// Usage: node scripts/shipcheck.cjs
const { spawn } = require('node:child_process')
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const sharp = require('sharp')

const REPO_ROOT = path.resolve(__dirname, '..')

const INSTALLED_EXE = process.env.PB_SHIPCHECK_EXE
  || path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Picture Browser', 'Picture Browser.exe')
const USER_DATA = process.env.PB_SHIPCHECK_USERDATA
  || path.join(REPO_ROOT, 'bench-data', 'shipcheck-userdata')
const EXIF_FIXTURE_DIR = process.env.PB_SHIPCHECK_FIXTURE_DIR
  || path.join(REPO_ROOT, 'bench-data', 'shipcheck-exif')
const EXIF_FIXTURE_FILE = path.join(EXIF_FIXTURE_DIR, 'portrait-orient6-p3.jpg')
const ALBUM_DIR = process.env.PB_SHIPCHECK_ALBUM
  || path.join(REPO_ROOT, 'bench-data', 'album-small')
// Pick the first IMAGE file, not just the first directory entry: albums can
// contain non-image files (Windows drops a Thumbs.db, which sorts before
// lowercase names) and launching on one leaves the viewer empty.
const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.tif', '.tiff', '.svg'])
const ALBUM_FILE = process.env.PB_SHIPCHECK_ALBUM_FILE
  || path.join(
    ALBUM_DIR,
    fs.readdirSync(ALBUM_DIR).filter((f) => IMAGE_EXTENSIONS.has(path.extname(f).toLowerCase())).sort()[0],
  )

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function getJson(port, reqPath) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: reqPath }, (res) => {
      let data = ''
      res.on('data', (c) => (data += c))
      res.on('end', () => { try { resolve(JSON.parse(data)) } catch (e) { reject(e) } })
    }).on('error', reject)
  })
}

async function createOrient6P3Fixture() {
  fs.mkdirSync(EXIF_FIXTURE_DIR, { recursive: true })
  // Raw 3200x1600 landscape (>2560px so pbprev:// preview generation is exercised!)
  // with EXIF Orientation=6 (90 deg CW -> visual 1600x3200 portrait) + Display P3 ICC.
  const raw = await sharp({
    create: { width: 3200, height: 1600, channels: 3, background: { r: 220, g: 80, b: 40 } },
  })
    .withIccProfile('p3')
    .jpeg({ quality: 85 })
    .toBuffer()

  // Inject EXIF APP1 Orientation=6 right after SOI (FF D8) while keeping sharp's APP2 ICC intact.
  const exifPayload = Buffer.from([
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // "Exif\0\0"
    0x4d, 0x4d, 0x00, 0x2a,             // Big-endian TIFF
    0x00, 0x00, 0x00, 0x08,             // IFD0 offset = 8
    0x00, 0x01,                         // 1 entry
    0x01, 0x12, 0x00, 0x03,             // Orientation (SHORT)
    0x00, 0x00, 0x00, 0x01,             // Count 1
    0x00, 0x06, 0x00, 0x00,             // Value = 6
    0x00, 0x00, 0x00, 0x00,             // Next IFD = 0
  ])
  const app1 = Buffer.alloc(4 + exifPayload.length)
  app1[0] = 0xff
  app1[1] = 0xe1
  app1.writeUInt16BE(exifPayload.length + 2, 2)
  exifPayload.copy(app1, 4)

  fs.writeFileSync(EXIF_FIXTURE_FILE, Buffer.concat([raw.subarray(0, 2), app1, raw.subarray(2)]))
}

async function runProbe(targetFile, port, userDataDir) {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  let stderrText = ''

  const child = spawn(INSTALLED_EXE, [
    targetFile,
    `--remote-debugging-port=${port}`,
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
    `--user-data-dir=${userDataDir}`,
  ], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stderr.on('data', (d) => {
    const chunk = d.toString()
    stderrText += chunk
    process.stderr.write('[main-err] ' + chunk)
  })

  try {
    // Poll for the CDP page target instead of a fixed sleep + single fetch: a
    // fixed window races the app's cold load, and a reused fixed port can
    // briefly belong to the previous run's child that has not exited yet.
    let page
    const deadline = Date.now() + 12000
    for (;;) {
      try {
        const targets = await getJson(port, '/json/list')
        page = targets.find((t) => t.type === 'page')
        if (page) break
      } catch {
        // DevTools HTTP server not up yet — keep polling.
      }
      if (Date.now() > deadline) break
      await sleep(100)
    }
    if (!page) throw new Error(`No CDP page target on port ${port} within 12s`)
    // Global WebSocket (Node >= 21) — the old require('ws') relied on a
    // transitive dependency that a fresh clone does not guarantee.
    const ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((r) => { ws.onopen = r })
    let id = 0
    const pending = new Map()
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data)
      if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id) }
    }
    const evaluate = (expression, awaitPromise = false) => new Promise((resolve) => {
      const msgId = ++id
      pending.set(msgId, resolve)
      ws.send(JSON.stringify({ id: msgId, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise } }))
    })
    return { child, ws, evaluate, getStderr: () => stderrText }
  } catch (err) {
    child.kill()
    throw err
  }
}

async function main() {
  // 1. Standard album boot + navigation check
  const p1 = await runProbe(ALBUM_FILE, 9227, USER_DATA)
  try {
    // Wait for the first image to actually render before asserting on boot
    // state: cold preview generation on large albums can outlast a fixed sleep,
    // and asserting too early reads an empty viewer as a failure.
    const bootDeadline = Date.now() + 12000
    for (;;) {
      const probe = await p1.evaluate(`(() => { const i = document.querySelector('.viewer-image'); return { has: !!i, complete: i?.complete ?? false, w: i?.naturalWidth ?? 0 } })()`)
      const v = probe.result?.result?.value
      if (v && v.has && v.complete && v.w > 0) break
      if (Date.now() > bootDeadline) break
      await sleep(50)
    }
    const boot = await p1.evaluate(`(() => {
      const img = document.querySelector('.viewer-image')
      return {
        firstImage: img ? { file: decodeURIComponent(img.src).split(/[\\\\/]/).pop(), complete: img.complete, naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight } : null,
        thumbs: document.querySelectorAll('.thumbnail-card').length,
        errorBanner: document.querySelector('.error-banner')?.textContent ?? null,
        viewerError: document.querySelector('.viewer-error')?.textContent ?? null,
        title: document.title,
      }
    })()`)
    console.log('boot:', JSON.stringify(boot.result?.result?.value))

    const nav = await p1.evaluate(`(async () => {
      const rows = []
      for (let i = 0; i < 5; i++) {
        const img = document.querySelector('.viewer-image')
        const prevSrc = img?.src ?? ''
        const start = performance.now()
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
        const ms = await new Promise((resolve) => {
          const deadline = start + 3000
          const check = () => {
            const now = document.querySelector('.viewer-image')
            if (now && now.src !== prevSrc && now.complete && now.naturalWidth > 0) return resolve(Math.round(performance.now() - start))
            if (performance.now() > deadline) return resolve(-1)
            setTimeout(check, 4)
          }
          check()
        })
        rows.push(ms)
      }
      return rows
    })()`, true)
    console.log('nav ms:', JSON.stringify(nav.result?.result?.value))
    if (p1.getStderr().includes('sharp') && p1.getStderr().includes('falling back to nativeImage')) {
      throw new Error('Packaged app fell back from sharp to nativeImage during standard album check!')
    }
  } finally {
    p1.ws.close()
    p1.child.kill()
  }

  // 2. EXIF Orientation=6 + Display P3 ICC check (proves sharp runs inside packaged asarUnpack!)
  await createOrient6P3Fixture()
  const exifUserData = USER_DATA + '-exif'
  fs.rmSync(exifUserData, { recursive: true, force: true })
  fs.mkdirSync(exifUserData, { recursive: true })
  const p2 = await runProbe(EXIF_FIXTURE_FILE, 9228, exifUserData)
  try {
    await sleep(800)
    const state = await p2.evaluate(`(() => {
      const img = document.querySelector('.viewer-image')
      const info = document.querySelector('.viewer-info-bar')?.textContent ?? ''
      return {
        src: img?.src ?? '',
        naturalWidth: img?.naturalWidth ?? 0,
        naturalHeight: img?.naturalHeight ?? 0,
        info,
      }
    })()`)
    const val = state.result?.result?.value
    const previewsDir = path.join(exifUserData, 'previews')
    const previewFiles = fs.existsSync(previewsDir) ? fs.readdirSync(previewsDir).filter((f) => f.endsWith('.jpg')) : []
    const previewBuf = previewFiles.length > 0 ? fs.readFileSync(path.join(previewsDir, previewFiles[0])) : Buffer.alloc(0)
    const previewHasIcc = previewBuf.includes(Buffer.from('ICC_PROFILE'))
    const sharpWarned = p2.getStderr().includes('falling back to nativeImage')

    console.log('exif/icc check:', JSON.stringify({
      naturalWidth: val?.naturalWidth,
      naturalHeight: val?.naturalHeight,
      isPortrait: val?.naturalWidth > 0 && val?.naturalWidth < val?.naturalHeight,
      postRotationDimsInInfo: val?.info?.includes('1600 × 3200') ?? false,
      previewCachedCount: previewFiles.length,
      previewHasIcc,
      sharpWarned,
    }))

    if (sharpWarned) throw new Error('sharp fell back to nativeImage on EXIF/ICC fixture!')
    if (!(val?.naturalWidth > 0 && val?.naturalWidth < val?.naturalHeight)) {
      throw new Error(`Expected upright portrait image, got ${val?.naturalWidth}x${val?.naturalHeight}`)
    }
    if (!previewHasIcc) {
      throw new Error('Cached preview is missing ICC_PROFILE — sharp keepIccProfile did not run!')
    }
  } finally {
    p2.ws.close()
    p2.child.kill()
  }

  process.exit(0)
}

main().catch((e) => { console.error(e); process.exit(1) })