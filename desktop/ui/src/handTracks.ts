import type { HandPoint, TrackedHand } from "./handGestures";

const palmJoints = [0, 5, 9, 17];
const memoryMs = 250;
type Track = {
  id: number; palm: HandPoint[]; velocity: HandPoint; time: number;
  side: string; votes: number;
};
type Match = { track?: Track; cost: number };

function meanDelta(a: HandPoint[], b: HandPoint[], dt: number): HandPoint {
  const divisor = a.length * Math.max(1, dt);
  return {
    x: a.reduce((sum, point, i) => sum + point.x - b[i].x, 0) / divisor,
    y: a.reduce((sum, point, i) => sum + point.y - b[i].y, 0) / divisor,
  };
}

function matchCost(track: Track, palm: HandPoint[], side: string, time: number, aspect: number, lastFrame: number) {
  const elapsed = time - track.time;
  const ahead = Math.min(elapsed, 65);
  let predicted = 0, stationary = 0;
  for (const [i, point] of palm.entries()) {
    const dx = point.x - track.palm[i].x, dy = point.y - track.palm[i].y;
    predicted += Math.hypot((dx - track.velocity.x * ahead) * aspect, dy - track.velocity.y * ahead);
    stationary += Math.hypot(dx * aspect, dy);
  }
  // Follow the trajectory through a crossing, but allow a hand to stop abruptly.
  const distance = Math.min(predicted / palm.length, stationary / palm.length + .06);
  if (distance > .16 + Math.min(120, elapsed) * .0035) return Infinity;
  return distance + (side !== track.side ? .025 : 0) + (track.time !== lastFrame ? .035 : 0);
}

// Hand Landmarker emits at most two observations. Match them jointly so neither
// can take the other's track merely because it appeared first in this frame.
function matchPair(options: Match[][]) {
  const unmatched = { cost: 0 };
  let best = Infinity;
  let pair: Match[] = [];
  for (const first of options[0] ?? [unmatched]) {
    for (const second of options[1] ?? [unmatched]) {
      if (first.track && second.track === first.track) continue;
      if (first.cost + second.cost >= best) continue;
      best = first.cost + second.cost;
      pair = [first, second];
    }
  }
  return pair;
}

function bounds(points: HandPoint[]) {
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
  return { left, right, top, bottom, area: (right - left) * (bottom - top) };
}

function shareSilhouette(a: ReturnType<typeof bounds>, b: ReturnType<typeof bounds>, hands: TrackedHand[]) {
  const width = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const height = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  const smaller = Math.min(a.area, b.area);
  const inside = (point: HandPoint, box: typeof a) => point.x >= box.left && point.x <= box.right &&
    point.y >= box.top && point.y <= box.bottom;
  const overlap = smaller > 0 ? width * height / smaller : 0;
  return overlap >= .6 || overlap > .5 &&
    (inside(hands[0].landmarks[9], b) || inside(hands[1].landmarks[9], a));
}

export class HandTracks {
  private tracks = new Map<number, Track>();
  private nextId = 1;
  private lastFrame = -Infinity;
  private pair: number[] = [];

  has(id: number) { return this.tracks.has(id); }

  updateVisible(hands: TrackedHand[], time: number, aspect: number) {
    if (hands.length === 2) {
      const [a, b] = hands.map(hand => bounds(hand.landmarks));
      // Two established hands can cross. A new estimate born inside an existing
      // hand must separate before it can own a guide or supply a gesture.
      const recent = [...this.tracks.values()].filter(track => time - track.time <= memoryMs);
      const established = this.pair.length === 2 && this.pair.every(id => recent.some(track => track.id === id));
      if (!established && shareSilhouette(a, b, hands)) {
        const costs = hands.map(hand => {
          const palm = palmJoints.map(i => hand.landmarks[i]);
          return Math.min(...recent.map(track => matchCost(track, palm, hand.side, time, aspect, this.lastFrame)));
        });
        const first = costs[0] === costs[1] ? a.area >= b.area : costs[0] < costs[1];
        hands = [hands[first ? 0 : 1]];
      }
    }
    const matched = this.update(hands, time, aspect);
    if (matched.length === 2) this.pair = matched.map(hand => hand.trackId);
    return matched;
  }
  update(hands: TrackedHand[], time: number, aspect: number) {
    for (const [id, track] of this.tracks) if (time - track.time > memoryMs) this.tracks.delete(id);
    const palms = hands.map(hand => palmJoints.map(i => hand.landmarks[i]));
    const options = palms.map((palm, i) => [
      ...Array.from(this.tracks.values(), track => ({
        track, cost: matchCost(track, palm, hands[i].side, time, aspect, this.lastFrame),
      })),
      { cost: 1 },
    ]);
    const matches = matchPair(options);
    this.lastFrame = time;
    return hands.map((hand, i) => {
      const previous = matches[i]?.track;
      const vote = hand.side === "Right" ? 1 : hand.side === "Left" ? -1 : 0;
      const votes = Math.max(-4, Math.min(4, (previous?.votes ?? 0) + vote));
      const side = votes >= 2 ? "Right" : votes <= -2 ? "Left" : previous?.side || hand.side;
      const palm = palms[i];
      const velocity = previous ? meanDelta(palm, previous.palm, time - previous.time) : { x: 0, y: 0 };
      const id = previous?.id ?? this.nextId++;
      this.tracks.set(id, { id, palm, velocity, time, side, votes });
      return { ...hand, side, trackId: id };
    });
  }
}
