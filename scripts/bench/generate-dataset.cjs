// Generates synthetic photo-album datasets for benchmarking.
//
// JPEG mode (default): many large JPEGs with photo-like compressibility.
//   Run with: npx electron scripts/bench/generate-dataset.cjs [count] [dir] [width] [height]
//
// Format mode (E-20): a small mixed-format album (PNG/WebP/TIFF/GIF) so the
// benches and the app's format paths are exercised beyond JPEG.
//   Run with: npx electron scripts/bench/generate-dataset.cjs --formats [count] [dir]
const electronApi = require('electron')
if (!electronApi.app) {
  console.error('ELECTRON_RUN_AS_NODE is set in the environment — electron ran as plain node.')
  console.error('Unset ELECTRON_RUN_AS_NODE and re-run (the bench must run as the Electron main process).')
  process.exit(1)
}
const { app, nativeImage } = electronApi
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const sharp = require('sharp')

const WIDTH = 6000
const HEIGHT = 4000
const QUALITY = 85
// Noise amplitude: full-random bytes barely compress (unrealistic ~20MB files);
// scaling noise toward mid-gray yields photo-like JPEG sizes. Measured at this
// scale: ~9.8-10.4MB per 6000x4000 frame at q85 — heavier than the ~4-8MB the
// original design note claimed, so every bench measures a ~2.5x heavier album
// than the note described. Change the scale only if you regenerate the album.
const NOISE_SCALE = 0.35

// Format-mode frames are smaller: the album exists for format coverage, not
// decode weight (the JPEG album carries that).
const FORMAT_WIDTH = 2400
const FORMAT_HEIGHT = 1600

function noisePixels(width, height) {
  const pixels = crypto.randomBytes(width * height * 4)
  for (let i = 0; i < pixels.length; i++) {
    pixels[i] = 128 + Math.round((pixels[i] - 128) * NOISE_SCALE)
  }
  return pixels
}

async function generateJpegAlbum(count, outDir, width, height) {
  console.log(`Generating ${count} images at ${width}x${height} into ${outDir}`)

  // One shared noise buffer, cheaply mutated per file so files differ.
  const pixels = noisePixels(width, height)

  const sizes = []
  const start = Date.now()

  for (let n = 0; n < count; n++) {
    // Mutate a slice so each file is unique but statistics stay identical.
    const offset = (n * 4096) % (pixels.length - 4096)
    for (let i = 0; i < 4096; i++) {
      pixels[offset + i] = (pixels[offset + i] + n) % 256
    }

    const image = nativeImage.createFromBitmap(Buffer.from(pixels), { width, height })
    const jpeg = image.toJPEG(QUALITY)
    const filePath = path.join(outDir, `photo_${String(n).padStart(5, '0')}.jpg`)
    fs.writeFileSync(filePath, jpeg)
    if (n < 5 || n === count - 1) {
      sizes.push(jpeg.length)
    }

    if ((n + 1) % 100 === 0) {
      console.log(`  ${n + 1}/${count} (${((Date.now() - start) / 1000).toFixed(0)}s)`)
    }
  }

  const avgMb = (sizes.reduce((a, b) => a + b, 0) / sizes.length / 1024 / 1024).toFixed(2)
  console.log(`Done in ${((Date.now() - start) / 1000).toFixed(0)}s. Sample avg size: ${avgMb}MB`)
}

async function generateFormatAlbum(count, outDir) {
  console.log(`Generating ${count} mixed-format images (${FORMAT_WIDTH}x${FORMAT_HEIGHT}) into ${outDir}`)
  const start = Date.now()
  const pixels = noisePixels(FORMAT_WIDTH, FORMAT_HEIGHT)
  const source = Buffer.from(pixels)

  const plan = [
    { ext: 'png', encode: (s) => s.png({ compressionLevel: 6 }).toBuffer() },
    { ext: 'webp', encode: (s) => s.webp({ quality: 90 }).toBuffer() },
    { ext: 'tiff', encode: (s) => s.tiff({ quality: 85 }).toBuffer() },
    { ext: 'gif', encode: (s) => s.gif().toBuffer() },
  ]

  const sizes = []
  for (let n = 0; n < count; n++) {
    const { ext, encode } = plan[n % plan.length]
    // Mutate a slice per file so files differ, same trick as the JPEG album.
    const frame = Buffer.from(source)
    const offset = (n * 4096) % (frame.length - 4096)
    for (let i = 0; i < 4096; i++) {
      frame[offset + i] = (frame[offset + i] + n) % 256
    }
    // The buffer is raw BGRA pixels (same layout nativeImage.createFromBitmap
    // takes in JPEG mode) — sharp needs the raw metadata or it rejects the
    // buffer as "unsupported image format".
    const encoded = await encode(sharp(frame, { raw: { width: FORMAT_WIDTH, height: FORMAT_HEIGHT, channels: 4 } }))
    const filePath = path.join(outDir, `format_${String(n).padStart(3, '0')}.${ext}`)
    fs.writeFileSync(filePath, encoded)
    sizes.push(encoded.length)
    if ((n + 1) % 4 === 0) {
      console.log(`  ${n + 1}/${count} (${((Date.now() - start) / 1000).toFixed(0)}s)`)
    }
  }

  const avgKb = (sizes.reduce((a, b) => a + b, 0) / sizes.length / 1024).toFixed(0)
  console.log(`Done in ${((Date.now() - start) / 1000).toFixed(0)}s. Sample avg size: ${avgKb}KB`)
}

async function main() {
  await app.whenReady()

  const args = process.argv.slice(2)
  if (args[0] === '--formats') {
    const count = Number(args[1]) || 12
    const outDir = args[2] || path.join(__dirname, '..', '..', 'bench-data', 'album-formats')
    fs.mkdirSync(outDir, { recursive: true })
    await generateFormatAlbum(count, outDir)
    app.exit(0)
    return
  }

  const count = Number(args[0]) || 1000
  const outDir = args[1] || path.join(__dirname, '..', '..', 'bench-data', 'album')
  const width = Number(args[2]) || WIDTH
  const height = Number(args[3]) || HEIGHT
  fs.mkdirSync(outDir, { recursive: true })
  await generateJpegAlbum(count, outDir, width, height)
  app.exit(0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
