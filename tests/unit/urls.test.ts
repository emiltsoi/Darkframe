import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  getImageFileUrl,
  getPreviewUrl,
  getThumbnailUrl,
  getDownloadOriginalUrl,
  isElectronRuntime,
} from '../../src/utils/urls'
import type { ImageItem } from '../../src/types'

const image: ImageItem = {
  path: 'C:\\photos\\summer\\beach day.jpg',
  name: 'beach day.jpg',
  size: 1024,
  modifiedTime: 1704067200000,
  width: 100,
  height: 50,
  resolution: 5000,
  mimeType: 'image/jpeg',
  isAnimated: false,
}

// Runtime signal helpers: Electron is signalled by the preload-injected
// window.pictureBrowserAPI; web mode by the bridge's data-runtime="web" stamp.
function setElectronRuntime(): void {
  document.documentElement.dataset.runtime = ''
  window.pictureBrowserAPI = {} as NonNullable<typeof window.pictureBrowserAPI>
}

function setWebRuntime(): void {
  document.documentElement.dataset.runtime = 'web'
  delete window.pictureBrowserAPI
}

beforeEach(() => {
  setElectronRuntime()
})

afterEach(() => {
  delete window.pictureBrowserAPI
  delete document.documentElement.dataset.runtime
})

describe('urls', () => {
  describe('getImageFileUrl', () => {
    it('builds a pbimg URL with an encoded path query param', () => {
      const url = getImageFileUrl(image.path)
      expect(url.startsWith('pbimg://local/?path=')).toBe(true)
      expect(decodeURIComponent(url.split('?path=')[1])).toBe(image.path)
    })

    it('encodes special characters', () => {
      const url = getImageFileUrl('C:\\a\\b&c?.png')
      expect(url).not.toContain('&c?')
      expect(decodeURIComponent(url.split('?path=')[1])).toBe('C:\\a\\b&c?.png')
    })
  })

  describe('getThumbnailUrl', () => {
    it('builds a pbthumb URL with path and content version, no dimensions', () => {
      const url = getThumbnailUrl(image)
      const parsed = new URL(url)
      expect(parsed.protocol).toBe('pbthumb:')
      expect(parsed.searchParams.get('path')).toBe(image.path)
      expect(parsed.searchParams.get('v')).toBe(String(image.modifiedTime))
      // Canonical-sized server-side: dimensions must not appear, so switching
      // thumbnail size in the UI never invalidates caches.
      expect(parsed.searchParams.get('w')).toBeNull()
      expect(parsed.searchParams.get('h')).toBeNull()
    })

    it('changes when the file content version changes', () => {
      expect(getThumbnailUrl({ ...image, modifiedTime: 1 })).not.toBe(getThumbnailUrl(image))
    })
  })

  describe('zero identity edge cases', () => {
    it('epoch-0 mtime still versions the original URL', () => {
      // Zip extraction and some network filesystems produce zeroed mtimes.
      // Zero is valid content identity — an unversioned URL would reopen the
      // stale-bytes risk for exactly those files.
      expect(getImageFileUrl('/a/1.jpg', 0, 100)).toContain('&v=0')
      expect(getImageFileUrl('/a/1.jpg', 0, 100)).toContain('&sz=100')
    })

    it('zero size still versions the preview URL', () => {
      expect(getPreviewUrl('/a/1.jpg', 100, 0)).toContain('&sz=0')
      expect(getPreviewUrl('/a/1.jpg', 0, 0)).toContain('&v=0')
    })

    it('undefined identity omits versioning', () => {
      expect(getImageFileUrl('/a/1.jpg')).not.toContain('&v=')
      expect(getImageFileUrl('/a/1.jpg')).not.toContain('&sz=')
    })
  })

  // --- Web mode (design doc §4.1): same content identity, /media/* routes ----

  describe('web mode', () => {
    beforeEach(() => {
      setWebRuntime()
    })

    it('detects the web runtime', () => {
      expect(isElectronRuntime()).toBe(false)
    })

    it('emits /media/original for the original image', () => {
      const url = getImageFileUrl(image.path, image.modifiedTime, image.size)
      expect(url.startsWith('/media/original?path=')).toBe(true)
      expect(url).toContain(`&v=${image.modifiedTime}`)
      expect(url).toContain(`&sz=${image.size}`)
      expect(decodeURIComponent(url.split('?path=')[1].split('&')[0])).toBe(image.path)
    })

    it('emits /media/thumb for thumbnails with content version, no dimensions', () => {
      const url = getThumbnailUrl(image)
      expect(url.startsWith('/media/thumb?path=')).toBe(true)
      expect(url).toContain(`&v=${image.modifiedTime}`)
      expect(url).toContain(`&sz=${image.size}`)
      expect(url).not.toContain('&w=')
      expect(url).not.toContain('&h=')
    })

    it('emits /media/preview for previews', () => {
      const url = getPreviewUrl(image.path, image.modifiedTime, image.size)
      expect(url.startsWith('/media/preview?path=')).toBe(true)
      expect(url).toContain(`&v=${image.modifiedTime}`)
      expect(url).toContain(`&sz=${image.size}`)
    })

    it('omits versioning when identity is undefined', () => {
      expect(getImageFileUrl('/a/1.jpg')).not.toContain('&v=')
      expect(getPreviewUrl('/a/1.jpg')).not.toContain('&sz=')
    })

    it('builds the download-original URL with download=1', () => {
      const url = getDownloadOriginalUrl('/2026/kyoto/DSC_0001.jpg')
      expect(url).toBe('/media/original?path=' + encodeURIComponent('/2026/kyoto/DSC_0001.jpg') + '&download=1')
    })
  })

  // --- Electron mode keeps the custom protocols -----------------------------

  describe('electron mode', () => {
    it('detects the electron runtime', () => {
      expect(isElectronRuntime()).toBe(true)
    })

    it('emits pb* custom protocols', () => {
      expect(getImageFileUrl('/a/1.jpg').startsWith('pbimg://local/?path=')).toBe(true)
      expect(getThumbnailUrl(image).startsWith('pbthumb://local/?path=')).toBe(true)
      expect(getPreviewUrl('/a/1.jpg').startsWith('pbprev://local/?path=')).toBe(true)
    })
  })
})