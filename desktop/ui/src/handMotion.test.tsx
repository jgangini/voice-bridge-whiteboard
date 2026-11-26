import { expect, test, vi } from "vitest";
import { HandMotion } from "./handMotion";
import { HandPosition } from "./handPosition";
import { HandFrames } from "./handFrames";
import type { HandLandmarkerResult } from "@mediapipe/tasks-vision";

function texturedFrame(offset = 0) {
  const width = 64, height = 48;
  const data = new Uint8ClampedArray(4 * width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = x - offset;
      if (u >= 20 && u <= 38 && y >= 16 && y <= 32) {
        data[4 * (y * width + x) + 1] = 40 + (u * 71 + y * 43 + u * y) % 175;
      }
    }
  }
  return { width, height, data } as ImageData;
}

test("visible texture anchors a stationary joint despite a moving estimate", () => {
  const frame = texturedFrame();
  const at = { x: 29 / 64, y: 24 / 48 };
  const wrong = { x: 36 / 64, y: at.y };
  const stable = new HandMotion(frame, frame, 0).follow(at, wrong, 33);
  expect(Math.abs(stable.x - at.x) * 64).toBeLessThan(1);
});

test("a stretched thumb on the background cannot contaminate the next valid pose", () => {
  const frame = texturedFrame();
  for (let y = 0; y < frame.height; y++) for (let x = 0; x < frame.width; x++) {
    frame.data[4 * (y * frame.width + x)] = y < 18 ? 200 : 45;
  }
  const points = Array.from({length: 21}, () => ({x: .5, y: .6}));
  points[0] = {x: .5, y: .75};
  for (let i = 1; i <= 4; i++) points[i] = {x: .5 - i * .04, y: .55};
  const bad = points.map((p, i) => i === 3 || i === 4 ? {...p, y: .23} : p);
  const position = new HandPosition();
  position.update({side: "Right", landmarks: points}, 0, 64 / 48);
  for (const n of [1, 2, 3, 4]) {
    const next = position.update({side: "Right", landmarks: n < 4 ? bad : points},
      n * 33, 64 / 48, new HandMotion(frame, frame, (n - 1) * 33));
    expect(next[4].y).toBeCloseTo(.55);
    expect(position.uncertainGesture).toBe(n < 4);
  }
});

test("a missing detection can move the guide from image evidence without drawing a stroke", () => {
  const canvas = { width: 64, height: 48, clientWidth: 64, clientHeight: 48 } as HTMLCanvasElement;
  const arc = vi.fn(), onPoint = vi.fn(), onPinch = vi.fn();
  const ctx = { canvas, beginPath: vi.fn(), arc, fill: vi.fn(), stroke: vi.fn() } as unknown as CanvasRenderingContext2D;
  const frames = new HandFrames({videoWidth: 64, videoHeight: 48} as HTMLVideoElement, canvas, () => ({
    showOverlay: true, onPoint, onPinch, onTracking: vi.fn(), onErase: vi.fn(), onPlace: vi.fn(),
    onPlacementPoint: vi.fn(), onVisibility: vi.fn(), onError: vi.fn(),
  }));
  const landmarks = Array.from({length: 21}, (_, i) => ({x: (26 + i % 5) / 64, y: (21 + i % 7) / 48, z: 0, visibility: 1}));
  const result: HandLandmarkerResult = {landmarks: [landmarks], worldLandmarks: [], handedness: [], handednesses: []};
  frames.render(ctx, result, [], 0);
  onPoint.mockClear();
  onPinch.mockClear();
  arc.mockClear();
  const missing = {...result, landmarks: []};
  frames.render(ctx, missing, [], 33, new HandMotion(texturedFrame(), texturedFrame(2), 0));
  expect(arc).toHaveBeenCalledTimes(21);
  expect(arc.mock.calls[4][0]).toBeCloseTo(landmarks[4].x * 64 + 2);
  expect(onPoint).not.toHaveBeenCalled();
  expect(onPinch).not.toHaveBeenCalled();
  arc.mockClear();
  frames.render(ctx, missing, [], 233, new HandMotion(texturedFrame(2), texturedFrame(2), 33));
  expect(arc).not.toHaveBeenCalled();
});

test("a rapid displacement of the visible finger follows the new observation in the same frame", () => {
  const at = { x: 29 / 64, y: 24 / 48 }, moved = { x: 47 / 64, y: at.y };
  const motion = new HandMotion(texturedFrame(), texturedFrame(18), 0);
  expect(motion.follow(at, moved, 33)).toEqual(moved);
  const hand = (point: typeof at) => ({ side: "Left", landmarks: Array.from({ length: 21 }, () => ({ ...point })) });
  const position = new HandPosition();
  position.update(hand(at), 0, 64 / 48);
  expect(position.update(hand(moved), 33, 64 / 48, motion)[8]).toEqual(moved);
});

test.each([-1, 1])("an inverted thumb estimate follows the visible skin in either hand (%i)", direction => {
  const points = Array.from({ length: 21 }, () => ({ x: 29 / 64, y: 24 / 48 }));
  points[0] = { x: 26 / 64, y: 27 / 48 };
  points[9] = { x: 26 / 64, y: 18 / 48 };
  points[2] = { x: (26 + direction * 6) / 64, y: 25 / 48 };
  points[4] = { x: (26 + direction * 10) / 64, y: 24 / 48 };
  const inverted = points.map((p, i) => i === 2 || i === 4 ? { x: 2 * points[0].x - p.x, y: p.y } : p);
  const position = new HandPosition();
  position.update({ side: "Left", landmarks: points }, 0, 64 / 48);
  const next = position.update({ side: "Left", landmarks: inverted }, 33, 64 / 48,
    new HandMotion(texturedFrame(), texturedFrame(1), 0));
  expect(position.visualOnly).toBe(true);
  expect(next[4].x * 64).toBeCloseTo(points[4].x * 64 + 1);
  position.update({ side: "Left", landmarks: points }, 66, 64 / 48);
  expect(position.visualOnly).toBe(false);
});

test("longer visual recovery requires the original hand texture and expires", () => {
  const position = new HandPosition(), image = texturedFrame();
  const hand = { side: "Right", landmarks: Array.from({length: 21}, (_, i) => ({
    x: (25 + i % 7) / 64, y: (22 + i % 5) / 48,
  })) };
  position.update(hand, 0, 64 / 48);
  position.update(hand, 33, 64 / 48, new HandMotion(image, image, 0));
  for (let t = 66; t <= 1815; t += 33) expect(position.followImage(t, new HandMotion(image, image, t - 33))).toBeDefined();
  expect(position.followImage(1848, new HandMotion(image, image, 1815))).toBeUndefined();
  position.update(hand, 1881, 64 / 48, new HandMotion(image, image, 1848));
  const blank = texturedFrame(64);
  expect(position.followImage(1914, new HandMotion(image, blank, 1881))).toBeUndefined();
});

test("an opening thumb with changing projected bone lengths follows the image on its first frame", () => {
  const hand = (extended: boolean) => {
    const landmarks = Array.from({ length: 21 }, () => ({ x: .5, y: .4 }));
    landmarks[0] = { x: .45, y: .78 };
    landmarks[5] = { x: .37, y: .42 };
    landmarks[17] = { x: .56, y: .46 };
    landmarks[1] = { x: .43, y: .64 };
    landmarks[2] = { x: .44, y: .57 };
    landmarks[3] = { x: extended ? .59 : .45, y: .52 };
    landmarks[4] = { x: (extended ? 47 : 29) / 64, y: .5 };
    return { side: "Right", landmarks };
  };
  const atRest = texturedFrame(), moved = texturedFrame(18);
  for (const [nextFrame, isMoving] of [[moved, true], [atRest, false]] as const) {
    const position = new HandPosition();
    const start = position.update(hand(false), 0, 64 / 48)[4];
    const opened = hand(true);
    const tip = position.update(opened, 33, 64 / 48, new HandMotion(atRest, nextFrame, 0))[4];
    const expected = isMoving ? opened.landmarks[4] : start;
    expect(Math.abs(tip.x - expected.x) * 64).toBeLessThan(1);
  }
});
