import { expect, test } from "vitest";
import { HandGestures, type TrackedHand } from "./handGestures";
import { HandTracks } from "./handTracks";

function openHand(x: number, side = "Right"): TrackedHand {
  const landmarks = Array.from({ length: 21 }, () => ({ x, y: .5 }));
  landmarks[0].y = .7;
  for (const tip of [8, 12, 16, 20]) landmarks[tip].y = .2;
  return { side, landmarks };
}

test.each(["Left", "Right"])("an isolated label flip preserves the %s hand and its swipe behavior", side => {
  const tracks = new HandTracks();
  const gestures = new HandGestures();
  const [first] = tracks.update([openHand(.7, side)], 0, 1);
  gestures.update(first, 0, 1);
  const [next] = tracks.update([openHand(.5, side === "Right" ? "Left" : "Right")], 100, 1);
  expect(next.trackId).toBe(first.trackId);
  expect(next.side).toBe(side);
  expect(gestures.update(next, 100, 1)).toMatchObject({ interrupted: false, visibility: side === "Right" ? false : undefined });
});

test("two hands with the same label retain independent identities through a crossing and order swaps", () => {
  const tracks = new HandTracks();
  const frame = (xs: number[], time: number) => tracks.update(xs.map(x => openHand(x)), time, 1).map(h => h.trackId);
  const [increasing, decreasing] = frame([.3, .7], 0);
  expect(increasing).not.toBe(decreasing);
  expect(frame([.61, .39], 40)).toEqual([decreasing, increasing]);
  expect(frame([.48, .52], 80)).toEqual([increasing, decreasing]);
  expect(frame([.43, .57], 120)).toEqual([decreasing, increasing]);
});

test("a short gap creates no landmarks and an expired or distant hand receives a fresh track", () => {
  const tracks = new HandTracks();
  const [first] = tracks.update([openHand(.1)], 0, 1);
  expect(tracks.update([], 50, 1)).toEqual([]);
  const [returned] = tracks.update([openHand(.12)], 100, 1);
  expect(returned.trackId).toBe(first.trackId);
  const [other] = tracks.update([openHand(.91)], 140, 1);
  expect(other.trackId).not.toBe(first.trackId);
  const [late] = tracks.update([openHand(.91)], 450, 1);
  expect(late.trackId).not.toBe(other.trackId);
  expect(tracks.has(first.trackId)).toBe(false);
  expect(tracks.has(other.trackId)).toBe(false);
});

test("a quick translation followed by a stop keeps the same track at an uneven frame cadence", () => {
  const tracks = new HandTracks();
  const [first] = tracks.update([openHand(.15)], 0, 1);
  const [moving] = tracks.update([openHand(.4)], 33, 1);
  const [stopped] = tracks.update([openHand(.4)], 83, 1);
  expect([moving.trackId, stopped.trackId]).toEqual([first.trackId, first.trackId]);
});

test("overlapping reports remain distinct and the second right label cannot inherit an active pinch", () => {
  const tracks = new HandTracks();
  const gestures = new HandGestures();
  const pinch = (x: number) => {
    const hand = openHand(x);
    hand.landmarks[4] = hand.landmarks[8];
    return hand;
  };
  const [first] = tracks.update([pinch(.50)], 0, 1);
  gestures.update(first, 0, 1);
  const pair = tracks.update([pinch(.515), pinch(.501)], 80, 1);
  expect(pair).toHaveLength(2);
  expect(pair[0].trackId).not.toBe(first.trackId);
  const selected = gestures.selectHand(pair, 1);
  expect(selected.trackId).toBe(first.trackId);
  expect(gestures.update(selected, 80, 1).pinching).toBe(true);
  expect(gestures.update(pair[0], 120, 1)).toMatchObject({ interrupted: true, pinching: false });
});

function spreadHand(x: number) {
  const hand = openHand(x);
  for (let joint = 1; joint < 21; joint++) {
    hand.landmarks[joint].x += (Math.floor((joint - 1) / 4) - 2) * .035;
  }
  return hand;
}

test("a second estimate of one hand stays out of the guide and gesture input", () => {
  const tracks = new HandTracks();
  const [original] = tracks.updateVisible([spreadHand(.5)], 0, 1);
  for (let t = 33; t < 330; t += 33) {
    const hands = [spreadHand(.51), spreadHand(.5)];
    if (t % 2) hands.reverse();
    expect(tracks.updateVisible(hands, t, 1).map(h => h.trackId)).toEqual([original.trackId]);
  }
  expect(tracks.updateVisible([spreadHand(.5), spreadHand(.85)], 330, 1)).toHaveLength(2);
});

test("two independently visible hands can cross even with identical landmarks", () => {
  const tracks = new HandTracks();
  for (const [i, offset] of [.2, .13, .06, .01, 0, -.05].entries()) {
    const hands = [spreadHand(.5 - offset), spreadHand(.5 + offset)];
    expect(tracks.updateVisible(hands, i * 33, 1)).toHaveLength(2);
  }
});

test("a smaller estimate nested in the fingers does not become a second hand over time", () => {
  const tracks = new HandTracks();
  const original = spreadHand(.5), nested = spreadHand(.5);
  nested.landmarks = nested.landmarks.map(p => ({ x: .5 + (p.x - .5) * .4, y: .24 + (p.y - .2) * .3 }));
  const [first] = tracks.updateVisible([original], 0, 1);
  for (let time = 33; time < 500; time += 33) {
    expect(tracks.updateVisible([nested, original], time, 1).map(hand => hand.trackId)).toEqual([first.trackId]);
  }
});
