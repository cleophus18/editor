import assert from "node:assert/strict";
import test from "node:test";
import {
  addKeyframeToClip,
  animatedClipSettings,
  audioGainAt,
  evaluateProperty,
  evaluateSpeedAt,
  keyframesForProperty,
  makeKeyframe,
  moveKeyframe,
  removeKeyframe,
  setKeyframeValue,
  slideEdit,
  slipEdit,
  rollEdit,
  staticPropertyValue,
  groupClips,
  ungroupClips,
  clipEnd,
  clampTimelineClipDuration,
  normalizeTimelineTime,
  snapTimelineTime,
  splitTimelineClip,
  trimTimelineClipLeft,
  trimTimelineClipRight,
  clipBelongsToTimelineTrack,
  DEFAULT_TRACKS,
} from "../src/types.ts";

const baseClip = (overrides = {}) => ({
  id: "c1",
  track: "overlay",
  name: "Clip",
  start: 0,
  inPoint: 0,
  duration: 5,
  speed: 1,
  volume: 1,
  muted: false,
  ...overrides,
});

test("evaluateProperty interpolates linearly between keyframes", () => {
  const clip = baseClip({
    keyframes: {
      properties: { scale: [makeKeyframe(0, 100), makeKeyframe(5, 200)] },
    },
  });
  assert.equal(evaluateProperty(clip, "scale", 0), 100);
  assert.equal(evaluateProperty(clip, "scale", 2.5), 150);
  assert.equal(evaluateProperty(clip, "scale", 5), 200);
  // before first keyframe clamps, after last clamps
  assert.equal(evaluateProperty(clip, "scale", -1), 100);
  assert.equal(evaluateProperty(clip, "scale", 9), 200);
});

test("evaluateProperty easing types produce different midpoints", () => {
  const clip = baseClip({
    keyframes: {
      properties: {
        opacity: [makeKeyframe(0, 0), makeKeyframe(2, 100, "ease-in")],
      },
    },
  });
  const easeIn = evaluateProperty(clip, "opacity", 1);
  const linear = evaluateProperty(
    {
      ...clip,
      keyframes: {
        properties: {
          opacity: [makeKeyframe(0, 0), makeKeyframe(2, 100, "linear")],
        },
      },
    },
    "opacity",
    1,
  );
  assert.ok(
    easeIn < 50,
    `ease-in midpoint ${easeIn} should be below linear midpoint`,
  );
  assert.equal(linear, 50);
});

test("setKeyframeValue adds and updates keyframes without duplicating near-identical frames", () => {
  let clip = setKeyframeValue(baseClip(), "positionX", 1, 10);
  assert.equal(keyframesForProperty(clip, "positionX").length, 1);
  clip = setKeyframeValue(clip, "positionX", 3, 30);
  clip = setKeyframeValue(clip, "positionX", 1.02, 15); // within 0.05s tolerance -> update
  const frames = keyframesForProperty(clip, "positionX");
  assert.equal(frames.length, 2);
  assert.equal(frames[0].value, 15);
});

test("removeKeyframe deletes a single frame and clears the property when empty", () => {
  let clip = setKeyframeValue(baseClip(), "scale", 0, 100);
  const [frame] = keyframesForProperty(clip, "scale");
  clip = removeKeyframe(clip, "scale", frame.id);
  assert.equal(keyframesForProperty(clip, "scale").length, 0);
  assert.ok(!clip.keyframes?.properties.scale);
});

test("moveKeyframe re-sorts frames after moving", () => {
  let clip = setKeyframeValue(baseClip(), "opacity", 0, 0);
  clip = setKeyframeValue(clip, "opacity", 4, 100);
  const [first] = keyframesForProperty(clip, "opacity");
  clip = moveKeyframe(clip, "opacity", first.id, 5);
  const frames = keyframesForProperty(clip, "opacity");
  assert.deepEqual(
    frames.map((f) => f.time),
    [4, 5],
  );
});

test("animatedClipSettings returns static values when no keyframes exist", () => {
  const clip = baseClip({ positionX: 20, scale: 150, opacity: 55 });
  const settings = animatedClipSettings(clip, 2);
  assert.equal(settings.positionX, 20);
  assert.equal(settings.scale, 150);
  assert.equal(settings.opacity, 55);
});

test("animatedClipSettings animates position and opacity over time", () => {
  const clip = baseClip({
    positionX: 0,
    keyframes: {
      properties: {
        positionX: [makeKeyframe(0, -40), makeKeyframe(4, 40)],
        opacity: [makeKeyframe(0, 0), makeKeyframe(1, 100)],
      },
    },
  });
  assert.equal(animatedClipSettings(clip, 0).positionX, -40);
  assert.equal(animatedClipSettings(clip, 2).positionX, 0);
  assert.equal(animatedClipSettings(clip, 4).positionX, 40);
  assert.equal(animatedClipSettings(clip, 0.5).opacity, 50);
  assert.equal(animatedClipSettings(clip, 2).opacity, 100);
});

test("audioGainAt applies volume, fades, and volume keyframes", () => {
  const plain = baseClip({ volume: 0.5, start: 0, duration: 10 });
  assert.equal(audioGainAt(plain, 5), 0.5);
  const faded = baseClip({ volume: 1, fadeIn: 2, fadeOut: 2, duration: 10 });
  assert.equal(audioGainAt(faded, 0), 0);
  assert.equal(audioGainAt(faded, 1), 0.5);
  assert.equal(audioGainAt(faded, 5), 1);
  assert.equal(audioGainAt(faded, 9), 0.5);
  assert.equal(audioGainAt(faded, 10), 0);
  const keyframed = baseClip({
    keyframes: {
      properties: { volume: [makeKeyframe(0, 100), makeKeyframe(4, 0)] },
    },
  });
  assert.equal(audioGainAt(keyframed, 2), 0.5);
});

test("slipEdit changes the source section without moving the clip", () => {
  const clip = baseClip({ start: 10, duration: 3, inPoint: 5, speed: 1 });
  const slipped = slipEdit(clip, 2);
  assert.equal(slipped.start, 10);
  assert.equal(slipped.duration, 3);
  assert.equal(slipped.inPoint, 7);
});

test("slideEdit moves a clip and adjusts neighbouring edit points", () => {
  const previous = baseClip({ id: "prev", start: 0, duration: 8 });
  const clip = baseClip({ id: "c", start: 4, duration: 3 });
  const next = baseClip({ id: "next", start: 7, duration: 6 });
  const moved = slideEdit(previous, clip, next, 6);
  assert.equal(moved[1].start, 6);
  assert.equal(moved[0].duration, 6);
  assert.equal(moved[2].start, 9);
});

test("rollEdit moves the cut boundary while preserving total span", () => {
  const previous = baseClip({ id: "prev", start: 0, duration: 4 });
  const next = baseClip({ id: "next", start: 4, duration: 4, inPoint: 2 });
  const [p, n] = rollEdit(previous, next, 5);
  assert.equal(p.duration, 5);
  assert.equal(n.start, 5);
  assert.equal(n.duration, 3);
  assert.equal(n.inPoint, 3); // source advanced by delta * speed
  assert.equal(clipEnd(n), 8);
});

test("groupClips and ungroupClips manage group membership", () => {
  const a = baseClip({ id: "a" });
  const b = baseClip({ id: "b" });
  const grouped = groupClips([a, b]);
  const groupId = grouped[0].groupId;
  assert.ok(groupId);
  assert.equal(grouped[0].groupId, grouped[1].groupId);
  const ungrouped = ungroupClips(grouped);
  assert.ok(ungrouped.every((clip) => !clip.groupId));
});

test("staticPropertyValue returns static value or keyframe midpoint base", () => {
  const clip = baseClip({ scale: 120 });
  assert.equal(staticPropertyValue(clip, "scale"), 120);
  assert.equal(staticPropertyValue(baseClip(), "positionX"), 0);
});

test("timeline split preserves source offsets and splits keyframes", () => {
  const clip = baseClip({
    start: 4,
    duration: 6,
    inPoint: 2,
    speed: 2,
    keyframes: {
      properties: {
        opacity: [makeKeyframe(1, 20), makeKeyframe(4, 80)],
      },
    },
    speedRamp: {
      enabled: true,
      points: [
        { id: "split-speed-start", time: 0, speed: 1, ease: "linear" },
        { id: "split-speed-end", time: 6, speed: 3, ease: "linear" },
      ],
    },
  });
  const split = splitTimelineClip(clip, 7, 6);
  assert.ok(split);
  const [left, right] = split;
  assert.equal(left.start, 4);
  assert.equal(left.duration, 3);
  assert.equal(right.start, 7);
  assert.equal(right.duration, 3);
  assert.equal(right.inPoint, 8);
  assert.equal(keyframesForProperty(left, "opacity")[0].time, 1);
  assert.equal(keyframesForProperty(right, "opacity")[0].time, 0);
  assert.equal(keyframesForProperty(right, "opacity")[1].time, 1);
  assert.equal(evaluateProperty(left, "opacity", 7), evaluateProperty(clip, "opacity", 7));
  assert.equal(evaluateProperty(right, "opacity", 7), evaluateProperty(clip, "opacity", 7));
  assert.equal(evaluateSpeedAt(left.speedRamp, 3), evaluateSpeedAt(clip.speedRamp, 3));
  assert.equal(evaluateSpeedAt(right.speedRamp, 0), evaluateSpeedAt(clip.speedRamp, 3));
});

test("left and right trimming clamp timeline and source ranges", () => {
  const clip = baseClip({
    start: 5,
    duration: 8,
    inPoint: 10,
    speed: 2,
    keyframes: { properties: { opacity: [makeKeyframe(0, 20), makeKeyframe(4, 80)] } },
    speedRamp: {
      enabled: true,
      points: [
        { id: "speed-start", time: 0, speed: 1, ease: "linear" },
        { id: "speed-end", time: 4, speed: 3, ease: "linear" },
      ],
    },
  });
  const trimmedLeft = trimTimelineClipLeft(clip, 7, 30);
  assert.equal(trimmedLeft.start, 7);
  assert.equal(trimmedLeft.duration, 6);
  assert.equal(trimmedLeft.inPoint, 12);
  assert.equal(evaluateProperty(trimmedLeft, "opacity", 7), evaluateProperty(clip, "opacity", 7));
  assert.equal(evaluateSpeedAt(trimmedLeft.speedRamp, 0), evaluateSpeedAt(clip.speedRamp, 2));
  assert.equal(trimmedLeft.speedRamp.points[1].time, 2);
  const trimmedRight = trimTimelineClipRight(clip, 20, 14);
  assert.equal(trimmedRight.duration, 2);
  assert.equal(clampTimelineClipDuration(clip, -4, 30), 0.1);
  assert.equal(normalizeTimelineTime(-2), 0);
});

test("snapping finds boundaries and the playhead within sensitivity", () => {
  const clips = [
    baseClip({ id: "a", start: 2, duration: 3 }),
    baseClip({ id: "b", start: 8, duration: 2 }),
  ];
  const snapped = snapTimelineTime(7.98, clips, 10, true, 0.1, 0);
  assert.equal(snapped.time, 8);
  assert.equal(snapped.guideTime, 8);
  const notSnapped = snapTimelineTime(6.5, clips, 10, true, 0.1, 0);
  assert.equal(notSnapped.time, 6.5);
  assert.equal(notSnapped.guideTime, null);
  assert.equal(snapTimelineTime(-3, clips, 10, false, 0.1, 0).time, 0);
});

test("legacy clips stay on their original lane while assigned clips can move between tracks", () => {
  const videoTracks = [
    { ...DEFAULT_TRACKS[0], id: "video-main" },
    { ...DEFAULT_TRACKS[1], id: "video-alt" },
  ];
  const legacy = baseClip({ track: "video" });
  const assigned = baseClip({ id: "assigned", track: "video", timelineTrackId: "video-alt" });
  assert.equal(clipBelongsToTimelineTrack(legacy, videoTracks[0], videoTracks), true);
  assert.equal(clipBelongsToTimelineTrack(legacy, videoTracks[1], videoTracks), false);
  assert.equal(clipBelongsToTimelineTrack(assigned, videoTracks[0], videoTracks), false);
  assert.equal(clipBelongsToTimelineTrack(assigned, videoTracks[1], videoTracks), true);
  const removedTrack = baseClip({ track: "video", timelineTrackId: "removed-track" });
  assert.equal(clipBelongsToTimelineTrack(removedTrack, videoTracks[0], videoTracks), true);
});

test("snapping aligns either clip edge and disabled snapping leaves the proposed time", () => {
  const clips = [baseClip({ id: "target", start: 5, duration: 2 })];
  const endAligned = snapTimelineTime(3.05, clips, 20, true, 0.1, 2);
  assert.equal(endAligned.time, 3);
  assert.equal(endAligned.guideTime, 5);
  const disabled = snapTimelineTime(3.05, clips, 20, false, 0.1, 2);
  assert.equal(disabled.time, 3.05);
  assert.equal(disabled.guideTime, null);
});
