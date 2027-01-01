// README screenshot capture: drives the INSTALLED binary over CDP (the same
// channel shipcheck uses) and saves PNGs of the surfaces that changed with
// the tagging system and the sharpen slider into docs/screenshots/.
//
// A prepared album (six generated photos + a _tags.json with live counts) is
// created on first run so chips, autocomplete counts, and the Untagged filter
// all have real data to show. Env-var driven, like shipcheck:
//   PB_SHOT_EXE       installed binary (default: the standard per-user path)
//   PB_SHOT_USERDATA  scratch userData dir (fresh = default window/theme)
//   PB_SHOT_ALBUM     album dir (default: bench-data/screenshots-album)
//   PB_SHOT_OUT       output dir for the PNGs (default: docs/screenshots)
// Usage: node scripts/screenshots.cjs
const { spawn } = require('node:child_process')
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const sharp = require('sharp')

const REPO_ROOT = path.resolve(__dirname, '..')

const EXE = process.env.PB_SHOT_EXE
  || path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Darkframe', 'Darkframe.exe')
const USER_DATA = process.env.PB_SHOT_USERDATA || path.join(REPO_ROOT, 'bench-data', 'shots-userdata')
const ALBUM = process.env.PB_SHOT_ALBUM || path.join(REPO_ROOT, 'bench-data', 'screenshots-album')
const OUT = process.env.PB_SHOT_OUT || path.join(REPO_ROOT, 'docs', 'screenshots')
const PORT = 9230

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

// Six distinct photographs with enough size variety that the viewer,
// filmstrip, and info bar all look like a real shoot. Real images come from
// Lorem Picsum (fixed ids, so the album is reproducible); offline, a synthetic
// dusk-gradient with grain stands in so the captures still read as photos.
const PICSUM_IDS = [1015, 1016, 1018, 1025, 1039, 1043]

async function fetchPhoto(id, w, h) {
  const res = await fetch(`https://picsum.photos/id/${id}/${w}/${h}`)
  if (!res.ok) throw new Error(`picsum ${id}: HTTP ${res.status}`)
  return Buffer.from(await res.arrayBuffer())
}

function syntheticPhoto(w, h, hue) {
  // Dusk-sky gradient (deep top -> warm horizon) plus fine grain: reads as a
  // photograph at thumbnail and full-view size, unlike a flat color block.
  const data = Buffer.alloc(w * h * 3)
  for (let y = 0; y < h; y++) {
    const t = y / h
    const r = Math.round(18 + 190 * t * t + hue * 0.2)
    const g = Math.round(22 + 120 * t + hue * 0.1)
    const b = Math.round(48 + 90 * (1 - t) + hue * 0.3)
    for (let x = 0; x < w; x++) {
      const grain = ((x * 73856093 ^ y * 19349663) % 17) - 8
      const i = (y * w + x) * 3
      data[i] = Math.max(0, Math.min(255, r + grain))
      data[i + 1] = Math.max(0, Math.min(255, g + grain))
      data[i + 2] = Math.max(0, Math.min(255, b + grain))
    }
  }
  return sharp(data, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 88 }).toBuffer()
}

async function prepareAlbum() {
  fs.mkdirSync(ALBUM, { recursive: true })
  const specs = [
    { name: 'photo_001.jpg', w: 2400, h: 1600, hue: 0 },
    { name: 'photo_002.jpg', w: 1600, h: 2400, hue: 40 },
    { name: 'photo_003.jpg', w: 2000, h: 2000, hue: 90 },
    { name: 'photo_004.jpg', w: 2560, h: 1440, hue: 140 },
    { name: 'photo_005.jpg', w: 1920, h: 1080, hue: 200 },
    { name: 'photo_006.jpg', w: 1400, h: 2100, hue: 260 },
  ]
  for (const [i, spec] of specs.entries()) {
    const file = path.join(ALBUM, spec.name)
    if (fs.existsSync(file)) continue
    let buf
    try {
      buf = await fetchPhoto(PICSUM_IDS[i], spec.w, spec.h)
    } catch {
      buf = await syntheticPhoto(spec.w, spec.h, spec.hue)
    }
    fs.writeFileSync(file, buf)
  }
  // Live counts for the Tag Filter: portrait x3, night x1, landscape x2, and
  // photo_006 deliberately untagged so the Untagged filter has one result.
  // Rewritten every run (the album is scratch): a stale favorite flag from an
  // earlier capture would otherwise skew the favorites shot's badge counts.
  const tagsPath = path.join(ALBUM, '_tags.json')
  {
    fs.writeFileSync(tagsPath, JSON.stringify({
      version: 1,
      totalImages: 5,
      curatedTags: ['portrait', 'night', 'landscape'],
      images: {
        photo_001: { tags: ['portrait', 'night'], ext: '.jpg', sizeKb: 120 },
        photo_002: { tags: ['portrait'], ext: '.jpg', sizeKb: 110 },
        photo_003: { tags: ['portrait'], ext: '.jpg', sizeKb: 115 },
        photo_004: { tags: ['landscape'], ext: '.jpg', sizeKb: 130 },
        photo_005: { tags: ['landscape'], ext: '.jpg', sizeKb: 125 },
      },
    }, null, 2))
  }
  return path.join(ALBUM, 'photo_001.jpg')
}

async function main() {
  const firstFile = await prepareAlbum()
  fs.mkdirSync(OUT, { recursive: true })
  fs.rmSync(USER_DATA, { recursive: true, force: true })

  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(EXE, [
    firstFile,
    `--remote-debugging-port=${PORT}`,
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
    `--user-data-dir=${USER_DATA}`,
  ], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stderr.on('data', () => {})

  try {
    let page
    const deadline = Date.now() + 12000
    for (;;) {
      try {
        const targets = await getJson(PORT, '/json/list')
        page = targets.find((t) => t.type === 'page')
        if (page) break
      } catch { /* devtools not up yet */ }
      if (Date.now() > deadline) throw new Error(`No CDP page target on port ${PORT} within 12s`)
      await sleep(100)
    }

    const ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((r) => { ws.onopen = r })
    let id = 0
    const pending = new Map()
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data)
      if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id) }
    }
    const send = (method, params = {}) => new Promise((resolve) => {
      const msgId = ++id
      pending.set(msgId, resolve)
      ws.send(JSON.stringify({ id: msgId, method, params }))
    })
    const evaluate = (expression) => send('Runtime.evaluate', { expression, returnByValue: true })
    const value = async (expression) => (await evaluate(expression)).result?.result?.value

    // Poll until a page condition holds (element present, count reached...).
    const waitFor = async (expression, timeout = 8000) => {
      const end = Date.now() + timeout
      for (;;) {
        if (await value(expression)) return true
        if (Date.now() > end) return false
        await sleep(60)
      }
    }

    // Fixed 1600x1000 window so every capture shares one composition.
    const winRes = await send('Browser.getWindowForTarget', { targetId: page.id })
    if (winRes.result?.windowId !== undefined) {
      await send('Browser.setWindowBounds', { windowId: winRes.result.windowId, bounds: { width: 1600, height: 1000 } })
      await sleep(400)
    } else {
      console.log('window bounds skipped:', JSON.stringify(winRes).slice(0, 200))
    }

    const capture = async (name) => {
      const { result: shot } = await send('Page.captureScreenshot', { format: 'png' })
      const file = path.join(OUT, name)
      fs.writeFileSync(file, Buffer.from(shot.data, 'base64'))
      console.log('captured:', file)
    }

    // Boot: first image rendered + filmstrip populated.
    await waitFor(`(() => { const i = document.querySelector('.viewer-image'); return i && i.complete && i.naturalWidth > 0 })()`, 12000)
    await waitFor(`document.querySelectorAll('.thumbnail-card').length >= 6`, 12000)
    await sleep(600)

    // 0. Contact sheet: G switches to the grid overview at full width.
    await value(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true }))`)
    await waitFor(`document.querySelectorAll('.grid-tile').length >= 6`)
    await sleep(300)
    await capture('grid-view.png')
    await value(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true }))`)
    await waitFor(`!!document.querySelector('.viewer-image')`, 8000)

    // 1. Quick Tag Editor on the active photo, autocomplete open on "la".
    await value(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true }))`)
    await waitFor(`!!document.querySelector('.tag-editor input')`)
    await value(`(() => {
      const input = document.querySelector('.tag-editor input')
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(input, 'la')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    })()`)
    await waitFor(`document.querySelectorAll('.tag-editor-suggestion').length > 0`)
    await sleep(250)
    await capture('tag-editor.png')

    // 2. Multi-selection editor: select photos 1-3, so portrait is solid
    // (3/3) and night is a partial chip (1/3).
    await value(`document.querySelector('.tag-editor input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
    await waitFor(`!document.querySelector('.tag-editor')`)
    // One click per evaluate with a gap between: two synchronous dispatches
    // share React's pre-flush closure and the first addition is swallowed.
    for (const idx of [1, 2]) {
      await value(`document.getElementById('thumbnail-option-${idx}').dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }))`)
      await sleep(150)
    }
    await waitFor(`!!document.querySelector('.batch-bar')`)
    await value(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true }))`)
    await waitFor(`!!document.querySelector('.tag-editor')`)
    await sleep(250)
    await capture('tag-editor-multi.png')

    // 3. Tag Filter: live counts and the Untagged segment.
    await value(`document.querySelector('.tag-editor input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
    await waitFor(`!document.querySelector('.tag-editor')`)
    await value(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'T', shiftKey: true, bubbles: true }))`)
    await waitFor(`!!document.querySelector('.tag-filter')`)
    await sleep(250)
    await capture('tag-filter.png')

    // 4. Sharpen strength popover.
    await value(`document.querySelector('.tag-filter-search').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
    await waitFor(`!document.querySelector('.tag-filter')`, 4000)
    await value(`document.querySelector('.toolbar-sharpen-wrap button').click()`)
    await waitFor(`!!document.querySelector('.sharpen-popover')`)
    await sleep(250)
    await capture('sharpen-popover.png')

    // 5. Favorites: star the active photo, step right and star again, then
    // turn the toolbar's star filter on — the list narrows to the stars, the
    // button goes active with its count badge, and the starred filmstrip
    // thumbnails wear the warm-amber badge.
    await value(`document.querySelector('.toolbar-sharpen-wrap button').click()`)
    await waitFor(`!document.querySelector('.sharpen-popover')`, 4000)
    await value(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F', shiftKey: true, bubbles: true }))`)
    await waitFor(`document.querySelectorAll('.thumbnail-favorite-badge').length >= 1`)
    for (let i = 0; i < 3; i++) {
      await value(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`)
      await sleep(150)
    }
    await waitFor(`(() => { const p = document.querySelector('[aria-label="Image position"]'); return p && (p.textContent || '').includes('4 / 6') })()`)
    await value(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F', shiftKey: true, bubbles: true }))`)
    await waitFor(`document.querySelectorAll('.thumbnail-favorite-badge').length >= 2`)
    await value(`document.querySelector('.toolbar-favorites-button').click()`)
    await waitFor(`!!document.querySelector('.toolbar-favorites-button.toolbar-button-active')`)
    await sleep(300)
    await capture('favorites.png')

    // 6. Mobile-sized page: emulate an iPhone viewport + coarse pointer on the
    // same window and switch to Grid, so the slim toolbar tier and the mobile
    // tile density show at phone width. (The Electron binary injects its
    // preload even on http://, so the web-mode action bar cannot be captured
    // from here; the responsive chrome can.)
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
    await send('Emulation.setEmulatedMedia', {
      features: [{ name: 'pointer', value: 'coarse' }, { name: 'any-pointer', value: 'coarse' }],
    })
    await sleep(400)
    await value(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true }))`)
    await waitFor(`document.querySelectorAll('.grid-tile').length >= 6`, 8000)
    await sleep(300)
    await capture('mobile-grid.png')

    ws.close()
  } finally {
    child.kill()
  }
  process.exit(0)
}

main().catch((e) => { console.error(e); process.exit(1) })