import { hitsShape, pointSegmentDistance, toPixels, type Point, type Shape } from "./boardGeometry";

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

// Preserve the turns and the shaft's curve without recording hand tremor in the connector.
function simplify(stroke: Point[]): Point[] {
  const points = stroke.map(toPixels);
  if (points.length < 3) return points;
  const last = points.length - 1, keep = new Set([0, last]);
  const spans = [[0, last]];
  while (spans.length) {
    const [first, end] = spans.pop()!;
    let farthest = -1, deviation = 3;
    for (let i = first + 1; i < end; i++) {
      const d = pointSegmentDistance(points[i], points[first], points[end]);
      if (d > deviation) { farthest = i; deviation = d; }
    }
    if (farthest < 0) continue;
    keep.add(farthest);
    spans.push([first, farthest], [farthest, end]);
  }
  return points.filter((_, i) => keep.has(i));
}

function plausibleShaft(shaft: Point[]) {
  if (shaft.length < 2) return false;
  const chord = distance(shaft[0], shaft.at(-1)!);
  const length = shaft.slice(1).reduce((sum, p, i) => sum + distance(p, shaft[i]), 0);
  return chord >= 32 && length <= chord * 1.8;
}

type Head = [Point, Point, Point];

function headJoinRadius([wingA, tip, wingB]: Head) {
  return Math.min(20, 6 + .5 * Math.min(distance(tip, wingA), distance(tip, wingB)));
}

function fitsHead(shaft: Point[], head: Head) {
  if (!plausibleShaft(shaft)) return false;
  const [wingA, tip, wingB] = head;
  const end = shaft.at(-1)!;
  if (distance(end, tip) > headJoinRadius(head)) return false;
  let tail = shaft.length - 2;
  while (tail > 0 && distance(shaft[tail], tip) < 16) tail--;
  const approach = shaft[tail];
  const span = distance(approach, tip);
  const dx = (tip.x - approach.x) / span, dy = (tip.y - approach.y) / span;
  const maxWing = Math.min(72, distance(shaft[0], tip) * .48);
  const wingSide = (wing: Point) => {
    const x = wing.x - tip.x, y = wing.y - tip.y, length = Math.hypot(x, y);
    const back = -(x * dx + y * dy), side = x * dy - y * dx;
    if (length < 6 || length > maxWing || back < length * .12 || Math.abs(side) < length * .16) return 0;
    return side;
  };
  return wingSide(wingA) * wingSide(wingB) < 0;
}

function chevron(points: Point[]): Head | undefined {
  if (points.length < 3) return;
  const first = points[0], last = points.at(-1)!;
  let apex = 1, depth = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const d = pointSegmentDistance(points[i], first, last);
    if (d > depth) { depth = d; apex = i; }
  }
  const tip = points[apex];
  if (depth < 4 || Math.max(distance(first, tip), distance(last, tip)) > 72) return;
  const followsLeg = (leg: Point[], a: Point, b: Point) =>
    leg.every(p => pointSegmentDistance(p, a, b) <= Math.max(3, distance(a, b) * .20));
  if (followsLeg(points.slice(0, apex), first, tip) && followsLeg(points.slice(apex + 1), tip, last)) {
    return [first, tip, last];
  }
}

function inlineJoin(points: Point[], start: number, head: Head) {
  const [wing, tip] = head;
  const tolerance = Math.max(4, distance(wing, tip) * .25);
  let closest = headJoinRadius(head), join = -1;
  // A continuous stroke can reach the tip, trace a wing outward and retrace it when making the V.
  for (let i = start - 1; i > 0; i--) {
    const sample = points[i], gap = distance(sample, tip);
    if (gap <= closest) { closest = gap; join = i; }
    if (pointSegmentDistance(sample, wing, tip) > tolerance) break;
  }
  if (join === -1) return;
  return [...points.slice(0, closest <= 12 ? join : join + 1), tip];
}

function inlineHead(points: Point[]) {
  if (points.length < 4) return;
  let headLength = distance(points.at(-2)!, points.at(-1)!);
  for (let start = points.length - 3; start > 0; start--) {
    headLength += distance(points[start], points[start + 1]);
    if (headLength > 150) break;
    const head = chevron(points.slice(start));
    if (!head) continue;
    const shaft = inlineJoin(points, start, head);
    if (shaft && fitsHead(shaft, head)) return shaft;
  }
}

function attachedHead(points: Head, shaft: Point[]) {
  if (fitsHead(shaft, points)) return shaft;
  const reversed = [...shaft].reverse();
  if (fitsHead(reversed, points)) return reversed;
}

type SketchEdit = { arrows: Point[][]; usedInk?: Point[] };

// A separate V finishes a free shaft or selects the direction on an existing connector.
function finishPreviousShaft(points: Point[], ink: Point[][], arrows: Point[][]): SketchEdit | undefined {
  const head = chevron(points);
  if (!head) return;
  const previous = ink.at(-1);
  if (previous) {
    const directed = attachedHead(head, simplify(previous));
    if (directed) return { arrows: [...arrows, [...directed.slice(0, -1), head[1]]], usedInk: previous };
  }
  for (let i = arrows.length - 1; i >= 0; i--) {
    const directed = attachedHead(head, arrows[i]);
    if (!directed) continue;
    if (directed === arrows[i]) return { arrows };
    const updated = [...arrows];
    updated[i] = directed;
    return { arrows: updated };
  }
}

export function sketchArrow(stroke: Point[], shapes: Shape[], ink: Point[][], arrows: Point[][]): SketchEdit | undefined {
  const points = simplify(stroke);
  if (points.length < 2) return;
  const previous = finishPreviousShaft(points, ink, arrows);
  if (previous) return previous;
  const shaft = inlineHead(points) ?? inlineHead([...points].reverse());
  if (shaft) return { arrows: [...arrows, shaft] };
  if (!plausibleShaft(points)) return;
  const first = points[0], last = points.at(-1)!;
  const source = shapes.find(s => hitsShape(first, first, s));
  const target = shapes.find(s => hitsShape(last, last, s));
  if (source && target && source !== target) return { arrows: [...arrows, points] };
}
