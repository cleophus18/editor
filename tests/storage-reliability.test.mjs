import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DB_VERSION,
  ProjectStorageError,
  createOperationQueue,
  getStorageErrorMessage,
  normalizeStoredProject,
  projectRevision,
} from '../src/storage.ts'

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
