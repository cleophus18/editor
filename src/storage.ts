import type { EditorProject, MediaAsset } from './types'

const DB_NAME = 'frameforge-local'
const STORE_NAME = 'projects'
export const DB_VERSION = 2
export const PROJECT_DB_NAME = DB_NAME
export const PROJECT_STORE_NAME = STORE_NAME

export type ProjectStorageErrorCode =
  | 'indexeddb-unavailable'
  | 'blocked'
  | 'quota'
  | 'transaction'
  | 'corrupt'
  | 'unknown'

export class ProjectStorageError extends Error {
  readonly code: ProjectStorageErrorCode
  readonly cause?: unknown

  constructor(
    message: string,
    code: ProjectStorageErrorCode,
    cause?: unknown,
  ) {
    super(message)
    this.name = 'ProjectStorageError'
    this.code = code
    this.cause = cause
  }
}

export const getStorageErrorMessage = (error: unknown): string => {
  if (error instanceof ProjectStorageError) return error.message
  if (error instanceof DOMException) {
    if (error.name === 'QuotaExceededError') return 'Browser storage is full. Export a project backup before freeing storage.'
  }
  return 'Could not access local project storage.'
}

export const normalizeStoredProject = (value: unknown): EditorProject | null => {
  if (!value || typeof value !== 'object') return null
  const candidate = value as Partial<EditorProject>
  if (typeof candidate.id !== 'string' || !candidate.id ||
      typeof candidate.name !== 'string' ||
      !Array.isArray(candidate.clips) ||
      !Array.isArray(candidate.media)) return null
  const now = Date.now()
  return {
    ...candidate,
    id: candidate.id,
    name: candidate.name,
    createdAt: typeof candidate.createdAt === 'number' ? candidate.createdAt : now,
    updatedAt: typeof candidate.updatedAt === 'number' ? candidate.updatedAt : now,
    width: typeof candidate.width === 'number' ? candidate.width : 1920,
    height: typeof candidate.height === 'number' ? candidate.height : 1080,
    fps: typeof candidate.fps === 'number' ? candidate.fps : 30,
    clips: candidate.clips,
    media: candidate.media,
    stickers: Array.isArray(candidate.stickers) ? candidate.stickers : [],
    fonts: Array.isArray(candidate.fonts) ? candidate.fonts : [],
    settings: {
      ...(candidate.settings ?? {}),
      brightness: candidate.settings?.brightness ?? 100,
      contrast: candidate.settings?.contrast ?? 100,
      saturation: candidate.settings?.saturation ?? 100,
      blur: candidate.settings?.blur ?? 0,
      aspectRatio: candidate.settings?.aspectRatio ?? '16:9',
      filterPreset: candidate.settings?.filterPreset ?? 'none',
      filterIntensity: candidate.settings?.filterIntensity ?? 100,
    },
    markers: candidate.markers ?? [],
    hiddenTracks: candidate.hiddenTracks ?? [],
    mutedTracks: candidate.mutedTracks ?? [],
    tracks: candidate.tracks ?? [],
    customFilterPresets: candidate.customFilterPresets ?? [],
    effectPacks: candidate.effectPacks ?? [],
  } as EditorProject
}

export const projectRevision = (project: EditorProject): number =>
  typeof project.storageRevision === 'number'
    ? project.storageRevision
    : typeof project.updatedAt === 'number'
      ? project.updatedAt
      : 0

export const createOperationQueue = () => {
  let tail: Promise<unknown> = Promise.resolve()
  return <T>(operation: () => Promise<T>): Promise<T> => {
    const result = tail.then(operation, operation)
    tail = result.then(() => undefined, () => undefined)
    return result
  }
}

const enqueue = createOperationQueue()
let databasePromise: Promise<IDBDatabase> | null = null
let latestRevisionByProject = new Map<string, number>()

export interface LoadedProjectsResult {
  projects: EditorProject[]
  totalRecordCount: number
  invalidRecordCount: number
}

export const restoreProjectMediaUrls = (
  project: EditorProject,
  createObjectUrl: (blob: Blob) => string,
): EditorProject => {
  const urlsByBlob = new Map<Blob, string>()
  const restoreAsset = <T extends MediaAsset>(asset: T): T => {
    if (!(asset.blob instanceof Blob)) return { ...asset, url: undefined }
    let url = urlsByBlob.get(asset.blob)
    if (!url) {
      url = createObjectUrl(asset.blob)
      urlsByBlob.set(asset.blob, url)
    }
    return { ...asset, url }
  }
  return {
    ...project,
    media: project.media.map((asset) => restoreAsset(asset)),
    stickers: (project.stickers ?? []).map((asset) => restoreAsset(asset)),
  }
}

const storageError = (error: unknown): ProjectStorageError => {
  if (error instanceof ProjectStorageError) return error
  if (error instanceof DOMException && error.name === 'QuotaExceededError') {
    return new ProjectStorageError(
      'Browser storage is full. Export a project backup before freeing storage.',
      'quota',
      error,
    )
  }
  if (error instanceof DOMException) {
    return new ProjectStorageError(`Project storage failed: ${error.message}`, 'transaction', error)
  }
  return new ProjectStorageError('Could not access local project storage.', 'unknown', error)
}

export const openDatabase = (): Promise<IDBDatabase> => {
  if (databasePromise) return databasePromise
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new ProjectStorageError(
      'IndexedDB is unavailable. Enable browser storage or export a project backup.',
      'indexeddb-unavailable',
    ))
  }

  let settled = false
  databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)

    request.onupgradeneeded = () => {
      const db = request.result
      let store: IDBObjectStore
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        store = db.createObjectStore(STORE_NAME, { keyPath: 'id' })
      } else {
        const transaction = request.transaction
        if (!transaction) {
          reject(new ProjectStorageError('Could not migrate project storage safely.', 'transaction'))
          return
        }
        store = transaction.objectStore(STORE_NAME)
      }
      if (!Array.from(store.indexNames).includes('updatedAt')) {
        store.createIndex('updatedAt', 'updatedAt')
      }
      if (!Array.from(store.indexNames).includes('name')) {
        store.createIndex('name', 'name')
      }
    }

    request.onsuccess = () => {
      const db = request.result
      if (settled) {
        db.onversionchange = null
        db.close()
        return
      }
      settled = true
      db.onversionchange = () => {
        db.close()
        databasePromise = null
      }
      db.onclose = () => {
        if (databasePromise) databasePromise = null
      }
      resolve(db)
    }
    request.onerror = () => {
      if (settled) return
      settled = true
      reject(storageError(request.error))
    }
    request.onblocked = () => {
      if (settled) return
      settled = true
      reject(new ProjectStorageError(
        'Project storage upgrade is blocked by another open Frameforge tab. Close it and try again.',
        'blocked',
      ))
    }
  }).catch((error) => {
    databasePromise = null
    throw blockedStorageError(error)
  })
  return databasePromise
}

const blockedStorageError = (error: unknown): ProjectStorageError =>
  error instanceof ProjectStorageError ? error : storageError(error)

const withStore = async <T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> => {
  const db = await openDatabase()
  return new Promise<T>((resolve, reject) => {
    let transaction: IDBTransaction
    let request: IDBRequest<T>
    try {
      transaction = db.transaction(STORE_NAME, mode)
      request = action(transaction.objectStore(STORE_NAME))
    } catch (error) {
      reject(storageError(error))
      return
    }

    let requestResult: T
    let requestSucceeded = false
    request.onsuccess = () => {
      requestResult = request.result
      requestSucceeded = true
    }
    request.onerror = () => {
      // The transaction abort handler reports the final, more useful error.
    }
    transaction.oncomplete = () => {
      if (requestSucceeded) resolve(requestResult)
      else reject(new ProjectStorageError('Project storage completed without a result.', 'transaction'))
    }
    transaction.onabort = () => reject(storageError(transaction.error ?? request.error))
    transaction.onerror = () => {
      // onabort/oncomplete determines the final transaction outcome.
    }
  })
}

export const saveProject = (project: EditorProject): Promise<IDBValidKey | undefined> => {
  const revision = projectRevision(project)
  latestRevisionByProject.set(project.id, Math.max(latestRevisionByProject.get(project.id) ?? 0, revision))
  return enqueue(async () => {
    const latest = latestRevisionByProject.get(project.id) ?? revision
    if (revision < latest) return undefined
    const saved = { ...project, updatedAt: Math.max(Date.now(), project.updatedAt ?? 0), storageRevision: latest }
    return withStore('readwrite', (store) => store.put(saved))
  })
}

export const loadProjects = (): Promise<EditorProject[]> =>
  enqueue(async () => {
    const records = await withStore<EditorProject[]>('readonly', (store) => store.getAll())
    const valid: EditorProject[] = []
    for (const record of records) {
      const normalized = normalizeStoredProject(record)
      if (normalized) valid.push(normalized)
    }
    return valid
  })

export const loadProjectsWithRecovery = (): Promise<LoadedProjectsResult> =>
  enqueue(async () => {
    const records = await withStore<EditorProject[]>('readonly', (store) => store.getAll())
    const projects: EditorProject[] = []
    for (const record of records) {
      const normalized = normalizeStoredProject(record)
      if (normalized) projects.push(normalized)
    }
    return {
      projects,
      totalRecordCount: records.length,
      invalidRecordCount: records.length - projects.length,
    }
  })

export const deleteProject = (id: string): Promise<IDBValidKey | undefined> =>
  enqueue(() => withStore('readwrite', (store) => store.delete(id)))

export const closeProjectDatabase = () =>
  enqueue(async () => {
    if (!databasePromise) return
    const db = await databasePromise
    db.close()
    databasePromise = null
  })

export const resetProjectStorageForTests = async () => {
  await closeProjectDatabase()
  latestRevisionByProject = new Map<string, number>()
}
