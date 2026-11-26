import { expect, test } from "vitest";
import { HandGestures, projectHand, type TrackedHand } from "./handGestures";

function hand(x: number, side = "Right"): TrackedHand {
  const landmarks = Array.from({ length: 21 }, () => ({ x, y: 0.5 }));
  landmarks[0].y = 0.7;
  for (const tip of [8, 12, 16, 20]) {
    landmarks[tip].y = 0.2;
    landmarks[tip - 2].y = 0.38;
  }
  return { landmarks, side };
}

test("ink requires sustained fingertip contact, releases on separation and resets after tracking loss", () => {
  const gestures = new HandGestures();
  const sample = hand(0.5);
  const tip = sample.landmarks[8];
  sample.landmarks[4] = { x: tip.x + 0.05, y: tip.y };
  for (const time of [0, 40, 80]) expect(gestures.update(sample, time, 1).pinching).toBe(false);
  sample.landmarks[4].x = tip.x + 0.012;
  expect(gestures.update(sample, 120, 1).pinching).toBe(false);
  expect(gestures.update(sample, 160, 1).pinching).toBe(false);
  expect(gestures.update(sample, 200, 1).pinching).toBe(true);
  sample.landmarks[4].x = tip.x + 0.03;
  expect(gestures.update(sample, 240, 1).pinching).toBe(true);
  sample.landmarks[4].x = tip.x + 0.08;
  expect(gestures.update(sample, 280, 1).pinching).toBe(false);
  sample.landmarks[4].x = tip.x;
  gestures.update(sample, 320, 1);
  gestures.update(undefined, 360, 1);
  expect(gestures.update(sample, 400, 1).pinching).toBe(false);
});

test("holds an active pinch through a missing or uncertain frame but ends it after sustained loss", () => {
  const gestures = new HandGestures();
  const sample = hand(.5);
  sample.landmarks[4] = { ...sample.landmarks[8] };
  gestures.update(sample, 0, 1);
  expect(gestures.update(sample, 80, 1).pinching).toBe(true);
  expect(gestures.update(undefined, 130, 1)).toMatchObject({ paused: true, pinching: true });
  expect(gestures.update(sample, 180, 1)).toMatchObject({ paused: false, pinching: true, interrupted: false });
  sample.landmarks[4].x += .055;
  expect(gestures.update(sample, 225, 1)).toMatchObject({ paused: true, pinching: true });
  sample.landmarks[4].x = .5;
  expect(gestures.update(sample, 270, 1)).toMatchObject({ paused: false, pinching: true });
  expect(gestures.update(undefined, 310, 1).paused).toBe(true);
  expect(gestures.update(undefined, 400, 1)).toMatchObject({ paused: false, pinching: false, interrupted: true });
  expect(gestures.update(sample, 450, 1).pinching).toBe(false);
});

test("fingertips that overlap only in the camera projection do not confirm a pinch", () => {
  const sample = hand(0.5);
  sample.landmarks[4] = { ...sample.landmarks[8] };
  sample.world = sample.landmarks.map(p => ({ ...p, z: 0 }));
  sample.world[4].z = 0.15;
  const tracker = new HandGestures();
  for (const time of [0, 40, 80, 120]) {
    expect(tracker.update(sample, time, 1)).toMatchObject({ pinching: false, middlePinching: false });
  }
});

function reportedMiddlePinch(depthRatio: number): TrackedHand {
  // The visible joints in the reported pose, normalized to a larger video frame.
  const points = [
    [187, 371], [142, 328], [105, 267], [81, 229], [73, 189],
    [181, 191], [181, 109], [177, 65], [173, 27],
    [206, 201], [174, 143], [126, 155], [87, 174],
    [232, 222], [231, 154], [211, 117], [190, 87],
    [253, 256], [272, 217], [279, 185], [284, 153],
  ];
  const landmarks = points.map(([x, y]) => ({ x: (x + 340) / 1280, y: (y + 80) / 720 }));
  const world = landmarks.map(p => ({ x: p.x * 1280 / 720, y: p.y, z: 0 }));
  const palm = Math.hypot(world[9].x - world[0].x, world[9].y - world[0].y);
  world[12].z = palm * depthRatio;
  return { side: "Right", landmarks, world };
}

test("a clear pad-to-pad middle pinch survives depth uncertainty and landmark drift", () => {
  const gestures = new HandGestures(), sample = reportedMiddlePinch(.44);
  const aspect = 1280 / 720;
  expect(gestures.update(sample, 0, aspect).middlePinching).toBe(false);
  sample.landmarks[4].x -= 17 / 1280;
  expect(gestures.update(sample, 40, aspect).middlePinching).toBe(false);
  expect(gestures.update(sample, 80, aspect)).toMatchObject({ middlePinching: true, pinching: false, erasing: false });
  sample.landmarks[4].x -= 45 / 1280;
  expect(gestures.update(sample, 120, aspect)).toMatchObject({ paused: true, middleReleased: false });
  expect(gestures.update(sample, 160, aspect)).toMatchObject({ middlePinching: false, middleReleased: true });
});

test("even a clear middle-finger projection rejects a large depth separation", () => {
  const gestures = new HandGestures(), sample = reportedMiddlePinch(.85);
  for (const time of [0, 40, 80]) {
    expect(gestures.update(sample, time, 1280 / 720)).toMatchObject({ middlePinching: false, middleReleased: false });
  }
});

test.each(["Left", "Right"])("a bent middle finger wins over a straighter index that projects closer on the %s hand", side => {
  const sample = hand(.5, side);
  const direction = side === "Right" ? 1 : -1;
  const put = (id: number, dx: number, y: number) => {
    sample.landmarks[id] = { x: .5 + direction * dx, y };
  };
  put(4, 0, .4);
  put(5, .08, .58);
  put(6, .045, .49);
  put(8, .02, .4);
  put(9, .075, .51);
  put(10, .085, .4);
  put(12, .04, .4);
  const tracker = new HandGestures();
  for (const time of [0, 40, 80]) {
    expect(tracker.update(sample, time, 1)).toMatchObject({ pinching: false, middlePinching: time === 80 });
  }
  put(4, -.08, .4);
  expect(tracker.update(sample, 120, 1)).toMatchObject({ pinching: false, paused: true, middleReleased: false });
  expect(tracker.update(sample, 160, 1)).toMatchObject({ pinching: false, middlePinching: false, middleReleased: true });
  expect(tracker.update(sample, 200, 1).middleReleased).toBe(false);
});

test("a sustained middle-finger pinch retains its hand and releases once on clear separation", () => {
  const gestures = new HandGestures();
  const icon = hand(.35, "Left");
  icon.landmarks[12].x += .075;
  icon.landmarks[4] = { ...icon.landmarks[12] };
  const ink = hand(.75);
  ink.landmarks[4] = { ...ink.landmarks[8] };
  expect(gestures.update(icon, 0, 1).middlePinching).toBe(false);
  expect(gestures.update(icon, 40, 1).middlePinching).toBe(false);
  expect(gestures.update(icon, 80, 1)).toMatchObject({ middlePinching: true, pinching: false });
  icon.landmarks[8] = { ...icon.landmarks[12] };
  expect(gestures.selectHand([ink, icon], 1)).toBe(icon);
  expect(gestures.update(icon, 120, 1)).toMatchObject({ middlePinching: true, pinching: false });
  icon.landmarks[4].y += .055;
  expect(gestures.update(icon, 160, 1)).toMatchObject({ middlePinching: true, paused: true, middleReleased: false });
  icon.landmarks[4].y += .04;
  expect(gestures.selectHand([ink, icon], 1)).toBe(icon);
  expect(gestures.update(icon, 200, 1)).toMatchObject({ paused: true, middleReleased: false });
  expect(gestures.update(icon, 240, 1)).toMatchObject({ middlePinching: false, middleReleased: true });
  expect(gestures.update(icon, 280, 1).middleReleased).toBe(false);
});

test("several frames reporting index contact cannot steal a held middle pinch", () => {
  const gestures = new HandGestures();
  const sample = hand(.5);
  sample.landmarks[12].x += .075;
  sample.landmarks[4] = { ...sample.landmarks[12] };
  gestures.update(sample, 0, 1);
  expect(gestures.update(sample, 80, 1).middlePinching).toBe(true);
  const thumb = sample.landmarks[4];
  sample.landmarks[8] = { ...thumb };
  sample.landmarks[12].y += .055;
  for (const time of [120, 160, 200, 240, 280, 320, 360]) {
    expect(gestures.update(sample, time, 1)).toMatchObject({ pinching: false, middlePinching: true, paused: true, middleReleased: false });
  }
  sample.landmarks[12].y += .035;
  expect(gestures.update(sample, 400, 1)).toMatchObject({ pinching: false, middleReleased: false });
  sample.landmarks[12] = { ...thumb };
  expect(gestures.update(sample, 430, 1)).toMatchObject({ pinching: false, middlePinching: true, middleReleased: false });
});

test("a middle-finger pinch exits icon pointing and blocks an open-hand swipe", () => {
  const tracker = new HandGestures();
  const pointing = hand(.5);
  for (const tip of [12, 16, 20]) pointing.landmarks[tip].y = .58;
  tracker.update(pointing, 0, 1);
  expect(tracker.update(pointing, 200, 1).iconPointing).toBe(true);
  pointing.landmarks[8].y = .43;
  pointing.landmarks[4] = { ...pointing.landmarks[12] };
  expect(tracker.update(pointing, 240, 1)).toMatchObject({ erasing: false, middlePinching: false });
  expect(tracker.update(pointing, 320, 1)).toMatchObject({ erasing: false, middlePinching: true });

  const swiping = new HandGestures();
  swiping.update(hand(.8), 0, 1);
  const open = hand(.55);
  open.landmarks[12].x += .075;
  open.landmarks[4] = { ...open.landmarks[12] };
  expect(swiping.update(open, 150, 1).visibility).toBeUndefined();
  expect(swiping.update(open, 230, 1)).toMatchObject({ visibility: undefined, middlePinching: true });
});

test.each(["Left", "Right"])("a pad-to-pad pinch draws with the %s hand while the other hand is visible", side => {
  const gestures = new HandGestures();
  const pinching = hand(0.35, side);
  const other = hand(0.75, side === "Left" ? "Right" : "Left");
  // The annotated touching pose has 24.4 pixels between tips on a 202 pixel palm.
  pinching.landmarks[4] = { x: 0.35 + 0.2 * 24.4 / 202, y: pinching.landmarks[8].y };
  const frame = (hands: TrackedHand[], time: number) => {
    const selected = gestures.selectHand(hands, 1);
    return { selected, ...gestures.update(selected, time, 1) };
  };
  expect(frame([other, pinching], 0).selected).toBe(pinching);
  expect(frame([pinching, other], 80).pinching).toBe(true);
  other.landmarks[4] = { ...other.landmarks[8] };
  expect(frame([other, pinching], 120).selected).toBe(pinching);
  pinching.landmarks[4].y += .10;
  const handover = frame([pinching, other], 160);
  expect(handover.selected).toBe(other);
  expect(handover.interrupted).toBe(true);
  expect(handover.pinching).toBe(false);
  expect(frame([other, pinching], 240).pinching).toBe(true);
});

test("one extended index reserves an icon and two adjacent fingers erase after a separate confirmation", () => {
  const sample = hand(0.5);
  const tracker = new HandGestures();
  for (const tip of [12, 16, 20]) sample.landmarks[tip].y = 0.58;
  const first = tracker.update(sample, 0, 1);
  expect(first).toMatchObject({ iconPointing: false, erasing: false });
  const held = tracker.update(sample, 201, 1);
  expect(held).toMatchObject({ iconPointing: true, erasing: false, pinching: false });
  expect(tracker.update(hand(0.5), 241, 1)).toMatchObject({ holdIcon: true, reserveIcon: false, erasing: false });
  expect(tracker.update(hand(0.5), 361, 1)).toMatchObject({ holdIcon: false, reserveIcon: true, erasing: false });
  sample.landmarks[12] = { x: .525, y: .2 };
  expect(tracker.update(sample, 400, 1).erasing).toBe(false);
  expect(tracker.update(sample, 600, 1)).toMatchObject({ iconPointing: false, reserveIcon: false, erasing: true });
  sample.landmarks[12].x += .10;
  expect(tracker.update(sample, 640, 1)).toMatchObject({ iconPointing: false, erasing: false });
  expect(tracker.update(sample, 840, 1).erasing).toBe(false);
});

test("pointing survives the thumb resting on a curled finger and gives way to the index pinch", () => {
  const tracker = new HandGestures();
  const sample = hand(.5);
  for (const tip of [12, 16, 20]) sample.landmarks[tip].y = .58;
  sample.landmarks[4] = { ...sample.landmarks[12] };
  tracker.update(sample, 0, 1);
  expect(tracker.update(sample, 200, 1)).toMatchObject({ iconPointing: true, middlePinching: false });
  expect(tracker.update(hand(.5), 240, 1)).toMatchObject({ holdIcon: true, reserveIcon: false });
  expect(tracker.update(sample, 280, 1)).toMatchObject({ iconPointing: true, holdIcon: false });
  sample.landmarks[4] = { x: .539, y: sample.landmarks[8].y };
  expect(tracker.update(sample, 320, 1)).toMatchObject({ pinching: false, holdIcon: false, reserveIcon: false });
  expect(tracker.update(sample, 400, 1)).toMatchObject({ pinching: true, iconPointing: false, erasing: false });
});

test("a closed left hand does not take priority over an open right hand", () => {
  const tracker = new HandGestures();
  const closed = hand(.3, "Left");
  for (const tip of [8, 12, 16, 20]) closed.landmarks[tip].y = .58;
  closed.landmarks[4] = { x: .26, y: .51 };
  const open = hand(.7);
  expect(tracker.selectHand([closed, open], 1)).toBe(open);
});

test("an active icon placement can release with an open right hand still in view", () => {
  const tracker = new HandGestures();
  const left = hand(.3, "Left");
  const right = hand(.7);
  for (const tip of [12, 16, 20]) left.landmarks[tip].y = .58;
  const frame = (time: number) => tracker.update(tracker.selectHand([right, left], 1), time, 1);
  frame(0);
  expect(frame(200).iconPointing).toBe(true);
  left.landmarks[8].y = .58;
  left.landmarks[4] = { x: .26, y: .51 };
  expect(frame(240).holdIcon).toBe(true);
  expect(frame(370).reserveIcon).toBe(true);
});

test("a closed hand with the thumb near a curled middle finger does not register a pinch", () => {
  // Approximate the visible joints from the reported pose in a normalized 16:9 frame.
  const joints = [
    [1252, 466], [1170, 439], [1098, 370], [1124, 303], [1192, 267],
    [1093, 230], [1061, 230], [1090, 305], [1113, 307],
    [1159, 208], [1131, 216], [1150, 303], [1166, 292],
    [1225, 217], [1202, 239], [1204, 317], [1217, 302],
    [1288, 241], [1263, 274], [1257, 325], [1269, 311],
  ];
  const aspect = 1920 / 1080;
  const closed = { side: "Right", landmarks: joints.map(([x, y]) => ({ x: 1 - x / 1920, y: y / 1080 })) };
  const tracker = new HandGestures();
  for (const time of [0, 100, 300, 500, 650]) {
    expect(tracker.update(closed, time, aspect)).toMatchObject({ pinching: false, middlePinching: false });
  }
});

test("open right hand swipes screen-right to hide and screen-left to restore", () => {
  const gestures = new HandGestures();
  expect(gestures.update(hand(0.8), 0, 1).visibility).toBeUndefined();
  expect(gestures.update(hand(0.55), 150, 1).visibility).toBe(false);
  expect(gestures.update(hand(0.8), 260, 1).visibility).toBeUndefined();
  expect(gestures.update(hand(0.4), 1100, 1).visibility).toBeUndefined();
  expect(gestures.update(hand(0.66), 1220, 1).visibility).toBe(true);
});

test("left hand, fist, detection gaps and modest right-hand drift cannot trigger a swipe", () => {
  const gestures = new HandGestures();
  gestures.update(hand(0.8, "Left"), 0, 1);
  expect(gestures.update(hand(0.5, "Left"), 100, 1).visibility).toBeUndefined();
  gestures.update(hand(0.8), 200, 1);
  const closed = hand(0.5);
  closed.landmarks[12].y = 0.6;
  expect(gestures.update(closed, 300, 1).visibility).toBeUndefined();
  gestures.update(hand(0.8), 400, 1);
  expect(gestures.update(hand(0.5), 800, 1).visibility).toBeUndefined();
  expect(gestures.update(hand(0.45), 860, 1).visibility).toBeUndefined();
});

test("coordinates follow a mirrored center crop with nonsquare frames and stay aligned at the edge", () => {
  expect(projectHand({ x: 0.5, y: 0.5 }, 1600, 900, 640, 480)).toEqual({ x: 0.5, y: 0.5 });
  expect(projectHand({ x: 0, y: 0.125 }, 1600, 900, 640, 480)).toEqual({ x: 1, y: 0 });
  expect(projectHand({ x: 0.25, y: 0.5 }, 640, 360, 1280, 720)).toEqual({ x: 0.75, y: 0.5 });
});
