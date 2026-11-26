import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { HandCamera } from "./HandCamera";
import { HandFrames } from "./handFrames";
import { HandPosition } from "./handPosition";
import type { HandLandmarkerResult } from "@mediapipe/tasks-vision";

const openHandModel = vi.hoisted(() => vi.fn());
const openFaceModel = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("./handRuntime", () => ({ openHandModel, openFaceModel, HandLandmarker: { HAND_CONNECTIONS: [{ start: 0, end: 1 }] } }));

const props = () => ({
  showOverlay: true,
  onTracking: vi.fn(), onPoint: vi.fn(), onPinch: vi.fn(), onErase: vi.fn(),
  onPlacementPoint: vi.fn(), onPlace: vi.fn(), onVisibility: vi.fn(), onError: vi.fn(),
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

test("the hand overlay dampens jitter but follows a deliberate motion and resets after loss", () => {
  const position = new HandPosition();
  const hand = (tip: number) => ({
    side: "Right",
    landmarks: Array.from({ length: 21 }, (_, index) => ({ x: index === 8 ? tip : .5, y: .5 })),
  });
  const initial = position.update(hand(.5), 0, 16 / 9)[8].x;
  const jitter = position.update(hand(.506), 50, 16 / 9)[8].x;
  expect(jitter - initial).toBeGreaterThan(0);
  expect(jitter - initial).toBeLessThan(.0045);
  const moving = position.update(hand(.56), 100, 16 / 9)[8].x;
  expect(moving).toBeGreaterThan(.558);
  expect(position.update(hand(.6), 300, 16 / 9)[8].x).toBe(.6);
});

function thumbSample({ thumbShift = 0, handShift = 0, indexShift = 0 } = {}) {
  const landmarks = Array.from({ length: 21 }, () => ({ x: .5, y: .45 }));
  landmarks[0] = { x: .5, y: .64 };
  landmarks[5] = { x: .45, y: .49 };
  landmarks[9] = { x: .5, y: .46 };
  landmarks[17] = { x: .57, y: .48 };
  landmarks[8] = { x: .47 + indexShift, y: .34 };
  const thumb = [{ x: .48, y: .60 }, { x: .46, y: .56 }, { x: .44, y: .52 }, { x: .42, y: .48 }];
  thumb.forEach(({ x, y }, index) => { landmarks[index + 1] = { x: x + thumbShift, y }; });
  return { side: "Right", landmarks: landmarks.map(({ x, y }) => ({ x: x + handShift, y })) };
}

test("alternating thumb estimates stay anchored while the drawing index moves in the same frame", () => {
  const position = new HandPosition();
  const aspect = 16 / 9;
  const stable = position.update(thumbSample(), 0, aspect);

  for (const [time, thumbShift] of [[50, .10], [100, 0], [150, .10], [200, 0]]) {
    const frame = position.update(thumbSample({ thumbShift }), time, aspect);
    for (const joint of [1, 2, 3, 4]) expect(frame[joint].x).toBeCloseTo(stable[joint].x, 4);
  }

  const frame = position.update(thumbSample({ thumbShift: .10, indexShift: .13 }), 250, aspect);
  expect(frame[4].x).toBeCloseTo(stable[4].x, 4);
  expect(frame[8].x).toBeCloseTo(.60, 3);
});

test("the thumb follows a hand translation immediately and eases toward a confirmed new pose", () => {
  const position = new HandPosition();
  const aspect = 16 / 9;
  const stable = position.update(thumbSample(), 0, aspect);
  const handShift = .055;
  const translated = position.update(thumbSample({ handShift }), 50, aspect);
  expect(translated[4].x - stable[4].x).toBeCloseTo(handShift, 3);
  expect(translated[4].x - translated[0].x).toBeCloseTo(stable[4].x - stable[0].x, 4);

  const changed = thumbSample({ handShift, thumbShift: .10 });
  const outlier = position.update(changed, 100, aspect);
  expect(outlier[4].x).toBeCloseTo(translated[4].x, 3);
  expect(position.update(changed, 150, aspect)[4].x).toBeCloseTo(translated[4].x, 3);
  const confirmed = position.update(changed, 200, aspect);
  expect(confirmed[4].x - outlier[4].x).toBeGreaterThan(.015);
  expect(confirmed[4].x - outlier[4].x).toBeLessThan(.03);
  for (const time of [250, 300, 350, 400]) position.update(changed, time, aspect);
  const settled = position.update(changed, 450, aspect);
  expect(settled[4].x).toBeCloseTo(changed.landmarks[4].x, 2);
  const recovered = thumbSample({ handShift, thumbShift: .03 });
  expect(position.update(recovered, 650, aspect)[4]).toEqual(recovered.landmarks[4]);
});

test.each(["Left", "Right"])("the %s thumb follows palm rotation and ignores two bad frames without slowing the index", side => {
  const aspect = 16 / 9;
  const position = new HandPosition();
  const hand = thumbSample();
  const points = hand.landmarks.map(point => ({ x: side === "Right" ? point.x : 1 - point.x, y: point.y }));
  const wrist = points[0];
  const before = position.update({ side, landmarks: points }, 0, aspect);
  const angle = (side === "Right" ? 1 : -1) * .65;
  const rotated = points.map(point => {
    const x = (point.x - wrist.x) * aspect, y = point.y - wrist.y;
    return { x: wrist.x + (x * Math.cos(angle) - y * Math.sin(angle)) / aspect,
      y: wrist.y + x * Math.sin(angle) + y * Math.cos(angle) };
  });
  const turned = position.update({ side, landmarks: rotated }, 50, aspect);
  expect(Math.abs(turned[4].x - before[4].x)).toBeGreaterThan(.06);
  expect(Math.hypot((turned[4].x - rotated[4].x) * aspect, turned[4].y - rotated[4].y)).toBeLessThan(.012);

  const corrupted = rotated.map((point, index) => index === 4 ? { ...point, x: point.x + .09 }
    : index === 8 ? { ...point, x: point.x + .11 } : point);
  for (const time of [100, 150]) {
    const frame = position.update({ side, landmarks: corrupted }, time, aspect);
    expect(frame[4].x).toBeCloseTo(turned[4].x, 2);
    expect(frame[8].x).toBeCloseTo(corrupted[8].x, 3);
  }
  const recovered = position.update({ side, landmarks: rotated }, 200, aspect);
  expect(recovered[4].x).toBeCloseTo(rotated[4].x, 3);
});

test("a newly detected palm far from the previous palm takes its own thumb pose immediately", () => {
  const position = new HandPosition();
  position.update(thumbSample(), 0, 16 / 9);
  const newPalm = thumbSample({ handShift: .2, thumbShift: .09 });
  expect(position.update(newPalm, 50, 16 / 9)).toEqual(newPalm.landmarks);
});

test.each(["Left", "Right"])("the %s thumb follows a rapid bend and extension while the palm stays still", side => {
  const aspect = 16 / 9;
  const position = new HandPosition();
  const straight = thumbSample().landmarks.map(point => ({ x: side === "Right" ? point.x : 1 - point.x, y: point.y }));
  const pivot = straight[2];
  const angle = side === "Right" ? 1 : -1;
  const bent = straight.map((point, index) => {
    if (index !== 3 && index !== 4) return point;
    const dx = (point.x - pivot.x) * aspect, dy = point.y - pivot.y;
    return { x: pivot.x + (dx * Math.cos(angle) - dy * Math.sin(angle)) / aspect,
      y: pivot.y + dx * Math.sin(angle) + dy * Math.cos(angle) };
  });
  position.update({ side, landmarks: straight }, 0, aspect);
  const folded = position.update({ side, landmarks: bent }, 40, aspect);
  const opened = position.update({ side, landmarks: straight }, 80, aspect);
  const distance = (a: typeof pivot, b: typeof pivot) => Math.hypot((a.x - b.x) * aspect, a.y - b.y);
  const travel = distance(straight[4], bent[4]);
  expect(distance(folded[4], bent[4])).toBeLessThan(travel * .25);
  expect(distance(opened[4], straight[4])).toBeLessThan(travel * .25);
  expect(opened[8]).toEqual(straight[8]);
});

test("a simultaneous jump at the thumb tip and adjacent joint waits if it stretches the thumb", () => {
  const position = new HandPosition();
  const stable = thumbSample(), broken = thumbSample();
  for (const index of [3, 4]) broken.landmarks[index].x -= .09;
  const first = position.update(stable, 0, 16 / 9);
  const jumped = position.update(broken, 40, 16 / 9);
  expect(jumped[4].x).toBeCloseTo(first[4].x, 4);
});

test("continuous thumb opposition catches up even when no two consecutive estimates settle", () => {
  const position = new HandPosition();
  const start = position.update(thumbSample(), 0, 16 / 9)[4];
  let tip = start;
  for (let n = 1; n <= 5; n++) {
    tip = position.update(thumbSample({ thumbShift: .06 + n * .018 }), n * 33, 16 / 9)[4];
  }
  expect(tip.x - start.x).toBeGreaterThan(.025);
});

test("a missed frame adds no point and does not split a pinch; the pinch follows the mirrored index", () => {
  const callbacks = props();
  const canvas = { clientWidth: 960, clientHeight: 540, width: 960, height: 540 } as HTMLCanvasElement;
  const video = { videoWidth: 960, videoHeight: 540 } as HTMLVideoElement;
  const ctx = { canvas, beginPath: vi.fn(), stroke: vi.fn(), arc: vi.fn(), fill: vi.fn() } as unknown as CanvasRenderingContext2D;
  const frames = new HandFrames(video, canvas, () => callbacks);
  const frame = (time: number, x?: number, release = false) => {
    const landmarks = Array.from({ length: 21 }, () => ({ x: x ?? .5, y: .5, z: 0, visibility: 1 }));
    landmarks[0].y = .7;
    landmarks[8].y = .3;
    landmarks[7].y = .4;
    landmarks[4] = { ...landmarks[8], x: landmarks[8].x + (release ? .1 : 0) };
    const handedness = [[{ categoryName: "Right", displayName: "Right", index: 0, score: 1 }]];
    const result: HandLandmarkerResult = {
      landmarks: x === undefined ? [] : [landmarks], worldLandmarks: [], handedness, handednesses: handedness,
    };
    frames.render(ctx, result, [], time);
  };
  frame(0, .6);
  frame(80, .6);
  frame(125);
  frame(170, .4);
  expect(callbacks.onPinch.mock.calls).toEqual([[{ x: .4, y: .3 }], [{ x: .6, y: .3 }]]);
  frame(210, .4, true);
  expect(callbacks.onPinch).toHaveBeenLastCalledWith(null);
});

function iconFrames() {
  const callbacks = props();
  const canvas = { clientWidth: 960, clientHeight: 540, width: 960, height: 540 } as HTMLCanvasElement;
  const video = { videoWidth: 960, videoHeight: 540 } as HTMLVideoElement;
  const ctx = { canvas, beginPath: vi.fn(), stroke: vi.fn(), arc: vi.fn(), fill: vi.fn() } as unknown as CanvasRenderingContext2D;
  const frames = new HandFrames(video, canvas, () => callbacks);
  const frame = (time: number, pose?: { x?: number; release?: boolean; pinch?: boolean; erase?: boolean; text?: boolean; fist?: boolean; side?: string }) => {
    const side = pose?.side ?? "Right";
    const x = pose?.x ?? .6;
    const landmarks = Array.from({ length: 21 }, () => ({ x, y: .58, z: 0, visibility: 1 }));
    landmarks[0].y = .7;
    landmarks[4].y = .66;
    landmarks[9].y = .5;
    if (!pose?.release && !pose?.fist) landmarks[8].y = .45;
    if (pose?.erase || pose?.text) landmarks[12] = { ...landmarks[12], x: x + .02, y: .45 };
    if (pose?.text) landmarks[16] = { ...landmarks[16], x: x + .04, y: .45 };
    if (pose?.fist) landmarks[4] = { ...landmarks[4], x: x - .035, y: .53 };
    if (pose?.pinch) landmarks[4] = { ...landmarks[8], x: x + .022 };
    const handedness = [[{ categoryName: side, displayName: side, index: 0, score: 1 }]];
    frames.render(ctx, { landmarks: pose ? [landmarks] : [], worldLandmarks: [], handedness, handednesses: handedness }, [], time);
  };
  return { callbacks, frames, frame };
}

test("the pointing index previews its stabilized position and reserves the last preview when lowered", () => {
  const { callbacks, frame } = iconFrames();
  frame(0, {});
  frame(40, {});
  expect(callbacks.onPlacementPoint).not.toHaveBeenCalled();
  frame(200, {});
  expect(callbacks.onPlacementPoint).toHaveBeenLastCalledWith("icon", { x: .4, y: .45 });
  frame(240, { x: .606 });
  const [, stabilized] = callbacks.onPlacementPoint.mock.lastCall!;
  expect(stabilized.x).toBeGreaterThan(.394);
  expect(stabilized.x).toBeLessThan(.4);
  expect(callbacks.onPlace).not.toHaveBeenCalled();
  frame(280, { x: .75, release: true });
  frame(320, { x: .75, release: true });
  expect(callbacks.onPlacementPoint).toHaveBeenLastCalledWith("icon", stabilized);
  expect(callbacks.onPlace).not.toHaveBeenCalled();
  frame(400, { x: .75, release: true });
  expect(callbacks.onPlace).toHaveBeenCalledExactlyOnceWith("icon", stabilized);
  expect(callbacks.onPlacementPoint).toHaveBeenLastCalledWith("icon", null);
  expect(callbacks.onPinch).not.toHaveBeenCalled();
  expect(callbacks.onErase).not.toHaveBeenCalled();
});

test("two joined fingertips drive the eraser at their midpoint without previewing an icon", () => {
  const { callbacks, frame } = iconFrames();
  frame(0, { erase: true });
  frame(200, { erase: true });
  expect(callbacks.onErase).toHaveBeenCalledExactlyOnceWith({ x: .39, y: .45 });
  expect(callbacks.onPlacementPoint).not.toHaveBeenCalled();
  expect(callbacks.onPlace).not.toHaveBeenCalled();
  expect(callbacks.onPinch).not.toHaveBeenCalled();
});

test("a pinch clears the pointing cube without placing an icon", () => {
  const { callbacks, frame } = iconFrames();
  frame(0, {});
  frame(200, {});
  expect(callbacks.onPlacementPoint).toHaveBeenLastCalledWith("icon", { x: .4, y: .45 });
  frame(240, { pinch: true });
  frame(320, { pinch: true });
  expect(callbacks.onPlacementPoint).toHaveBeenLastCalledWith("icon", null);
  expect(callbacks.onPlace).not.toHaveBeenCalled();
  expect(callbacks.onPinch).toHaveBeenCalledExactlyOnceWith({ x: .4, y: .45 });
});

test("confirming a moving pinch keeps the contact point where it started", () => {
  const { callbacks, frame } = iconFrames();
  frame(0, {});
  frame(200, {});
  frame(240, { pinch: true });
  frame(280, { pinch: true, x: .56 });
  frame(320, { pinch: true, x: .52 });
  expect(callbacks.onPinch).toHaveBeenCalledExactlyOnceWith(
    { x: expect.any(Number), y: .45 }, { x: .4, y: .45 });
  expect(callbacks.onPinch.mock.lastCall![0]!.x).toBeGreaterThan(.44);
  expect(callbacks.onPlace).not.toHaveBeenCalled();
});

test("three fingers select text and reserve the index position without erasing", () => {
  const { callbacks, frame } = iconFrames();
  frame(0, { text: true });
  frame(200, { text: true });
  expect(callbacks.onPlacementPoint).toHaveBeenLastCalledWith("text", { x: .4, y: .45 });
  frame(240, { release: true });
  expect(callbacks.onPlace).toHaveBeenCalledExactlyOnceWith("text", { x: .4, y: .45 });
  expect(callbacks.onErase).not.toHaveBeenCalled();
});

test("holding a closed hand does not draw, erase, place objects, or change visibility", () => {
  const { callbacks, frame } = iconFrames();
  for (const time of [0, 200, 400, 500, 700, 900]) frame(time, { fist: true });
  expect(callbacks.onPinch).not.toHaveBeenCalled();
  expect(callbacks.onErase).not.toHaveBeenCalled();
  expect(callbacks.onPlacementPoint).not.toHaveBeenCalled();
  expect(callbacks.onPlace).not.toHaveBeenCalled();
  expect(callbacks.onVisibility).not.toHaveBeenCalled();
});

test.each(["missing hand", "hand switch", "camera stop", "out of stage"])("%s cancels an icon preview without placing", cause => {
  const { callbacks, frame, frames } = iconFrames();
  frame(0, { x: .001 });
  frame(200, { x: .001 });
  expect(callbacks.onPlacementPoint).toHaveBeenCalledTimes(1);
  if (cause === "missing hand") frame(240);
  if (cause === "hand switch") frame(240, { side: "Left", release: true });
  if (cause === "camera stop") frames.releaseGestures();
  if (cause === "out of stage") {
    frame(240, { x: -.001 });
    frame(280, { x: .001 });
  }
  expect(callbacks.onPlacementPoint.mock.calls).toEqual([["icon", { x: .999, y: .45 }], ["icon", null]]);
  frame(320, { x: .001, release: true });
  expect(callbacks.onPlace).not.toHaveBeenCalled();
});

test("a late camera permission grant after unmount releases every track", async () => {
  let grant!: (value: MediaStream) => void;
  const track = { stop: vi.fn() };
  const getUserMedia = vi.fn(() => new Promise<MediaStream>(resolve => { grant = resolve; }));
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  const callbacks = props();
  const { unmount } = render(<HandCamera {...callbacks} />);
  expect(getUserMedia).toHaveBeenCalledWith(expect.objectContaining({ audio: false }));
  unmount();
  grant({ getTracks: () => [track] } as unknown as MediaStream);
  await waitFor(() => expect(track.stop).toHaveBeenCalledOnce());
  expect(callbacks.onError).not.toHaveBeenCalled();
});

test("camera rejection reports an actionable error", async () => {
  const denied = new DOMException("Camera permission denied", "NotAllowedError");
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn().mockRejectedValue(denied) } });
  const callbacks = props();
  render(<HandCamera {...callbacks} />);
  await waitFor(() => expect(callbacks.onError).toHaveBeenCalledWith(expect.stringContaining("permission denied")));
});

test("a system camera denial identifies the Codex permission before loading the tracker", async () => {
  const denied = new DOMException("Permission denied by system", "NotAllowedError");
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn().mockRejectedValue(denied) } });
  openHandModel.mockClear();
  const callbacks = props();
  render(<HandCamera {...callbacks} />);
  await waitFor(() => expect(callbacks.onError).toHaveBeenCalledWith(expect.stringContaining("Codex for the built-in Browser")));
  expect(openHandModel).not.toHaveBeenCalled();
});

test.each([false, true])("requests the camera's highest advertised resolution and keeps the stream on a mode error (%s)", async rejected => {
  const applyConstraints = vi.fn(async () => {
    if (rejected) throw new DOMException("Unsupported mode", "OverconstrainedError");
  });
  const track = Object.assign(new EventTarget(), {
    stop: vi.fn(), getCapabilities: () => ({ width: { max: 4096 }, height: { max: 2304 } }), applyConstraints,
  });
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
  const getUserMedia = vi.fn().mockResolvedValue(stream);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  openHandModel.mockResolvedValueOnce({ close: vi.fn() });
  const callbacks = props();
  const { container } = render(<HandCamera {...callbacks} />);
  await waitFor(() => expect(container.querySelector("video")?.srcObject).toBe(stream));
  expect(getUserMedia).toHaveBeenCalledExactlyOnceWith({ audio: false, video: {
    facingMode: "user", width: { ideal: 3840 }, height: { ideal: 2160 }, resizeMode: { ideal: "none" },
  } });
  expect(applyConstraints).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    width: { ideal: 4096 }, height: { ideal: 2304 }, resizeMode: { ideal: "none" },
  }));
  expect(track.stop).not.toHaveBeenCalled();
  expect(callbacks.onError).not.toHaveBeenCalled();
});

test("stopping during model startup releases the camera immediately and closes the late detector", async () => {
  const track = Object.assign(new EventTarget(), { stop: vi.fn() });
  const camera = { getTracks: () => [track], getVideoTracks: () => [track] };
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(camera) } });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  let finish!: (value: { close(): void }) => void;
  openHandModel.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const callbacks = props();
  const { unmount } = render(<HandCamera {...callbacks} />);
  await waitFor(() => expect(openHandModel).toHaveBeenCalledOnce());
  unmount();
  expect(track.stop).toHaveBeenCalledOnce();
  const detector = { close: vi.fn() };
  finish(detector);
  await waitFor(() => expect(detector.close).toHaveBeenCalledOnce());
  expect(callbacks.onError).not.toHaveBeenCalled();
});

test.each(["video", "animation"])("paints each new native-resolution frame using the %s callback", async scheduler => {
  const track = Object.assign(new EventTarget(), { stop: vi.fn() });
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => stream } });
  vi.stubGlobal("devicePixelRatio", 2);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  const schedule = vi.fn();
  vi.stubGlobal("requestAnimationFrame", schedule);
  const landmarks = Array.from({ length: 21 }, () => ({ x: 0.25, y: 0.5 }));
  landmarks[1] = { x: .23, y: .55 };
  landmarks[5] = { x: .28, y: .46 };
  const detect = vi.fn(() => ({ landmarks: [landmarks], handedness: [], worldLandmarks: [], handednesses: [] }));
  openHandModel.mockResolvedValueOnce({ detectForVideo: detect, close: vi.fn() });
  const face = {
    detectForVideo: vi.fn(() => ({ detections: [{ boundingBox: { originX: 350, originY: 100, width: 300, height: 320 } }] })),
    close: vi.fn(),
  };
  openFaceModel.mockResolvedValueOnce(face);
  const callbacks = { ...props(), onResolution: vi.fn() };
  const { container, rerender } = render(<HandCamera {...callbacks} />);
  const canvas = container.querySelector("canvas")!;
  const video = container.querySelector("video")!;
  Object.defineProperties(video, { videoWidth: { value: 3840 }, videoHeight: { value: 2160 }, readyState: { value: 4 } });
  Object.defineProperties(canvas, { clientWidth: { value: 960 }, clientHeight: { value: 540 } });
  const context = { canvas, drawImage: vi.fn(), fillRect: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(),
    arc: vi.fn(), stroke: vi.fn(), fill: vi.fn() };
  const image = { width: 320, height: 180, data: new Uint8ClampedArray(320 * 180 * 4) };
  const thumbContext = { drawImage: vi.fn(), getImageData: () => image };
  const sourceContext = { drawImage: vi.fn() };
  const cancel = vi.fn();
  if (scheduler === "video") Object.assign(video, { requestVideoFrameCallback: schedule, cancelVideoFrameCallback: cancel });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return (this.width === 320 ? thumbContext : sourceContext) as unknown as CanvasRenderingContext2D;
  });
  Object.defineProperty(canvas, "getContext", { value: () => context });
  await waitFor(() => expect(schedule).toHaveBeenCalled());
  const callback = schedule.mock.calls[0][0] as (now: number, frame?: Pick<VideoFrameCallbackMetadata, "mediaTime">) => void;
  const tick = (now: number) => callback(now, scheduler === "video" ? { mediaTime: video.currentTime } : undefined);
  await act(async () => { await tick(100); });
  expect(video.hidden).toBe(true);
  expect(context.drawImage).toHaveBeenCalledExactlyOnceWith(video, 0, 0, 3840, 2160);
  expect(sourceContext.drawImage).toHaveBeenCalledExactlyOnceWith(canvas, 0, 0, 960, 540);
  const [source] = vi.mocked(detect).mock.calls[0] as unknown as [HTMLCanvasElement, number];
  expect(source.isConnected).toBe(false);
  expect(detect).toHaveBeenCalledWith(source, 0);
  expect([source.width, source.height]).toEqual([960, 540]);
  expect(context.drawImage.mock.invocationCallOrder[0]).toBeLessThan(sourceContext.drawImage.mock.invocationCallOrder[0]);
  expect(sourceContext.drawImage.mock.invocationCallOrder[0]).toBeLessThan(detect.mock.invocationCallOrder[0]);
  expect(detect.mock.invocationCallOrder[0]).toBeLessThan(context.arc.mock.invocationCallOrder[0]);
  expect([canvas.width, canvas.height]).toEqual([3840, 2160]);
  expect(callbacks.onResolution).toHaveBeenCalledExactlyOnceWith(3840, 2160);
  expect(context.arc.mock.calls[0].slice(0, 2)).toEqual([960, 1080]);
  expect(context.moveTo).toHaveBeenNthCalledWith(2, landmarks[1].x * 3840, landmarks[1].y * 2160);
  expect(context.lineTo).toHaveBeenNthCalledWith(2, landmarks[5].x * 3840, landmarks[5].y * 2160);
  expect(callbacks.onPoint).toHaveBeenCalledWith({ x: .75, y: .5 });
  expect(callbacks.onTracking).toHaveBeenCalledExactlyOnceWith("detected");
  expect(face.detectForVideo).toHaveBeenCalledExactlyOnceWith(source, 0);

  rerender(<HandCamera {...callbacks} showOverlay={false} />);
  act(() => tick(116));
  expect(detect).toHaveBeenCalledTimes(1);
  video.currentTime = 1 / 30;
  act(() => tick(133));
  expect(detect).toHaveBeenCalledTimes(2);
  expect(context.drawImage).toHaveBeenCalledTimes(2);
  expect(context.arc).toHaveBeenCalledTimes(21);
  expect(video.srcObject).toBe(stream);
  expect(track.stop).not.toHaveBeenCalled();

  rerender(<HandCamera {...callbacks} />);
  video.currentTime = .1;
  act(() => tick(200));
  expect(context.arc).toHaveBeenCalledTimes(42);

  video.currentTime = .15;
  const falseHand = landmarks.map((point, index) => ({ x: index === 4 ? .32 : point.x + .25, y: point.y }));
  detect.mockReturnValueOnce({ landmarks: [falseHand], handedness: [], worldLandmarks: [], handednesses: [] });
  callbacks.onPoint.mockClear();
  act(() => tick(250));
  expect(callbacks.onPoint).not.toHaveBeenCalled();
  expect(callbacks.onTracking).toHaveBeenLastCalledWith("searching");
  expect(context.arc).toHaveBeenCalledTimes(42);

  video.currentTime = .18;
  detect.mockReturnValueOnce({ landmarks: [falseHand, landmarks], handedness: [], worldLandmarks: [], handednesses: [] });
  act(() => tick(280));
  expect(callbacks.onPoint).toHaveBeenCalledWith({ x: .75, y: .5 });
  expect(context.arc).toHaveBeenCalledTimes(63);

  video.currentTime = .22;
  detect.mockReturnValueOnce({ landmarks: [], handedness: [], worldLandmarks: [], handednesses: [] });
  act(() => tick(320));
  expect(callbacks.onTracking).toHaveBeenLastCalledWith("searching");
  expect(context.arc).toHaveBeenCalledTimes(63);
  cleanup();
  expect(face.close).toHaveBeenCalledOnce();
  if (scheduler === "video") expect(cancel).toHaveBeenCalledOnce();
});
