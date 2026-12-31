// Shared helpers for the benchmark harnesses (E-20 bench hygiene).
//
// Two responsibilities:
//  1. Freshness guard — the electron benches import compiled modules from
//     dist-electron/. When electron/ sources are newer than the compiled
//     output, the bench silently measures stale code; the guard makes that
//     loud instead.
//  2. Results file — baselines used to be hardcoded v1.3.0 strings inside
//     each bench's summary. They now live in bench-data/bench-results.json:
//     every run records its numbers and compares against the previous entry,
//     so regressions are visible without editing the bench.
const fs = require('node:fs')
const path = require('node:path')

const REPO_ROOT = path.resolve(__dirname, '..', '..')
const RESULTS_FILE = path.join(REPO_ROOT, 'bench-data', 'bench-results.json')

const IMAGE_EXTENSIONS = new Set([
  '.jpg', '.jpeg', '.png', '.webp', '.bmp', '.tif', '.tiff', '.gif',
])

function isBenchImage(file) {
  return IMAGE_EXTENSIONS.has(path.extname(file).toLowerCase())
}

// Lists bench-eligible files in a directory (any supported image format),
// sorted for deterministic bench ordering.
function listAlbumFiles(albumDir) {
  return fs.readdirSync(albumDir)
    .filter(isBenchImage)
    .sort()
    .map((f) => path.join(albumDir, f))
}

// --- Freshness guard -------------------------------------------------------

// Resolves a relative import specifier ('./scan.js', './utils.ts') inside
// electron/ to an absolute source path. Returns null for bare/absolute specs.
function resolveElectronImport(fromFile, spec) {
  if (!spec.startsWith('.')) return null
  const base = spec.replace(/\.js$/, '')
  for (const candidate of [`${base}.ts`, `${base}.cts`, `${base}/index.ts`]) {
    const full = path.resolve(path.dirname(fromFile), candidate)
    if (fs.existsSync(full)) return full
  }
  return null
}

// Transitive source closure of an electron/ source file (imports parsed
// one level of relative specifiers, recursed).
function sourceClosure(sourceFile) {
  const seen = new Set([sourceFile])
  const stack = [sourceFile]
  while (stack.length > 0) {
    const current = stack.pop()
    const text = fs.readFileSync(current, 'utf8')
    const re = /(?:from|import|require)\s*\(?\s*['"](\.[^'"]+)['"]/g
    let match
    while ((match = re.exec(text)) !== null) {
      const resolved = resolveElectronImport(current, match[1])
      if (resolved && !seen.has(resolved)) {
        seen.add(resolved)
        stack.push(resolved)
      }
    }
  }
  return [...seen]
}

// Throws (via app.exit when an electron app handle is given) when an imported
// dist-electron module is older than its own source closure in electron/.
// Per-closure comparison (not "newest source anywhere") so an unrelated edit
// to another main-process file does not trip the guard. Set PB_BENCH_STALE=1
// to measure anyway.
function assertDistElectronFresh(distElectronFiles, electronApp) {
  const sourceDir = path.join(REPO_ROOT, 'electron')
  const stale = []
  for (const file of distElectronFiles) {
    const full = path.isAbsolute(file) ? file : path.join(REPO_ROOT, file)
    if (!fs.existsSync(full)) {
      stale.push(`${full} (missing — run npm run build:electron)`)
      continue
    }
    const distMtime = fs.statSync(full).mtimeMs
    const baseName = path.basename(full).replace(/\.js$/, '')
    const source = path.join(sourceDir, `${baseName}.ts`)
    if (!fs.existsSync(source)) continue
    const closure = sourceClosure(source)
    let newest = 0
    let newestFile = ''
    for (const src of closure) {
      const mtime = fs.statSync(src).mtimeMs
      if (mtime > newest) {
        newest = mtime
        newestFile = src
      }
    }
    if (newest > distMtime) {
      stale.push(
        `${path.relative(REPO_ROOT, full)} compiled ${new Date(distMtime).toISOString()} ` +
        `< newest source ${path.relative(REPO_ROOT, newestFile)} ${new Date(newest).toISOString()}`,
      )
    }
  }
  if (stale.length === 0) return
  const message = `dist-electron is stale vs electron/ sources:\n  - ${stale.join('\n  - ')}\n` +
    'Run `npm run build:electron` first, or set PB_BENCH_STALE=1 to measure anyway.'
  if (process.env.PB_BENCH_STALE === '1') {
    console.warn(`[bench] WARNING: ${message}`)
    return
  }
  console.error(`[bench] ${message}`)
  if (electronApp) electronApp.exit(1)
  else process.exit(1)
}

// --- Results file ---------------------------------------------------------

function readResults() {
  try {
    return JSON.parse(fs.readFileSync(RESULTS_FILE, 'utf8'))
  } catch {
    return {}
  }
}

// Records `value` under `key` and prints the comparison against the previous
// entry (if any). The previous entry is kept in the file under `key.prev`
// only for the immediately preceding run; the file holds the latest result
// per metric plus its history tail (last 10 runs).
function recordResult(key, value, unit, meta = {}) {
  const results = readResults()
  const previous = results[key]
  const entry = {
    value,
    unit,
    at: new Date().toISOString(),
    ...meta,
  }
  if (previous) {
    const delta = ((value - previous.value) / previous.value) * 100
    const sign = delta > 0 ? '+' : ''
    console.log(`${key}: ${value}${unit} (previous ${previous.value}${unit} at ${previous.at}, ${sign}${delta.toFixed(1)}%)`)
  } else {
    console.log(`${key}: ${value}${unit} (first recorded run)`)
  }
  const history = [...(results[`${key}__history`] ?? []), entry].slice(-10)
  results[key] = entry
  results[`${key}__history`] = history
  fs.mkdirSync(path.dirname(RESULTS_FILE), { recursive: true })
  fs.writeFileSync(RESULTS_FILE, `${JSON.stringify(results, null, 2)}\n`)
}

module.exports = {
  REPO_ROOT,
  RESULTS_FILE,
  isBenchImage,
  listAlbumFiles,
  assertDistElectronFresh,
  recordResult,
  readResults,
}