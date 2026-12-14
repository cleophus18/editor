import { sourceConsumedAt } from './duration.ts'

export interface PlaybackAnchor {
  time: number
  now: number
}

export interface PlaybackTick {
  time: number
  anchor: PlaybackAnchor
  ended: boolean
}

export const clampPlaybackTime = (time: number, duration: number): number => {
  const end = Number.isFinite(duration) ? Math.max(0, duration) : 0
  return Number.isFinite(time) ? Math.max(0, Math.min(end, time)) : 0
}

export const createPlaybackAnchor = (time: number, now: number, duration: number): PlaybackAnchor => ({
  time: clampPlaybackTime(time, duration),
  now: Number.isFinite(now) ? now : 0,
})

export const advancePlaybackClock = (
  anchor: PlaybackAnchor,
  now: number,
  duration: number,
  loop: boolean,
): PlaybackTick => {
  const end = Number.isFinite(duration) ? Math.max(0, duration) : 0
  const elapsed = Math.max(0, (now - anchor.now) / 1000)
  const rawTime = Math.max(0, anchor.time) + elapsed
  if (end === 0) return { time: 0, anchor: { time: 0, now }, ended: true }
  if (loop && rawTime >= end) {
    const time = rawTime % end
    return { time, anchor: { time, now }, ended: false }
  }
  const time = Math.min(end, rawTime)
  return { time, anchor, ended: rawTime >= end }
}

export const frameStepTime = (time: number, direction: -1 | 1, fps: number, duration: number): number => {
  const frameRate = Number.isFinite(fps) && fps > 0 ? fps : 30
  return clampPlaybackTime(time + direction / frameRate, duration)
}

export const activeClipsAtTime = <T extends { start: number; duration: number }>(
  clips: readonly T[],
  time: number,
): T[] => clips.filter((clip) => Number.isFinite(clip.start)
  && Number.isFinite(clip.duration)
  && time >= clip.start
  && time < clip.start + clip.duration)

export interface ClipPlaybackTiming {
  start: number
  inPoint: number
  speed: number
  speedRamp?: { enabled?: boolean; points?: { time: number; speed: number }[] } | null
}

export const sourceTimeAtTimelinePosition = (clip: ClipPlaybackTiming, timelineTime: number): number => {
  const clipTime = Math.max(0, timelineTime - clip.start)
  return Math.max(0, clip.inPoint + sourceConsumedAt(clipTime, clip.speed, clip.speedRamp))
}

export const getMediaSeekTarget = (
  currentTime: number,
  targetTime: number,
  tolerance: number,
): number | null => {
  if (!Number.isFinite(targetTime)) return null
  if (!Number.isFinite(currentTime) || Math.abs(currentTime - targetTime) > Math.max(0, tolerance)) {
    return Math.max(0, targetTime)
  }
  return null
}

export const clampMediaTime = (time: number, mediaDuration: number): number => {
  const safeTime = Number.isFinite(time) ? Math.max(0, time) : 0
  return Number.isFinite(mediaDuration) && mediaDuration > 0
    ? Math.min(safeTime, mediaDuration)
    : safeTime
}
