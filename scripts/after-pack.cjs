'use strict'

const { promises: fs } = require('node:fs')
const path = require('node:path')

// Locale pruning: the app has no i18n — the native menu is built in English —
// so only en-US.pak is needed. Every other locale pak (~41 MB unpacked today)
// is deleted after the app directory is assembled. Runs per target; targets
// without a locales/ directory directly under appOutDir (macOS/.app bundles,
// Linux) are left untouched.
module.exports = async function afterPack(context) {
  const localesDir = path.join(context.appOutDir, 'locales')
  let entries
  try {
    entries = await fs.readdir(localesDir)
  } catch {
    return
  }
  await Promise.all(
    entries
      .filter((name) => name.endsWith('.pak') && name !== 'en-US.pak')
      .map((name) => fs.unlink(path.join(localesDir, name)).catch(() => {})),
  )
}
