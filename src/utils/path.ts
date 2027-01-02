export function getParentDirectory(filePath: string) {
  const normalizedPath = filePath.replace(/\\/g, '/')
  if (normalizedPath.startsWith('//')) {
    // UNC: \\server\share\photos -> \\server\share. The share root itself has
    // no parent worth navigating to, so it is returned unchanged.
    const parts = normalizedPath.split('/').filter(Boolean)
    if (parts.length <= 2) {
      return filePath
    }
    const parent = `//${parts.slice(0, -1).join('/')}`
    return filePath.includes('\\') ? parent.replace(/\//g, '\\') : parent
  }
  const lastSlashIndex = normalizedPath.lastIndexOf('/')

  if (lastSlashIndex < 0) {
    // No separator at all — a bare filename; nothing knowable about its parent.
    return filePath
  }

  if (lastSlashIndex === 0) {
    // A file at the filesystem root — the root itself is the parent.
    return filePath.includes('\\') ? '\\' : '/'
  }

  const parent = normalizedPath.slice(0, lastSlashIndex)
  // Drive letters are the trap: 'C:' without a trailing slash is not the
  // drive root — Windows resolves it drive-RELATIVE, to whatever the current
  // directory on that drive happens to be. The root needs the slash.
  const rooted = /^[A-Za-z]:$/.test(parent) ? `${parent}/` : parent
  return filePath.includes('\\') ? rooted.replace(/\//g, '\\') : rooted
}

/**
 * Last path segment of a directory path — the folder chip name shown in the
 * recent-folders popover and the empty-state shortcuts. Trailing separators
 * are stripped first; a bare filename (or an all-separators path such as
 * '/' or '\\\\') is returned unchanged. Shared by Toolbar and Viewer, which
 * used to carry identical private copies.
 */
export function getFolderName(dirPath: string): string {
  const trimmed = dirPath.replace(/[\\/]+$/, '')
  if (!trimmed) return dirPath
  const normalized = trimmed.replace(/\\/g, '/')
  const lastSlash = normalized.lastIndexOf('/')
  return lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized
}
