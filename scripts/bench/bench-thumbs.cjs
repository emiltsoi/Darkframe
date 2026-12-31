// Baseline benchmark: thumbnail generation, cold and warm cache.
// Run with: electron scripts/bench/bench-thumbs.cjs <album-dir> [count]
const electronApi = require('electron')
if (!electronApi.app) {
  console.error('ELECTRON_RUN_AS_NODE is set in the environment — electron ran as plain node.')
  console.error('Unset ELECTRON_RUN_AS_NODE and re-run (the bench must run as the Electron main process).')
  process.exit(1)
}
const { app } = electronApi
const fs = require('node:fs')
const path = require('node:path')
const { assertDistElectronFresh, listAlbumFiles, recordResult } = require('./bench-common.cjs')

function fmt(ms) {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms.toFixed(0)}ms`
}

async function main() {
  await app.whenReady()

  const albumDir = path.resolve(process.argv[2] || '')
  const count = Number(process.argv[3]) || 100
  if (!albumDir) {
    console.error('Usage: electron bench-thumbs.cjs <album-dir> [count]')
    app.exit(1)
  }

  const { getThumbnailJpeg, getThumbnailCacheDir } = await import('../../dist-electron/thumbnail-cache.js')

  // E-20 freshness guard + format-agnostic album listing (the mixed-format
  // album from generate-dataset --formats benches through the same path).
  assertDistElectronFresh(['dist-electron/thumbnail-cache.js'], app)
  const files = listAlbumFiles(albumDir).slice(0, count)

  console.log('=== Baseline: thumbnails ===')
  console.log(`Album: ${albumDir}, benchmarking ${files.length} files`)

  // Wipe cache for a true cold measurement.
  const cacheDir = getThumbnailCacheDir()
  fs.rmSync(cacheDir, { recursive: true, force: true })

  // --- cold cache, single-file latency (no concurrency) ---
  const singleStart = performance.now()
  await getThumbnailJpeg(files[0], 96, 72)
  const singleMs = performance.now() - singleStart
  console.log(`Cold single-file latency: ${fmt(singleMs)}`)

  // --- cold cache, production-style concurrency-8 pipeline ---
  const CONCURRENCY = 8
  const coldStart = performance.now()
  let idx = 1
  async function worker() {
    while (idx < files.length) {
      const mine = idx++
      await getThumbnailJpeg(files[mine], 96, 72)
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))
  const coldMs = performance.now() - coldStart
  const coldFiles = files.length - 1
  console.log(`Cold pipeline (concurrency ${CONCURRENCY}): ${fmt(coldMs)} for ${coldFiles} files`)
  console.log(`  per-file: ${(coldMs / coldFiles).toFixed(0)}ms, throughput: ${(coldFiles / (coldMs / 1000)).toFixed(1)} thumbs/s`)
  console.log(`  extrapolated 1000-file album: ${fmt((coldMs / coldFiles) * 1000)}`)

  // --- warm cache ---
  const warmStart = performance.now()
  for (const f of files.slice(0, 20)) {
    await getThumbnailJpeg(f, 96, 72)
  }
  const warmMs = performance.now() - warmStart
  console.log(`Warm cache per-file: ${(warmMs / 20).toFixed(1)}ms`)

  recordResult('thumbs.cold-single-ms', Number(singleMs.toFixed(1)), 'ms', { album: albumDir })
  recordResult('thumbs.cold-pipeline-ms-per-file', Number((coldMs / coldFiles).toFixed(1)), 'ms', { album: albumDir, files: coldFiles })
  recordResult('thumbs.warm-ms-per-file', Number((warmMs / 20).toFixed(1)), 'ms', { album: albumDir })

  app.exit(0)
}

main()
