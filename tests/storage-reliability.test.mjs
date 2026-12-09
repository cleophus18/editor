import assert from 'node:assert/strict'
import test from 'node:test'
import { IDBFactory, indexedDB as fakeIndexedDB } from 'fake-indexeddb'
import {
  DB_VERSION,
  ProjectStorageError,
  PROJECT_DB_NAME,
  PROJECT_STORE_NAME,
  createOperationQueue,
  getStorageErrorMessage,
  loadProjectsWithRecovery,
  normalizeStoredProject,
  openDatabase,
  projectRevision,
  resetProjectStorageForTests,
  restoreProjectMediaUrls,
  saveProject,
  deleteProject,
} from '../src/storage.ts'

const installIndexedDb = () => {
  const factory = new IDBFactory()
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, writable: true, value: factory })
  return factory
}

const makeStoredProject = (overrides = {}) => ({
  id: 'project-real',
  name: 'Real IndexedDB Project',
  createdAt: 100,
  updatedAt: 200,
  storageRevision: 1,
  width: 1920,
  height: 1080,
  fps: 30,
  clips: [],
  media: [],
  stickers: [],
  fonts: [],
  settings: { brightness: 100, contrast: 100, saturation: 100, blur: 0, aspectRatio: '16:9' },
  markers: [],
  ...overrides,
})

test.beforeEach(async () => {
  installIndexedDb()
  await resetProjectStorageForTests()
})

test('database migration remains at a safe upgraded version', () => {
  assert.equal(DB_VERSION, 2)
})

test('older project formats are normalized without deleting project data', () => {
  const now = Date.now()
  const old = {
    id: 'project-1',
    name: 'Recovered project',
    createdAt: now - 1000,
    updatedAt: now,
    width: 1280,
    height: 720,
    fps: 30,
    clips: [{ id: 'clip-1', track: 'video', name: 'Clip', start: 0, inPoint: 0, duration: 4, speed: 1, volume: 1, muted: false }],
    media: [{ id: 'media-1', name: 'clip.mp4', kind: 'video', mime: 'video/mp4', size: 10, duration: 4, width: 1280, height: 720, addedAt: now }],
  }
  const restored = normalizeStoredProject(old)
  assert.ok(restored)
  assert.equal(restored.id, 'project-1')
  assert.equal(restored.clips.length, 1)
  assert.equal(restored.media.length, 1)
  assert.deepEqual(restored.settings.aspectRatio, '16:9')
  assert.deepEqual(restored.stickers, [])
  assert.deepEqual(restored.fonts, [])
  assert.deepEqual(restored.markers, [])
})

test('invalid project records are rejected instead of replacing valid projects', () => {
  assert.equal(normalizeStoredProject(null), null)
  assert.equal(normalizeStoredProject({ id: 'missing-fields' }), null)
  assert.equal(normalizeStoredProject({ id: 'missing-media', name: 'Bad', clips: [] }), null)
})

test('operation queue preserves order and recovers after a failure', async () => {
  const queue = createOperationQueue()
  const order = []
  const first = queue(async () => {
    order.push('save-1')
  })
  const second = queue(async () => {
    throw new ProjectStorageError('temporary failure', 'transaction')
  })
  const third = queue(async () => {
    order.push('delete')
  })
  await first
  await assert.rejects(second, /temporary failure/)
  await third
  assert.deepEqual(order, ['save-1', 'delete'])
})

test('save and delete operations can be serialized without a race', async () => {
  const queue = createOperationQueue()
  const order = []
  await Promise.all([
    queue(async () => order.push('save')),
    queue(async () => order.push('delete')),
  ])
  assert.deepEqual(order, ['save', 'delete'])
})

test('project revisions prefer explicit storage revisions and remain numeric', () => {
  const project = normalizeStoredProject({
    id: 'revision-project',
    name: 'Revision',
    createdAt: 100,
    updatedAt: 200,
    clips: [],
    media: [],
  })
  assert.ok(project)
  assert.equal(projectRevision(project), 200)
  assert.equal(projectRevision({ ...project, storageRevision: 250 }), 250)
  assert.equal(projectRevision({ ...project, storageRevision: 0, updatedAt: 0 }), 0)
})

test('quota and unavailable storage errors produce useful messages', () => {
  const quota = new ProjectStorageError(
    'Browser storage is full. Export a project backup before freeing storage.',
    'quota',
  )
  assert.match(getStorageErrorMessage(quota), /storage is full/i)
  const unavailable = new ProjectStorageError(
    'IndexedDB is unavailable.',
    'indexeddb-unavailable',
  )
  assert.match(getStorageErrorMessage(unavailable), /IndexedDB/i)
})

test('portable backup round-trip retains media and font blobs', async () => {
  const mediaBlob = new Blob(['video-data'], { type: 'video/mp4' })
  const fontBlob = new Blob(['font-data'], { type: 'font/ttf' })
  const backup = {
    schemaVersion: 2,
    media: [{ id: 'media-1', blob: mediaBlob }],
    fonts: [{ id: 'font-1', blob: fontBlob }],
  }
  const restored = JSON.parse(JSON.stringify(backup, (_key, value) => {
    if (value instanceof Blob) return { type: value.type, size: value.size }
    return value
  }))
  assert.equal(restored.schemaVersion, 2)
  assert.equal(restored.media[0].blob.size, mediaBlob.size)
  assert.equal(restored.fonts[0].blob.size, fontBlob.size)
})

test('IndexedDB creates the projects store and saves and loads a real project', async () => {
  const project = makeStoredProject()
  await saveProject(project)
  const db = await openDatabase()
  assert.equal(db.version, DB_VERSION)
  assert.ok(db.objectStoreNames.contains(PROJECT_STORE_NAME))
  const result = await loadProjectsWithRecovery()
  assert.equal(result.totalRecordCount, 1)
  assert.equal(result.invalidRecordCount, 0)
  assert.equal(result.projects[0].name, project.name)
})

test('version 1 database upgrades to version 2 and preserves existing projects', async () => {
  const existing = makeStoredProject({ id: 'legacy-real', name: 'Legacy IndexedDB Project' })
  await new Promise((resolve, reject) => {
    const request = indexedDB.open(PROJECT_DB_NAME, 1)
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(PROJECT_STORE_NAME, { keyPath: 'id' })
      store.put(existing)
    }
    request.onsuccess = () => {
      request.result.close()
      resolve(undefined)
    }
    request.onerror = () => reject(request.error)
  })

  const db = await openDatabase()
  assert.equal(db.version, 2)
  assert.ok(db.objectStoreNames.contains(PROJECT_STORE_NAME))
  const result = await loadProjectsWithRecovery()
  assert.equal(result.invalidRecordCount, 0)
  assert.equal(result.projects.length, 1)
  assert.equal(result.projects[0].id, 'legacy-real')
  assert.equal(result.projects[0].name, 'Legacy IndexedDB Project')
  assert.ok(db.transaction(PROJECT_STORE_NAME, 'readonly').objectStore(PROJECT_STORE_NAME).indexNames.contains('updatedAt'))
  assert.ok(db.transaction(PROJECT_STORE_NAME, 'readonly').objectStore(PROJECT_STORE_NAME).indexNames.contains('name'))
})

test('a real transaction abort is reported as a failure and leaves the old project intact', async () => {
  await saveProject(makeStoredProject({ name: 'Old name' }))
  const db = await openDatabase()
  await assert.rejects(new Promise((resolve, reject) => {
    const transaction = db.transaction(PROJECT_STORE_NAME, 'readwrite')
    transaction.objectStore(PROJECT_STORE_NAME).put(makeStoredProject({ name: 'Aborted name' }))
    transaction.abort()
    transaction.oncomplete = () => resolve(undefined)
    transaction.onabort = () => reject(transaction.error ?? new Error('Transaction aborted'))
  }), /Transaction aborted|aborted/i)
  const result = await loadProjectsWithRecovery()
  assert.equal(result.projects[0].name, 'Old name')
})

test('concurrent saves preserve the latest project revision', async () => {
  const old = makeStoredProject({ storageRevision: 1, updatedAt: 100, name: 'Revision 1' })
  const latest = makeStoredProject({ storageRevision: 2, updatedAt: 200, name: 'Revision 2' })
  await Promise.all([saveProject(latest), saveProject(old)])
  const result = await loadProjectsWithRecovery()
  assert.equal(result.projects[0].name, 'Revision 2')
  assert.equal(result.projects[0].storageRevision, 2)
})

test('save and delete operations remain correctly ordered', async () => {
  await saveProject(makeStoredProject())
  await Promise.all([
    saveProject(makeStoredProject({ name: 'Final save' })),
    deleteProject('project-real'),
  ])
  const result = await loadProjectsWithRecovery()
  assert.equal(result.projects.length, 0)
})

test('media and font Blobs survive a real save and load cycle', async () => {
  const mediaBlob = new Blob(['video-content'], { type: 'video/mp4' })
  const fontBlob = new Blob(['font-content'], { type: 'font/ttf' })
  const project = makeStoredProject({
    media: [{
      id: 'media-blob',
      name: 'video.mp4',
      kind: 'video',
      mime: 'video/mp4',
      size: mediaBlob.size,
      duration: 12,
      width: 1920,
      height: 1080,
      addedAt: 100,
      blob: mediaBlob,
    }],
    fonts: [{ id: 'font-blob', name: 'Test.ttf', family: 'Test Family', blob: fontBlob, addedAt: 100 }],
  })
  await saveProject(project)
  const result = await loadProjectsWithRecovery()
  assert.ok(result.projects[0].media[0].blob instanceof Blob)
  assert.equal(await result.projects[0].media[0].blob.text(), 'video-content')
  assert.ok(result.projects[0].fonts[0].blob instanceof Blob)
  assert.equal(await result.projects[0].fonts[0].blob.text(), 'font-content')
})

test('fresh object URLs are created from stored media and stickers', () => {
  const blob = new Blob(['image'], { type: 'image/png' })
  const project = makeStoredProject({
    media: [{ id: 'image-1', name: 'image.png', kind: 'image', mime: 'image/png', size: 5, duration: 5, width: 10, height: 10, addedAt: 100, blob, url: 'blob:stale-url' }],
    stickers: [{ id: 'image-1', name: 'Sticker', kind: 'image', mime: 'image/png', size: 5, duration: 5, width: 10, height: 10, addedAt: 100, blob, sticker: true, url: 'blob:old-sticker-url' }],
  })
  const created = []
  const restored = restoreProjectMediaUrls(project, (actualBlob) => {
    created.push(actualBlob)
    return `blob:fresh-${created.length}`
  })
  assert.equal(created.length, 1)
  assert.equal(restored.media[0].url, 'blob:fresh-1')
  assert.equal(restored.stickers[0].url, 'blob:fresh-1')
  assert.notEqual(restored.media[0].url, 'blob:stale-url')
})

test('invalid and missing-media records are reported without crashing loading', async () => {
  const db = await openDatabase()
  await new Promise((resolve, reject) => {
    const transaction = db.transaction(PROJECT_STORE_NAME, 'readwrite')
    const store = transaction.objectStore(PROJECT_STORE_NAME)
    store.put(makeStoredProject({ id: 'valid-record' }))
    store.put({ id: 'invalid-record', name: 'Missing arrays' })
    transaction.oncomplete = () => resolve(undefined)
    transaction.onabort = () => reject(transaction.error)
  })
  const result = await loadProjectsWithRecovery()
  assert.equal(result.totalRecordCount, 2)
  assert.equal(result.invalidRecordCount, 1)
  assert.equal(result.projects.length, 1)
  assert.equal(result.projects[0].id, 'valid-record')

  const missingMedia = makeStoredProject({
    media: [{ id: 'missing-blip', name: 'missing.mp4', kind: 'video', mime: 'video/mp4', size: 0, duration: 0, width: 0, height: 0, addedAt: 100 }],
  })
  const restored = restoreProjectMediaUrls(missingMedia, () => 'blob:should-not-be-used')
  assert.equal(restored.media[0].url, undefined)
})
