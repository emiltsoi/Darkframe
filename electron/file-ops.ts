import { promises as fs } from 'node:fs'
import path from 'node:path'
import { isImageFile } from './file-types.js'

export type RenameResult =
  | { ok: true; newPath: string; newName: string }
  | { ok: false; message: string }

export type TrashResult =
  | { ok: true }
  | { ok: false; message: string }

const WINDOWS_INVALID_CHARS = /[<>:"|?*]/
const WINDOWS_RESERVED_NAME = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) <= 0x1f) {
      return true
    }
  }
  return false
}

// Case-only rename safety: on case-sensitive filesystems (Linux, case-sensitive
// APFS) photo.jpg and PHOTO.jpg are two distinct entries, so the target-exists
// check must run even when the names differ only in case. On case-insensitive
// platforms (win32, darwin) a case-only rename addresses the same entry — the
// dev+ino comparison confirms it, and an inconclusive comparison (stat failure,
// ino === 0) falls back to allowing the rename there, where it can never
// clobber a different file.
async function refersToSameFile(a: string, b: string): Promise<boolean> {
  const isCaseOnly = a.toLowerCase() === b.toLowerCase()
  try {
    const [srcStat, dstStat] = await Promise.all([fs.stat(a), fs.stat(b)])
    if (srcStat.ino === 0 || dstStat.ino === 0) {
      return isCaseOnly && (process.platform === 'win32' || process.platform === 'darwin')
    }
    return srcStat.dev === dstStat.dev && srcStat.ino === dstStat.ino
  } catch {
    return isCaseOnly && (process.platform === 'win32' || process.platform === 'darwin')
  }
}

export function validateFileName(rawName: string): string | null {
  if (rawName.trim().length === 0) {
    return 'File name cannot be empty.'
  }
  if (rawName === '.' || rawName === '..') {
    return 'Invalid file name.'
  }
  if (rawName.includes('/') || rawName.includes('\\')) {
    return 'File name cannot contain path separators.'
  }
  if (hasControlCharacters(rawName)) {
    return 'File name contains invalid control characters.'
  }
  if (WINDOWS_INVALID_CHARS.test(rawName)) {
    return 'File name contains invalid characters.'
  }
  if (/[.\s]$/.test(rawName)) {
    return 'File name cannot end with a dot or space.'
  }
  if (WINDOWS_RESERVED_NAME.test(rawName)) {
    return 'File name is reserved by the operating system.'
  }
  return null
}

export async function renameImageFile(filePath: string, nextName: string): Promise<RenameResult> {
  if (!isImageFile(filePath)) {
    return { ok: false, message: 'Only supported image files can be renamed.' }
  }

  const trimmed = nextName.trim()
  if (trimmed.length === 0) {
    return { ok: false, message: 'File name cannot be empty.' }
  }
  if (trimmed === '.' || trimmed === '..') {
    return { ok: false, message: 'Invalid file name.' }
  }

  const originalExt = path.extname(filePath)
  const finalName = path.extname(trimmed) ? trimmed : `${trimmed}${originalExt}`

  const validationError = validateFileName(finalName)
  if (validationError) {
    return { ok: false, message: validationError }
  }
  if (!isImageFile(finalName)) {
    return { ok: false, message: 'File name must keep a supported image extension.' }
  }

  const targetPath = path.join(path.dirname(filePath), finalName)
  if (targetPath === filePath) {
    return { ok: true, newPath: filePath, newName: finalName }
  }

  // Always check the target — including case-only renames, which silently
  // overwrote the other entry on case-sensitive filesystems.
  let targetExists = false
  try {
    await fs.access(targetPath)
    targetExists = true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code !== 'ENOENT') {
      return {
        ok: false,
        message: error instanceof Error ? error.message : 'Could not verify the target file name.',
      }
    }
  }

  if (targetExists && !(await refersToSameFile(filePath, targetPath))) {
    return { ok: false, message: 'A file with that name already exists.' }
  }

  try {
    await fs.rename(filePath, targetPath)
    return { ok: true, newPath: targetPath, newName: finalName }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'Could not rename the file.',
    }
  }
}

export async function trashImageFile(
  filePath: string,
  trashFn: (p: string) => Promise<void>,
): Promise<TrashResult> {
  if (!isImageFile(filePath)) {
    return { ok: false, message: 'Only supported image files can be moved to the trash.' }
  }
  try {
    await trashFn(filePath)
    return { ok: true }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'Could not move the file to the trash.',
    }
  }
}
