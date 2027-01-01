#!/usr/bin/env node
// Packs build/icon.png — the 512x512 Concept C "darkroom slide frame" master
// artwork — into a multi-resolution build/icon.ico (16, 24, 32, 48, 64, 128,
// 256px PNG-in-ICO frames, valid since Vista).
//
// The master PNG is the single source of truth: this script only ever reads
// it, never rewrites it, so re-running the packer can never destroy the
// artwork. Small sizes (<= 48px) get a mild sharpen (sigma 0.6) to keep the
// frame edges and the warm aperture highlight crisp after downscaling.
const fs = require('node:fs')
const path = require('node:path')
const sharp = require('sharp')

const SIZES = [16, 24, 32, 48, 64, 128, 256]
const SHARPEN_AT_OR_BELOW = 48

async function main() {
  const buildDir = path.join(__dirname, '..', 'build')
  const masterPath = path.join(buildDir, 'icon.png')
  const icoPath = path.join(buildDir, 'icon.ico')

  const meta = await sharp(masterPath).metadata()
  if (meta.width !== 512 || meta.height !== 512) {
    throw new Error(`build/icon.png must be the 512x512 master, got ${meta.width}x${meta.height}`)
  }

  // One PNG frame per size; ICO stores each frame as a full PNG image.
  const frames = []
  for (const size of SIZES) {
    let pipeline = sharp(masterPath).resize(size, size)
    if (size <= SHARPEN_AT_OR_BELOW) {
      pipeline = pipeline.sharpen({ sigma: 0.6 })
    }
    const buffer = await pipeline.png({ compressionLevel: 9 }).toBuffer()
    frames.push({ size, buffer })
  }

  // ICO container: 6-byte header, N 16-byte directory entries, then payloads.
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // type: icon
  header.writeUInt16LE(frames.length, 4)

  const entryOffset = 6 + frames.length * 16
  const entries = []
  const payloads = []
  let offset = entryOffset
  for (const frame of frames) {
    const entry = Buffer.alloc(16)
    entry[0] = frame.size >= 256 ? 0 : frame.size // width (0 encodes 256)
    entry[1] = frame.size >= 256 ? 0 : frame.size // height
    entry[2] = 0 // palette
    entry[3] = 0 // reserved
    entry.writeUInt16LE(1, 4) // planes
    entry.writeUInt16LE(32, 6) // bits per pixel
    entry.writeUInt32LE(frame.buffer.length, 8)
    entry.writeUInt32LE(offset, 12)
    entries.push(entry)
    payloads.push(frame.buffer)
    offset += frame.buffer.length
  }

  fs.writeFileSync(icoPath, Buffer.concat([header, ...entries, ...payloads]))
  console.log(
    `icon.ico packed: ${frames.map((f) => `${f.size}px=${f.buffer.length}B`).join(', ')} ` +
      `(${fs.statSync(icoPath).size} bytes total)`,
  )
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})