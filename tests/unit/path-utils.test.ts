import { describe, it, expect } from 'vitest'
import { getParentDirectory, getFolderName } from '../../src/utils/path'

// These tests import the real module. (They previously copied the
// implementation into the test file — with an extra guard the real module
// lacked — so they verified a fiction while the real drive-root bug shipped.)
describe('getParentDirectory', () => {
  it('returns parent for Unix file path', () => {
    expect(getParentDirectory('/home/user/photos/image.jpg')).toBe('/home/user/photos')
  })

  it('returns parent for deep Unix path', () => {
    expect(getParentDirectory('/a/b/c/d/file.png')).toBe('/a/b/c/d')
  })

  it('returns the root for a root-level file on Unix', () => {
    expect(getParentDirectory('/image.jpg')).toBe('/')
  })

  it('returns parent for Windows file path', () => {
    expect(getParentDirectory('C:\\Users\\John\\Pictures\\photo.png')).toBe('C:\\Users\\John\\Pictures')
  })

  it('returns parent for deep Windows path', () => {
    expect(getParentDirectory('C:\\Users\\John\\Documents\\Photos\\image.jpg')).toBe('C:\\Users\\John\\Documents\\Photos')
  })

  it('returns the drive root for a drive-root file — with the trailing slash', () => {
    // 'C:' without the slash resolves drive-RELATIVE on Windows, not to the
    // root — dropping or opening a file at a drive root used to open the
    // wrong folder entirely.
    expect(getParentDirectory('C:\\image.jpg')).toBe('C:\\')
    expect(getParentDirectory('D:\\photo.png')).toBe('D:\\')
  })

  it('returns parent for UNC paths', () => {
    expect(getParentDirectory('\\\\server\\share\\photos\\img.jpg')).toBe('\\\\server\\share\\photos')
  })

  it('returns the original path when there is no separator', () => {
    expect(getParentDirectory('image.jpg')).toBe('image.jpg')
  })
})

// getFolderName was a byte-identical private copy in Toolbar.tsx and
// Viewer.tsx; both now import the shared implementation below.
describe('getFolderName', () => {
  it('returns the last segment of a Windows path', () => {
    expect(getFolderName('C:\\Users\\John\\Pictures')).toBe('Pictures')
  })

  it('returns the last segment of a Unix path', () => {
    expect(getFolderName('/home/user/photos')).toBe('photos')
  })

  it('strips trailing separators before taking the last segment', () => {
    expect(getFolderName('/a/b/c/')).toBe('c')
    expect(getFolderName('C:\\Users\\John\\')).toBe('John')
  })

  it('returns a bare filename unchanged', () => {
    expect(getFolderName('photo.jpg')).toBe('photo.jpg')
  })

  it('returns the drive label for a drive-root path', () => {
    // 'C:\' trims to 'C:', which carries no separator — the drive label is
    // the whole name.
    expect(getFolderName('C:\\')).toBe('C:')
  })

  it('returns an all-separators path unchanged', () => {
    expect(getFolderName('/')).toBe('/')
    expect(getFolderName('\\\\')).toBe('\\\\')
  })

  it('returns the deepest folder for a UNC path', () => {
    expect(getFolderName('\\\\server\\share\\photos')).toBe('photos')
  })
})
