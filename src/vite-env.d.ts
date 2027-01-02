/// <reference types="vite/client" />

import type { DirectoryLoadResult, TagIndex } from './types'
import type { ExifMetadata } from '../electron/types'
import type { RenameResult, TrashResult } from '../electron/file-ops'
import type { UpdateStatus } from '../electron/updater'

declare global {
  interface Window {
    pictureBrowserAPI?: {
      pickDirectory: (defaultPath?: string) => Promise<string | null>
      pickImageFile: (defaultPath?: string) => Promise<string | null>
      loadDirectory: (directoryPath: string) => Promise<DirectoryLoadResult>
      loadMetadata: (paths: string[]) => Promise<Array<{ path: string; size: number; modifiedTime: number; width: number | null; height: number | null; mimeType: string; isAnimated: boolean }>>
      loadDimensions: (paths: string[]) => Promise<Array<{ path: string; width: number | null; height: number | null }>>
      warmPreviews: (items: Array<{ path: string; mtime: number; size: number }>) => Promise<void>
      toggleFullscreen: () => Promise<boolean>
      isFullscreen: () => Promise<boolean>
      setTitleBarTheme?: (color: string, symbolColor: string) => Promise<void>
      getInitialFilePath: () => Promise<string | null>
      getVersion: () => Promise<string>
      getPathForFile: (file: File) => string
      readTagIndex: (directoryPath: string) => Promise<TagIndex | null>
      // Legacy batch-tagging channel: no runtime caller remains (the preload
      // no longer exposes it), kept optional for the App test mock.
      addTags?: (directoryPath: string, names: string[], tags: string[]) => Promise<boolean>
      updateTags?: (directoryPath: string, payload: { names: string[]; add?: string[]; remove?: string[]; favorite?: boolean }) => Promise<{ ok: true; index: TagIndex } | { ok: false; message: string }>
      readExif?: (filePath: string) => Promise<ExifMetadata | null>
      copyFilePath?: (filePath: string) => Promise<boolean>
      copyImageToClipboard?: (filePath: string) => Promise<boolean>
      revealInExplorer?: (filePath: string) => Promise<boolean>
      renameFile?: (filePath: string, nextName: string) => Promise<RenameResult>
      trashFile?: (filePath: string) => Promise<TrashResult>
      startFileDrag?: (filePath: string, identity?: { mtime?: number; size?: number }) => void
      setRecentFolders?: (folders: string[]) => Promise<void>
      onOpenRecentFolder?: (callback: (folderPath: string) => void) => () => void
      onFileOpenedFromAssociation: (callback: (filePath: string) => void) => () => void
      onDirectoryChanged: (callback: () => void) => () => void
      onMenuAction: (callback: (action: string) => void) => () => void
      // Update bridge (design doc Part 3.4) — optional so existing test
      // mocks and dev runs without the main-process updater stay green.
      checkForUpdates?: () => Promise<void>
      installUpdateNow?: () => Promise<void>
      openExternalUrl?: (url: string) => Promise<boolean>
      setAutoCheckUpdates?: (enabled: boolean) => Promise<void>
      onUpdateStatus?: (callback: (status: UpdateStatus) => void) => () => void
      onAutoCheckChanged?: (callback: (enabled: boolean) => void) => () => void
    }
  }
}

export {}
