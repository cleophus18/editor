import assert from 'node:assert/strict'
import test from 'node:test'
import {
  sanitizeDuration,
  sanitizeSpeed,
  timelineDurationForSourceRange,
  sourceRangeForTimelineDuration,
  sourceConsumedAt,
  timelineDurationForSourceRangeRamped,
  sourceRangeOfClip,
  formatTimecode,
} from '../src/duration.ts'

test('duration helpers sanitize invalid media and speed values', () => {
  assert.equal(sanitizeDuration(-2, 5), 5)
  assert.equal(sanitizeDuration(Infinity, 5), 5)
  assert.equal(sanitizeDuration(4.25), 4.25)
  assert.equal(sanitizeSpeed(0, 1), 1)
  assert.equal(sanitizeSpeed(-2, 1), 1)
  assert.equal(sanitizeSpeed(2), 2)
})

test('constant speed keeps source and timeline durations in sync', () => {
  assert.equal(timelineDurationForSourceRange(10, 2), 5)
  assert.equal(sourceRangeForTimelineDuration(5, 2), 10)
  assert.equal(sourceConsumedAt(5, 2), 10)
})

test('speed ramps consume and reverse source ranges consistently', () => {
  const ramp = {
    enabled: true,
    points: [
      { time: 0, speed: 1 },
      { time: 2, speed: 2 },
    ],
  }
  assert.equal(sourceConsumedAt(1, 1, ramp), 1)
  assert.equal(sourceConsumedAt(3, 1, ramp), 4)
  const timelineDuration = timelineDurationForSourceRangeRamped(5, 1, ramp.points)
  assert.ok(Math.abs(sourceConsumedAt(timelineDuration, 1, ramp) - 5) < 0.001)
  assert.equal(sourceRangeOfClip({ inPoint: 0, duration: 3, speed: 1, speedRamp: ramp }), 4)
})

test('timecode formatting remains frame accurate', () => {
  assert.equal(formatTimecode(65.5, 30), '00:01:05:15')
  assert.equal(formatTimecode(65.5, 60), '00:01:05:30')
})
